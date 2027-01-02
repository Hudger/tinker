import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, answer } from './fixture.mjs'

async function setup(t) {
  const key = 'a'.repeat(64), hv = 'b'.repeat(64), iv = 'c'.repeat(64)
  const state = { h: 0, i: 0, model: 0, calls: [], mutate: null }
  const row = (visit, site_key, urgent, crew, clock, reason) =>
    ({visit,site_key,urgent,crew,clock,reason,minutes:60,inbound:10,outbound:15})
  const original = [
    row(123,key,false,0,'','capacity'),
    row(456,'',true,1,'09:00','fit'),
  ]
  const field = {today:'2027-01-02',version:iv,total:4,urgent:4,unlinked_urgent:1,
    sites:[{site_key:key,slot:1,signal:'finding_urgent',count:2},
      {site_key:'d'.repeat(64),slot:4,signal:'follow_up_today',count:1}]}
  const wrap = structuredContent => ({jsonrpc:'2.0',id:1,result:{structuredContent}})
  const h = await fixture(t, (req, body, res) => {
    assert.equal(req.headers.authorization, 'Bearer h')
    assert.equal(body.params.name, 'get_dispatch_fit')
    state.calls.push(['h',body.params.arguments]); state.h++
    if (state.mutate === 'denied') { res.writeHead(403); res.end(); return }
    const rows = structuredClone(original)
    if (state.mutate === 'no-match') rows[0].site_key = ''
    if (state.h === 2) {
      Object.assign(rows[0], {crew:2,clock:'10:00',reason:'fit'})
      if (state.mutate === 'hudger-drift') rows[0].urgent = true
    }
    if (state.mutate === 'travel') rows[0].inbound = 241
    if (state.mutate === 'overlap' && state.h === 2) rows[0].crew = 1
    if (state.mutate === 'duration') rows[1].minutes = 0
    if (state.mutate === 'midnight') rows[1].clock = '23:00'
    const fit = {today:'2027-01-02',date:'2027-01-03',version:hv,rows,ignored:'secret-label'}
    if (state.mutate === 'past') fit.date = '2027-01-01'
    if (state.mutate === 'date') fit.date = '2027-01-04'
    return wrap(fit)
  })
  const i = await fixture(t, (req, body) => {
    assert.equal(req.headers.authorization, 'Bearer i')
    assert.equal(body.params.name, 'get_field_dispatch')
    state.calls.push(['i',body.params.arguments]); state.i++
    const data = structuredClone(field)
    if (state.mutate === 'field-drift' && state.i === 2) data.version = 'e'.repeat(64)
    if (state.mutate === 'counts') data.unlinked_urgent = 0
    if (state.mutate === 'duplicate-site') data.sites[1].site_key=key
    return wrap(data)
  })
  const model = await fixture(t, (_, body) => {
    state.model++
    assert.deepEqual(body.tools.map(x => x.function.name), ['suite_dispatch'])
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{type:'function',id:'call',
      function:{name:'suite_dispatch',arguments:'{"date":"2027-01-03"}'}}]}}]}
  })
  Object.assign(model.env, {HUDGER_MCP_URL:h.origin+'/api/mcp', IRONBARK_MCP_URL:i.origin+'/api/mcp',
    HUDGER_AGENT_TOKEN:'h',IRONBARK_AGENT_TOKEN:'i'})
  const expected = {date:'2027-01-03',placed:2,urgent:2,missed_urgent:0,unmatched_field:2,
    rows:[{slot:1,crew:2,clock:'10:00',minutes:60,inbound:10,outbound:15,reason:'fit',urgent:true,field_slot:1},
      {slot:2,crew:1,clock:'09:00',minutes:60,inbound:10,outbound:15,reason:'fit',urgent:true,field_slot:0}]}
  return {state,model,key,hv,iv,expected}
}

test('CLI matches locally, pins and rechecks both snapshots without inference', async t => {
  const {state,model,hv,iv,expected,key} = await setup(t)
  const text = await model.cli('dispatch','2027-01-03','--json')
  assert.deepEqual(JSON.parse(text), expected)
  assert.deepEqual(state.calls, [['h',{date:'2027-01-03'}],['i',{}],
    ['h',{date:'2027-01-03',version:hv,priority:'123'}],['i',{version:iv}]])
  assert.equal(state.model, 0)
  for (const secret of [key,hv,iv,'123','456','secret-label']) assert.ok(!text.includes(secret))
})

