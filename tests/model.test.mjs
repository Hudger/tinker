import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'

const luna = {
  model:'gpt-6-luna', protocol:'responses', context_window:1050000,
  max_input_tokens:922000, max_output_tokens:128000,
}

test('offline model inspection shows the default profile without credentials or a plugin installation', async t => {
  const {cli, env} = await fixture(t, () => { throw Error('unexpected model call') })
  for (const key of Object.keys(env)) if (key !== 'PATH') delete env[key]
  assert.deepEqual(JSON.parse(await cli('model')), luna)
  await assert.rejects(cli('agent','test'), /InvalidConfig/)
  env.TINKER_MAX_TOKENS = '128001'
  await assert.rejects(cli('model'), /InvalidConfig/)
  env.TINKER_MAX_TOKENS = '8192'
  assert.deepEqual(JSON.parse(await cli('model')), {...luna,max_output_tokens:8192})
})

test('Luna Responses runs Full Code Mode without passing an OpenAI credential to a gateway', async t => {
  let rounds = 0
  const {cli,env,origin} = await fixture(t, (req,body) => {
    assert.equal(req.headers.authorization,undefined)
    assert.equal(body.model,'gpt-6-luna')
    assert.equal(body.store,false)
    assert.equal(body.max_output_tokens,128000)
    assert.equal(body.max_tokens,undefined)
    assert.equal(body.context_window,undefined)
    assert.deepEqual(body.tools.map(t => t.name), ['execute'])
    const usage = {input_tokens:600000,output_tokens:50}
    if (!rounds++) return {status:'completed', usage, output:[{
      type:'function_call', name:'execute', call_id:'area', arguments:'{"code":"return 30*40"}'
    }]}
    assert.deepEqual(body.input.at(-1),{type:'function_call_output',call_id:'area',output:'1200'})
    return {status:'completed',usage,output:[{type:'message',content:[{type:'output_text',text:'1200 sq ft'}]}]}
  })
  delete env.TINKER_MODEL
  delete env.TINKER_API_KEY
  env.TINKER_URL = origin + '/gateway'
  env.OPENAI_API_KEY = 'sentinel-not-for-custom-urls'
  const step = (...args) => cli('persistent','quote',...args)
  assert.equal(await step('prompt','one','measure'), '1200 sq ft')
  assert.equal(rounds,2)
  const saved = JSON.parse(await step('status'))
  assert.deepEqual(saved.profile,luna)
  assert.equal(saved.input_tokens,1200000) // Session usage, not one context window.
  env.TINKER_MAX_TOKENS = '8192'
  await assert.rejects(step('resume'),/Conflict/)
  assert.deepEqual(JSON.parse(await step('status')).profile,luna)
})

test('custom models and other protocols keep their own settings', async t => {
  const {env,origin,cli} = await fixture(t, (req,body) => {
    assert.equal(req.headers['x-api-key'],'not-a-real-key')
    assert.equal(body.model,'custom')
    assert.equal(body.max_tokens,4096)
    return {type:'message', stop_reason:'end_turn', content:[{type:'text',text:'ok'}]}
  })
  env.TINKER_MODEL = 'custom'
  env.TINKER_URL = origin + '/v1/chat/completions?api-version=1'
  assert.deepEqual(JSON.parse(await cli('model')), {
    model:'custom',protocol:'chat',max_output_tokens:4096,max_input_tokens:null,context_window:null,
  })
  env.TINKER_URL = origin + '/v1/messages'
  assert.equal(await cli('agent','test'),'ok')
  env.TINKER_PROTOCOL = 'responses'
  assert.equal(JSON.parse(await cli('model')).protocol,'responses')
  env.TINKER_PROTOCOL = 'messages'
  delete env.TINKER_MODEL
  await assert.rejects(cli('model'), /InvalidConfig/)
})
