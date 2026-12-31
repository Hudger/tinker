<!-- readme:header:start -->
[![Sandbox: A thin Node bridge to Psychoscript.](../docs/readme/tinker-sandbox.webp)](../docs/readme/tinker-sandbox.webp)
<!-- readme:header:end -->

# Tinker sandbox bridge

Thin Node binding around [Psychoscript](https://github.com/anomalyco/psychoscript) `0.22.0`.
It runs untrusted JavaScript programs for Tinker Code Mode. Agent control,
approval, tool dispatch, IO, durability, and schema policy stay in Blood; this
directory only evaluates one Script step and emits one Evaluation JSON value.

Psychoscript is pinned in `package.json` and `package-lock.json`; it is the
only engine and there is no fallback. `node_modules/` is ignored.

## Run

Requires Node `>= 24` (verified with `v26.9.0`).

```sh
cd sandbox
npm ci                 # installs psychoscript 0.22.0 and acorn 8.16.0 from the lockfile
npm test
/usr/bin/node --max-old-space-size=192 -- /abs/path/to/sandbox/run.mjs < request.json
```

In one-shot mode the process:

1. reads **one** JSON request from stdin (UTF-8, at most 8 MiB),
2. runs one evaluation step with no ambient host access,
3. writes **only** one JSON response plus a newline to stdout, and exits `0`
   for every protocol response, including `kind: "error"`. Diagnostics are
   never written to stdout; stderr stays empty.

The Blood host appends `--frames` to use one compact JSON request per line.
It waits for the matching response before writing another request. Limits
apply to each frame excluding LF. A partial line at EOF is an error. Each
frame builds a new interpreter; only the process is reused. Blood can resume
the next exact snapshot on that process for automatic calls during its first
five seconds, leaving time in the 10-second process I/O budget. It releases
the child before waiting for approval and when the driver exits.

It reads no environment variables and resolves `psychoscript` relative to this
directory, so the caller can use an empty environment and any working
directory. The host may add a Node heap limit (`--max-old-space-size=...`) and
a hard process timeout (Tinker's native layer uses 10 s); the bridge also has
its own VM time limit below.

## Contract

### Request (stdin JSON)

```json
{
  "code": "const r = await tools.lookup({id: 1}); return r;",
  "tools": [
    {
      "name": "lookup",
      "description": "Look up a record",
      "schema": "{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"number\"}}}",
      "approval": false
    }
  ],
  "receipts": [
    {
      "key": "run:0",
      "name": "lookup",
      "arguments": "{\"id\":1}",
      "text": "{\"ok\":true}",
      "failed": false
    }
  ],
  "snapshot": ""
}
```

- `code` (string, required): an async JavaScript function **body** (top-level
  `await` and explicit `return` work). It is not evaluated with Node's `eval`
  or `vm`; Psychoscript compiles and interprets it. On resume the snapshot
  already holds the source, so `code` is ignored.
- `tools` (array, required): the complete tool catalog for the program. Each
  entry is `{name, description, schema, approval}`; `schema` must be a JSON
  object string. Names must be unique. Only these names exist in the guest.
- `receipts` (array, required): completed tool results. Every receipt needs a
  non-empty, unique `key` matching the `key` from the `kind: "call"` it
  answers; `arguments` must be a JSON object string; `failed` is a boolean.
  Order does not matter. The Blood host may pass its full accumulated receipt
  history every time; keys that are not pending are ignored.
- `snapshot` (string, optional; `""` or absent means fresh run): base64 of the
  bytes emitted by a previous `kind: "call"` (Psychoscript `toBytes`).
- Extra top-level fields are ignored. Everything else is validated strictly;
  malformed requests return `kind: "error"`.

### Response (stdout JSON)

Exactly one of:

```json
{"kind":"call","name":"lookup","arguments":"{\"id\":1}","key":"run:0","snapshot":"eyJmb3JtYXQiOjYs..."}
{"kind":"done","text":"final answer"}
{"kind":"error","text":"Error: ..."}
```

- `call`: the first unmatched tool invocation. `name` is the catalog name;
  `arguments` is the compact JSON serialization of the single object argument
  (property order as the guest produced it). `key` is the stable Psychoscript
  call key `<runId>:<callId>`; this bridge uses the deterministic run id
  `"run"`, so keys are `run:0`, `run:1`, ... (rejected calls may advance the
  counter without being emitted). `snapshot` is non-empty base64 of the
  suspended VM state; it is opaque to the guest. Answer this call with a
  receipt carrying the same `key`.
- `done`: the program's final value. A string passes through unchanged; every
  other JSON value is serialized with `JSON.stringify` (an omitted /
  `undefined` return becomes `"null"`).
- `error`: a bounded text diagnostic for guest, receipt, timeout, output-limit,
  snapshot, or input errors. VM stack lines are remapped to user-code line
  numbers and internal wrapper lines are removed.

### Resume, keys, and receipts

Snapshot mode is the normal flow:

1. Call with `snapshot: ""` and (normally) no receipts. The VM runs until the
   first tool call without a receipt, suspends, and returns `kind: "call"`
   with `key` and `snapshot`.
2. Host executes that `name` + `arguments`, appends a receipt with the same
   `key`, and calls again with the new `snapshot` and the accumulated receipts.
3. The snapshot re-invokes only in-flight calls under their original keys.
   Each resolves from its receipt and execution continues to the next missing
   call or to `done`/`error`.

A snapshot can contain several concurrent pending calls (for example from
`Promise.all`). They are re-invoked in deterministic program order; whichever
lacks a receipt becomes the emitted call. Each call has its own key, so the
order receipts are added does not affect matching. Starting a fresh run with
keyed receipts already present is also supported (keys restart at `run:0`
because the run id is fixed), but no positional or unkeyed receipt matching is
performed.

When the guest calls a listed tool:

1. The call must have **exactly one** argument and it must be a plain JSON
   object (`tools.foo({...})`). `tools.foo()`, primitives, `null`, arrays,
   multiple arguments, cycles, functions, and promises are rejected as
   catchable guest errors and consume no receipt. Arguments over 256 KiB are
   rejected the same way.
2. Unknown tool names are catchable guest errors (`Tool x is not available.`);
   they never emit a call.
3. A receipt is selected by the call's `key`. If none exists, the VM suspends
   at this call and returns `kind: "call"`; it never advances past the missing
   receipt or touches later receipts.
4. The receipt must have the **exact** `name` and **exact** `arguments` string
   (`JSON.stringify` of the argument object, no key sorting). A name or
   argument mismatch is a fatal `kind: "error"`, even if the guest catches the
   thrown error; the run is aborted.
5. If `failed` is `true`, the receipt is consumed and the guest promise rejects
   with a catchable error whose message is `text` (or a default). The text is
   not JSON-parsed.
6. Otherwise the call succeeds with `text` parsed by `JSON.parse` when valid
   JSON, or the raw string when it is not JSON.

## Guest environment

Programs run in strict mode in Psychoscript's interpreter with no ambient I/O
and no Node globals. Available host-provided names are exactly:

- `tools`: namespace of listed tools. Use `tools.foo({...})` or
  `tools["foo"]({...})`. `Object.keys(tools)` lists catalog names. Missing
  names throw a catchable error when called.
- `search(query = "")`: synchronous. Returns a fresh array of
  `{name, description, schema, approval}` entries whose name, description, or
  schema JSON contains `query` (case-insensitive substring; empty string
  returns all tools). `schema` is the parsed JSON object. It consumes no receipt.
- `search({query: "", offset: 0, limit: 8})`: the same filter, with pagination.
  All fields are optional. `offset` counts matching entries, `limit` is 1–25.
  Returns `{items, remaining, next}`; `next` is `null` or an object suitable
  for `search(next)`. Invalid queries or ranges throw a catchable error.
- `console`: inert no-ops. Logs are discarded and never reach stdout.
- `Bun`, `fetch`: convenience shims built in guest JavaScript over `tools`.
  They require the corresponding canonical tool to be listed; otherwise the
  call rejects catchably with "not available" and emits nothing.

The prelude shadows host/Node and nondeterministic names to `undefined`:
`process`, `require`, `module`, `exports`, `global`, `Buffer`,
`__dirname`, `__filename`, and `crypto`. Psychoscript has no `globalThis`,
no `eval`, no usable `Function` constructor, no dynamic `import` of host
modules, no timers, no filesystem/network/process objects, and no prototype
mutation, `Proxy`, or `Reflect`.

### Convenience shims

They call canonical tools only through `tools.<name>({...})`; catalog and
approval policy stay in Blood.

| Guest code | Host calls (in order) | Expected receipt value |
| --- | --- | --- |
| `await Bun.file(path).text()` | `read_file({path})` | JSON `{"text": string}`; returns `text` |
| `await Bun.file(path).json()` | `read_file({path})` | same, then `JSON.parse(text)` |
| `await Bun.file(path).exists()` | `file_exists({path})` | JSON `{"exists": boolean}`; returns boolean |
| `await Bun.file(path).delete()` | `delete_file({path})` | receipt value passed through |
| `await Bun.write(path, data)` | `write_file({path, text: data})` | receipt value passed through; `data` must be a string |
| `new Bun.Glob(pattern).scan()` | `glob({pattern})` on first iteration | JSON `{"paths": string[]}`; async-iterates each string |
| `await fetch(url, init)` | `fetch_url({url, method, body, headers})` | JSON `{"status": number, "text": string}` |

`Bun.Glob.scan()` is a lazy async iterator (`for await (... of ...)`,
`.next()`). Creating it makes no tool call until iteration starts.

`fetch` defaults: `method` is `init.method ?? "GET"`, `body` is
`init.body ?? ""`, `headers` is `init.headers ?? {}`. `method` and `body`
must be strings; `headers` must be an object. It returns a Response-like
object `{status, ok, text(), json()}` where `ok` is `200 <= status < 300`
and `text()`/`json()` are async. `fetch(url, null)` is treated as no init.
Malformed tool results or shim arguments throw catchable errors.

### Time, randomness, and cryptography

The bridge intentionally does not emulate cryptography, a clock, or a random
number generator:

- `crypto` is unavailable (`typeof crypto === "undefined"`). Use host-issued
  identifiers for external operations, not guest-generated values.
- `Math.random()`, `Date.now()`, and `new Date()` are ordinary Psychoscript
  built-ins. Their values are not reproducible across fresh runs. Use a host
  tool when the program needs host-authoritative time, randomness, or IDs.
- Snapshot/resume preserves guest variables, closures, and control flow, not
  fresh host entropy. Stored values such as an ID already placed in a guest
  variable come back unchanged; a later `Math.random()` or `Date.now()` call
  reads the current host engine again.

Guest JavaScript follows Psychoscript 0.22.0: modern strict-mode JS, classes,
async/await, promises, generators/async generators, `for await`, `BigInt`,
`Map`/`Set`, typed arrays, `URL`, `Headers`, `TextEncoder`/`TextDecoder`,
etc. Unsupported features include `eval`, `Function`, `with`, `Proxy`,
`Reflect`, `Symbol()` (only built-in well-known symbols), prototype mutation,
and ES modules/`export`.

## Limits and resource bounds

Defaults in `bridge.mjs` (`LIMITS`):

| Bound | Default | Behavior when exceeded |
| --- | --- | --- |
| Active VM time | `2,000` ms total across resumes | error `Execution timed out after ...` |
| Result text | `1,048,576` bytes | `kind: "error"` if psychoscript reports truncation |
| Value nesting depth | `64` | error/TypeError at host boundary or result |
| stdin request | `8,388,608` bytes | stdin error JSON; no parsing |
| `code` | `262,144` bytes | input error (Tinker Blood also caps at 65,536) |
| Serialized tool arguments | `262,144` bytes | catchable guest error; no call/receipt consumed |
| Snapshot (decoded) | `1,048,576` bytes | input error, or `error` if the state cannot be suspended |
| Error text | `8,192` bytes | truncated with `[truncated]` |
| Receipts / tools | `10,000` / `1,024` entries | input error |

Active VM time is summed across resumes of the same snapshot; waiting while the
host executes a tool does not count. Psychoscript also has fixed caps: strings
at most 2^24 characters, arrays at most 10,000,000 elements, BigInts at most
2^20 − 64 bits, and 10,000 pending promises. It has **no separate VM memory or
step counter**; CPU/memory blowups are bounded by active VM time plus the
caller's Node heap limit. A single pathological regular-expression match runs
in the host engine and cannot be interrupted by the VM timeout, so keep the
caller's process timeout (Tinker uses 10 s) as the hard outer bound.

Snapshot bytes are tied to the exact Psychoscript build (hash of format,
opcodes, prelude, codecs, built-ins) and the host-global shape (`tools`
namespace, `search`). Resuming across a package change, different listed global
names, or malformed bytes returns `kind: "error"`. Recover the matching build
or reconcile any prior effects before starting fresh. Snapshots contain guest
source, state and possibly sensitive tool data. Treat them as code: anyone who
can forge one can steer the resumed guest, though every tool call still goes
through Blood's catalog, approval, and receipts.

## Files

- `bridge.mjs`: request validation, Psychoscript runtime/host bridge, guest
  prelude shims, snapshot encode/decode, limit and error handling. Exports
  `LIMITS`, `runSandbox(input, {limits?})`, and `runFromText(text, {limits?})`.
- `run.mjs`: stdin/stdout CLI; the explicit path Tinker invokes with Node.
- `test/`: `node:test` suites (`bridge.test.mjs`, `features.test.mjs`,
  `cli.test.mjs`) plus `helpers.mjs` (a host-style full-receipts driver).
- `package.json`, `package-lock.json`, `.gitignore`.

## Test coverage

`npm test` covers string/JSON results, framed requests, snapshot calls and
resume, sequential and `Promise.all` multi-call flows with full keyed receipt
history, keyed fresh runs, failed receipts (caught/uncaught), fatal receipt
mismatches, ignored stale keys, revoked tools on snapshot resume, unknown
tools, invalid arguments (no emission/consumption), oversized arguments, input
validation, all Bun/fetch shims and their ungranted/denied and malformed
branches, `search`, unavailable
crypto with ordinary `Date`/`Math` built-ins, snapshot preservation of
guest-captured values, ambient Node/network/filesystem denial, finite loops,
sync/async/microtask runaway bounds, unresolved promises, output/code/snapshot/
depth limits, diagnostic remapping, and CLI subprocess checks using Node
`--max-old-space-size=192` with an empty environment and a secret-bearing
environment to confirm it cannot leak.
