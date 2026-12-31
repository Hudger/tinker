#!/usr/bin/env node
import { LIMITS, runFromText } from "./bridge.mjs"

const emit = (result) => {
  process.stdout.write(JSON.stringify(result) + "\n")
}

// One-shot callers may send pretty-printed JSON. Blood's --frames protocol
// writes one compact JSON request per line and waits for its reply.
async function main(frames) {
  const chunks = []
  let total = 0
  function append(chunk) {
    total += chunk.length
    if (total <= LIMITS.maxInputBytes) chunks.push(chunk)
  }
  async function evaluate() {
    if (total > LIMITS.maxInputBytes) {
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
    emit(await runFromText(text))
  }
  for await (let chunk of process.stdin) {
    if (frames) {
      let end
      while ((end = chunk.indexOf(10)) >= 0) {
        append(chunk.subarray(0, end))
        await evaluate()
        chunks.length = 0
        total = 0
        chunk = chunk.subarray(end + 1)
      }
    }
    if (chunk.length) append(chunk)
  }
  if (!frames) await evaluate()
  else if (total > 0) emit({kind: "error", text: "Invalid input: incomplete frame."})
}

main(process.argv[2] === "--frames").catch(() => {
  emit({ kind: "error", text: "Sandbox error." })
})
