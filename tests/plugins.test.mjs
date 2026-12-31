import {test} from 'node:test'
import assert from 'node:assert/strict'
import {appendFile, copyFile, mkdir, mkdtemp, readFile, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {answer, execute, fixture} from './fixture.mjs'

async function setup(t, handle = () => { throw Error('unexpected model call') }) {
  const f = await fixture(t, handle)
  const root = await mkdtemp(join(tmpdir(), 'tinker-plugins-'))
  f.env.TINKER_PLUGINS = root
  const log = join(f.home, 'events.jsonl')
  const events = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const state = async session => JSON.parse(JSON.parse(await readFile(join(f.home, `local.${session}.json`))).payload)
  const install = async (name, attributes = {}, handler = 'return {}') => {
    const dir = join(root, name)
    await mkdir(dir)
    const manifest = {api: 1, version: '1', name, description: name, ...attributes}
    await writeFile(join(dir, 'plugin.json'), JSON.stringify(manifest))
    // A second implementation of the public wire protocol. Never log the environment.
    await writeFile(join(dir, 'plugin'), `#!${process.execPath}
const fs = require('node:fs')
const respond = req => { ${handler} }
const lines = require('node:readline').createInterface({input:process.stdin})
lines.on('line', line => {
  const req = JSON.parse(line)
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({...req, pid:process.pid, inherited:!!process.env.TINKER_API_KEY})+'\\n')
  process.stdout.write(JSON.stringify({id:req.id, ...respond(req)})+'\\n')
  if (req.kind === 'disable') lines.close()
})
`, {mode:0o700})
    return dir
  }
  const lawn = async () => {
    await mkdir(join(root,'lawn'))
    await copyFile('examples/lawn/plugin.json', join(root,'lawn','plugin.json'))
    await copyFile('target/lawn', join(root,'lawn','plugin'))
  }
  return {...f, root, events, state, install, lawn}
}

const tool = name => ({name, description:name, schema:{type:'object'}, approval:false})
const call = (name, args = {}) => {
  const result = execute('')
  result.choices[0].message.tool_calls[0].function = {name, arguments:JSON.stringify(args)}
  return result
}
const echo = handler => (_, body) => body.messages.at(-1).role === 'tool' ? answer(body.messages.at(-1).content) : handler(body)
const labels = entries => entries.map(e => e.plugin + ':' + (e.kind === 'event' ? e.name : e.kind))

test('install a Blood plugin without rebuilding Tinker; commands are explicit, offline and validated', async t => {
  const {cli, env, lawn} = await setup(t)
  delete env.TINKER_URL
  await lawn()
  const [found] = JSON.parse(await cli('plugins'))
  assert.equal(found.manifest.name, 'lawn')
  assert.equal(found.enabled, false)
  const args = ['command', 'lawn:area', '{"width":30,"length":40}']
  await assert.rejects(cli(...args), /Unauthorized/)
  env.TINKER_ENABLE = 'lawn'
  assert.equal(await cli(...args), '1200')
  await assert.rejects(cli('command','lawn:area','{}'), /Expected width and length/)
  await assert.rejects(cli('command','lawn:area','[]'), /InvalidInput/)
  await assert.rejects(cli('command','lawn:lawn_area','{}'), /Unauthorized/)
})

test('Full Code Mode enforces host grants and binds pending approvals to the installed binary', async t => {
  const {cli, env, root, state, lawn} = await setup(t, echo(body => {
    assert.deepEqual(body.tools.map(t => t.function.name), ['execute'])
    assert.match(body.messages[0].content, /lawn_area/)
    return execute(`return [search('lawn_area')[0].approval, await tools.lawn_area({width:30,length:40})]`)
  }))
  await lawn()
  env.TINKER_ENABLE = 'lawn'
  const run = (...args) => cli('persistent', 'estimate', ...args)
  const approval = JSON.parse(await run('prompt', 'first', 'area'))
  assert.equal(approval.tool, 'lawn_area')
  assert.equal((await state('estimate')).states.at(-1), '')
  const path = join(root, 'lawn', 'plugin')
  await appendFile(path, '\n')
  await assert.rejects(run('approve',approval.key), /Conflict/)
  await copyFile('target/lawn',path)
  env.TINKER_AUTO_TOOLS = 'lawn_area'
  await assert.rejects(run('approve',approval.key), /Conflict/)
  assert.deepEqual(JSON.parse(await cli('agent','measure')), [false,1200])
  delete env.TINKER_AUTO_TOOLS
  assert.deepEqual(JSON.parse(await run('approve',approval.key)), [true,1200])
  assert.equal((await state('estimate')).states.at(-1), '1200')
  assert.deepEqual(JSON.parse(await run('prompt','first','area')), [true,1200])
})

test('dependency lifecycle, event priorities and short-circuit veto cover direct tools', async t => {
  const {cli, env, events, install} = await setup(t, echo(() => call('base_count',{private:'secret'})))
  const before = priority => ({event:'before_tool', priority})
  await install('base', {tools:[tool('base_count')], listeners:[before(90),{event:'after_tool'}]})
  await install('guard', {depends:['base'], listeners:[before(20),{event:'after_tool'}]},
    `return req.name === 'before_tool' ? {cancel:true, text:'Field closed'} : {}`)
  await install('audit', {soft_depends:['guard','absent'], listeners:[before(10),{event:'turn_end'}]})
  Object.assign(env, {TINKER_ENABLE:'audit,base,guard', TINKER_MODE:'direct', TINKER_AUTO_TOOLS:'base_count'})
  assert.match(await cli('agent','test'), /Field closed/)
  const log = await events()
  assert.deepEqual(labels(log), [
    'base:load','guard:load','audit:load','base:enable','guard:enable','audit:enable',
    'audit:before_tool','guard:before_tool','base:after_tool','guard:after_tool','audit:turn_end',
    'audit:disable','guard:disable','base:disable',
  ])
  assert.ok(log.every(e => !e.inherited && !e.arguments.includes('secret') && !e.state))
  assert.equal(new Set(log.map(e => e.pid)).size, 3)
  for (const pid of new Set(log.map(e => e.pid))) {
    assert.throws(() => process.kill(pid, 0), {code:'ESRCH'})
  }
  for (const e of log.filter(e => e.name === 'after_tool')) {
    assert.equal(e.failed, true)
    assert.equal(e.key, log[6].key)
    assert.ok(e.revision > log[6].revision)
    assert.deepEqual(JSON.parse(e.arguments), {name:'base_count'})
  }
})

test('a dependent listener gets only the declared payload after commit; its failure never replays a tool', async t => {
  const {cli, env, home, events, state, install, lawn} = await setup(t, echo(() =>
    execute('return await tools.lawn_area({width:6,length:7})')))
  await lawn()
  const checkpoint = join(home, 'local.quote.json')
  await install('audit', {depends:['lawn'], listeners:[{event:'lawn:measured'}]}, `
    if (req.kind !== 'event') return {}
    const a = JSON.parse(JSON.parse(fs.readFileSync(${JSON.stringify(checkpoint)})).payload)
    if (a.phase !== 'Script' || a.receipts[0]?.text !== '42' || a.revision !== req.revision) process.exit(1)
    return {failed:true}
  `)
  Object.assign(env, {TINKER_ENABLE:'audit,lawn',TINKER_AUTO_TOOLS:'lawn_area'})
  const run = (...args) => cli('persistent','quote',...args)
  await assert.rejects(run('prompt','first','measure'), /Rejected/)
  const saved = await state('quote')
  assert.equal(saved.receipts[0].text, '42')
  assert.equal(await run('resume'), '42')
  const published = (await events()).filter(e => e.kind==='event')
  assert.equal(published.length, 1)
  assert.equal(published[0].name, 'lawn:measured')
  assert.equal(published[0].state, '')
  assert.deepEqual(JSON.parse(published[0].arguments), {area:42})
})

test('startup unwinds in reverse and fails before model dispatch; before_model may stop a turn', async t => {
  const {cli, env, events, install, state} = await setup(t)
  await install('z', {load_before:['a'],listeners:[{event:'turn_start'},{event:'before_model'}]},
    `return req.name === 'before_model' ? {cancel:true} : {}`)
  await install('a', {}, `return {failed:req.kind==='enable'}`)
  env.TINKER_ENABLE = 'a,z'
  await assert.rejects(cli('agent','test'), /Rejected/)
  assert.deepEqual(labels(await events()), ['z:load','a:load','z:enable','a:enable','a:disable','z:disable'])
  env.TINKER_ENABLE = 'z'
  const result = JSON.parse(await cli('persistent','stop','prompt','first','stop before model'))
  assert.equal(result.phase,'Phase.Cancelled')
  assert.equal((await state('stop')).attempts, 0)
  assert.deepEqual(labels(await events()).slice(-5), ['z:load','z:enable','z:turn_start','z:before_model','z:disable'])
})

test('plugin state survives restart, is scoped to its session, and is never sent to observers', async t => {
  const {cli, env, events, install} = await setup(t, echo(() => call('count_next')))
  await install('count', {tools:[tool('count_next')],initial_state:'10'},
    `return req.kind==='tool' ? {text:String(Number(req.state)+1),state:String(Number(req.state)+1)} : {}`)
  await install('watch', {listeners:[{event:'after_tool'},{event:'after_model'}]})
  Object.assign(env,{TINKER_ENABLE:'count,watch',TINKER_AUTO_TOOLS:'count_next',TINKER_MODE:'direct'})
  const turn = (id,n) => cli('persistent',id,'prompt',n,'increment')
  assert.equal(await turn('one','a'),'11')
  assert.equal(await turn('one','b'),'12')
  assert.equal(await turn('two','a'),'11')
  env.TINKER_OWNER = 'other'
  assert.equal(await turn('one','a'),'11')
  const log = await events()
  assert.deepEqual(log.filter(r => r.kind==='tool').map(r => r.state), ['10','11','10','10'])
  assert.ok(log.filter(r => r.plugin==='watch').every(r => !r.state))
  assert.equal(new Set(log.filter(r => r.kind==='tool').map(r => r.key)).size, 4)
})

test('a crash during a tool blocks replay; a crash before dispatch permits a safe retry', async t => {
  const {cli,env,events,install,home,state} = await setup(t, echo(() => call('jobs_submit')))
  await install('jobs',{tools:[tool('jobs_submit')], listeners:[{event:'before_tool'}]}, `
    const flag = ${JSON.stringify(join(home, 'first'))}
    if (req.name==='before_tool' && !fs.existsSync(flag)) {
      fs.writeFileSync(flag, 'started')
      process.exit(1)
    }
    if (req.kind==='tool') process.exit(1)
    return {}
  `)
  Object.assign(env,{TINKER_ENABLE:'jobs',TINKER_MODE:'direct',TINKER_AUTO_TOOLS:'jobs_submit'})
  const run = (...args) => cli('persistent','crash',...args)
  await assert.rejects(run('prompt','first','submit'),/Transport/)
  assert.equal((await state('crash')).phase, 'Tool')
  await assert.rejects(run('resume'),/NeedsResolution/)
  assert.equal((await state('crash')).phase, 'Executing')
  await assert.rejects(run('resume'),/NeedsResolution/)
  const log = await events()
  assert.equal(log.filter(e => e.kind==='tool').length,1)
  const hooks = log.filter(e => e.name==='before_tool')
  assert.equal(hooks.length,2)
  assert.equal(hooks[0].key,hooks[1].key)
})

test('malformed receipt after dispatch is uncertain; resolution remains available offline', async t => {
  const {cli, env, events, install} = await setup(t, echo(() => call('demo_submit')))
  await install('demo',{tools:[tool('demo_submit')],listeners:[{event:'approval'}]},
    `return req.kind==='tool' ? {id:req.id+1,text:'bad receipt'} : {}`)
  Object.assign(env,{TINKER_ENABLE:'demo',TINKER_MODE:'direct'})
  const run = (...args) => cli('persistent','demo',...args)
  const pending = JSON.parse(await run('prompt','first','submit'))
  assert.deepEqual(labels(await events()),['demo:load','demo:enable','demo:approval','demo:disable'])
  await assert.rejects(run('approve',pending.key), /NeedsResolution/)
  await assert.rejects(run('resume'), /NeedsResolution/)
  delete env.TINKER_URL
  delete env.TINKER_PLUGINS
  assert.equal(JSON.parse(await run('resolve',pending.key,'known outcome')).phase,'Phase.Model')
  assert.equal((await events()).filter(e => e.kind==='tool').length, 1)
})

test('reject invalid graphs, unsafe names, self-authorization and symlinks without launching anything', async t => {
  const {cli, env, install, root, events} = await setup(t)
  await install('alpha',{depends:['beta']})
  await install('beta',{load_before:['alpha'],depends:['gamma']})
  await install('gamma',{depends:['alpha']})
  await install('bad',{tools:[tool('read_file')]})
  await install('v2',{api:2})
  await install('typo',{listeners:[{event:'befor_tool'}]})
  await install('safe',{tools:[{...tool('safe_write'),approval:true}]})
  await symlink(join(root,'safe'), join(root,'link'))
  for (const selection of ['alpha','alpha,beta,gamma','bad','v2','typo','link','../safe','safe,safe']) {
    env.TINKER_ENABLE = selection
    await assert.rejects(cli('plugins'),/InvalidConfig/)
  }
  env.TINKER_ENABLE = 'safe'
  env.TINKER_AUTO_TOOLS = 'safe_write'
  await assert.rejects(cli('agent','test'), /InvalidConfig/)
  delete env.TINKER_AUTO_TOOLS
  env.TINKER_HOME = join(root, 'not-created-yet')
  await assert.rejects(cli('persistent','one','prompt','first','test'), /InvalidConfig/)
  delete env.TINKER_HOME
  env.TINKER_FILES = root
  await assert.rejects(cli('agent','test'), /InvalidConfig/)
  await assert.rejects(events(),{code:'ENOENT'})
})
