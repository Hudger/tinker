import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { answer, fixture } from './fixture.mjs'

const TODAY = '2027-01-02'
const HUDGER_VERSION = 'a'.repeat(64)
const IRONBARK_VERSION = 'b'.repeat(64)
const HUDGER_TOKEN = 'hudger-synthetic-token'
const IRONBARK_TOKEN = 'ironbark-synthetic-token'
const PRIVATE = 'synthetic personal text alice@example.test'
const PAGE_SIZE = 24
const SUMMARY_KEYS = new Set([
  'today', 'hudger_version', 'ironbark_version', 'office', 'field',
  'matched_office', 'matched_field', 'unmatched_field', 'priorities', 'exceptions',
])

const siteKey = number => `c${number.toString(16).padStart(63, '0')}`
const syntheticRow = (slot, signal, site_key = '', due = '') => ({
  slot, signal, due, site_key, note: PRIVATE,
})
const matchedPriority = (slot, signal, fieldSlot, fieldSignal) => ({
  slot, signal, due: '', field_slot: fieldSlot, field_signal: fieldSignal, field_count: 1,
})
const exception = slot => ({slot, signal: 'finding_routine', due: ''})
const rpc = (structuredContent, id = 1) => ({jsonrpc: '2.0', id, result: {structuredContent}})

function makePage(rows, version, offset) {
  assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset % PAGE_SIZE === 0)
  assert.ok(offset <= rows.length)
  const more = rows.length - offset > PAGE_SIZE
  return {
    today: TODAY,
    version,
    total: rows.length,
    urgent: rows.filter(row => row.signal === 'request_urgent' || row.signal === 'finding_urgent').length,
    next_offset: more ? offset + PAGE_SIZE : 0,
    rows: rows.slice(offset, offset + PAGE_SIZE).map(row => ({...row})),
  }
}

function pageHandler({name, token, rows, version, calls, decorate, denied, onStage}) {
  return (req, body, res) => {
    assert.equal(req.url, '/api/mcp')
    assert.equal(req.headers.authorization, `Bearer ${token}`)
    assert.equal(body.method, 'tools/call')
    if (body.params.name === 'propose_agent_work') {
      onStage?.(body.params.arguments)
      return rpc({queued: 0}, body.id)
    }
    assert.equal(body.params.name, name)
    const args = body.params.arguments
    const offset = args.offset ?? 0
    const context = {
      args: structuredClone(args), offset, call: calls.length + 1,
      recheck: Object.hasOwn(args, 'offset') && offset === 0,
    }
    calls.push(context)
    if (denied?.(context)) {
      res.writeHead(403)
      res.end()
      return
    }
    const currentVersion = typeof version === 'function' ? version(context) : version
    const page = makePage(rows, currentVersion, offset)
    return rpc(decorate?.(context, page) ?? page, body.id)
  }
}

function configureRounds(model, hudger, ironbark, {writes = false, direct = false} = {}) {
  Object.assign(model.env, {
    TINKER_ROUNDS: '1',
    TINKER_SUITE: '1',
    HUDGER_MCP_URL: hudger.origin + '/api/mcp',
    IRONBARK_MCP_URL: ironbark.origin + '/api/mcp',
    HUDGER_AGENT_TOKEN: HUDGER_TOKEN,
    IRONBARK_AGENT_TOKEN: IRONBARK_TOKEN,
  })
  if (writes) model.env.TINKER_HUDGER_WRITES = '1'
  else delete model.env.TINKER_HUDGER_WRITES
  if (direct) model.env.TINKER_MODE = 'direct'
  return model
}

async function roundsCli(t, options = {}) {
  const office = options.office ?? []
  const field = options.field ?? []
  const calls = {hudger: [], field: [], model: 0, stage: 0}
  const onStage = () => { calls.stage++ }
  const hudger = await fixture(t, options.hudgerHandler ?? pageHandler({
    name: 'get_agent_desk', token: HUDGER_TOKEN, rows: office,
    version: options.hudgerVersion ?? HUDGER_VERSION, calls: calls.hudger,
    decorate: options.decorateHudger, denied: options.denyHudger, onStage,
  }))
  const ironbark = await fixture(t, options.fieldHandler ?? pageHandler({
    name: 'get_field_desk', token: IRONBARK_TOKEN, rows: field,
    version: options.ironbarkVersion ?? IRONBARK_VERSION, calls: calls.field,
    decorate: options.decorateField, denied: options.denyField, onStage,
  }))
  const model = await fixture(t, (req, body) => {
    calls.model++
    return options.modelHandler ? options.modelHandler(req, body) : answer('unexpected model call')
  })
  configureRounds(model, hudger, ironbark, options)
  return {...model, hudger, ironbark, calls}
}

