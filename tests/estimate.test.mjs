import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, answer } from './fixture.mjs'

const SCOPE = '01234567-89ab-cdef-0123-456789abcdef'
const ESTIMATE_ID = 42
const SITE_KEY = 'a'.repeat(64)
const IB_VER = 'b'.repeat(64)
const PROOF = 'c'.repeat(64)
const HD_VER = 'd'.repeat(64)
const ALT_VER = 'e'.repeat(64)
// A short decimal substring like "77" occurs by chance in route hashes.
// Keep the full leak assertion but use a distinctive safe integer marker.
const PROPOSAL_ID = 718265341906475

function makeMeasures(overrides = {}) {
  return {
    scope: SCOPE,
    site_key: SITE_KEY,
    version: IB_VER,
    issuer: '108',
    proof: PROOF,
    items: [
      { metric: 'tree', quantity_milli: 2000, count: 2 },
      { metric: 'turf_sqft', quantity_milli: 1500, count: 1 },
      { metric: 'path_ft', quantity_milli: 3000, count: 1 },
    ],
    unmeasured: 1,
    unsupported: 2,
    ...overrides,
  }
}

function makePreview(overrides = {}) {
  return {
    version: HD_VER,
    rows: [
      { metric: 'tree', quantity_milli: 2000, count: 2, reason: 'priced', unit_cents: 15000, amount_cents: 30000 },
      { metric: 'turf_sqft', quantity_milli: 1500, count: 1, reason: 'priced', unit_cents: 101, amount_cents: 152 },
      { metric: 'path_ft', quantity_milli: 3000, count: 1, reason: 'no_rate', unit_cents: 0, amount_cents: 0 },
    ],
    unmeasured: 1,
    unsupported: 2,
    subtotal: 30152,
    discount: 5000,
    tax: 2012,
    total: 27164,
    ...overrides,
  }
}

const EXPECTED_MIN = {
  version: HD_VER,
  rows: [
    { metric: 'tree', quantity_milli: 2000, count: 2, reason: 'priced' },
    { metric: 'turf_sqft', quantity_milli: 1500, count: 1, reason: 'priced' },
    { metric: 'path_ft', quantity_milli: 3000, count: 1, reason: 'no_rate' },
  ],
  unmeasured: 1,
  unsupported: 2,
}

