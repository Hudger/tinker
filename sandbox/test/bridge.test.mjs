import test from "node:test"
import assert from "node:assert/strict"
import { runFromText, runSandbox } from "../bridge.mjs"
import { TOOLS, drive, textOf, tool } from "./helpers.mjs"

const base = (overrides = {}) => ({ code: "return 1", tools: TOOLS, receipts: [], ...overrides })

test("done returns strings as-is and serializes other values as JSON", async () => {
  assert.deepEqual(await runSandbox(base({ code: 'return "hello";' })), { kind: "done", text: "hello" })
  assert.deepEqual(await runSandbox(base({ code: "return 42;" })), { kind: "done", text: "42" })
  assert.deepEqual(await runSandbox(base({ code: "return true;" })), { kind: "done", text: "true" })
  assert.deepEqual(await runSandbox(base({ code: "return null;" })), { kind: "done", text: "null" })
  assert.deepEqual(await runSandbox(base({ code: "return { a: 1, b: [2, 'x'] };" })), { kind: "done", text: '{"a":1,"b":[2,"x"]}' })
  assert.deepEqual(await runSandbox(base({ code: "const x = 1;" })), { kind: "done", text: "null" })
})

test("first unmatched tool call emits call plus key and resumable snapshot", async () => {
  const code = 'const x = await tools.echo({ x: 1 }); return x;'
  const first = await runSandbox(base({ code }))
  assert.deepEqual(Object.keys(first).sort(), ["arguments", "key", "kind", "name", "snapshot"])
  assert.equal(first.kind, "call")
  assert.equal(first.name, "echo")
  assert.equal(first.arguments, '{"x":1}')
  assert.equal(first.key, "run:0")
  assert.ok(first.snapshot.length > 100)
  assert.match(first.snapshot, /^[A-Za-z0-9+/]+=*$/)

  const receipt = { key: first.key, name: first.name, arguments: first.arguments, text: '{"got":1}', failed: false }
  const second = await runSandbox(base({ code: "", receipts: [receipt], snapshot: first.snapshot }))
  assert.deepEqual(second, { kind: "done", text: '{"got":1}' })
})

test("bracket access works and sequential calls use stable keys", async () => {
  const code = `
    const a = await tools.add({ a: 1 });
    const b = await tools["add"]({ a: a + 1 });
    return { a, b };
  `
  const result = await drive({
    code,
    handler: (call) => JSON.stringify(JSON.parse(call.arguments).a * 10),
  })
  assert.equal(result.out.kind, "done")
  assert.deepEqual(JSON.parse(result.out.text), { a: 10, b: 110 })
  assert.deepEqual(result.calls.map((call) => [call.key, call.name, call.arguments]), [
    ["run:0", "add", '{"a":1}'],
    ["run:1", "add", '{"a":11}'],
  ])
  assert.equal(result.receipts.length, 2)
  assert.ok(result.receipts.every((receipt) => receipt.failed === false))
})

test("Promise.all calls are serialized through the host in deterministic order", async () => {
  const code = "const out = await Promise.all([tools.add({ a: 1 }), tools.add({ a: 2 }), tools.add({ a: 3 })]); return out;"
  const result = await drive({
    code,
    handler: (call) => JSON.stringify({ n: JSON.parse(call.arguments).a }),
  })
  assert.equal(result.out.kind, "done")
  assert.deepEqual(JSON.parse(result.out.text), [{ n: 1 }, { n: 2 }, { n: 3 }])
  assert.deepEqual(result.calls.map((call) => [call.key, call.arguments]), [
    ["run:0", '{"a":1}'],
    ["run:1", '{"a":2}'],
    ["run:2", '{"a":3}'],
  ])
  assert.equal(result.steps, 4)
})

test("a fresh run can also consume keyed receipts already present", async () => {
  const code = "const a = await tools.add({ a: 1 }); const b = await tools.add({ a: 2 }); return [a, b];"
  let receipts = []
  const snapshots = []
  const calls = []
  let final = null
  for (let step = 0; step < 4; step++) {
    const out = await runSandbox(base({ code, receipts, snapshot: "" }))
    snapshots.push(out.kind)
    if (out.kind !== "call") {
      final = out
      break
    }
    calls.push([out.name, out.arguments, out.key])
    receipts = [...receipts, {
      key: out.key,
      name: out.name,
      arguments: out.arguments,
      text: JSON.stringify({ n: JSON.parse(out.arguments).a * 3 }),
      failed: false,
    }]
  }
  assert.equal(final.kind, "done")
  assert.deepEqual(JSON.parse(final.text), [{ n: 3 }, { n: 6 }])
  assert.deepEqual(snapshots, ["call", "call", "done"])
  assert.deepEqual(calls, [["add", '{"a":1}', "run:0"], ["add", '{"a":2}', "run:1"]])
})

