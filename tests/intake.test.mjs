import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, answer } from './fixture.mjs'

const version = 'a'.repeat(64)
const action = { action: 'offer', version, date: '2027-02-01', clock: '10:30', minutes: 30, reason: 'available' }

async function setup(t) {
  const state = { calls: [], action: { ...action }, allowed: true, denied: false, receipt: { state: 'offered' }, catalog: [] }
  const hd = await fixture(t, (req, body, res) => {
    assert.equal(req.headers.authorization, 'Bearer intake-token')
    if (state.denied) { res.writeHead(403); res.end(); return }
    state.calls.push(body.method === 'tools/list' ? 'list' : body.params.name)
    const wrap = structuredContent => ({ jsonrpc: '2.0', id: 1, result: { structuredContent } })
    if (body.method === 'tools/list') return { jsonrpc: '2.0', id: 1, result: { tools: state.allowed ? [{ name: 'advance_intake', description: '', inputSchema: {} }] : [] } }
    if (body.params.name === 'get_intake_action') { assert.deepEqual(body.params.arguments, {}); return wrap(state.action) }
    assert.equal(body.params.name, 'advance_intake')
    assert.deepEqual(body.params.arguments, { version })
    return wrap(state.receipt)
  })
  const model = await fixture(t, (_, body) => {
    state.catalog = body.tools.map(x => x.function.name)
    const last = body.messages.at(-1)
    if (last.role === 'tool') return answer(last.content)
    const name = last.content === 'advance' ? 'advance_intake' : 'get_intake_action'
    const args = name === 'advance_intake' ? { version } : {}
    return { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ type: 'function', id: 'c1', function: { name, arguments: JSON.stringify(args) } }] } }] }
  })
  delete model.env.TINKER_FILES
  delete model.env.TINKER_WRITE
  delete model.env.TINKER_ORIGIN
  Object.assign(model.env, { HUDGER_MCP_URL: hd.origin + '/api/mcp', HUDGER_AGENT_TOKEN: 'intake-token', TINKER_MODE: 'direct' })
  return { state, model }
}

test('CLI reads minimized action and refreshes before an explicit advance', async t => {
  const { state, model } = await setup(t)
  assert.deepEqual(JSON.parse(await model.cli('intake', '--json')), action)
  assert.deepEqual(JSON.parse(await model.cli('intake', '--advance', version)), { state: 'offered' })
  assert.deepEqual(state.calls, ['get_intake_action', 'list', 'get_intake_action', 'advance_intake'])
})

test('unattended intake requires explicit authority and stops on uncertain writes', async t => {
  const {state,model}=await setup(t)
  await assert.rejects(model.cli('intake','serve','5'),/InvalidConfig/)
  model.env.TINKER_INTAKE='1'
  await assert.rejects(model.cli('intake','serve','5'),/InvalidConfig/)
  model.env.TINKER_HUDGER_WRITES='1'
  await assert.rejects(model.cli('intake','serve','4'),/InvalidInput/)
  assert.deepEqual(state.calls,[])
  state.receipt={state:'unknown'}
  await assert.rejects(model.cli('intake','serve','5'),/InvalidReply/)
  assert.deepEqual(state.calls,['get_intake_action','list','get_intake_action','advance_intake'])
})

test('stale, unauthorized, malformed and mixed mode fail closed', async t => {
  const { state, model } = await setup(t)
  state.action.version = 'b'.repeat(64)
  await assert.rejects(model.cli('intake', '--advance', version), /Conflict/)
  state.allowed = false
  await assert.rejects(model.cli('intake', '--advance', version), /Unauthorized/)
  state.action = { ...action, email: 'private@example.com' }
  await assert.rejects(model.cli('intake', '--json'), /InvalidReply/)
  model.env.TINKER_SUITE = '1'
  await assert.rejects(model.cli('intake'), /InvalidConfig/)
  assert.equal(state.calls.filter(x => x === 'advance_intake').length, 0)
})

