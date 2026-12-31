import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { LIMITS } from "../bridge.mjs"
import { TOOLS } from "./helpers.mjs"

const CLI = fileURLToPath(new URL("../run.mjs", import.meta.url))
const NODE_ARGS = ["--max-old-space-size=192", "--", CLI]

function runCli(input, options = {}) {
  const { raw = false, env = {}, timeout = 10_000 } = options
  const child = spawnSync(process.execPath, NODE_ARGS, {
    input: raw ? input : JSON.stringify(input),
    encoding: "utf8",
    timeout,
    env,
    maxBuffer: 8 * 1024 * 1024,
  })
  assert.equal(child.signal, null, "CLI should exit normally")
  assert.equal(child.status, 0, "CLI should exit 0 for protocol responses")
  assert.equal(child.stderr, "", "CLI stderr should stay empty")
  assert.match(child.stdout, /^\{.*\}\n$/s, "CLI stdout should be one JSON object plus newline")
  assert.equal(child.stdout.trimEnd().split("\n").length, 1, "CLI stdout should have one line")
  const out = JSON.parse(child.stdout)
  assert.ok(out && typeof out === "object" && !Array.isArray(out))
  return out
}

test("CLI emits one JSON stdout line with empty env and ignores console logs", () => {
  const out = runCli({ code: 'console.log("must not leak"); return "ok";', tools: TOOLS, receipts: [] })
  assert.deepEqual(out, { kind: "done", text: "ok" })
})

test("framed replies stay aligned across large, invalid and independent requests", () => {
  const request = code => JSON.stringify({code, tools: TOOLS, receipts: []})
  const input = [
    request("const n = 42; return n"),
    " ".repeat(LIMITS.maxInputBytes + 1),
    "not json",
    request("return typeof n"),
    request("return 'x'.repeat(131072)"),
  ].join("\n") + "\npartial"
  const child = spawnSync(process.execPath, [...NODE_ARGS, "--frames"], {
    input, encoding: "utf8", env: {}, timeout: 10000,
  })
  assert.equal(child.status, 0)
  const replies = child.stdout.trim().split("\n").map(line => JSON.parse(line))
  assert.equal(replies.length, 6)
  assert.deepEqual(replies[0], {kind: "done", text: "42"})
  assert.match(replies[1].text, /exceeds/)
  assert.match(replies[2].text, /not valid JSON/)
  assert.deepEqual(replies[3], {kind: "done", text: "undefined"})
  assert.equal(replies[4].text, "x".repeat(131072))
  assert.match(replies[5].text, /incomplete frame/)
})

test("CLI supports call and snapshot resume across processes", () => {
  const tools = TOOLS
  const code = `
    const a = await tools.add({ a: 1 });
    const rest = await Promise.all([tools.add({ a: 2 }), tools["add"]({ a: 3 })]);
    return { a, rest };
  `
  const receipts = []
  let snapshot = ""
  let final = null
  const calls = []
  for (let step = 0; step < 6; step++) {
    const out = runCli({ code, tools, receipts, snapshot })
    if (out.kind !== "call") {
      final = out
      break
    }
    assert.ok(out.snapshot.length > 0)
    assert.match(out.key, /^run:\d+$/)
    calls.push([out.key, out.name, out.arguments])
    const value = JSON.parse(out.arguments).a * 10
    receipts.push({ key: out.key, name: out.name, arguments: out.arguments, text: JSON.stringify(value), failed: false })
    snapshot = out.snapshot
  }
  assert.deepEqual(final, { kind: "done", text: '{"a":10,"rest":[20,30]}' })
  assert.deepEqual(calls, [
    ["run:0", "add", '{"a":1}'],
    ["run:1", "add", '{"a":2}'],
    ["run:2", "add", '{"a":3}'],
  ])
})

test("CLI reports syntax errors and invalid input as JSON errors", () => {
  const syntax = runCli({ code: "return (;", tools: TOOLS, receipts: [] })
  assert.equal(syntax.kind, "error")
  assert.match(syntax.text, /SyntaxError/)

  const badJson = runCli("not json", { raw: true })
  assert.deepEqual(badJson, { kind: "error", text: "Invalid input: stdin is not valid JSON." })

  const badShape = runCli({ code: "return 1;" })
  assert.equal(badShape.kind, "error")
  assert.match(badShape.text, /Invalid input: tools must be an array/)

  const badUtf8 = runCli(Buffer.from([0xff, 0xfe, 0xfd]), { raw: true })
  assert.deepEqual(badUtf8, { kind: "error", text: "Invalid input: stdin is not valid UTF-8." })
})

test("CLI enforces the stdin byte limit", () => {
  const out = runCli(" ".repeat(LIMITS.maxInputBytes + 1), { raw: true, timeout: 20_000 })
  assert.equal(out.kind, "error")
  assert.match(out.text, /stdin exceeds the 8388608-byte limit/)
})

test("CLI cannot read a sentinel environment or filesystem through ambient names", () => {
  const out = runCli(
    {
      code: `
        const attempts = [];
        try { attempts.push(process.env.TINKER_TEST_SECRET); } catch (e) { attempts.push("denied:" + e.name); }
        try { attempts.push(require("node:fs").readFileSync("/etc/hostname", "utf8")); } catch (e) { attempts.push("denied:" + e.name); }
        try { attempts.push(await import("node:fs")); } catch (e) { attempts.push("denied:" + e.name); }
        return attempts;
      `,
      tools: [],
      receipts: [],
    },
    { env: { TINKER_TEST_SECRET: "do-not-leak" } },
  )
  assert.equal(out.kind, "done")
  const attempts = JSON.parse(out.text)
  assert.equal(attempts.length, 3)
  assert.ok(attempts.every((entry) => entry.startsWith("denied:")), JSON.stringify(attempts))
  assert.ok(!out.text.includes("do-not-leak"))
})