test("failed receipts reject catchably, consume their receipt, and are not JSON-parsed", async () => {
  const caught = await runSandbox(base({
    code: "try { await tools.add({ a: 1 }); } catch (e) { return 'caught:' + e.message; }",
    receipts: [{ key: "run:0", name: "add", arguments: '{"a":1}', text: '{"no":true}', failed: true }],
  }))
  assert.deepEqual(caught, { kind: "done", text: 'caught:{"no":true}' })

  const uncaught = await runSandbox(base({
    code: "return await tools.add({ a: 1 });",
    receipts: [{ key: "run:0", name: "add", arguments: '{"a":1}', text: "policy denied", failed: true }],
  }))
  assert.equal(uncaught.kind, "error")
  assert.match(uncaught.text, /policy denied/)

  const continued = await runSandbox(base({
    code: "try { await tools.add({ a: 1 }); return 'unexpected'; } catch (e) { const b = await tools.add({ a: 2 }); return e.message + ':' + b; }",
    receipts: [
      { key: "run:0", name: "add", arguments: '{"a":1}', text: "first failed", failed: true },
      { key: "run:1", name: "add", arguments: '{"a":2}', text: "second ok", failed: false },
    ],
  }))
  assert.deepEqual(continued, { kind: "done", text: "first failed:second ok" })
})

test("receipt name and argument mismatches are fatal even when guest catches", async () => {
  const nameMismatch = await runSandbox(base({
    code: "try { await tools.add({ a: 1 }); return 'recovered'; } catch (e) { return 'caught'; }",
    receipts: [{ key: "run:0", name: "echo", arguments: '{"a":1}', text: "1", failed: false }],
  }))
  assert.equal(nameMismatch.kind, "error")
  assert.match(nameMismatch.text, /Receipt mismatch for run:0/)
  assert.match(nameMismatch.text, /expected add/)
  assert.doesNotMatch(nameMismatch.text, /recovered|caught/)

  const argsMismatch = await runSandbox(base({
    code: "try { await tools.add({ a: 1 }); return 'recovered'; } catch (e) { return 'caught'; }",
    receipts: [{ key: "run:0", name: "add", arguments: '{"a":2}', text: "1", failed: false }],
  }))
  assert.equal(argsMismatch.kind, "error")
  assert.match(argsMismatch.text, /Receipt mismatch for run:0/)
  assert.match(argsMismatch.text, /received add/)

  const wrongKey = await runSandbox(base({
    code: "return await tools.add({ a: 1 });",
    receipts: [{ key: "run:9", name: "add", arguments: '{"a":1}', text: "1", failed: false }],
  }))
  assert.equal(wrongKey.kind, "call")
  assert.equal(wrongKey.key, "run:0")
  assert.equal(wrongKey.name, "add")
})

test("keyed receipts match by key and old keyed history is safely ignored", async () => {
  const code = "const a = await tools.add({ a: 1 }); const b = await tools.add({ a: 2 }); return [a, b];"
  const first = await runSandbox(base({ code }))
  assert.equal(first.kind, "call")
  assert.equal(first.key, "run:0")
  const r0 = { key: "run:0", name: "add", arguments: '{"a":1}', text: "11", failed: false }
  const second = await runSandbox(base({ code, snapshot: first.snapshot, receipts: [r0] }))
  assert.equal(second.kind, "call")
  assert.equal(second.key, "run:1")
  assert.equal(second.arguments, '{"a":2}')

  // The old run:0 receipt is intentionally corrupt here; only the pending run:1 receipt should be read.
  const stale = { key: "run:0", name: "wrong_tool", arguments: '{"bad":true}', text: "999", failed: false }
  const r1 = { key: "run:1", name: "add", arguments: '{"a":2}', text: "22", failed: false }
  const third = await runSandbox(base({ code: "", snapshot: second.snapshot, receipts: [stale, r1] }))
  assert.deepEqual(third, { kind: "done", text: "[11,22]" })
})

test("unavailable tools and invalid calls are catchable, emit no call, and consume no receipt", async () => {
  const code = `
    const attempts = [
      () => tools.echo(),
      () => tools.echo("x"),
      () => tools.echo(null),
      () => tools.echo([1]),
      () => tools.echo({ a: 1 }, { b: 2 }),
      () => tools.echo(() => 1),
      () => tools.echo(Promise.resolve({})),
      () => { const a = {}; a.self = a; return tools.echo(a); },
      () => tools.nope({}),
      () => tools.nested.deep({}),
    ];
    const errors = [];
    for (const attempt of attempts) {
      try {
        await attempt();
        errors.push("ok");
      } catch (e) {
        errors.push(e.message);
      }
    }
    const value = await tools["echo"]({ ok: true });
    return { errors, value, keys: Object.keys(tools) };
  `
  const result = await drive({
    code,
    handler: () => '{"done":1}',
  })
  assert.equal(result.out.kind, "done")
  const parsed = JSON.parse(result.out.text)
  assert.equal(parsed.errors.length, 10)
  assert.ok(parsed.errors.every((message) => message !== "ok"))
  assert.match(parsed.errors.join("\n"), /not available/)
  assert.deepEqual(parsed.value, { done: 1 })
  assert.equal(result.calls.length, 1)
  assert.equal(result.calls[0].name, "echo")
  assert.equal(result.calls[0].arguments, '{"ok":true}')
  assert.match(result.calls[0].key, /^run:\d+$/)
  assert.equal(result.receipts[0].key, result.calls[0].key)
  assert.ok(parsed.keys.includes("echo"))
  assert.ok(!parsed.keys.includes("nope"))
})

