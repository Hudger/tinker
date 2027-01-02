import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, symlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { answer, execute, fixture } from './fixture.mjs'

test('real VM resumes across CLI processes, gating each nested effect exactly once', async t => {
  let model = 0, fetches = 0
  const {home, dir, origin, cli} = await fixture(t, (req, body) => {
    if (req.url === '/quote') {
      assert.equal(req.headers.authorization, undefined)
      fetches++
      return {rate: 6}
    }
    model++
    assert.equal(req.headers.authorization, 'Bearer not-a-real-key')
    assert.deepEqual(body.tools.map(t => t.function.name), ['execute'])
    if (model === 1) return execute(`
      const [a,b] = await Promise.all([Bun.file('a').text(), Bun.file('b').text()])
      const rate = (await (await fetch('${origin}/quote')).json()).rate
      const total = (Number(a)+Number(b))*rate
      await Bun.write('answer', String(total))
      return {total, exists: await Bun.file('answer').exists()}
    `)
    assert.equal(body.messages.at(-1).tool_call_id, 'call_1')
    return answer(body.messages.at(-1).content)
  })
  await writeFile(join(dir, 'a'), '3')
  await writeFile(join(dir, 'b'), '4')
  const step = (...args) => cli('persistent', 'job', ...args)
  const first = JSON.parse(await step('prompt', 'turn', 'estimate'))
  assert.equal(first.tool, 'fetch_url')
  assert.equal(fetches, 0)
  const checkpoint = join(home, 'local.job.json')
  const raw = await readFile(checkpoint, 'utf8')
  assert.equal((await stat(checkpoint)).mode & 0o777, 0o600)
  assert.ok(!raw.includes('not-a-real-key'))
  assert.ok(JSON.parse(JSON.parse(raw).payload).snapshot.length > 0)
  assert.deepEqual(JSON.parse(await step('resume')), first)
  const second = JSON.parse(await step('approve', first.key))
  assert.equal(second.tool, 'write_file')
  assert.equal(JSON.parse(second.arguments).text, '42')
  await assert.rejects(readFile(join(dir, 'answer')), {code: 'ENOENT'})
  await assert.rejects(step('approve', first.key), /Conflict/)
  assert.deepEqual(JSON.parse(await step('approve', second.key)), {total: 42, exists: true})
  assert.equal(await readFile(join(dir, 'answer'), 'utf8'), '42')
  assert.deepEqual(JSON.parse(await step('prompt', 'turn', 'estimate')), {total: 42, exists: true})
  assert.equal(fetches, 1)
  assert.equal(model, 2)
})

test('an ambiguous POST is not resubmitted; resolution resumes the suspended program', async t => {
  let writes = 0
  const {origin, cli, env} = await fixture(t, (req, body, res) => {
    if (req.url === '/write') { writes++; res.destroy(); return }
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return execute(`return (await (await fetch('${origin}/write', {method:'POST',body:'{}'})).json()).id`)
  })
  const step = (...args) => cli('persistent', 'post', ...args)
  const pending = JSON.parse(await step('prompt', 'turn', 'start'))
  await assert.rejects(step('approve', pending.key), /NeedsResolution/)
  await assert.rejects(step('resume'), /NeedsResolution/)
  assert.equal(JSON.parse(await step('status')).key, pending.key)
  const receipt = JSON.stringify({status: 200, text: '{"id":17}'})
  delete env.TINKER_URL
  assert.equal(JSON.parse(await step('resolve', pending.key, receipt)).phase, 'Phase.Script')
  env.TINKER_URL = origin + '/chat'
  assert.equal(await step('resume'), '17')
  assert.equal(writes, 1)
})

test('untrusted code sees only the catalog; traversal and symlinks denied', async t => {
  const {dir, home, cli} = await fixture(t, (_, body) => {
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return execute(`
      let denied = 0
      for (const p of ['../outside', 'link', 'linked/secret']) {
        try { await Bun.file(p).text() } catch { denied++ }
      }
      return [denied, typeof process, search('read_file')[0].name]
    `)
  })
  await writeFile(join(home, 'secret'), 'private')
  await symlink(join(home, 'secret'), join(dir, 'link'))
  await symlink(home, join(dir, 'linked'))
  assert.deepEqual(JSON.parse(await cli('agent', 'read')), [3, 'undefined', 'read_file'])
})

test('a killed model attempt releases the writer and resumes the same turn', {timeout: 20000}, async t => {
  const {promise: received, resolve} = Promise.withResolvers()
  let requests = 0
  const {env, cli, home} = await fixture(t, (_, body, res) => {
    requests++
    assert.equal(body.messages.filter(m => m.role === 'user').length, 1)
    if (requests === 1) { resolve(res); return }
    return answer('resumed')
  })
  const args = ['persistent', 'one', 'prompt', 'turn', 'hello']
  const child = spawn('target/tinker', args, {env, stdio: 'ignore'})
  const closed = once(child, 'close')
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  })
  const response = await Promise.race([
    received, closed.then(() => { throw Error('agent exited before sending the request') })
  ])
  try {
    await assert.rejects(cli(...args), /Busy/)
    child.kill('SIGKILL')
    assert.equal((await closed)[1], 'SIGKILL')
  } finally {
    response.end('{}')
  }
  const saved = JSON.parse(await readFile(join(home, 'local.one.json'), 'utf8'))
  const agent = JSON.parse(saved.payload)
  assert.equal(agent.attempts, 1)
  assert.equal(agent.phase, 'Requesting')
  assert.equal(await cli('persistent', 'one', 'resume'), 'resumed')
  assert.equal(requests, 2)
})