const callArguments = calls => calls.map(call => call.args)

function sensitive(...rowGroups) {
  return [...new Set([
    ...rowGroups.flat().map(row => row.site_key).filter(Boolean),
    PRIVATE, HUDGER_TOKEN, IRONBARK_TOKEN,
  ])]
}

function assertNoSecrets(raw, ...rowGroups) {
  for (const value of sensitive(...rowGroups)) {
    assert.ok(!raw.includes(value), 'sensitive fixture value leaked')
  }
}

function assertSummary(result, expected) {
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(result[key], value, key)
  }
  for (const [key, value] of Object.entries(result)) {
    if (SUMMARY_KEYS.has(key)) continue
    assert.match(key, /^[a-z][a-z0-9_]*$/)
    assert.ok(Number.isSafeInteger(value) && value >= 0, `extra ${key} is not a public counter`)
  }
}

async function expectFailure(promise, forbidden) {
  await assert.rejects(promise, error => {
    assert.equal(typeof error.code, 'number')
    assert.notEqual(error.code, 0)
    assert.equal(error.stdout, '', 'failed rounds emitted partial stdout')
    const rendered = `${error.message}\n${error.stderr ?? ''}`
    for (const value of forbidden) {
      assert.ok(!rendered.includes(value), 'sensitive fixture value leaked in an error')
    }
    return true
  })
}

test('rounds reads late pages, rechecks both first pages, and emits minimized public JSON', async t => {
  const office = Array.from({length: 25}, (_, index) => {
    const slot = index + 1
    return syntheticRow(slot, slot === 25 ? 'request_urgent' : 'task_undated', siteKey(slot))
  })
  const field = Array.from({length: 25}, (_, index) => {
    const slot = index + 1
    return syntheticRow(slot, slot === 25 ? 'finding_urgent' : 'finding_routine', siteKey(slot))
  })
  const h = await roundsCli(t, {office, field})
  const raw = await h.cli('rounds', '--json')
  const result = JSON.parse(raw)
  assertSummary(result, {
    today: TODAY,
    hudger_version: HUDGER_VERSION,
    ironbark_version: IRONBARK_VERSION,
    office: 25,
    field: 25,
    matched_office: 25,
    matched_field: 25,
    unmatched_field: 0,
  })
  assert.deepEqual(result.priorities, [
    matchedPriority(25, 'request_urgent', 25, 'finding_urgent'),
    matchedPriority(1, 'task_undated', 1, 'finding_routine'),
    matchedPriority(2, 'task_undated', 2, 'finding_routine'),
    matchedPriority(3, 'task_undated', 3, 'finding_routine'),
    matchedPriority(4, 'task_undated', 4, 'finding_routine'),
  ])
  assert.deepEqual(result.exceptions, [])
  assert.deepEqual(callArguments(h.calls.hudger), [
    {}, {offset: 24, version: HUDGER_VERSION}, {offset: 0, version: HUDGER_VERSION},
  ])
  assert.deepEqual(callArguments(h.calls.field), [
    {}, {offset: 24, version: IRONBARK_VERSION}, {offset: 0, version: IRONBARK_VERSION},
  ])
  assert.equal(h.calls.model, 0)
  assert.equal(h.calls.stage, 0)
  assert.deepEqual(await readdir(h.home), [])
  assert.deepEqual(await readdir(h.dir), [])
  assertNoSecrets(raw, office, field)
  assert.ok(!raw.includes('"site_key"'))
})

