import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, answer, execute } from './fixture.mjs'

test('suite reads both scoped desks, minimizes before the model, and binds persistent routing', async t => {
  const key = 'a'.repeat(64), version = 'b'.repeat(64)
  const calls = []
  const desk = (name, token, slot) => (req, body) => {
    assert.equal(req.url, '/api/mcp')
    assert.equal(req.headers.authorization, `Bearer ${token}`)
    assert.deepEqual(body.params, {name, arguments: {}})
    calls.push(name)
    return {jsonrpc:'2.0', id:1, result:{structuredContent:{today:'2027-01-02', version, total:1, urgent:0, next_offset:0,
      rows:[{slot, signal:name==='get_field_desk'?'finding_routine':'task_undated', due:'', site_key:key}]}}}
  }
  const h = await fixture(t, desk('get_agent_desk', 'hudger-secret', 1))
  const i = await fixture(t, desk('get_field_desk', 'ironbark-secret', 1))
  const model = await fixture(t, (_, body) => {
    assert.deepEqual(body.tools.map(x => x.function.name), ['suite_brief'])
    if (body.messages.at(-1).role === 'tool') {
      const text = body.messages.at(-1).content
      assert.ok(!text.includes(key)); assert.ok(!text.includes('site_key'))
      return answer(text)
    }
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', id:'call', function:{name:'suite_brief', arguments:'{ }'}}]}}]}
  })
  Object.assign(model.env, {TINKER_SUITE:'1', TINKER_MODE:'direct', HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp', HUDGER_AGENT_TOKEN:'hudger-secret', IRONBARK_AGENT_TOKEN:'ironbark-secret'})
  const result = JSON.parse(await model.cli('persistent','suite','prompt','one','brief'))
  assert.deepEqual(result.links, [{hudger_slot:1, ironbark_slot:1}])
  assert.deepEqual(calls, ['get_agent_desk','get_field_desk'])
  const snapshot = await readFile(join(model.home, 'local.suite.json'), 'utf8')
  assert.ok(!snapshot.includes('hudger-secret') && !snapshot.includes('ironbark-secret') && !snapshot.includes(key))
  model.env.IRONBARK_AGENT_TOKEN = 'changed'
  await assert.rejects(model.cli('persistent','suite','prompt','two','again'), /Conflict/)
})

test('suite compares later pages only with both snapshot versions pinned', async t => {
  const hVersion = 'a'.repeat(64), iVersion = 'b'.repeat(64)
  const page = (version, offset, signal) => (_, body) => {
    assert.deepEqual(body.params.arguments, {offset, version})
    return {jsonrpc:'2.0', id:1, result:{structuredContent:{
      today:'2027-01-02', version, total:offset+1, urgent:0, next_offset:0,
      rows:[{slot:offset+1,signal,due:'',site_key:'e'.repeat(64)}],
    }}}
  }
  const h = await fixture(t, page(hVersion, 24, 'task_undated'))
  const i = await fixture(t, page(iVersion, 0, 'finding_prompt'))
  const model = await fixture(t, (_, body) => {
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    const args = {hudger_offset:24, hudger_version:hVersion, ironbark_version:iVersion}
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', id:'call',
      function:{name:'suite_brief', arguments:JSON.stringify(args)}}]}}]}
  })
  Object.assign(model.env, {TINKER_SUITE:'1', TINKER_MODE:'direct', HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp', HUDGER_AGENT_TOKEN:'h', IRONBARK_AGENT_TOKEN:'i'})
  const result = JSON.parse(await model.cli('agent','brief'))
  assert.deepEqual(result.links, [{hudger_slot:25, ironbark_slot:1}])
})