async function setup(t, opts = {}) {
  const state = {
    catalog: [],
    calls: [],
    ibCalls: 0,
    previewCalls: 0,
    catalogCalls: 0,
    stageCalls: 0,
    modelCalls: 0,
    evidenceSeen: [],
    stageReceived: null,
    ibMutate: opts.ibMutate ?? null,
    hdMutate: opts.hdMutate ?? null,
    granted: opts.granted ?? true,
    revoked: opts.revoked ?? false,
    version: opts.version ?? HD_VER,
    allNoRate: opts.allNoRate ?? false,
    stageRejected: opts.stageRejected ?? false,
    stageLost: opts.stageLost ?? false,
    badReceipt: opts.badReceipt ?? false,
    stageExtra: opts.stageExtra ?? false,
    stageZero: opts.stageZero ?? false,
    ibDenied: opts.ibDenied ?? false,
    hdDenied: opts.hdDenied ?? false,
    rawIbBody: opts.rawIbBody ?? null,
    rawHdBody: opts.rawHdBody ?? null,
    modelArgs: opts.modelArgs ?? { version: HD_VER },
    full: opts.full ?? false,
    ibObj: null,
  }

  const wrap = structuredContent => ({ jsonrpc: '2.0', id: 1, result: { structuredContent } })

  const ib = await fixture(t, (req, body, res) => {
    assert.equal(req.headers.authorization, 'Bearer ib-secret-token')
    assert.equal(body.params.name, 'get_estimate_measures')
    state.calls.push(['ib', body.params.name, body.params.arguments])
    state.ibCalls++
    if (state.ibDenied) { res.writeHead(403); res.end(); return }
    if (state.rawIbBody) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(state.rawIbBody)
      return
    }
    let data = state.allNoRate
      ? makeMeasures({ items: [{ metric: 'path_ft', quantity_milli: 1000, count: 1 }], unmeasured: 0, unsupported: 0 })
      : makeMeasures()
    if (typeof state.ibMutate === 'function') data = state.ibMutate(data, state)
    state.ibObj = data
    return wrap(data)
  })

  const hd = await fixture(t, (req, body, res) => {
    assert.equal(req.headers.authorization, 'Bearer hd-secret-token')
    if (body.method === 'tools/list') {
      state.calls.push(['hd', 'tools/list', null])
      state.catalogCalls++
      if (state.revoked || state.hdDenied) { res.writeHead(403); res.end(); return }
      const tools = state.granted
        ? [
            { name: 'preview_measured_estimate', description: 'p', inputSchema: {} },
            { name: 'stage_measured_estimate', description: 's', inputSchema: {} },
          ]
        : [{ name: 'preview_measured_estimate', description: 'p', inputSchema: {} }]
      return { jsonrpc: '2.0', id: 1, result: { tools } }
    }
    const name = body.params.name
    state.calls.push(['hd', name, body.params.arguments])
    if (state.hdDenied) { res.writeHead(403); res.end(); return }
    if (name === 'preview_measured_estimate') {
      state.previewCalls++
      state.evidenceSeen.push(body.params.arguments.evidence)
      assert.equal(body.params.arguments.estimate, ESTIMATE_ID)
      if (state.rawHdBody) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(state.rawHdBody)
        return
      }
      let data = state.allNoRate
        ? makePreview({
            version: state.version,
            rows: [{ metric: 'path_ft', quantity_milli: 1000, count: 1, reason: 'no_rate', unit_cents: 0, amount_cents: 0 }],
            unmeasured: 0,
            unsupported: 0,
            subtotal: 0,
            discount: 0,
            tax: 0,
            total: 0,
          })
        : makePreview({ version: state.version })
      if (typeof state.hdMutate === 'function') data = state.hdMutate(data, state)
      return wrap(data)
    }
    if (name === 'stage_measured_estimate') {
      state.stageCalls++
      state.stageReceived = body.params.arguments
      if (state.stageLost) { res.socket.destroy(); return }
      if (state.stageRejected) {
        return { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'private-secret' }] } }
      }
      if (state.badReceipt) return wrap({ proposal: 'oops' })
      if (state.stageZero) return wrap({ proposal: 0 })
      if (state.stageExtra) return wrap({ proposal: PROPOSAL_ID, url: 'https://evil.example' })
      return wrap({ proposal: PROPOSAL_ID })
    }
    throw new Error('Unexpected tool: ' + name)
  })

  const model = await fixture(t, (_, body) => {
    state.modelCalls++
    state.catalog = body.tools.map(x => x.function.name)
    const last = body.messages.at(-1)
    if (last.role === 'tool') return answer(last.content)
    const want = last.content
    if (want === 'stage') {
      if (state.full) {
        const code = `return await tools.stage_measured_estimate(${JSON.stringify(state.modelArgs)})`
        return { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ type: 'function', id: 'c1', function: { name: 'execute', arguments: JSON.stringify({ code }) } }] } }] }
      }
      return { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ type: 'function', id: 'c1', function: { name: 'stage_measured_estimate', arguments: JSON.stringify(state.modelArgs) } }] } }] }
    }
    return { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ type: 'function', id: 'c1', function: { name: 'suite_estimate', arguments: '{}' } }] } }] }
  })

  Object.assign(model.env, {
    HUDGER_MCP_URL: hd.origin + '/api/mcp',
    IRONBARK_MCP_URL: ib.origin + '/api/mcp',
    HUDGER_AGENT_TOKEN: 'hd-secret-token',
    IRONBARK_AGENT_TOKEN: 'ib-secret-token',
    TINKER_ESTIMATE_ID: String(ESTIMATE_ID),
    TINKER_SCOPE_ID: SCOPE,
  })
  return { state, model, hd, ib }
}

function assertMinimized(text) {
  const parsed = JSON.parse(text)
  assert.deepEqual(Object.keys(parsed).sort(), ['rows', 'unmeasured', 'unsupported', 'version'])
  for (const row of parsed.rows) {
    assert.deepEqual(Object.keys(row).sort(), ['count', 'metric', 'quantity_milli', 'reason'])
  }
  for (const forbidden of [
    SITE_KEY, PROOF, SCOPE, '108', 'hd-secret-token', 'ib-secret-token',
    'unit_cents', 'amount_cents', 'subtotal', 'discount', 'tax', 'total',
    'estimate', 'proposal', 'site_key', 'proof', 'issuer', '"rate"', 'rates', 'note', '15000', '101',
    'http://', 'https://', '30000', '27164',
  ]) {
    assert.ok(!text.includes(forbidden), `unexpected leak: ${forbidden}`)
  }
  return parsed
}