test('rounds orders every priority class and caps unmatched field exceptions', async t => {
  const keyA = siteKey(101), keyB = siteKey(102), keyC = siteKey(103), keyD = siteKey(104)
  const nearA = `${keyA.slice(0, -1)}${keyA.endsWith('0') ? '1' : '0'}`
  const office = [
    syntheticRow(1, 'task_undated'),
    syntheticRow(2, 'task_undated', keyA),
    syntheticRow(3, 'task_undated', keyB),
    syntheticRow(4, 'request_urgent', keyC),
    syntheticRow(5, 'request_urgent', keyD),
  ]
  const field = [
    syntheticRow(1, 'finding_routine', keyA),
    syntheticRow(2, 'finding_urgent', keyB),
    syntheticRow(3, 'finding_routine', keyC),
    syntheticRow(4, 'finding_urgent', keyD),
    syntheticRow(5, 'finding_routine'),
    syntheticRow(6, 'finding_routine', keyA),
    syntheticRow(7, 'finding_routine', nearA),
    syntheticRow(8, 'finding_routine', siteKey(201)),
    syntheticRow(9, 'finding_routine', siteKey(202)),
    syntheticRow(10, 'finding_routine', siteKey(203)),
    syntheticRow(11, 'finding_routine', siteKey(204)),
  ]
  const h = await roundsCli(t, {office, field})
  const raw = await h.cli('rounds', '--json')
  const result = JSON.parse(raw)
  assertSummary(result, {
    today: TODAY,
    hudger_version: HUDGER_VERSION,
    ironbark_version: IRONBARK_VERSION,
    office: 5,
    field: 11,
    matched_office: 4,
    matched_field: 5,
    unmatched_field: 6,
  })
  assert.equal(result.priorities.length, 5)
  assert.deepEqual(result.priorities.map(row => row.slot), [5, 4, 3, 2, 1])
  assert.deepEqual(result.priorities.slice(0, 3), [
    matchedPriority(5, 'request_urgent', 4, 'finding_urgent'),
    matchedPriority(4, 'request_urgent', 3, 'finding_routine'),
    matchedPriority(3, 'task_undated', 2, 'finding_urgent'),
  ])
  const otherMatch = result.priorities[3]
  assert.deepEqual(Object.keys(otherMatch).sort(), [
    'due', 'field_count', 'field_signal', 'field_slot', 'signal', 'slot',
  ])
  assert.equal(otherMatch.slot, 2)
  assert.equal(otherMatch.signal, 'task_undated')
  assert.equal(otherMatch.due, '')
  assert.equal(otherMatch.field_count, 2)
  assert.ok([1, 6].includes(otherMatch.field_slot))
  assert.equal(otherMatch.field_signal, 'finding_routine')
  const unmatchedOffice = result.priorities[4]
  assert.deepEqual(Object.keys(unmatchedOffice).sort(), [
    'due', 'field_count', 'field_signal', 'field_slot', 'signal', 'slot',
  ])
  assert.equal(unmatchedOffice.signal, 'task_undated')
  assert.equal(unmatchedOffice.due, '')
  assert.equal(unmatchedOffice.field_count, 0)
  assert.ok(unmatchedOffice.field_slot === 0 || unmatchedOffice.field_slot === null)
  assert.ok(unmatchedOffice.field_signal === '' || unmatchedOffice.field_signal === null)
  assert.deepEqual(result.exceptions, [5, 7, 8, 9, 10].map(exception))
  assert.deepEqual(callArguments(h.calls.hudger), [
    {}, {offset: 0, version: HUDGER_VERSION},
  ])
  assert.deepEqual(callArguments(h.calls.field), [
    {}, {offset: 0, version: IRONBARK_VERSION},
  ])
  assert.equal(h.calls.model, 0)
  assert.equal(h.calls.stage, 0)
  assertNoSecrets(raw, office, field)
  assert.ok(!raw.includes('"site_key"'))
})

