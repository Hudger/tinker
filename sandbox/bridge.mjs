import { Host, Runtime, fromBytes, toBytes } from "psychoscript"

export const LIMITS = Object.freeze({
  timeoutMs: 2_000,
  maxOutputBytes: 1_048_576,
  maxValueDepth: 64,
  maxInputBytes: 8 * 1024 * 1024,
  maxCodeBytes: 256 * 1024,
  maxArgumentBytes: 256 * 1024,
  maxSnapshotBytes: 1_048_576,
  maxErrorBytes: 8 * 1024,
  maxReceipts: 10_000,
  maxTools: 1_024,
})

const RUN_ID = "run"
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const utf8 = new TextEncoder()

// One line, so user line N is wrapped line N + 1.
const PRELUDE_HEAD = String.raw`return await (async function() {
  const crypto = undefined;
  const console = {
    log() {}, info() {}, warn() {}, error() {}, debug() {}, trace() {}, dir() {}, table() {},
    assert() {}, time() {}, timeEnd() {}, group() {}, groupEnd() {},
  };
  const Buffer = undefined;
  const process = undefined;
  const require = undefined;
  const module = undefined;
  const exports = undefined;
  const global = undefined;
  const __dirname = undefined;
  const __filename = undefined;
  function __readFileText(result) {
    if (result === null || typeof result !== "object" || typeof result.text !== "string") {
      throw new Error("read_file returned an invalid result; expected {text: string}.");
    }
    return result.text;
  }
  const Bun = {
    file(path) {
      if (typeof path !== "string") throw new TypeError("Bun.file(path) requires a string path.");
      return {
        async text() { return __readFileText(await tools.read_file({ path })); },
        async json() { return JSON.parse(__readFileText(await tools.read_file({ path }))); },
        async exists() {
          const result = await tools.file_exists({ path });
          if (result === null || typeof result !== "object" || typeof result.exists !== "boolean") {
            throw new Error("file_exists returned an invalid result; expected {exists: boolean}.");
          }
          return result.exists;
        },
        async delete() { return await tools.delete_file({ path }); },
      };
    },
    async write(path, data) {
      if (typeof path !== "string") throw new TypeError("Bun.write(path, data) requires a string path.");
      if (typeof data !== "string") throw new TypeError("Bun.write(path, data) supports string data only.");
      return await tools.write_file({ path, text: data });
    },
    Glob: class {
      constructor(pattern) {
        if (typeof pattern !== "string") throw new TypeError("new Bun.Glob(pattern) requires a string pattern.");
        this.pattern = pattern;
      }
      async *scan() {
        const result = await tools.glob({ pattern: this.pattern });
        if (result === null || typeof result !== "object" || !Array.isArray(result.paths)) {
          throw new Error("glob returned an invalid result; expected {paths: string[]}.");
        }
        for (const path of result.paths) {
          if (typeof path !== "string") throw new Error("glob returned a non-string path.");
          yield path;
        }
      }
    },
  };
  async function fetch(url, init) {
    if (typeof url !== "string") throw new TypeError("fetch(url, init) requires a string URL.");
    const options = init === undefined || init === null ? {} : init;
    if (typeof options !== "object" || Array.isArray(options)) throw new TypeError("fetch init must be an object.");
    const method = options.method === undefined ? "GET" : options.method;
    if (typeof method !== "string") throw new TypeError("fetch init.method must be a string.");
    const body = options.body === undefined ? "" : options.body;
    if (typeof body !== "string") throw new TypeError("fetch init.body must be a string.");
    const headers = options.headers === undefined ? {} : options.headers;
    if (headers === null || typeof headers !== "object" || Array.isArray(headers)) {
      throw new TypeError("fetch init.headers must be an object.");
    }
    const result = await tools.fetch_url({ url, method, body, headers });
    if (result === null || typeof result !== "object" || typeof result.status !== "number" || typeof result.text !== "string") {
      throw new Error("fetch_url returned an invalid result; expected {status: number, text: string}.");
    }
    const status = result.status;
    const text = result.text;
    return {
      status,
      ok: status >= 200 && status < 300,
      async text() { return text; },
      async json() { return JSON.parse(text); },
    };
  }
  return await (async function() {
`.replace(/\n/g, " ")

const PRELUDE_TAIL = String.raw`
  })();
})();`

class InputError extends Error {}

const byteLength = (text) => utf8.encode(text).byteLength

