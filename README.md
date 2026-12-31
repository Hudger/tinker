<!-- readme:header:start -->
[![Tinker: An embeddable agent harness for Blood.](docs/readme/tinker.webp)](docs/readme/tinker.webp)
<!-- readme:header:end -->

# Tinker

An embeddable agent harness for Blood. Use the same tools, permissions, and model adapters in a short-lived assistant or a resumable job.

The default model is **[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)** (`gpt-6-luna`) on the OpenAI **Responses API**, with a **1,050,000-token context window**.

| Runner | Lifetime | Use it for |
| --- | --- | --- |
| `tinker.Agent` | In memory. Reuse the instance for follow-up prompts. | An app assistant, a test, a one-shot CLI request |
| `tinker.native.Persistent` | Private, versioned snapshots under an owner and session ID | Jobs that need human decisions or must survive a process exit |

Both runners support **Full Code Mode**. The model sees one `execute` tool. Inside it, [Psychoscript](https://github.com/anomalyco/psychoscript) runs JavaScript with `search()` and `tools`. Blood decides which calls exist, who can act, and when to pause. Direct mode exposes the individual tool schemas instead.

**[Installable plugins](docs/plugins.md)** add tools, operator commands and event listeners to either runner without recompiling Tinker. Build with the Blood SDK or implement its JSON lines protocol. In-process Blood layers are also available for apps that want a single binary.

## Start here

Use Blood 0.0.26, Clang 16+, and curl. Full Code Mode also needs Node 24+ and the locked Psychoscript dependencies. Run from this repository:

```sh
blood pkg fetch
npm ci --prefix sandbox --ignore-scripts
mkdir -p target
blood build tinker_cli.main --dev -o target/tinker
target/tinker model
blood build example.main --dev -o target/demo
target/demo
target/demo sandbox/run.mjs
```

Both demos print `1200 sq ft` offline. The first calls a Blood plugin directly. The second runs a JavaScript loop, suspends at each `area` call, and adds the results. See [the complete application](examples/main.blood).

For a compact release binary, use `blood build tinker_cli.main --opt z --lto full -o target/tinker`. Ship Full Code Mode with the matching `sandbox/` directory and its locked dependencies.

### Install your first plugin

Each plugin has a manifest and an executable. Use a private directory and enable only trusted programs: unlike model-written JavaScript, native plugins run with your OS permissions.

```sh
export TINKER_PLUGINS="$(mktemp -d)"
mkdir "$TINKER_PLUGINS/lawn"
blood build lawn.main --dev -o target/lawn
cp target/lawn "$TINKER_PLUGINS/lawn/plugin"
cp examples/lawn/plugin.json "$TINKER_PLUGINS/lawn/"
target/tinker plugins
export TINKER_ENABLE=lawn
target/tinker command lawn:area '{"width":30,"length":40}'
```

The command prints `1200` offline. With a model configured, `lawn_area` is now available in direct and Full Code Mode. Tool calls require approval unless both the plugin and host opt in to automatic execution. See [the SDK guide](docs/plugins.md) for dependency ordering, listener priorities, vetoes, private state, and publishing `lawn:measured` to another plugin.

### Talk to a model

Set `OPENAI_API_KEY` in your environment or secret manager. No model, protocol, or URL configuration is required for Luna. `target/tinker model` shows the selected profile offline, without printing credentials or calling the provider.

```sh
target/tinker agent 'What is 12 times 15?'

export TINKER_HOME="$HOME/.local/state/tinker"
target/tinker persistent estimate42 prompt first 'Remember: the lawn measures 30 by 40 feet.'
target/tinker persistent estimate42 prompt second 'How many square feet is that?'
target/tinker persistent estimate42 status
```

`agent` starts fresh on each CLI invocation. Persistent prompts take a caller-chosen turn ID; reuse it and the same text to retry the latest prompt. Use a new ID for the next turn. `resume` takes no prompt. IDs use 1–64 ASCII letters, digits, `_` or `-`.

| Luna limit | Tokens per request |
| --- | ---: |
| Context window | 1,050,000 |
| Maximum input | 922,000 |
| Maximum output, including reasoning | 128,000 |

The provider counts tokens and enforces the window. Tinker sends the conversation and tools without silently dropping older turns. `TINKER_MAX_TOKENS` controls **output**, not context. Set it to `8192` for a smaller reply budget. The CLI defaults to 128,000 for Luna and 4,096 for other models. `0` omits the output cap on OpenAI-compatible endpoints. `persistent … status` reports the saved profile and cumulative session usage, not the number of tokens in the current request.

### Other models and endpoints

Set `TINKER_URL` to the complete endpoint including the route and any API version. `TINKER_PROTOCOL` overrides route detection. Without it, `/chat` and `/chat/completions` select Chat Completions, `/messages` selects Messages, and other routes use Responses. For example, with a compatible local server:

```sh
TINKER_PROTOCOL=chat TINKER_MODEL=your-local-model \
  TINKER_URL=http://127.0.0.1:11434/v1/chat/completions \
  target/tinker agent 'What is 12 times 15?'
```

| `TINKER_PROTOCOL` | Example URL | Default authentication when `TINKER_API_KEY` is set |
| --- | --- | --- |
| `responses` (default) | `https://api.openai.com/v1/responses` | Bearer; stateless input with `store:false` |
| `chat` | `https://api.openai.com/v1/chat/completions` | Bearer |
| `messages` | `https://api.anthropic.com/v1/messages` | `x-api-key` and `anthropic-version: 2023-06-01` |

`TINKER_API_KEY` takes precedence. Tinker uses `OPENAI_API_KEY` only for the two exact OpenAI URLs above, never as a fallback for gateways. For Messages, set both `TINKER_MODEL` and `TINKER_URL`. Luna's optional Chat Completions mode uses `reasoning_effort: "none"` with tools. Responses keeps the provider's default reasoning behavior.

`TINKER_HEADERS` is a JSON array of `{name,value}` overrides, useful for gateways. `TINKER_SYSTEM` sets instructions. `TINKER_MODE=direct` disables Code Mode and needs no Node installation. Full mode is the CLI default; the library defaults to `.Direct` until the host installs an engine.

**Upgrading an existing session?** Keep the original protocol, endpoint, model and output cap. For an older Chat gateway without a conventional path, explicitly set `TINKER_PROTOCOL=chat`. A changed definition returns `Conflict` instead of switching providers mid-turn.

Adapters use non-streaming JSON for text, multiple function calls, results, and token counts. Use a tool-capable model for tools. Streaming-only endpoints, images, and vendor-specific reasoning history are not implemented. The native transport uses system TLS, HTTPS or loopback HTTP, no redirects or proxies, an 8 MiB body limit, and a 120-second default timeout. For a trusted private model server only, `TINKER_ALLOW_HTTP=1` permits non-loopback HTTP; credentials and prompts then travel unencrypted. Apps can also use the pure codecs with their own transport.

## Full Code Mode

A model supplies `{"code":"..."}`. The code is an async function body with an explicit return. For example, in a host with the `estimating` plugin:

```js
const catalog = search("area")
if (!catalog.length) return "No area tool"
const sizes = await Promise.all([20, 10].map(width => tools.area({width, length: 40})))
return sizes.reduce((sum, size) => sum + size, 0)
```

Run `return search()` to inspect names, descriptions, schemas, and approval flags. A call takes one JSON object. JSON results become values; other text stays text. Failed calls throw catchable errors. The interpreter has no ambient shell, app credentials, or host filesystem. The optional `Bun` and `fetch` helpers use the same approved tool path. `Promise.all` is supported; the host dispatches effects serially.

The model gets a short list of available names, not the full schemas. For a large catalog, `const page = search({query: "file", limit: 8})` returns `{items, remaining, next}`. Use `search(page.next)` while `next` is non-null. Both forms search the entire authorized catalog, including names omitted from the preview.

Automatic calls in one script can reuse one Node process. Each step still restores a fresh VM from Blood's snapshot. Tinker releases the worker at approval, completion, or run exit. A lost worker doesn't erase a persistent session: use `resume` to continue from the last committed receipt.

| Opt-in grant | Tools and limits |
| --- | --- |
| `TINKER_FILES=/absolute/dedicated/directory` | `read_file`, `file_exists`, `glob`. Relative paths, non-hidden regular files, UTF-8, 1 MiB reads. `Bun.file(path).text()`, `.json()`, `.exists()`, `new Bun.Glob("**/*.txt").scan()`. |
| Also `TINKER_WRITE=1` | `write_file` / `Bun.write(path,text)` and `delete_file` / `Bun.file(path).delete()`. Single files in existing folders; each call needs approval. |
| `TINKER_ORIGIN=https://api.example.org` | `fetch_url` / `fetch`: exact origin, GET or POST, text body, Accept and Content-Type only. Each request needs approval. |
| `HUDGER_AGENT_TOKEN` | Discover the current grant at Hudger's authenticated MCP server. Read-only by default. See [Hudger integration](docs/embedding.md#hudger-mcp). |

Use a dedicated private files directory controlled exclusively by the host, separate from the executable, runtime, credentials, and checkpoint directory. Do not let other processes swap directories or links under it during a run. Tool outputs may be sent to the model. Only grant data the provider is allowed to see. Set `TINKER_ENGINE` to an absolute, trusted `sandbox/run.mjs` when relocating the binary; otherwise the CLI looks one directory above the binary directory.

## Stop, approve, recover

A persistent run returns the answer or a JSON status. On approval, review the exact `tool` and `arguments`. Pass the returned `key`, not the model's call ID:

```sh
target/tinker persistent estimate42 approve "$KEY"   # or: deny "$KEY"
target/tinker persistent estimate42 resume
target/tinker persistent estimate42 cancel
```

The persistent CLI records `deny`, `resolve`, `reject`, and `cancel` locally without needing model credentials or a working MCP grant. Use `resume` to continue after a denial or reconciliation. Approving and resuming always recheck the live configuration. The ephemeral CLI asks for `approve` on stdin. In an application, feed a trusted human decision back through the typed command; don't give these operations to the model.

- A provider attempt is recorded before dispatch. Explicit resume can repeat an interrupted model request and may incur another charge. Default limits: 3 attempts per request, 16 model rounds and 32 calls per turn (including nested calls). The native adapter automatically retries throttling and service unavailability, not timeouts.
- Before a tool effect, Tinker saves the call and any suspended VM. A completed result and plugin state are saved together. A crash in between yields `NeedsResolution`, **not** an automatic retry. Inspect the external system using the operation key. Supply the observed result with `resolve KEY 'result'` or the observed failure with `reject KEY 'reason'`, after `persistent SESSION`. This is not an exactly-once guarantee for external systems.
- `Busy` means another writer holds the session lock. `Conflict` covers stale decisions, a different active turn, or changed configuration. `Limit` requires stopping or starting a new turn after cancellation. Storage errors require reloading the last checkpoint. Never patch snapshots to force a resume.
- Snapshots are plaintext with owner/session checks and a corruption checksum, not a trust boundary. Use private local storage with stable file locking, rename and fsync. Keep the same model, routing, plugin contracts and Psychoscript build when resuming. There is no background daemon: the host drives each run.

## Embed and verify

See [embedding, extensions, and storage](docs/embedding.md) and the [Psychoscript binding](sandbox/README.md). To run all checks after the builds above:

```sh
blood check
blood lint
blood test --engine native
npm test --prefix sandbox
blood build lawn.main --dev -o target/lawn
node --test tests/*.test.mjs
```

The CLI tests use a local protocol fixture, real curl, the compiled Blood binary, the actual interpreter, and fresh storage. No production grant or model key is required.