test('rounds never joins partial portfolios, cross-desk signal codes or different Denver days', async t => {
  const office = Array.from({length:24}, (_,i)=>syntheticRow(i+1,'task_undated',siteKey(i+1)))
  const field = [syntheticRow(1,'finding_prompt',siteKey(1))]
  const cases = [
    ['over 100 pages', {decorateHudger: (_,p)=>({...p,total:2401,next_offset:24})}],
    ['office origin', {decorateHudger: (_,p)=>{p.rows[0].signal='finding_prompt'; return p}}],
    ['field origin', {decorateField: (_,p)=>{p.rows[0].signal='task_undated'; return p}}],
    ['day rollover', {decorateField: (_,p)=>({...p,today:'2027-01-03'})}],
  ]
  for (const [name,patch] of cases) {
    await t.test(name, async t => {
      const h = await roundsCli(t,{office,field,...patch})
      await expectFailure(h.cli('rounds','--json'),sensitive(office,field))
      assert.equal(h.calls.hudger.length,1)
      assert.equal(h.calls.model,0)
      assert.equal(h.calls.stage,0)
    })
  }
})

test('rounds fails closed when either final first-page read has a stale version', async t => {
  for (const side of ['hudger', 'field']) {
    await t.test(side, async t => {
      const key = siteKey(301)
      const office = [syntheticRow(1, 'task_undated', key)]
      const field = [syntheticRow(1, 'finding_routine', key)]
      const staleVersion = (side === 'hudger' ? 'd' : 'e').repeat(64)
      const decorate = (context, page) => context.recheck ? {...page, version: staleVersion} : page
      const h = await roundsCli(t, {
        office, field,
        decorateHudger: side === 'hudger' ? decorate : undefined,
        decorateField: side === 'field' ? decorate : undefined,
      })
      await expectFailure(h.cli('rounds', '--json'), sensitive(office, field))
      const calls = side === 'hudger' ? h.calls.hudger : h.calls.field
      const version = side === 'hudger' ? HUDGER_VERSION : IRONBARK_VERSION
      assert.deepEqual(callArguments(calls), [{}, {offset: 0, version}])
      assert.equal(h.calls.model, 0)
      assert.equal(h.calls.stage, 0)
    })
  }
})

test('rounds rejects a malformed last page on either desk without partial JSON', async t => {
  for (const side of ['hudger', 'field']) {
    await t.test(side, async t => {
      const office = Array.from({length: 25}, (_, index) =>
        syntheticRow(index + 1, 'task_undated', siteKey(400 + index + 1)))
      const field = Array.from({length: 25}, (_, index) =>
        syntheticRow(index + 1, 'finding_routine', siteKey(400 + index + 1)))
      const decorate = (context, page) =>
        context.offset === PAGE_SIZE && !context.recheck ? {...page, rows: []} : page
      const h = await roundsCli(t, {
        office, field,
        decorateHudger: side === 'hudger' ? decorate : undefined,
        decorateField: side === 'field' ? decorate : undefined,
      })
      await expectFailure(h.cli('rounds', '--json'), sensitive(office, field))
      const calls = side === 'hudger' ? h.calls.hudger : h.calls.field
      assert.ok(calls.some(call => call.offset === PAGE_SIZE && !call.recheck))
      assert.equal(h.calls.model, 0)
      assert.equal(h.calls.stage, 0)
    })
  }
})

test('rounds rejects malformed dates on initial and late pages without partial JSON', async t => {
  await t.test('invalid calendar today', async t => {
    const key = siteKey(501)
    const office = [syntheticRow(1, 'task_undated', key)]
    const field = [syntheticRow(1, 'finding_routine', key)]
    const h = await roundsCli(t, {
      office, field,
      decorateHudger: (context, page) => context.call === 1 ? {...page, today: '2027-02-30'} : page,
    })
    await expectFailure(h.cli('rounds', '--json'), sensitive(office, field))
    assert.equal(h.calls.hudger.length, 1)
    assert.equal(h.calls.model, 0)
    assert.equal(h.calls.stage, 0)
  })
  await t.test('malformed due on the last field page', async t => {
    const office = Array.from({length: 25}, (_, index) =>
      syntheticRow(index + 1, 'task_undated', siteKey(510 + index + 1)))
    const field = Array.from({length: 25}, (_, index) =>
      syntheticRow(index + 1, 'finding_routine', siteKey(510 + index + 1)))
    const h = await roundsCli(t, {
      office, field,
      decorateField: (context, page) => {
        if (context.offset !== PAGE_SIZE || context.recheck) return page
        const rows = page.rows.map(row => ({...row}))
        rows[0].due = 'tomorrow'
        return {...page, rows}
      },
    })
    await expectFailure(h.cli('rounds', '--json'), sensitive(office, field))
    assert.ok(h.calls.field.some(call => call.offset === PAGE_SIZE && !call.recheck))
    assert.equal(h.calls.model, 0)
    assert.equal(h.calls.stage, 0)
  })
})