function boundText(text, maxBytes) {
  if (typeof text !== "string") return ""
  if (byteLength(text) <= maxBytes) return text
  const bytes = Buffer.from(text, "utf8").subarray(0, maxBytes)
  const cut = new TextDecoder("utf-8").decode(bytes).replace(/\uFFFD+$/, "")
  return cut + "\n[truncated]"
}

function shortText(text, max = 160) {
  const value = String(text)
  return value.length <= max ? value : value.slice(0, max) + "..."
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isPlainObject(value) {
  if (!isObject(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function decodeBase64Strict(text, label) {
  if (typeof text !== "string") throw new InputError(label + " must be a string.")
  if (text.length === 0) return new Uint8Array(0)
  if (text.length % 4 !== 0 || !BASE64.test(text)) throw new InputError(label + " is not valid base64.")
  const bytes = Buffer.from(text, "base64")
  if (bytes.toString("base64") !== text) throw new InputError(label + " is not canonical base64.")
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function validateInput(raw, limits) {
  if (!isObject(raw)) throw new InputError("Input must be a JSON object.")
  const { code, tools, receipts, snapshot } = raw
  if (typeof code !== "string") throw new InputError("code must be a string.")
  if (byteLength(code) > limits.maxCodeBytes) throw new InputError("code exceeds the " + limits.maxCodeBytes + "-byte limit.")
  if (!Array.isArray(tools)) throw new InputError("tools must be an array.")
  if (tools.length > limits.maxTools) throw new InputError("tools exceeds the " + limits.maxTools + "-entry limit.")
  if (!Array.isArray(receipts)) throw new InputError("receipts must be an array.")
  if (receipts.length > limits.maxReceipts) throw new InputError("receipts exceeds the " + limits.maxReceipts + "-entry limit.")
  if (snapshot !== undefined && typeof snapshot !== "string") throw new InputError("snapshot must be a string when present.")

  let snapshotBytes = new Uint8Array(0)
  if (typeof snapshot === "string" && snapshot.length > 0) {
    if (snapshot.length > Math.ceil(limits.maxSnapshotBytes / 3) * 4) {
      throw new InputError("snapshot exceeds the " + limits.maxSnapshotBytes + "-byte limit.")
    }
    snapshotBytes = decodeBase64Strict(snapshot, "snapshot")
    if (snapshotBytes.byteLength > limits.maxSnapshotBytes) {
      throw new InputError("snapshot exceeds the " + limits.maxSnapshotBytes + "-byte limit.")
    }
  }

  const toolList = []
  const names = new Set()
  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i]
    if (!isObject(tool)) throw new InputError("tools[" + i + "] must be an object.")
    if (typeof tool.name !== "string" || tool.name.length === 0 || tool.name.length > 256 || tool.name.includes("\0")) {
      throw new InputError("tools[" + i + "].name must be a non-empty string of at most 256 characters.")
    }
    if (names.has(tool.name)) throw new InputError("Duplicate tool name: " + shortText(tool.name, 80) + ".")
    if (typeof tool.description !== "string") throw new InputError("tools[" + i + "].description must be a string.")
    if (typeof tool.schema !== "string") throw new InputError("tools[" + i + "].schema must be a JSON object string.")
    if (typeof tool.approval !== "boolean") throw new InputError("tools[" + i + "].approval must be a boolean.")
    let schema
    try {
      schema = JSON.parse(tool.schema)
    } catch {
      throw new InputError("tools[" + i + "].schema is not valid JSON.")
    }
    if (!isObject(schema)) throw new InputError("tools[" + i + "].schema must decode to a JSON object.")
    names.add(tool.name)
    const searchable = (tool.name + "\n" + tool.description + "\n" + JSON.stringify(schema)).toLowerCase()
    toolList.push({ name: tool.name, description: tool.description, schema, approval: tool.approval, searchable })
  }

  const receiptList = []
  const keys = new Set()
  for (let i = 0; i < receipts.length; i++) {
    const receipt = receipts[i]
    if (!isObject(receipt)) throw new InputError("receipts[" + i + "] must be an object.")
    if (typeof receipt.name !== "string" || receipt.name.length === 0) {
      throw new InputError("receipts[" + i + "].name must be a non-empty string.")
    }
    if (typeof receipt.arguments !== "string") throw new InputError("receipts[" + i + "].arguments must be a string.")
    let parsed
    try {
      parsed = JSON.parse(receipt.arguments)
    } catch {
      throw new InputError("receipts[" + i + "].arguments is not valid JSON.")
    }
    if (!isObject(parsed)) throw new InputError("receipts[" + i + "].arguments must decode to a JSON object.")
    if (typeof receipt.text !== "string") throw new InputError("receipts[" + i + "].text must be a string.")
    if (typeof receipt.failed !== "boolean") throw new InputError("receipts[" + i + "].failed must be a boolean.")
    if (typeof receipt.key !== "string" || receipt.key.length === 0) {
      throw new InputError("receipts[" + i + "].key must be a non-empty string.")
    }
    if (keys.has(receipt.key)) throw new InputError("Duplicate receipt key: " + shortText(receipt.key, 80) + ".")
    keys.add(receipt.key)
    receiptList.push({ name: receipt.name, arguments: receipt.arguments, text: receipt.text, failed: receipt.failed, key: receipt.key })
  }

  return { code, tools: toolList, receipts: receiptList, snapshotBytes }
}

function prepareReceipts(receiptList) {
  return new Map(receiptList.map((receipt) => [receipt.key, { ...receipt, used: false }]))
}

function takeReceipt(store, key) {
  const receipt = store.get(key)
  if (receipt === undefined) return { status: "missing" }
  if (receipt.used) return { status: "fatal", message: "Receipt for key " + shortText(key, 80) + " was already consumed." }
  receipt.used = true
  return { status: "found", receipt }
}

function parseReceiptValue(text) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function serializeArguments(args) {
  if (!Array.isArray(args) || args.length !== 1) {
    throw new Error("Tool calls require exactly one argument, a JSON object.")
  }
  const value = args[0]
  if (!isPlainObject(value)) {
    throw new Error("Tool arguments must be a JSON object.")
  }
  let serialized
  try {
    serialized = JSON.stringify(value)
  } catch {
    throw new Error("Tool arguments could not be serialized as JSON.")
  }
  if (typeof serialized !== "string" || !serialized.startsWith("{") || !serialized.endsWith("}")) {
    throw new Error("Tool arguments must serialize to a JSON object.")
  }
  return serialized
}

function makeGlobals(bridge, tools) {
  const names = tools.map((tool) => tool.name)
  const handlers = new Map()
  for (const tool of tools) {
    handlers.set(tool.name, Host.fn((args, call) => bridge.invoke(tool.name, args, call), { type: "async", idempotent: true }))
  }
  const toolsNamespace = Host.namespace({
    keys: (path) => (path.length === 0 ? names : []),
    resolve: (path) => {
      if (path.length === 1) {
        const found = handlers.get(path[0])
        if (found !== undefined) return found
      }
      return Host.missing("Tool " + path.join(".") + " is not available.", names.slice(0, 8))
    },
  })
  const searchFn = Host.fn(
    (args) => {
      const page = isPlainObject(args[0]) ? args[0] : undefined
      const query = page ? (page.query ?? "") : (args[0] === undefined ? "" : args[0])
      if (typeof query !== "string") throw Host.fail("InvalidArguments", "search requires a string query.")
      const offset = page?.offset ?? 0
      const limit = page ? (page.limit ?? 8) : tools.length
      if (page && (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 25)) {
        throw Host.fail("InvalidArguments", "Use a nonnegative offset and a limit of 1–25.")
      }
      const needle = query.toLowerCase()
      const items = []
      let count = 0
      for (const tool of tools) {
        if (needle.length === 0 || tool.searchable.includes(needle)) {
          if (count++ < offset || items.length >= limit) continue
          items.push({ name: tool.name, description: tool.description, schema: tool.schema, approval: tool.approval })
        }
      }
      if (!page) return items
      const remaining = Math.max(0, count - offset - items.length)
      return { items, remaining, next: remaining ? { query, limit, offset: offset + items.length } : null }
    },
    { type: "sync" },
  )
  return { tools: toolsNamespace, search: searchFn }
}

function buildProgramSource(code) {
  return PRELUDE_HEAD + "\n" + code + PRELUDE_TAIL
}

// The guest source is wrapped after one prelude line. Map diagnostics back to user lines and drop wrapper frames.
function normalizeDiagnosticMessage(message) {
  const lines = message.split("\n")
  const kept = []
  for (const line of lines) {
    const frame = /^(\s+at\s+.*?)(?:\(<program>:(\d+):(\d+)\)|<program>:(\d+):(\d+))\s*$/.exec(line)
    if (frame !== null) {
      const wrappedLine = Number(frame[2] ?? frame[4])
      const column = frame[3] ?? frame[5]
      if (wrappedLine <= 1) continue
      kept.push(frame[1] + "(line " + (wrappedLine - 1) + ":" + column + ")")
      continue
    }
    const codeFrame = /^(\s*)(>?)\s*(\d+) \|(.*)$/.exec(line)
    if (codeFrame !== null) {
      const wrappedLine = Number(codeFrame[3])
      if (wrappedLine <= 1) continue
      kept.push(codeFrame[1] + codeFrame[2] + (codeFrame[2] === ">" ? " " : "  ") + (wrappedLine - 1) + " |" + codeFrame[4])
      continue
    }
    kept.push(line)
  }
  return kept.join("\n").trim()
}

function errorText(error) {
  if (typeof error === "string") return error
  if (isObject(error)) {
    const parts = []
    if (typeof error.message === "string" && error.message.length > 0) parts.push(normalizeDiagnosticMessage(error.message))
    if (Array.isArray(error.suggestions) && error.suggestions.length > 0) {
      parts.push("Suggestions: " + error.suggestions.map((item) => String(item)).join(", "))
    }
    if (parts.length > 0) return parts.filter((part) => part.length > 0).join("\n")
    if (typeof error.kind === "string") return error.kind
  }
  try {
    return String(error)
  } catch {
    return "Unknown sandbox error."
  }
}

function textOutcomeFromResult(result, limits) {
  if (!result.ok) {
    return { kind: "error", text: boundText(errorText(result.error), limits.maxErrorBytes) }
  }
  if (result.truncated) {
    return { kind: "error", text: "Result exceeds the " + limits.maxOutputBytes + "-byte output limit." }
  }
  const value = result.value
  let text
  if (typeof value === "string") {
    text = value
  } else {
    try {
      text = JSON.stringify(value)
    } catch {
      return { kind: "error", text: "Result could not be serialized to JSON." }
    }
    if (typeof text !== "string") text = "null"
  }
  if (byteLength(text) > limits.maxOutputBytes) {
    return { kind: "error", text: "Result exceeds the " + limits.maxOutputBytes + "-byte output limit." }
  }
  return { kind: "done", text }
}

export async function runSandbox(rawInput, options = {}) {
  const limits = { ...LIMITS, ...(options.limits ?? {}) }
  for (const key of ["timeoutMs", "maxOutputBytes", "maxValueDepth", "maxInputBytes", "maxCodeBytes", "maxArgumentBytes", "maxSnapshotBytes", "maxErrorBytes", "maxReceipts", "maxTools"]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0) {
      return { kind: "error", text: "Invalid sandbox limit: " + key + "." }
    }
  }
  if (limits.maxValueDepth > 256) return { kind: "error", text: "Invalid sandbox limit: maxValueDepth must be at most 256." }

  let input
  try {
    input = validateInput(rawInput, limits)
  } catch (error) {
    if (error instanceof InputError) return { kind: "error", text: boundText("Invalid input: " + error.message, limits.maxErrorBytes) }
    return { kind: "error", text: "Invalid input." }
  }

  let missingResolve
  const missingSignal = new Promise((resolve) => { missingResolve = resolve })
  let signalled = false
  const controller = new AbortController()
  const bridge = {
    pendingCall: null,
    fatal: null,
    store: prepareReceipts(input.receipts),
    invoke(name, args, call) {
      if (bridge.fatal !== null) {
        throw Host.fail("ProtocolError", bridge.fatal)
      }
      let serialized
      try {
        serialized = serializeArguments(args)
      } catch (error) {
        throw Host.fail("InvalidArguments", error.message)
      }
      if (byteLength(serialized) > limits.maxArgumentBytes) {
        throw Host.fail("InvalidArguments", "Tool arguments exceed the " + limits.maxArgumentBytes + "-byte limit.")
      }
      if (bridge.pendingCall !== null) {
        return new Promise(() => {})
      }
      const key = call.key
      const found = takeReceipt(bridge.store, key)
      if (found.status === "missing") {
        bridge.pendingCall = { name, arguments: serialized, key }
        if (!signalled) {
          signalled = true
          missingResolve()
        }
        return new Promise(() => {})
      }
      if (found.status === "fatal") {
        bridge.fatal = found.message
        controller.abort()
        throw Host.fail("ProtocolError", found.message)
      }
      const receipt = found.receipt
      if (receipt.name !== name || receipt.arguments !== serialized) {
        const message = "Receipt mismatch for " + shortText(key, 80) + ": expected " + shortText(name, 60) + " with " + shortText(serialized, 160) +
          ", received " + shortText(receipt.name, 60) + " with " + shortText(receipt.arguments, 160) + "."
        bridge.fatal = message
        controller.abort()
        throw Host.fail("ReceiptMismatch", message)
      }
      if (receipt.failed) {
        throw Host.fail("ToolFailed", receipt.text.length > 0 ? receipt.text : "Tool " + name + " failed.")
      }
      return parseReceiptValue(receipt.text)
    },
  }

  let runtime
  try {
    runtime = Runtime.make({
      limits: {
        timeoutMs: limits.timeoutMs,
        maxOutputBytes: limits.maxOutputBytes,
        maxValueDepth: limits.maxValueDepth,
      },
      reuse: false,
      globals: () => makeGlobals(bridge, input.tools),
    })
  } catch (error) {
    return { kind: "error", text: boundText("Sandbox setup failed: " + errorText(error), limits.maxErrorBytes) }
  }

  try {
    let program
    try {
      program = input.snapshotBytes.byteLength > 0
        ? runtime.resume(input.snapshotBytes)
        : runtime.program(buildProgramSource(input.code), { runId: RUN_ID })
    } catch (error) {
      if (bridge.fatal !== null) return { kind: "error", text: boundText(bridge.fatal, limits.maxErrorBytes) }
      return { kind: "error", text: boundText(errorText(error), limits.maxErrorBytes) }
    }

    const running = program.run({ signal: controller.signal }).then(
      (outcome) => ({ tag: "outcome", outcome }),
      (error) => ({ tag: "reject", error }),
    )

    const first = await Promise.race([
      running,
      missingSignal.then(() => ({ tag: "missing" })),
    ])

    let outcome
    if (first.tag === "missing") {
      let suspended
      try {
        suspended = await program.suspend({ maxBytes: limits.maxSnapshotBytes })
      } catch (error) {
        if (bridge.fatal === null) bridge.fatal = errorText(error)
        controller.abort()
        await running
        return { kind: "error", text: boundText("Could not suspend sandbox: " + (bridge.fatal ?? "unknown error"), limits.maxErrorBytes) }
      }
      const settled = await running
      if (bridge.fatal !== null) return { kind: "error", text: boundText(bridge.fatal, limits.maxErrorBytes) }
      if (settled.tag === "reject") {
        return { kind: "error", text: boundText("Could not suspend sandbox: " + errorText(settled.error), limits.maxErrorBytes) }
      }
      outcome = suspended
    } else if (first.tag === "reject") {
      if (bridge.fatal !== null) return { kind: "error", text: boundText(bridge.fatal, limits.maxErrorBytes) }
      return { kind: "error", text: boundText(errorText(first.error), limits.maxErrorBytes) }
    } else {
      outcome = first.outcome
    }

    if (bridge.fatal !== null) {
      return { kind: "error", text: boundText(bridge.fatal, limits.maxErrorBytes) }
    }
    if (outcome !== null && typeof outcome === "object" && outcome.ok === "suspended") {
      if (bridge.pendingCall === null) {
        return { kind: "error", text: "Sandbox suspended without a pending tool call." }
      }
      let bytes
      try {
        bytes = toBytes(outcome.state)
      } catch (error) {
        return { kind: "error", text: boundText("Could not encode sandbox snapshot: " + errorText(error), limits.maxErrorBytes) }
      }
      if (bytes.byteLength > limits.maxSnapshotBytes) {
        return { kind: "error", text: "Sandbox snapshot exceeds the " + limits.maxSnapshotBytes + "-byte limit." }
      }
      const snapshot = Buffer.from(bytes).toString("base64")
      return {
        kind: "call",
        name: bridge.pendingCall.name,
        arguments: bridge.pendingCall.arguments,
        key: bridge.pendingCall.key,
        snapshot,
      }
    }
    return textOutcomeFromResult(outcome, limits)
  } catch (error) {
    if (bridge.fatal !== null) return { kind: "error", text: boundText(bridge.fatal, limits.maxErrorBytes) }
    return { kind: "error", text: boundText("Sandbox error: " + errorText(error), limits.maxErrorBytes) }
  }
}

export function runFromText(text, options = {}) {
  const limits = { ...LIMITS, ...(options.limits ?? {}) }
  if (typeof text !== "string") return Promise.resolve({ kind: "error", text: "Invalid input: stdin must be UTF-8 JSON text." })
  if (byteLength(text) > limits.maxInputBytes) {
    return Promise.resolve({ kind: "error", text: "Invalid input: stdin exceeds the " + limits.maxInputBytes + "-byte limit." })
  }
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return Promise.resolve({ kind: "error", text: "Invalid input: stdin is not valid JSON." })
  }
  return runSandbox(raw, options)
}
