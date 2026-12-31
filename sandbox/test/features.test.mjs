import test from "node:test"
import assert from "node:assert/strict"
import { runSandbox } from "../bridge.mjs"
import { TOOLS, drive, tool } from "./helpers.mjs"

const base = (overrides = {}) => ({ code: "return 1", tools: TOOLS, receipts: [], ...overrides })

test("Bun and fetch shims translate to canonical tool calls with exact arguments", async () => {
  const code = `
    const file = Bun.file("a.txt");
    const text = await file.text();
    const exists = await file.exists();
    const json = await Bun.file("b.json").json();
    const wrote = await Bun.write("c.txt", "hi");
    const deleted = await file.delete();
    const paths = [];
    for await (const path of new Bun.Glob("**/*.txt").scan()) paths.push(path);
    const ok = await fetch("https://example.test/ok", { method: "POST", body: "payload", headers: { "X-Test": "1" } });
    const okResult = { status: ok.status, ok: ok.ok, text: await ok.text(), json: await ok.json() };
    const missing = await fetch("https://example.test/missing");
    const missingResult = { status: missing.status, ok: missing.ok, text: await missing.text() };
    return { text, exists, json, wrote, deleted, paths, okResult, missingResult };
  `
  const result = await drive({
    code,
    handler: (call) => {
      const args = JSON.parse(call.arguments)
      switch (call.name) {
        case "read_file":
          if (args.path === "a.txt") return JSON.stringify({ text: "hello" })
          if (args.path === "b.json") return JSON.stringify({ text: '{"x":1}' })
          throw new Error("unexpected path")
        case "file_exists":
          return JSON.stringify({ exists: true })
        case "delete_file":
          return JSON.stringify({ deleted: true })
        case "write_file":
          return JSON.stringify({ written: args.text.length })
        case "glob":
          return JSON.stringify({ paths: ["a.txt", "sub/b.txt"] })
        case "fetch_url":
          return args.url.endsWith("/ok")
            ? JSON.stringify({ status: 200, text: '{"ok":1}' })
            : JSON.stringify({ status: 404, text: "missing" })
        default:
          throw new Error("unexpected tool " + call.name)
      }
    },
  })
  assert.equal(result.out.kind, "done")
  assert.deepEqual(JSON.parse(result.out.text), {
    text: "hello",
    exists: true,
    json: { x: 1 },
    wrote: { written: 2 },
    deleted: { deleted: true },
    paths: ["a.txt", "sub/b.txt"],
    okResult: { status: 200, ok: true, text: '{"ok":1}', json: { ok: 1 } },
    missingResult: { status: 404, ok: false, text: "missing" },
  })
  assert.deepEqual(result.calls.map((call) => [call.key, call.name, call.arguments]), [
    ["run:0", "read_file", '{"path":"a.txt"}'],
    ["run:1", "file_exists", '{"path":"a.txt"}'],
    ["run:2", "read_file", '{"path":"b.json"}'],
    ["run:3", "write_file", '{"path":"c.txt","text":"hi"}'],
    ["run:4", "delete_file", '{"path":"a.txt"}'],
    ["run:5", "glob", '{"pattern":"**/*.txt"}'],
    ["run:6", "fetch_url", '{"url":"https://example.test/ok","method":"POST","body":"payload","headers":{"X-Test":"1"}}'],
    ["run:7", "fetch_url", '{"url":"https://example.test/missing","method":"GET","body":"","headers":{}}'],
  ])
})

test("Bun.Glob.scan is a lazy async iterator", async () => {
  const lazy = await runSandbox(base({
    code: 'const it = new Bun.Glob("**/*.txt").scan(); return { next: typeof it.next, iter: typeof it[Symbol.asyncIterator] };',
  }))
  assert.deepEqual(lazy, { kind: "done", text: '{"next":"function","iter":"function"}' })
})

test("shims are unavailable when their canonical tool is not granted", async () => {
  const out = await runSandbox({
    code: `
      async function attempt(fn) {
        try { await fn(); return "ok"; } catch (e) { return e.message; }
      }
      return {
        read: await attempt(() => Bun.file("a").text()),
        exists: await attempt(() => Bun.file("a").exists()),
        delete: await attempt(() => Bun.file("a").delete()),
        write: await attempt(() => Bun.write("a", "b")),
        glob: await attempt(async () => { for await (const p of new Bun.Glob("*").scan()) {} }),
        fetch: await attempt(() => fetch("https://example.test")),
      };
    `,
    tools: [tool("echo")],
    receipts: [],
  })
  assert.equal(out.kind, "done")
  const parsed = JSON.parse(out.text)
  for (const key of ["read", "exists", "delete", "write", "glob", "fetch"]) {
    assert.match(parsed[key], /not available/)
  }
})