test('suite fails closed on denied access and invalid destinations', async t => {
  let ironCalls = 0, modelCalls = 0
  const h = await fixture(t, (_, __, res) => { res.writeHead(403); res.end() })
  const i = await fixture(t, () => { ironCalls++; return {} })
  const model = await fixture(t, (_, body) => {
    modelCalls++
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', id:'call', function:{name:'suite_brief', arguments:'{}'}}]}}]}
  })
  Object.assign(model.env, {TINKER_SUITE:'1', TINKER_MODE:'direct', HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp', HUDGER_AGENT_TOKEN:'h', IRONBARK_AGENT_TOKEN:'i'})
  assert.match(await model.cli('agent','brief'), /Suite access denied/)
  assert.equal(ironCalls, 0); assert.equal(modelCalls, 2)
  model.env.IRONBARK_AGENT_TOKEN = model.env.HUDGER_AGENT_TOKEN
  await assert.rejects(model.cli('agent','brief'), /InvalidConfig/)
  model.env.IRONBARK_AGENT_TOKEN = 'i'
  model.env.IRONBARK_MCP_URL = model.env.HUDGER_MCP_URL
  await assert.rejects(model.cli('agent','brief'), /InvalidConfig/)
  model.env.IRONBARK_MCP_URL = 'http://localhost:1234/api/mcp'
  await assert.rejects(model.cli('agent','brief'), /InvalidConfig/)
  assert.equal(modelCalls, 2)
})

test('malformed structured desk data never reaches the model', async t => {
  let modelCalls = 0
  const h = await fixture(t, () => ({jsonrpc:'2.0', id:1, result:{structuredContent:{today:'tomorrow', version:'x', total:1, urgent:0, next_offset:0, rows:[]}}}))
  const i = await fixture(t, () => ({jsonrpc:'2.0', id:1, result:{structuredContent:{today:'2027-01-02', version:'b'.repeat(64), total:0, urgent:0, next_offset:0, rows:[]}}}))
  const model = await fixture(t, () => {
    modelCalls++
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', id:'call', function:{name:'suite_brief', arguments:'{}'}}]}}]}
  })
  Object.assign(model.env, {TINKER_SUITE:'1', TINKER_MODE:'direct', HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp', HUDGER_AGENT_TOKEN:'h', IRONBARK_AGENT_TOKEN:'i'})
  await assert.rejects(model.cli('agent','brief'), /NeedsResolution/)
  assert.equal(modelCalls, 1)
})

async function stagingFixture(t, overrides = {}) {
  const state = {version:'b'.repeat(64), granted:true, stageCalls:0, catalogCalls:0, deskCalls:0, ...overrides}
  const h = await fixture(t, (req, body, res) => {
    assert.equal(req.url, '/api/mcp')
    assert.equal(req.headers.authorization, 'Bearer h')
    if (body.method === 'tools/list') {
      state.catalogCalls++
      if (state.revoked) { res.writeHead(403); res.end(); return }
      return {jsonrpc:'2.0', id:1, result:{tools: state.granted ? [{name:'propose_agent_work', description:'stage', inputSchema:{type:'object'}}] : []}}
    }
    assert.equal(body.method, 'tools/call')
    if (body.params.name === 'get_agent_desk') {
      state.deskCalls++
      assert.deepEqual(body.params.arguments, {})
      return {jsonrpc:'2.0', id:1, result:{structuredContent:{today:'2027-01-02', version:state.version, total:3, urgent:0, next_offset:0,
        rows:[1,2,3].map(slot => ({slot,signal:'task_undated',due:'',site_key:''}))}}}
    }
    assert.equal(body.params.name, 'propose_agent_work')
    state.stageCalls++
    state.received = body.params.arguments
    if (state.stageRejected) return {jsonrpc:'2.0', id:1, result:{isError:true, structuredContent:{secret:'private'}}}
    if (state.stageLost) { res.destroy(); return }
    if (state.badReceipt) return {jsonrpc:'2.0', id:1, result:{structuredContent:{queued:6, secret:'private'}}}
    return {jsonrpc:'2.0', id:1, result:{structuredContent:{queued:2, secret:'never-visible', site_key:'never-visible'}}}
  })
  const i = await fixture(t, () => { throw Error('staging must not contact ironbark') })
  const model = await fixture(t, (_, body) => {
    state.catalog = body.tools.map(x => x.function.name)
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    const args = state.arguments ?? {version:'b'.repeat(64), selection:'1,3'}
    if (state.full) return execute(`return await tools.propose_agent_work(${JSON.stringify(args)})`)
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', id:'call', function:{name:'propose_agent_work', arguments:JSON.stringify(args)}}]}}]}
  })
  Object.assign(model.env, {TINKER_SUITE:'1', TINKER_HUDGER_WRITES:'1', TINKER_MODE:'direct', HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp', HUDGER_AGENT_TOKEN:'h', IRONBARK_AGENT_TOKEN:'i'})
  const step = (...args) => model.cli('persistent','stage',...args)
  return {state, model, step}
}

test('suite staging requires approval and returns only queued', async t => {
  const {state, model, step} = await stagingFixture(t)
  const pending = JSON.parse(await step('prompt','one','stage'))
  assert.deepEqual(state.catalog, ['suite_brief','propose_agent_work'])
  assert.equal(pending.tool, 'propose_agent_work')
  assert.equal(state.stageCalls, 0); assert.equal(state.catalogCalls, 0)
  const result = JSON.parse(await step('approve',pending.key))
  assert.deepEqual(result, {queued:2})
  assert.deepEqual(state.received, {version:'b'.repeat(64), selection:'1,3'})
  assert.equal(state.catalogCalls, 1); assert.equal(state.deskCalls, 1); assert.equal(state.stageCalls, 1)
  const saved = await readFile(join(model.home,'local.stage.json'),'utf8')
  assert.ok(!saved.includes('never-visible'))
  await assert.rejects(step('approve',pending.key), /Conflict/)
  assert.equal(state.stageCalls, 1)
})

test('suite staging is gated across full code mode restart', async t => {
  const {state, model, step} = await stagingFixture(t, {full:true})
  model.env.TINKER_MODE = 'full'
  const pending = JSON.parse(await step('prompt','one','stage'))
  assert.deepEqual(state.catalog, ['execute'])
  assert.equal(pending.tool, 'propose_agent_work')
  assert.equal(state.stageCalls, 0)
  assert.deepEqual(JSON.parse(await step('approve',pending.key)), {queued:2})
  assert.equal(state.stageCalls, 1)
})

test('stage rejection is sanitized and an uncertain stage is never replayed', async t => {
  for (const scenario of ['stageRejected','stageLost','badReceipt']) {
    await t.test(scenario, async t => {
      const {state, step} = await stagingFixture(t, {[scenario]:true})
      const pending = JSON.parse(await step('prompt','one','stage'))
      if (scenario === 'stageRejected') {
        const reply = await step('approve',pending.key)
        assert.match(reply, /Suite staging rejected/)
        assert.ok(!reply.includes('private'))
      } else {
        await assert.rejects(step('approve',pending.key), /NeedsResolution/)
        await assert.rejects(step('resume'), /NeedsResolution/)
      }
      assert.equal(state.stageCalls, 1)
    })
  }
})

test('denial is offline and cannot dispatch a staging request', async t => {
  const {state, model, step} = await stagingFixture(t)
  const pending = JSON.parse(await step('prompt','one','stage'))
  delete model.env.HUDGER_AGENT_TOKEN
  const denied = JSON.parse(await step('deny',pending.key))
  assert.notEqual(denied.phase, 'Phase.Approval')
  assert.equal(state.catalogCalls, 0); assert.equal(state.stageCalls, 0)
})

test('changed grant, revoked permission, absent capability and stale desk prevent staging', async t => {
  for (const scenario of ['changed','revoked','absent','stale','writes-disabled']) {
    await t.test(scenario, async t => {
      const {state, model, step} = await stagingFixture(t)
      const pending = JSON.parse(await step('prompt','one','stage'))
      if (scenario === 'changed') model.env.HUDGER_AGENT_TOKEN = 'different'
      if (scenario === 'writes-disabled') delete model.env.TINKER_HUDGER_WRITES
      if (scenario === 'revoked') state.revoked = true
      if (scenario === 'absent') state.granted = false
      if (scenario === 'stale') state.version = 'c'.repeat(64)
      if (scenario === 'changed' || scenario === 'writes-disabled') await assert.rejects(step('approve',pending.key), /Conflict/)
      else assert.match(await step('approve',pending.key), /Suite (staging access denied|desk version changed)/)
      assert.equal(state.stageCalls, 0)
    })
  }
})

test('invalid staging arguments and endpoints cannot dispatch', async t => {
  for (const args of [
    {version:'B'.repeat(64), selection:'1'}, {version:'b'.repeat(64), selection:'1,2,3,4,5,6'},
    {version:'b'.repeat(64), selection:'1,1'}, {version:'b'.repeat(64), selection:'01'},
    {version:'b'.repeat(64), selection:'9007199254740992'},
    {version:'b'.repeat(64), selection:'1', apply:true},
  ]) {
    await t.test(JSON.stringify(args), async t => {
      const {state, step} = await stagingFixture(t, {arguments:args})
      const pending = JSON.parse(await step('prompt','one','stage'))
      assert.match(await step('approve',pending.key), /Invalid suite proposal/)
      assert.equal(state.catalogCalls, 0); assert.equal(state.stageCalls, 0)
    })
  }
  const {state, model, step} = await stagingFixture(t)
  const pending = JSON.parse(await step('prompt','one','stage'))
  model.env.HUDGER_MCP_URL = 'http://localhost:1234/api/mcp'
  await assert.rejects(step('approve',pending.key), /InvalidConfig/)
  assert.equal(state.stageCalls, 0)
})
