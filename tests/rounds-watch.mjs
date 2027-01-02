// Opt-in real-clock journey. Keep it out of the quick *.test.mjs run.
import {test} from 'node:test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'

test('watch: one quiet interval, one new urgent field signal, then revocation', {timeout: 230000}, async t => {
  let scans = 0, fields = 0
  const site = 'd'.repeat(64)
  const reply = page => ({jsonrpc:'2.0',id:1,result:{structuredContent:page}})
  const base = {today:'2027-01-02',total:1,next_offset:0,urgent:0}
  const h = await fixture(t, (req,body,res) => {
    assert.equal(body.params.name,'get_agent_desk')
    if (!body.params.arguments.version) scans++
    if (scans === 4) { res.writeHead(401); res.end(); return }
    return reply({...base,version:'a'.repeat(64),rows:[{slot:1,due:'',site_key:site,signal:'task_undated'}]})
  })
  const i = await fixture(t, (_,body) => {
    assert.equal(body.params.name,'get_field_desk')
    fields++
    const arrived = scans >= 3
    return reply({...base,total:+arrived,urgent:+arrived,version:(arrived?'c':'b').repeat(64),
      rows:arrived?[{slot:1,due:'',site_key:site,signal:'finding_urgent'}]:[]})
  })
  const child = spawn('target/tinker',['rounds','watch','60'],{env:{
    PATH:process.env.PATH,TINKER_SUITE:'1',TINKER_ROUNDS:'1',
    HUDGER_AGENT_TOKEN:'office-test', IRONBARK_AGENT_TOKEN:'field-test',
    HUDGER_MCP_URL:h.origin+'/api/mcp',IRONBARK_MCP_URL:i.origin+'/api/mcp',
  },stdio:['ignore','pipe','pipe'],signal:t.signal})
  let out = '', err = ''
  child.stdout.on('data',chunk => { out+=chunk })
  child.stderr.on('data',chunk => { err+=chunk })
  const [code] = await once(child,'close')
  assert.equal(code,1)
  assert.equal(scans,4)
  assert.equal(fields,6)
  assert.equal(out.match(/Morning rounds/g)?.length,2)
  assert.equal(out.match(/finding urgent/g)?.length,1)
  assert.ok(out.includes(i.origin+'/field-desk?offset=0&version='+'c'.repeat(64)+'#signal-1'))
  assert.ok(!out.includes(site))
  assert.match(err,/Unauthorized/)
  console.log('4 starts, 3 complete reads, 2 published reports, 1 suppressed duplicate, 0 paid calls or writes; revoked grant stopped watch')
})