test('CLI estimate --json forwards exact evidence JSON and minimizes output without provider', async t => {
  const { state, model } = await setup(t)
  const text = await model.cli('estimate', '--json')
  assert.deepEqual(assertMinimized(text), EXPECTED_MIN)
  assert.equal(state.modelCalls, 0)
  assert.equal(state.ibCalls, 1)
  assert.equal(state.previewCalls, 1)
  assert.equal(state.stageCalls, 0)
  assert.equal(state.evidenceSeen[0], JSON.stringify(state.ibObj))
})

test('CLI estimate plain output shows prices, totals, held reason, and version without secrets', async t => {
  const { state, model } = await setup(t)
  const text = await model.cli('estimate')
  assert.equal(state.modelCalls, 0)
  assert.equal(state.stageCalls, 0)
  assert.ok(text.includes(HD_VER))
  assert.ok(text.includes('$150.00'))
  assert.ok(text.includes('$300.00'))
  assert.ok(text.includes('$1.52'))
  assert.ok(text.includes('held (no_rate)'))
  assert.ok(text.includes('Subtotal: $301.52'))
  assert.ok(text.includes('Discount: $50.00'))
  assert.ok(text.includes('Tax: $20.12'))
  assert.ok(text.includes('Total: $271.64'))
  for (const secret of [SITE_KEY, PROOF, SCOPE, 'hd-secret-token', 'ib-secret-token']) {
    assert.ok(!text.includes(secret), `secret leaked: ${secret}`)
  }
})

test('CLI estimate --stage checks capability, re-previews live, stages once, and prints Hudger link', async t => {
  const { state, model, hd } = await setup(t)
  const text = await model.cli('estimate', '--stage', HD_VER)
  assert.equal(state.modelCalls, 0)
  assert.deepEqual(state.calls.map(c => c[1]), [
    'tools/list', 'get_estimate_measures', 'preview_measured_estimate', 'stage_measured_estimate',
  ])
  assert.equal(state.stageReceived.estimate, ESTIMATE_ID)
  assert.equal(state.stageReceived.version, HD_VER)
  assert.equal(state.stageReceived.evidence, JSON.stringify(state.ibObj))
  assert.ok(text.includes(`${hd.origin}/estimates/measured?id=${ESTIMATE_ID}&proposal=${PROPOSAL_ID}`))
  assert.ok(text.includes(HD_VER))
  for (const secret of [SITE_KEY, PROOF, SCOPE, 'hd-secret-token', 'ib-secret-token']) {
    assert.ok(!text.includes(secret), `secret leaked: ${secret}`)
  }
})

test('CLI estimate --stage rejects stale version, no priced rows, denied grant, bad version, and bad receipts', async t => {
  for (const [label, opts, ver, regex] of [
    ['bad-hex', {}, 'D'.repeat(64), /InvalidInput/],
    ['stale', { version: ALT_VER }, HD_VER, /Conflict/],
    ['all-no-rate', { allNoRate: true }, HD_VER, /Rejected/],
    ['absent-grant', { granted: false }, HD_VER, /Unauthorized/],
    ['revoked-grant', { revoked: true }, HD_VER, /Unauthorized/],
    ['stage-rejected', { stageRejected: true }, HD_VER, /Rejected/],
    ['receipt-zero', { stageZero: true }, HD_VER, /InvalidReply/],
    ['receipt-extra', { stageExtra: true }, HD_VER, /InvalidReply/],
    ['bad-receipt', { badReceipt: true }, HD_VER, /InvalidReply/],
  ]) {
    await t.test(label, async t => {
      const { state, model } = await setup(t, opts)
      await assert.rejects(model.cli('estimate', '--stage', ver), e => e.code === 1 && e.stdout === '' && regex.test(e.stderr))
      if (['bad-hex', 'stale', 'all-no-rate', 'absent-grant', 'revoked-grant'].includes(label)) {
        assert.equal(state.stageCalls, 0)
      } else {
        assert.equal(state.stageCalls, 1)
      }
      if (label === 'bad-hex') assert.equal(state.calls.length, 0)
    })
  }
})