test('model catalog is restricted and advance pauses for approval', async t => {
  const { state, model } = await setup(t)
  Object.assign(model.env, { TINKER_INTAKE: '1', TINKER_HUDGER_WRITES: '1' })
  const step = (...args) => model.cli('persistent', 'intake1', ...args)
  const pending = JSON.parse(await step('prompt', 'one', 'advance'))
  assert.deepEqual(state.catalog, ['get_intake_action', 'advance_intake'])
  assert.equal(pending.tool, 'advance_intake')
  assert.deepEqual(state.calls, [])
  assert.deepEqual(JSON.parse(await step('approve', pending.key)), { state: 'offered' })
  assert.deepEqual(state.calls, ['list', 'get_intake_action', 'advance_intake'])
})

test('uncertain receipt cannot be replayed on resume', async t => {
  const { state, model } = await setup(t)
  state.receipt = { state: 'offered', extra: 'private' }
  Object.assign(model.env, { TINKER_INTAKE: '1', TINKER_HUDGER_WRITES: '1' })
  const step = (...args) => model.cli('persistent', 'intake2', ...args)
  const pending = JSON.parse(await step('prompt', 'one', 'advance'))
  await assert.rejects(step('approve', pending.key), /NeedsResolution/)
  await assert.rejects(step('resume'), /NeedsResolution/)
  assert.equal(state.calls.filter(x => x === 'advance_intake').length, 1)
})

test('all action variants validate and unknown or inconsistent values are rejected', async t => {
  const { state, model } = await setup(t)
  for (const item of [
    { action: 'idle', version: '', date: '', clock: '', minutes: 0, reason: 'empty' },
    { ...action, action: 'book', reason: 'confirmed' },
    ...['capacity', 'changed', 'expired'].map(reason => ({ ...action, action: 'handoff', clock: '', reason })),
  ]) {
    state.action = item
    assert.deepEqual(JSON.parse(await model.cli('intake', '--json')), item)
  }
  for (const item of [
    { ...action, clock: '24:00' }, { ...action, date: '2027-02-30' },
    { ...action, reason: 'confirmed' }, { ...action, version: 'A'.repeat(64) },
    { ...action, minutes: 15 }, { ...action, action: 'unknown' },
  ]) {
    state.action = item
    await assert.rejects(model.cli('intake', '--json'), /InvalidReply/)
  }
})

test('read-only model sees only the intake reader and grant changes reject approval', async t => {
  const { state, model } = await setup(t)
  model.env.TINKER_INTAKE = '1'
  assert.deepEqual(JSON.parse(await model.cli('agent', 'read')), action)
  assert.deepEqual(state.catalog, ['get_intake_action'])
  model.env.TINKER_HUDGER_WRITES = '1'
  const step = (...args) => model.cli('persistent', 'intake3', ...args)
  const pending = JSON.parse(await step('prompt', 'one', 'advance'))
  model.env.HUDGER_AGENT_TOKEN = 'different-token'
  await assert.rejects(step('approve', pending.key), /Conflict/)
  assert.equal(state.calls.filter(x => x === 'advance_intake').length, 0)
})

test('denied authentication, invalid endpoint, and stale approval make no write', async t => {
  const { state, model } = await setup(t)
  state.denied = true
  await assert.rejects(model.cli('intake', '--json'))
  state.denied = false
  const endpoint = model.env.HUDGER_MCP_URL
  model.env.HUDGER_MCP_URL = 'https://example.com/api/mcp'
  await assert.rejects(model.cli('intake', '--json'), /InvalidConfig/)
  model.env.HUDGER_MCP_URL = endpoint
  Object.assign(model.env, { TINKER_INTAKE: '1', TINKER_HUDGER_WRITES: '1' })
  const step = (...args) => model.cli('persistent', 'intake4', ...args)
  const pending = JSON.parse(await step('prompt', 'one', 'advance'))
  state.action.version = 'b'.repeat(64)
  await assert.rejects(step('approve', pending.key))
  assert.equal(state.calls.filter(x => x === 'advance_intake').length, 0)
})