test('automatic calls share one interpreter process per script, never across scripts', async t => {
  const {dir, env, cli} = await fixture(t, (_, body) => {
    const results = body.messages.filter(m => m.role === 'tool')
    if (results.length) return answer(JSON.stringify(results.map(m => m.content)))
    const reply = execute("return (await Bun.file('area').text()) + (await Bun.file('unit').text())")
    const calls = reply.choices[0].message.tool_calls
    calls.push({...calls[0], id: 'call_2'})
    return reply
  })
  const runtime = await mkdtemp(join(tmpdir(), 'tinker-engine-'))
  const log = join(runtime, 'children')
  env.TINKER_ENGINE = join(runtime, 'record.mjs')
  await writeFile(env.TINKER_ENGINE, `
    import {appendFileSync} from 'node:fs'
    appendFileSync(${JSON.stringify(log)}, process.pid + '\\n')
    await import(${JSON.stringify(new URL('../sandbox/run.mjs', import.meta.url).href)})
  `)
  await writeFile(join(dir, 'area'), '1200')
  await writeFile(join(dir, 'unit'), ' sq ft')
  assert.deepEqual(JSON.parse(await cli('agent', 'measure')), ['1200 sq ft', '1200 sq ft'])
  const workers = (await readFile(log, 'utf8')).trim().split('\n')
  assert.equal(workers.length, 2)
  assert.notEqual(workers[0], workers[1])
  for (const pid of workers) assert.throws(() => process.kill(Number(pid), 0), {code:'ESRCH'})
})

test('a lost worker resumes from a saved receipt, not a second file read', async t => {
  const {dir, env, cli} = await fixture(t, (_, body) => {
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return execute("return await Bun.file('data').text()")
  })
  const runtime = await mkdtemp(join(tmpdir(), 'tinker-engine-'))
  env.TINKER_ENGINE = join(runtime, 'one-step.mjs')
  await writeFile(env.TINKER_ENGINE, `
    import {createInterface} from 'node:readline'
    import {runFromText} from ${JSON.stringify(new URL('../sandbox/bridge.mjs', import.meta.url).href)}
    const lines = createInterface({input: process.stdin})
    for await (const line of lines) {
      if (JSON.parse(line).snapshot) process.exit(1)
      console.log(JSON.stringify(await runFromText(line)))
    }
  `)
  await writeFile(join(dir,'data'), 'original')
  const step = (...args) => cli('persistent','receipt',...args)
  await assert.rejects(step('prompt','one','read'), /Transport/)
  assert.equal(JSON.parse(await step('status')).phase, 'Phase.Script')
  await writeFile(join(dir,'data'), 'changed')
  delete env.TINKER_ENGINE
  assert.equal(await step('resume'), 'original')
})

test('revoked MCP cannot approve; offline deny and cancel still commit without discovery', async t => {
  let revoked = false, discovery = 0, models = 0
  const {env, cli, origin} = await fixture(t, (req, body, res) => {
    if (req.url === '/mcp') {
      assert.equal(req.headers.authorization, 'Bearer fixture-grant')
      assert.equal(body.method, 'tools/list')
      discovery++
      if (revoked) { res.writeHead(401); res.end(); return }
      const tools = ['get_workspace', 'create_task'].map(name => ({
        name, description: name, inputSchema: {type: 'object'}
      }))
      return {jsonrpc: '2.0', id: 1, result: {tools}}
    }
    models++
    assert.ok(body.tools.some(tool => tool.function.name === 'create_task'))
    return {choices: [{finish_reason: 'tool_calls', message: {tool_calls: [
      {type: 'function', id: 'write', function: {name: 'create_task', arguments: '{"title":"seed","request_id":"a"}'}}
    ]}}]}
  })
  Object.assign(env, {TINKER_MODE:'direct', HUDGER_MCP_URL: origin + '/mcp',
    HUDGER_AGENT_TOKEN:'fixture-grant', TINKER_HUDGER_WRITES:'1'})
  const step = (...args) => cli('persistent', 'sale', ...args)
  const pending = JSON.parse(await step('prompt', 'one', 'create'))
  assert.equal(pending.tool, 'create_task')
  revoked = true
  await assert.rejects(step('approve', pending.key), /Unauthorized/)
  assert.equal(JSON.parse(await step('deny', pending.key)).phase, 'Phase.Model')
  delete env.TINKER_URL
  assert.equal(JSON.parse(await step('cancel')).phase, 'Phase.Cancelled')
  assert.equal(discovery, 2)
  assert.equal(models, 1)
})

test('invalid suite destinations fail closed before model or MCP dispatch', async t => {
  let requests = 0
  const {env, cli, origin} = await fixture(t, () => { requests++; return {} })
  Object.assign(env, {
    TINKER_SUITE: '1', HUDGER_AGENT_TOKEN: 'fixture-grant', HUDGER_MCP_URL: origin + '/mcp',
    IRONBARK_AGENT_TOKEN: 'other-fixture-grant', IRONBARK_MCP_URL: origin + '/mcp'
  })
  await assert.rejects(cli('agent', 'brief'), /InvalidConfig/)
  assert.equal(requests, 0)
})

test('missing parent and missing delete target return failed tool results, not uncertain effects', async t => {
  const {cli} = await fixture(t, (_, body) => {
    if (body.messages.at(-1).role === 'tool') return answer(body.messages.at(-1).content)
    return execute(`
      let failed = 0
      try { await Bun.write('missing/quote', 'text') } catch { failed++ }
      try { await Bun.file('absent').delete() } catch { failed++ }
      return failed
    `)
  })
  const step = (...args) => cli('persistent', 'missing', ...args)
  const first = JSON.parse(await step('prompt', 'go', 'test'))
  assert.equal(first.tool, 'write_file')
  const second = JSON.parse(await step('approve', first.key))
  assert.equal(second.tool, 'delete_file')
  assert.equal(await step('approve', second.key), '2')
})