test("oversized arguments are catchable before consuming a receipt", async () => {
  const result = await drive({
    code: `
      let message = "";
      try { await tools.echo({ long: "a".repeat(200) }); } catch (e) { message = e.message; }
      const value = await tools.echo({ x: 1 });
      return { message, value };
    `,
    limits: { maxArgumentBytes: 80 },
    handler: () => '{"ok":true}',
  })
  assert.equal(result.out.kind, "done")
  const parsed = JSON.parse(result.out.text)
  assert.match(parsed.message, /exceed the 80-byte limit/)
  assert.deepEqual(parsed.value, { ok: true })
  assert.equal(result.calls.length, 1)
  assert.equal(result.calls[0].arguments, '{"x":1}')
  assert.equal(result.calls[0].key, "run:1")
})

test("resuming a snapshot after a tool is removed cannot invoke it", async () => {
  const first = await runSandbox({
    code: "return await tools.echo({});",
    tools: [tool("add"), tool("echo")],
    receipts: [],
  })
  assert.equal(first.kind, "call")
  assert.equal(first.name, "echo")
  const resumed = await runSandbox({
    code: "",
    tools: [tool("add")],
    receipts: [{ key: first.key, name: "echo", arguments: "{}", text: '"should not return"', failed: false }],
    snapshot: first.snapshot,
  })
  assert.equal(resumed.kind, "error")
  assert.match(resumed.text, /tools\.echo is not available in this runtime/)
  assert.doesNotMatch(resumed.text, /should not return/)
})

test("unknown tool uncaught is a bounded error and does not emit a call", async () => {
  const out = await runSandbox(base({ code: "return await tools.nope({});" }))
  assert.equal(out.kind, "error")
  assert.match(out.text, /Tool nope is not available/)
  assert.ok(out.text.length < 4096)
})

test("input validation rejects malformed requests with kind error", async () => {
  const cases = [
    null,
    [],
    base({ code: 1 }),
    base({ tools: "nope" }),
    base({ tools: [tool("dup"), tool("dup")] }),
    base({ tools: [{ ...tool("x"), schema: "not json" }] }),
    base({ tools: [{ ...tool("x"), schema: "[1]" }] }),
    base({ tools: [{ ...tool("x"), schema: "null" }] }),
    base({ receipts: "nope" }),
    base({ receipts: [{ key: "run:0", name: "add", arguments: "nope", text: "", failed: false }] }),
    base({ receipts: [{ key: "run:0", name: "add", arguments: "[]", text: "", failed: false }] }),
    base({ receipts: [{ key: "run:0", name: "add", arguments: "{}", text: "", failed: "no" }] }),
    base({ receipts: [{ key: 1, name: "add", arguments: "{}", text: "", failed: false }] }),
    base({ receipts: [{ name: "add", arguments: "{}", text: "", failed: false }] }),
    base({ receipts: [{ key: "", name: "add", arguments: "{}", text: "", failed: false }] }),
    base({ receipts: [
      { key: "run:0", name: "add", arguments: "{}", text: "", failed: false },
      { key: "run:0", name: "add", arguments: "{}", text: "", failed: false },
    ] }),
    base({ snapshot: 5 }),
    base({ snapshot: "@@@@" }),
    base({ snapshot: Buffer.from('{"format":6}').toString("base64") }),
    base({ code: "x".repeat(300) }),
  ]
  for (const input of cases) {
    const out = await runSandbox(input, { limits: { maxCodeBytes: 200 } })
    assert.equal(out.kind, "error", JSON.stringify(input)?.slice(0, 120))
    assert.match(out.text, /Invalid (input|snapshot)/)
  }
})

test("runFromText rejects invalid JSON, wrong shape, and oversized stdin", async () => {
  assert.deepEqual(await runFromText("{bad"), { kind: "error", text: "Invalid input: stdin is not valid JSON." })
  assert.equal((await runFromText('{"code":1}')).kind, "error")
  assert.equal((await runFromText(undefined)).kind, "error")
  const big = JSON.stringify(base({ code: "return 1;" })) + " ".repeat(200)
  const out = await runFromText(big, { limits: { maxInputBytes: 100 } })
  assert.equal(out.kind, "error")
  assert.match(out.text, /stdin exceeds the 100-byte limit/)
})

test("extra top-level input fields are ignored and snapshot omission means fresh start", async () => {
  const out = await runSandbox({ ...base({ code: 'return "ok";' }), extra: { ignored: true } })
  assert.deepEqual(out, { kind: "done", text: "ok" })
})