test('model receives only restricted read tool and minimized report', async t => {
  const {state,model,expected,key,hv,iv} = await setup(t)
  Object.assign(model.env,{TINKER_SUITE:'1',TINKER_DISPATCH:'1',TINKER_MODE:'direct'})
  const text = await model.cli('agent','dispatch')
  assert.deepEqual(JSON.parse(text),expected)
  for (const secret of [key,hv,iv,'123','456','secret-label']) assert.ok(!text.includes(secret))
  assert.equal(state.model,2)
})

test('denied dispatch is a sanitized failed model tool result', async t => {
  const {state,model} = await setup(t)
  state.mutate = 'denied'
  Object.assign(model.env,{TINKER_SUITE:'1',TINKER_DISPATCH:'1',TINKER_MODE:'direct'})
  const result = await model.cli('agent','dispatch')
  assert.match(result, /No complete dispatch report/)
  assert.ok(!result.includes('secret'))
  assert.equal(state.i, 0)
})

test('human report links to pinned fit and field desk and explains limitations', async t => {
  const {model,hv,iv} = await setup(t)
  const text = await model.cli('dispatch','2027-01-03')
  assert.ok(text.includes('/dispatch/fit?date=2027-01-03&version='+hv+'&priority=123#fit-1'))
  assert.ok(text.includes('/field-desk?offset=0&version='+iv+'#signal-1'))
  assert.match(text,/not be the same job/)
  assert.match(text,/not routing/)
})

test('bad data, drift and denied grants fail without a partial report', async t => {
  for (const scenario of ['denied','travel','date','counts','hudger-drift','field-drift','overlap','duration','midnight','duplicate-site']) {
    await t.test(scenario, async t => {
      const {state,model} = await setup(t); state.mutate = scenario
      await assert.rejects(model.cli('dispatch','2027-01-03','--json'), e => e.code === 1 && e.stdout === '')
      assert.equal(state.model,0)
      if (scenario === 'denied') assert.equal(state.i,0)
    })
  }
})

test('dispatch rejects mixed writes and rounds before contacting either service', async t => {
  for (const setting of ['TINKER_HUDGER_WRITES','TINKER_ROUNDS']) {
    await t.test(setting, async t => {
      const {state,model} = await setup(t)
      model.env[setting] = '1'
      await assert.rejects(model.cli('dispatch','2027-01-03','--json'), /InvalidConfig/)
      Object.assign(model.env,{TINKER_SUITE:'1',TINKER_DISPATCH:'1',TINKER_MODE:'direct'})
      await assert.rejects(model.cli('agent','dispatch'), /InvalidConfig/)
      assert.equal(state.h + state.i + state.model,0)
    })
  }
})

test('no site match sends an empty priority and counts every field alert unmatched', async t => {
  const {state,model} = await setup(t)
  state.mutate = 'no-match'
  const result = JSON.parse(await model.cli('dispatch','2027-01-03','--json'))
  assert.equal(state.calls[2][1].priority, '')
  assert.equal(result.unmatched_field, 4)
  assert.equal(result.rows[0].urgent, false)
  assert.equal(result.rows[0].field_slot, 0)
})

test('a valid past date fails before querying the field service', async t => {
  const {state,model} = await setup(t)
  state.mutate = 'past'
  await assert.rejects(model.cli('dispatch','2027-01-01','--json'), /InvalidInput/)
  assert.equal(state.i, 0)
})

test('a pending suite write cannot be approved after switching to dispatch', async t => {
  const {state,model} = await setup(t)
  const provider = await fixture(t, (_, body) => {
    assert.ok(body.tools.some(x => x.function.name === 'propose_agent_work'))
    return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{type:'function',id:'call',
      function:{name:'propose_agent_work',arguments:JSON.stringify({version:'b'.repeat(64),selection:'1'})}}]}}]}
  })
  Object.assign(model.env,{TINKER_URL:provider.origin+'/chat',TINKER_SUITE:'1',TINKER_HUDGER_WRITES:'1',TINKER_MODE:'direct'})
  const pending = JSON.parse(await model.cli('persistent','isolation','prompt','one','stage'))
  assert.equal(pending.tool, 'propose_agent_work')
  delete model.env.TINKER_HUDGER_WRITES
  model.env.TINKER_DISPATCH = '1'
  await assert.rejects(model.cli('persistent','isolation','approve',pending.key), /Conflict/)
  assert.equal(state.h + state.i, 0)
})