test('rounds revoked access never emits a partial report', async t => {
  for (const scenario of ['initial Hudger', 'final Ironbark']) {
    await t.test(scenario, async t => {
      const key = siteKey(601)
      const office = [syntheticRow(1, 'task_undated', key)]
      const field = [syntheticRow(1, 'finding_routine', key)]
      const initial = scenario === 'initial Hudger'
      const h = await roundsCli(t, {
        office, field,
        denyHudger: initial ? () => true : undefined,
        denyField: initial ? undefined : context => context.recheck,
      })
      await expectFailure(h.cli('rounds', '--json'), sensitive(office, field))
      if (initial) assert.ok(h.calls.hudger.length > 0)
      else assert.deepEqual(callArguments(h.calls.field), [
        {}, {offset: 0, version: IRONBARK_VERSION},
      ])
      assert.equal(h.calls.model, 0)
      assert.equal(h.calls.stage, 0)
    })
  }
})

async function receiptFixture(t, reply) {
  const calls = []
  const state = {field: 0, model: 0}
  const hudger = await fixture(t, (req, body) => {
    assert.equal(req.url, '/api/mcp')
    assert.equal(req.headers.authorization, `Bearer ${HUDGER_TOKEN}`)
    assert.equal(body.method, 'tools/call')
    assert.equal(body.params.name, 'get_agent_work_status')
    calls.push(structuredClone(body.params.arguments))
    return rpc(reply, body.id)
  })
  const ironbark = await fixture(t, () => { state.field++; return {} })
  const model = await fixture(t, () => { state.model++; return answer('unexpected model call') })
  configureRounds(model, hudger, ironbark)
  return {
    ...model, calls, state,
    read: (version, selection) => model.cli('rounds', 'receipt', version, selection),
  }
}

test('rounds receipt sends only version and selection and returns strict balanced counts', async t => {
  const key = siteKey(700)
  const h = await receiptFixture(t, {
    queued: 3, pending: 1, approved: 1, dismissed: 0, stale: 1,
    note: PRIVATE, site_key: key,
  })
  const raw = await h.read(HUDGER_VERSION, '1,3,5')
  assert.deepEqual(JSON.parse(raw), {queued: 3, pending: 1, approved: 1, dismissed: 0, stale: 1})
  assert.deepEqual(h.calls, [{version: HUDGER_VERSION, selection: '1,3,5'}])
  assert.equal(h.state.field, 0)
  assert.equal(h.state.model, 0)
  assert.deepEqual(await readdir(h.home), [])
  assert.deepEqual(await readdir(h.dir), [])
  assertNoSecrets(raw, [{site_key: key}])
})

test('rounds receipt rejects invalid counts and types without partial output', async t => {
  const cases = [
    ['counts do not sum to queued', {queued: 3, pending: 1, approved: 1, dismissed: 0, stale: 0}],
    ['queued differs from selection size', {queued: 2, pending: 1, approved: 1, dismissed: 0, stale: 0}],
    ['missing counter', {queued: 3, pending: 1, approved: 1, dismissed: 1}],
    ['negative counter', {queued: 3, pending: -1, approved: 2, dismissed: 1, stale: 1, note: PRIVATE}],
    ['string counter', {queued: 3, pending: '1', approved: 1, dismissed: 0, stale: 1}],
  ]
  for (const [name, reply] of cases) {
    await t.test(name, async t => {
      const h = await receiptFixture(t, reply)
      await expectFailure(h.read(HUDGER_VERSION, '1,3,5'), sensitive([]))
      assert.deepEqual(h.calls, [{version: HUDGER_VERSION, selection: '1,3,5'}])
      assert.equal(h.state.field, 0)
      assert.equal(h.state.model, 0)
    })
  }
})