test("shim input and malformed host results are catchable guest errors", async () => {
  const code = `
    const errors = {};
    const capture = async (name, fn) => { try { await fn(); errors[name] = "ok"; } catch (e) { errors[name] = e.message; } };
    await capture("fileType", () => Bun.file(1));
    await capture("writePath", () => Bun.write(1, "x"));
    await capture("writeData", () => Bun.write("p", { x: 1 }));
    await capture("globType", () => new Bun.Glob(1));
    await capture("fetchUrl", () => fetch(1));
    await capture("fetchMethod", () => fetch("https://example.test", { method: 1 }));
    await capture("fetchHeaders", () => fetch("https://example.test", { headers: [] }));
    await capture("readText", () => Bun.file("no-text").text());
    await capture("readJson", () => Bun.file("bad-json").json());
    await capture("exists", () => Bun.file("x").exists());
    await capture("fetchResult", () => fetch("https://example.test/bad"));
    await capture("globResult", () => (async () => { for await (const p of new Bun.Glob("bad").scan()) {} })());
    return errors;
  `
  const result = await drive({
    code,
    handler: (call) => {
      const args = JSON.parse(call.arguments)
      if (call.name === "read_file" && args.path === "no-text") return JSON.stringify({ value: "x" })
      if (call.name === "read_file" && args.path === "bad-json") return JSON.stringify({ text: "not-json" })
      if (call.name === "file_exists") return JSON.stringify({ exists: "yes" })
      if (call.name === "fetch_url") return JSON.stringify({ status: "200", text: "x" })
      if (call.name === "glob") return JSON.stringify({ paths: [1] })
      throw new Error("unexpected " + call.name)
    },
  })
  assert.equal(result.out.kind, "done")
  const parsed = JSON.parse(result.out.text)
  for (const key of ["fileType", "writePath", "writeData", "globType", "fetchUrl", "fetchMethod", "fetchHeaders", "readText", "readJson", "exists", "fetchResult", "globResult"]) {
    assert.notEqual(parsed[key], "ok", key)
  }
  assert.match(parsed.readText, /read_file returned an invalid result/)
  assert.match(parsed.readJson, /JSON|Unexpected|not-json/)
  assert.match(parsed.exists, /file_exists returned an invalid result/)
  assert.match(parsed.fetchResult, /fetch_url returned an invalid result/)
  assert.match(parsed.globResult, /non-string path/)
})

test("search returns tool metadata, filters case-insensitively, and is fresh per call", async () => {
  const out = await runSandbox(base({
    code: `
      const all = search();
      const files = search("FILE").map((tool) => tool.name);
      const schemaHit = search("properties").map((tool) => tool.name);
      const none = search("no-such-tool-anywhere");
      const first = search("echo")[0];
      first.schema.type = "mutated";
      first.name = "mutated";
      const fresh = search("echo")[0];
      const undef = search(undefined).length;
      let bad = "";
      try { search(7); } catch (e) { bad = e.message; }
      return {
        all, files, schemaHit, none: none.length, fresh, undef, bad,
        isArray: Array.isArray(all),
        firstKeys: Object.keys(all[0]),
        schemaType: typeof all[0].schema,
      };
    `,
  }))
  assert.equal(out.kind, "done")
  const parsed = JSON.parse(out.text)
  assert.equal(parsed.isArray, true)
  assert.equal(parsed.all.length, TOOLS.length)
  assert.deepEqual(parsed.firstKeys, ["name", "description", "schema", "approval"])
  assert.equal(parsed.schemaType, "object")
  assert.deepEqual(parsed.all[0].schema, JSON.parse(TOOLS[0].schema))
  assert.ok(parsed.files.includes("read_file") && parsed.files.includes("write_file") && parsed.files.includes("file_exists"))
  assert.ok(!parsed.files.includes("echo"))
  assert.ok(parsed.schemaHit.length > 0)
  assert.equal(parsed.none, 0)
  assert.equal(parsed.fresh.name, "echo")
  assert.equal(parsed.fresh.schema.type, "object")
  assert.equal(parsed.undef, TOOLS.length)
  assert.match(parsed.bad, /requires a string query/)
})