test('malicious or conflicting Ironbark and Hudger replies fail closed with no partial output', async t => {
  const cases = [
    ['ib-denied', { ibDenied: true }],
    ['hd-denied', { hdDenied: true }],
    ['ib-wrong-scope', { ibMutate: d => ({ ...d, scope: 'ffffffff-89ab-cdef-0123-456789abcdef' }) }],
    ['ib-bad-issuer', { ibMutate: d => ({ ...d, issuer: '01' }) }],
    ['ib-zero-issuer', { ibMutate: d => ({ ...d, issuer: '0' }) }],
    ['ib-upper-site-key', { ibMutate: d => ({ ...d, site_key: 'A'.repeat(64) }) }],
    ['ib-bad-proof', { ibMutate: d => ({ ...d, proof: 'short' }) }],
    ['ib-extra-field', { ibMutate: d => ({ ...d, note: 'evil' }) }],
    ['ib-unknown-metric', { ibMutate: d => ({ ...d, items: [{ metric: 'gravel', quantity_milli: 1000, count: 1 }] }) }],
    ['ib-dup-metric', { ibMutate: d => ({ ...d, items: [{ metric: 'path_ft', quantity_milli: 1000, count: 1 }, { metric: 'path_ft', quantity_milli: 2000, count: 1 }] }) }],
    ['ib-bad-tree-milli', { ibMutate: d => ({ ...d, items: [{ metric: 'tree', quantity_milli: 1500, count: 2 }] }) }],
    ['ib-zero-entries', { ibMutate: d => ({ ...d, items: [], unmeasured: 0, unsupported: 0 }) }],
    ['ib-over-500', { ibMutate: d => ({ ...d, items: [{ metric: 'tree', quantity_milli: 500000, count: 500 }], unmeasured: 1, unsupported: 0 }) }],
    ['ib-qty-zero', { ibMutate: d => ({ ...d, items: [{ metric: 'turf_sqft', quantity_milli: 0, count: 1 }] }) }],
    ['ib-qty-overflow', { ibMutate: d => ({ ...d, items: [{ metric: 'turf_sqft', quantity_milli: 1000000000, count: 1 }] }) }],
    ['ib-float-int', { rawIbBody: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: {} } }).replace('{}', `{"scope":"${SCOPE}","site_key":"${SITE_KEY}","version":"${IB_VER}","issuer":"1","proof":"${PROOF}","items":[{"metric":"turf_sqft","quantity_milli":1000.0,"count":1}],"unmeasured":0,"unsupported":0}`) }],
    ['hd-rounding-off-by-1', { hdMutate: d => { d.rows[1].amount_cents = 151; d.subtotal = 30151; d.total = 27163; return d } }],
    ['hd-priced-without-rate', { hdMutate: d => { d.rows[2].reason = 'priced'; return d } }],
    ['hd-tax-over-net', { hdMutate: d => ({ ...d, tax: 25153, total: 50305 }) }],
    ['hd-over-ceiling', { hdMutate: d => {
      d.rows[0].unit_cents=50000000000
      d.rows[0].amount_cents=100000000000
      return {...d, subtotal:100000000152, discount:0, tax:0, total:100000000152}
    } }],
    ['hd-no-rate-unit-nonzero', { hdMutate: d => { d.rows[2].unit_cents = 50; return d } }],
    ['hd-no-rate-amt-nonzero', { hdMutate: d => { d.rows[2].amount_cents = 50; d.subtotal = 30202; d.total = 27214; return d } }],
    ['hd-bad-subtotal', { hdMutate: d => ({ ...d, subtotal: 30153 }) }],
    ['hd-bad-total', { hdMutate: d => ({ ...d, total: 27165 }) }],
    ['hd-discount-gt-subtotal', { hdMutate: d => ({ ...d, discount: 40000, total: 0 }) }],
    ['hd-dropped-row', { hdMutate: d => ({ ...d, rows: d.rows.slice(0, 2) }) }],
    ['hd-qty-drift', { hdMutate: d => { d.rows[1].quantity_milli = 1499; return d } }],
    ['hd-count-drift', { hdMutate: d => { d.rows[0].count = 3; return d } }],
    ['hd-unmeasured-drift', { hdMutate: d => ({ ...d, unmeasured: 0 }) }],
    ['hd-extra-name', { hdMutate: d => { d.rows[0].name = 'Live Oak'; return d } }],
    ['hd-extra-cost', { hdMutate: d => ({ ...d, cost: 100 }) }],
    ['hd-bad-reason', { hdMutate: d => { d.rows[2].reason = 'free'; return d } }],
    ['hd-upper-version', { hdMutate: d => ({ ...d, version: 'D'.repeat(64) }) }],
  ]
  for (const [label, opts] of cases) {
    await t.test(label, async t => {
      const { state, model } = await setup(t, opts)
      await assert.rejects(model.cli('estimate', '--json'), e => e.code === 1 && e.stdout === '')
      assert.equal(state.stageCalls, 0)
      assert.equal(state.modelCalls, 0)
    })
  }
})

