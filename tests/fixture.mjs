import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const execute = (code) => ({
  choices: [{finish_reason: 'tool_calls', message: {content: null, tool_calls: [
    {type: 'function', id: 'call_1', function: {name: 'execute', arguments: JSON.stringify({code})}}
  ]}}]
})
export const answer = (content) => ({choices: [{finish_reason: 'stop', message: {content}}]})

export async function fixture(t, handle) {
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
