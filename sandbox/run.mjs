#!/usr/bin/env node
import { LIMITS, runFromText } from "./bridge.mjs"

const emit = (result) => {
  process.stdout.write(JSON.stringify(result) + "\n")
}

async function main() {
  const chunks = []
  let total = 0
  let tooLarge = false
  try {
    for await (const chunk of process.stdin) {
      if (tooLarge) continue
      total += chunk.length
      if (total > LIMITS.maxInputBytes) {
        tooLarge = true
        chunks.length = 0
        continue
      }
      chunks.push(chunk)
    }
  } catch {
    emit({ kind: "error", text: "Invalid input: could not read stdin." })
    return
  }
  if (tooLarge) {
    emit({ kind: "error", text: "Invalid input: stdin exceeds the " + LIMITS.maxInputBytes + "-byte limit." })
    return
  }
  let text
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    emit({ kind: "error", text: "Invalid input: stdin is not valid UTF-8." })
    return
  }
  try {
    emit(await runFromText(text))
  } catch {
    emit({ kind: "error", text: "Sandbox error." })
  }
}

main().catch(() => {
  emit({ kind: "error", text: "Sandbox error." })
})