test('estimate rejects invalid target pair and mixed rounds/dispatch before any call', async t => {
  for (const [label, patch] of [
    ['missing-id', { TINKER_ESTIMATE_ID: undefined }],
    ['zero-id', { TINKER_ESTIMATE_ID: '0' }],
    ['leading-zero-id', { TINKER_ESTIMATE_ID: '042' }],
    ['unsafe-id', { TINKER_ESTIMATE_ID: '9007199254740992' }],
    ['alpha-id', { TINKER_ESTIMATE_ID: 'abc' }],
    ['missing-scope', { TINKER_SCOPE_ID: undefined }],
    ['upper-scope', { TINKER_SCOPE_ID: SCOPE.toUpperCase() }],
    ['short-scope', { TINKER_SCOPE_ID: '01234567-89ab-cdef-0123' }],
    ['mix-rounds', { TINKER_ROUNDS: '1' }],
    ['mix-dispatch', { TINKER_DISPATCH: '1' }],
  ]) {
    await t.test(label, async t => {
      const { state, model } = await setup(t)
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete model.env[k]
        else model.env[k] = v
      }
      await assert.rejects(model.cli('estimate', '--json'), /InvalidConfig/)
      Object.assign(model.env, { TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_MODE: 'direct' })
      await assert.rejects(model.cli('agent', 'preview'), /InvalidConfig/)
      assert.equal(state.calls.length + state.modelCalls, 0)
    })
  }
  const { state, model } = await setup(t)
  Object.assign(model.env, { TINKER_ESTIMATE: '1', TINKER_MODE: 'direct' })
  await assert.rejects(model.cli('agent', 'preview'), /InvalidConfig/)
  assert.equal(state.calls.length + state.modelCalls, 0)
})

test('model read-only mode exposes only suite_estimate and minimized output', async t => {
  const { state, model } = await setup(t)
  Object.assign(model.env, { TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_MODE: 'direct' })
  const text = await model.cli('agent', 'preview')
  assert.deepEqual(state.catalog, ['suite_estimate'])
  assert.deepEqual(assertMinimized(text), EXPECTED_MIN)
  assert.equal(state.stageCalls, 0)
  assert.equal(state.modelCalls, 2)
})

test('model errors are sanitized when preview fails', async t => {
  const { state, model } = await setup(t, { ibDenied: true })
  Object.assign(model.env, { TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_MODE: 'direct' })
  const text = await model.cli('agent', 'preview')
  assert.match(text, /No complete estimate preview/)
  assert.ok(!text.includes('secret'))
  assert.equal(state.previewCalls, 0)
})

