<!-- readme:header:start -->
[![Tinker: An embeddable agent harness for Blood.](docs/readme/tinker.webp)](docs/readme/tinker.webp)
<!-- readme:header:end -->

# Tinker

Run an agent inside a [Blood](https://github.com/anomalyco/blood) application. Give it tools, pause for human approval and pick up the same job after a restart. Your application decides which tools the model can call and which actions require a person.

[Suite mode](docs/cli.md#restricted-suite-brief) compares Hudger work with Ironbark field signals at the same linked property. Tinker keeps the site keys local. A person can authorize staging a proposal, but only the owner can apply it in Hudger.

[Morning rounds](docs/cli.md#morning-rounds) checks both queues for missed work, links to the exact rows and can track the owner's decision. Scans and receipt checks need no model. See [how we tested it](docs/agent-benchmark.md).

[Dispatch fit](docs/cli.md#dispatch-fit) shows which visits fit a qualified crew's shift, including equipment and travel. An urgent Ironbark alert can change the proposed order. Tinker explains what's held and links to Hudger for review without booking anything. See the [dispatch benchmark](docs/dispatch-benchmark.md).

[Measured estimates](docs/cli.md#measured-estimate) turn a saved Ironbark work sheet into a proposal using rates the owner approved in Hudger. Review held work and prices before staging. Only the owner can apply it to the draft. See the [estimate benchmark](docs/estimate-benchmark.md).

With [Intake](docs/cli.md#intake), Tinker can offer a customer a time in a private web inbox and reserve an estimate call after they confirm. Review each action or authorize a dedicated runner. The model gets no name or phone number. See the [booking tests and comparison](docs/intake-benchmark.md).

[Try it offline](#start-here) · [Embed Tinker](docs/embedding.md) · [Write a plugin](docs/plugins.md) · [CLI guide](docs/cli.md) · [MIT license](LICENSE)

## Start here

The [lawn estimator](examples/main.blood) runs two ways without an API key. Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang 16+ and curl. The second run also needs Node.js 24+ and npm.

```sh
git clone https://github.com/Hudger/tinker.git
cd tinker
blood pkg fetch
mkdir -p target
blood build example.main --dev -o target/demo
target/demo

npm ci --prefix sandbox --ignore-scripts
target/demo sandbox/run.mjs
```

Both runs print **`1200 sq ft`**. A deterministic provider makes the calls reproducible.

| Mode | What the model sees | What the demo does |
| --- | --- | --- |
| Direct | Individual tool schemas | Calls `area` once for a 30 × 40 ft lawn. |
| [Full Code Mode](docs/cli.md#full-code-mode) | One `execute` tool with `search()` and `tools` | Runs JavaScript that adds two rectangles, 20 × 40 and 10 × 40 ft. |

In Full Code Mode, [Psychoscript](sandbox/README.md) pauses at each tool call. Blood checks permissions and supplies the result before the script continues. Here is the loop from the demo:

```js
let sum = 0
for (const width of [20, 10]) {
  sum += await tools.area({ width, length: 40 })
}
return sum
```

## Choose a runner

Use **`tinker.Agent`** for an in-memory conversation. Keep the instance for follow-up prompts. Use **`tinker.native.Persistent`** when a job can outlive the process. It saves the transcript, tool results and suspended script under an owner and session ID. Both use the same [agent loop](core/driver.blood).

For a tool that requires approval, a persistent session can stop and restart at the review step:

```mermaid
flowchart LR
    A[Tool request] --> B[Save pending call]
    B --> C{Human review}
    C -->|Approve| D[Run tool]
    C -->|Deny| E[Record denial]
    D --> F[Save result]
    E --> G[Resume]
```

**A restart is not permission to repeat a write.** If a process exits after dispatch but before recording the result, Tinker reports `NeedsResolution`. Check the external system with the operation key and [record the observed outcome](docs/cli.md#stop-approve-recover) before resuming. Snapshots are plaintext, so keep them in private storage.

## Talk to a model

Build the CLI and inspect the selected model offline:

```sh
blood build tinker_cli.main --dev -o target/tinker
target/tinker model
```

The default is `gpt-6-luna` on OpenAI Responses. Set `OPENAI_API_KEY` in your environment or secret manager before running the following commands. They make live requests and may incur charges. For a local model, gateway or Messages endpoint, see [provider settings](docs/cli.md#other-models-and-endpoints).

```sh
target/tinker agent 'What is 12 times 15?'

export TINKER_HOME="$HOME/.local/state/tinker"
target/tinker persistent estimate42 prompt first 'The lawn measures 30 by 40 feet.'
target/tinker persistent estimate42 prompt second 'How many square feet is that?'
target/tinker persistent estimate42 status
```

`agent` starts fresh on each invocation. The two `persistent` prompts share the session `estimate42` but use different turn IDs. Reuse the latest ID with the same text only when retrying that turn.

## Add your own tools

- **Inside your app:** register a Blood layer and implement the tool handler. The [embedding guide](docs/embedding.md) covers owner identity, permissions, events and storage.
- **As a separate program:** [install the lawn plugin](docs/plugins.md#try-the-example) and run `lawn:area` offline. Plugins can add tools, operator commands and listeners without rebuilding Tinker. Only install trusted executables: they run with your OS permissions, outside the JavaScript sandbox.
- **For files and HTTP:** grant a dedicated directory or an exact origin. Review the [available grants](docs/cli.md#tool-grants) before giving the model access to any data.

## Contributing

After the builds above, run the following from the repository root. The CLI suite exercises the compiled binaries against local HTTP fixtures, with no model key or production account.

```sh
blood check
blood lint
blood test --engine native
npm test --prefix sandbox
blood build lawn.main --dev -o target/lawn
node --test tests/*.test.mjs
```

When reporting a recovery issue, include the phase and reproduction steps, not a session snapshot, API key or customer transcript.

[MIT license](LICENSE)