test("paged discovery only returns the requested matching schemas; next is reusable", async () => {
  const tools = Array.from({length: 60}, (_, i) => tool(i % 2 ? "odd_" + i : "even_" + i))
  const out = await runSandbox(base({ tools, code: `
    const first = search({query: "EVEN", limit: 25})
    const next = search(first.next)
    const invalid = []
    for (const page of [{limit: 0}, {limit: 26}, {offset: -1}, {offset: 1.5}]) {
      try { search(page) } catch { invalid.push(true) }
    }
    return [first.items.length, first.remaining, next.items.map(t => t.name),
      next.remaining, next.next, search({}).items.length, invalid.length]
  ` }))
  assert.equal(out.kind, "done")
  assert.deepEqual(JSON.parse(out.text), [25, 5, ["even_50","even_52","even_54","even_56","even_58"], 0, null, 8, 4])
})

test("crypto is unavailable while standard Date and Math built-ins remain", async () => {
  const out = await runSandbox(base({
    code: `
      const out = { crypto: typeof crypto };
      try { out.uuid = crypto.randomUUID(); } catch (e) { out.uuidError = e.name; }
      try { out.bytes = crypto.getRandomValues(new Uint8Array(4)); } catch (e) { out.bytesError = e.name; }
      out.now = Date.now();
      out.iso = new Date().toISOString();
      out.ms = new Date(1234567890123).toISOString();
      out.y2000 = new Date(2000, 0, 1).getUTCFullYear();
      out.parse = Date.parse("1970-01-01T00:00:00Z");
      out.utc = Date.UTC(1970, 0, 1);
      out.r1 = Math.random();
      out.r2 = Math.random();
      out.abs = Math.abs(-3);
      out.max = Math.max(1, 2);
      out.pi = Math.PI;
      return out;
    `,
  }))
  assert.equal(out.kind, "done")
  const parsed = JSON.parse(out.text)
  assert.equal(parsed.crypto, "undefined")
  assert.equal(parsed.uuid, undefined)
  assert.equal(parsed.bytes, undefined)
  assert.equal(parsed.uuidError, "TypeError")
  assert.equal(parsed.bytesError, "TypeError")
  assert.ok(Number.isFinite(parsed.now) && parsed.now > 0)
  assert.match(parsed.iso, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(parsed.ms, "2009-02-13T23:31:30.123Z")
  assert.equal(parsed.y2000, 2000)
  assert.equal(parsed.parse, 0)
  assert.equal(parsed.utc, 0)
  assert.ok(parsed.r1 >= 0 && parsed.r1 < 1)
  assert.ok(parsed.r2 >= 0 && parsed.r2 < 1)
  assert.equal(parsed.abs, 3)
  assert.equal(parsed.max, 2)
  assert.equal(parsed.pi, Math.PI)
})

test("snapshot resume preserves guest values, closures, and captured time/randomness", async () => {
  const code = `
    const token = Math.random();
    const at = Date.now();
    const saved = await tools.echo({ token, at });
    const nested = { token, at };
    return {
      saved,
      nested,
      sameToken: saved.seen.token === token,
      sameAt: saved.seen.at === at,
      uuid: typeof crypto,
    };
  `
  const result = await drive({
    code,
    handler: (call) => JSON.stringify({ seen: JSON.parse(call.arguments) }),
  })
  assert.equal(result.out.kind, "done")
  const parsed = JSON.parse(result.out.text)
  assert.equal(parsed.sameToken, true)
  assert.equal(parsed.sameAt, true)
  assert.equal(parsed.saved.seen.token, parsed.nested.token)
  assert.equal(parsed.saved.seen.at, parsed.nested.at)
  assert.ok(Number.isFinite(parsed.nested.token))
  assert.ok(Number.isFinite(parsed.nested.at))
  assert.equal(parsed.uuid, "undefined")
})

test("no ambient host or Node capabilities are reachable", async () => {
  const out = await runSandbox({
    code: `
      const result = {
        process: typeof process,
        require: typeof require,
        module: typeof module,
        exports: typeof exports,
        global: typeof global,
        dirname: typeof __dirname,
        filename: typeof __filename,
        Buffer: typeof Buffer,
        crypto: typeof crypto,
        globalThis: (() => { try { return typeof globalThis; } catch (e) { return "ReferenceError"; } })(),
      };
      try { await import("node:fs"); result.imported = true; } catch (e) { result.imported = false; result.importError = e.message; }
      try { require("fs"); result.required = true; } catch (e) { result.required = false; result.requireError = e.name; }
      try { eval("1 + 1"); result.evalRan = true; } catch (e) { result.evalRan = false; result.evalError = e.name; }
      try { Function("return process")(); result.fnRan = true; } catch (e) { result.fnRan = false; result.fnError = e.name; }
      result.toolNames = Object.keys(tools);
      return result;
    `,
    tools: TOOLS,
    receipts: [],
  })
  assert.equal(out.kind, "done")
  const parsed = JSON.parse(out.text)
  for (const key of ["process", "require", "module", "exports", "global", "dirname", "filename", "Buffer", "crypto"]) {
    assert.equal(parsed[key], "undefined", key)
  }
  assert.equal(parsed.globalThis, "undefined")
  assert.equal(parsed.imported, false)
  assert.match(parsed.importError, /doesn't provide|Cannot import/)
  assert.equal(parsed.required, false)
  assert.equal(parsed.evalRan, false)
  assert.equal(parsed.fnRan, false)
  assert.deepEqual(parsed.toolNames, TOOLS.map((t) => t.name))
})

test("finite loops complete while runaway sync, async, and unresolved code is bounded", async () => {
  const finite = await runSandbox(base({
    code: "let sum = 0; for (let i = 0; i < 20000; i++) sum += i; return sum;",
  }))
  assert.deepEqual(finite, { kind: "done", text: "199990000" })

  const syncLoop = await runSandbox(base({ code: "while (true) {}" }), { limits: { timeoutMs: 80 } })
  assert.equal(syncLoop.kind, "error")
  assert.match(syncLoop.text, /timed out after 80ms/)

  const asyncLoop = await runSandbox(base({ code: "while (true) { await Promise.resolve(); }" }), { limits: { timeoutMs: 80 } })
  assert.equal(asyncLoop.kind, "error")
  assert.match(asyncLoop.text, /timed out after 80ms/)

  const unresolved = await runSandbox(base({ code: "await new Promise(() => {}); return 1;" }), { limits: { timeoutMs: 80 } })
  assert.equal(unresolved.kind, "error")
  assert.match(unresolved.text, /never settle|timed out/)

  const microtasks = await runSandbox(base({ code: "let p = Promise.resolve(); while (true) { p = p.then(() => {}); }" }), { limits: { timeoutMs: 80 } })
  assert.equal(microtasks.kind, "error")
})

test("resource limits return bounded errors", async () => {
  const output = await runSandbox(base({ code: 'return "x".repeat(500);' }), { limits: { maxOutputBytes: 128 } })
  assert.equal(output.kind, "error")
  assert.match(output.text, /output limit/)

  const code = await runSandbox(base({ code: "return 1;" }), { limits: { maxCodeBytes: 5 } })
  assert.equal(code.kind, "error")
  assert.match(code.text, /code exceeds the 5-byte limit/)

  const snap = await runSandbox(base({ code: "return await tools.echo({});" }), { limits: { maxSnapshotBytes: 100 } })
  assert.equal(snap.kind, "error")
  assert.match(snap.text, /Could not suspend sandbox/)
  assert.match(snap.text, /100-byte limit/)

  const depth = await runSandbox(base({ code: "let x = {}; for (let i = 0; i < 20; i++) x = { x }; return x;" }), { limits: { maxValueDepth: 5 } })
  assert.equal(depth.kind, "error")
})

test("syntax and runtime errors are bounded, catchable where appropriate, and not host stacks", async () => {
  const syntax = await runSandbox(base({ code: "return (;" }))
  assert.equal(syntax.kind, "error")
  assert.match(syntax.text, /SyntaxError/)
  assert.match(syntax.text, /> 1 \| return \(;/)
  assert.doesNotMatch(syntax.text, /__Math|__Date/)
  assert.ok(Buffer.byteLength(syntax.text) < 8192)

  const caught = await runSandbox(base({ code: "try { throw new TypeError('bad'); } catch (e) { return e.name + ':' + e.message; }" }))
  assert.deepEqual(caught, { kind: "done", text: "TypeError:bad" })

  const thrown = await runSandbox(base({ code: "throw { custom: true };" }))
  assert.equal(thrown.kind, "error")
  assert.ok(Buffer.byteLength(thrown.text) < 8192)
  assert.doesNotMatch(thrown.text, /node_modules|\/home\//)
})