test('model staging requires approval, re-previews both live, and returns only queued:1', async t => {
  for (const full of [false, true]) {
    await t.test(full ? 'full' : 'direct', async t => {
      const { state, model } = await setup(t, { full })
      Object.assign(model.env, {
        TINKER_SUITE: '1',
        TINKER_ESTIMATE: '1',
        TINKER_HUDGER_WRITES: '1',
        TINKER_MODE: full ? 'full' : 'direct',
      })
      const step = (...args) => model.cli('persistent', 'est1', ...args)
      const pending = JSON.parse(await step('prompt', 'one', 'stage'))
      assert.deepEqual(state.catalog, full ? ['execute'] : ['suite_estimate', 'stage_measured_estimate'])
      assert.equal(pending.tool, 'stage_measured_estimate')
      assert.equal(state.catalogCalls + state.ibCalls + state.previewCalls + state.stageCalls, 0)

      const result = JSON.parse(await step('approve', pending.key))
      assert.deepEqual(result, { queued: 1 })
      assert.deepEqual(state.calls.map(c => c[1]), [
        'tools/list', 'get_estimate_measures', 'preview_measured_estimate', 'stage_measured_estimate',
      ])
      const saved = await readFile(join(model.home, 'local.est1.json'), 'utf8')
      for (const secret of [SITE_KEY, PROOF, SCOPE, 'hd-secret-token', 'ib-secret-token', String(PROPOSAL_ID)]) {
        assert.ok(!saved.includes(secret), `snapshot leaked: ${secret}`)
      }
      await assert.rejects(step('approve', pending.key), /Conflict/)
      assert.equal(state.stageCalls, 1)
    })
  }
})

test('denial is offline and target/grant swap before approve fails Conflict', async t => {
  const scenarios = [
    ['deny', null],
    ['swap-estimate', env => { env.TINKER_ESTIMATE_ID = '99' }],
    ['swap-scope', env => { env.TINKER_SCOPE_ID = 'ffffffff-89ab-cdef-0123-456789abcdef' }],
    ['swap-token', env => { env.HUDGER_AGENT_TOKEN = 'other-token' }],
    ['drop-writes', env => { delete env.TINKER_HUDGER_WRITES }],
  ]
  for (const [label, mutateEnv] of scenarios) {
    await t.test(label, async t => {
      const { state, model } = await setup(t)
      Object.assign(model.env, {
        TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_HUDGER_WRITES: '1', TINKER_MODE: 'direct',
      })
      const step = (...args) => model.cli('persistent', 'guard', ...args)
      const pending = JSON.parse(await step('prompt', 'one', 'stage'))
      if (label === 'deny') {
        delete model.env.HUDGER_AGENT_TOKEN
        const denied = JSON.parse(await step('deny', pending.key))
        assert.notEqual(denied.phase, 'Phase.Approval')
      } else {
        mutateEnv(model.env)
        await assert.rejects(step('approve', pending.key), /Conflict/)
      }
      assert.equal(state.catalogCalls + state.ibCalls + state.previewCalls + state.stageCalls, 0)
    })
  }
})

test('model approve re-check blocks stale version, no_rate-only, revoked grant, and uncertain receipt is never replayed', async t => {
  for (const [label, opts, match] of [
    ['stale', { version: ALT_VER }, /version changed/],
    ['all-no-rate', { allNoRate: true }, /no priced rows/],
    ['absent-grant', { granted: false }, /access denied/],
    ['revoked-grant', { revoked: true }, /access denied/],
    ['rejected', { stageRejected: true }, /staging rejected/],
  ]) {
    await t.test(label, async t => {
      const { state, model } = await setup(t, opts)
      Object.assign(model.env, {
        TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_HUDGER_WRITES: '1', TINKER_MODE: 'direct',
      })
      const step = (...args) => model.cli('persistent', 'check', ...args)
      const pending = JSON.parse(await step('prompt', 'one', 'stage'))
      const out = await step('approve', pending.key)
      assert.match(out, match)
      assert.ok(!out.includes('secret'))
      assert.equal(state.stageCalls, label === 'rejected' ? 1 : 0)
    })
  }

  for (const scenario of ['stageLost', 'badReceipt']) {
    await t.test(scenario, async t => {
      const { state, model } = await setup(t, { [scenario]: true })
      Object.assign(model.env, {
        TINKER_SUITE: '1', TINKER_ESTIMATE: '1', TINKER_HUDGER_WRITES: '1', TINKER_MODE: 'direct',
      })
      const step = (...args) => model.cli('persistent', 'uncertain', ...args)
      const pending = JSON.parse(await step('prompt', 'one', 'stage'))
      await assert.rejects(step('approve', pending.key), /NeedsResolution/)
      await assert.rejects(step('resume'), /NeedsResolution/)
      assert.equal(state.stageCalls, 1)
    })
  }
})
