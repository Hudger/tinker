import { test } from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, symlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'

const run = promisify(execFile)
const execute = (code) => ({
  choices: [{finish_reason: 'tool_calls', message: {content: null, tool_calls: [
    {type: 'function', id: 'call_1', function: {name: 'execute', arguments: JSON.stringify({code})}}
  ]}}]
})
const answer = (content) => ({choices: [{finish_reason: 'stop', message: {content}}]})

async function fixture(t, handle) {
  const home = await mkdtemp(join(tmpdir(), 'tinker-store-'))
  const dir = await mkdtemp(join(tmpdir(), 'tinker-work-'))
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const obj = await handle(req, body && JSON.parse(body), res)
    if (obj !== undefined) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(obj))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const env = {
    PATH: process.env.PATH, TINKER_MODEL: 'fixture', TINKER_HOME: home, TINKER_FILES: dir,
    TINKER_WRITE: '1', TINKER_URL: origin + '/chat', TINKER_ORIGIN: origin,
    TINKER_API_KEY: 'not-a-real-key'
  }
  const cli = async (...args) => (await run('target/tinker', args, {env, timeout: 20000})).stdout.trim()
  return {dir, home, origin, env, cli}
}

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
  const {origin, cli} = await fixture(t, (req, body, res) => {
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
  assert.equal(await step('resolve', pending.key, receipt), '17')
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