test('persistent rounds approval revalidates the field grant and selected priorities before any staging', async t => {
  for (const scenario of ['revoked', 'stale', 'outside priorities']) {
    await t.test(scenario, async t => {
      const key = siteKey(801)
      const office = [syntheticRow(1, 'task_undated', key)]
      const field = [syntheticRow(1, 'finding_routine', key)]
      const proposal = {version: HUDGER_VERSION, ironbark_version: IRONBARK_VERSION, selection: '1'}
      if (scenario === 'outside priorities') {
        for (let i=2; i<=6; i++) office.push(syntheticRow(i,'task_undated'))
        proposal.selection='6'
      }
      const state = {
        revoked: false, stale: false, stageCalls: 0,
        fieldCalls: 0, fieldReads: 0, hudgerReads: 0,
      }
      const hudger = await fixture(t, (req, body) => {
        assert.equal(req.url, '/api/mcp')
        assert.equal(req.headers.authorization, `Bearer ${HUDGER_TOKEN}`)
        if (body.method === 'tools/list') {
          return {jsonrpc: '2.0', id: body.id, result: {tools: [
            {name: 'propose_agent_work', description: 'synthetic staging', inputSchema: {type: 'object'}},
          ]}}
        }
        assert.equal(body.method, 'tools/call')
        if (body.params.name === 'get_agent_desk') {
          state.hudgerReads++
          const args = body.params.arguments
          return rpc(makePage(office, HUDGER_VERSION, args.offset ?? 0), body.id)
        }
        assert.equal(body.params.name, 'propose_agent_work')
        state.stageCalls++
        return rpc({queued: 1, note: PRIVATE}, body.id)
      })
      const ironbark = await fixture(t, (req, body, res) => {
        state.fieldCalls++
        assert.equal(req.url, '/api/mcp')
        assert.equal(req.headers.authorization, `Bearer ${IRONBARK_TOKEN}`)
        if (state.revoked) {
          res.writeHead(403)
          res.end()
          return
        }
        if (body.method === 'tools/list') {
          return {jsonrpc: '2.0', id: body.id, result: {tools: [
            {name: 'get_field_desk', description: 'synthetic field desk', inputSchema: {type: 'object'}},
          ]}}
        }
        assert.equal(body.method, 'tools/call')
        assert.equal(body.params.name, 'get_field_desk')
        state.fieldReads++
        const args = body.params.arguments
        const version = state.stale ? 'c'.repeat(64) : IRONBARK_VERSION
        return rpc(makePage(field, version, args.offset ?? 0), body.id)
      })
      const model = await fixture(t, (_, body) => {
        if (body.messages.at(-1)?.role === 'tool') return answer(body.messages.at(-1).content)
        assert.ok(body.tools.some(tool => tool.function.name === 'propose_agent_work'))
        return {choices: [{finish_reason: 'tool_calls', message: {content: null, tool_calls: [
          {type: 'function', id: 'rounds-call', function: {
            name: 'propose_agent_work', arguments: JSON.stringify(proposal),
          }},
        ]}}]}
      })
      configureRounds(model, hudger, ironbark, {writes: true, direct: true})
      const step = (...args) => model.cli('persistent', 'rounds', ...args)
      const pending = JSON.parse(await step('prompt', 'one', 'synthetic morning rounds'))
      assert.equal(pending.tool, 'propose_agent_work')
      assert.deepEqual(JSON.parse(pending.arguments), proposal)
      assert.equal(state.stageCalls, 0)
      const fieldCallsBefore = state.fieldCalls
      const fieldReadsBefore = state.fieldReads
      state[scenario] = true
      let value, error
      try { value = await step('approve', pending.key) } catch (caught) { error = caught }
      assert.ok(value !== undefined || error)
      const rendered = error ? `${error.message}\n${error.stderr ?? ''}` : value
      assert.match(rendered, /access denied|version changed|stale|revoked|unauthorized|rejected|failed/i)
      assert.ok(!rendered.includes('"queued":1') && !rendered.includes('"queued": 1'))
      assert.equal(state.stageCalls, 0)
      if (scenario === 'revoked') assert.ok(state.fieldCalls > fieldCallsBefore)
      else assert.ok(state.fieldReads > fieldReadsBefore)
      assertNoSecrets(rendered, office, field)
    })
  }
})
