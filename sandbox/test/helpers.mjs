import { runSandbox } from "../bridge.mjs"

export const tool = (name, overrides = {}) => ({
  name,
  description: name.replace(/_/g, " ") + " tool",
  schema: JSON.stringify({ type: "object", properties: {} }),
  approval: false,
  ...overrides,
})

export const TOOLS = [
  tool("echo", { description: "Echo one JSON object", schema: '{"type":"object","properties":{"x":{}}}' }),
  tool("add", { description: "Add a number", schema: '{"type":"object","properties":{"a":{"type":"number"}}}' }),
  tool("read_file", { schema: '{"type":"object","properties":{"path":{"type":"string"}}}' }),
  tool("write_file", { schema: '{"type":"object","properties":{"path":{"type":"string"},"text":{"type":"string"}}}' }),
  tool("file_exists", { schema: '{"type":"object","properties":{"path":{"type":"string"}}}' }),
  tool("delete_file", { schema: '{"type":"object","properties":{"path":{"type":"string"}}}' }),
  tool("glob", { schema: '{"type":"object","properties":{"pattern":{"type":"string"}}}' }),
  tool("fetch_url", { schema: '{"type":"object","properties":{"url":{"type":"string"}}}' }),
]

export const textOf = (value) => {
  if (typeof value === "string") return value
  if (value === undefined) return ""
  return JSON.stringify(value)
}

/**
 * Drives one logical program through calls, passing ALL accumulated receipts and the latest snapshot,
 * the same way the Tinker Blood host does.
 */
export async function drive(options) {
  const {
    code,
    tools = TOOLS,
    handler = null,
    receipts = [],
    snapshot = "",
    limits,
    maxSteps = 64,
  } = options
  const allReceipts = receipts.map((receipt) => ({ ...receipt }))
  let currentSnapshot = snapshot
  const calls = []
  for (let step = 1; step <= maxSteps; step++) {
    const out = await runSandbox({ code, tools, receipts: allReceipts, snapshot: currentSnapshot }, { limits })
    if (out.kind !== "call") {
      return { out, steps: step, calls, receipts: allReceipts, snapshot: currentSnapshot }
    }
    calls.push({ name: out.name, arguments: out.arguments, key: out.key, snapshotLength: out.snapshot.length })
    if (handler === null) throw new Error("Unexpected call: " + JSON.stringify({ name: out.name, arguments: out.arguments }))
    let text
    let failed = false
    try {
      text = textOf(await handler(out, { step, receipts: allReceipts }))
    } catch (error) {
      text = error instanceof Error ? error.message : String(error)
      failed = true
    }
    allReceipts.push({ key: out.key, name: out.name, arguments: out.arguments, text, failed })
    currentSnapshot = out.snapshot
  }
  throw new Error("Drive exceeded " + maxSteps + " steps")
}
