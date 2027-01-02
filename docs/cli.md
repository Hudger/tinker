# Tinker CLI

[Build and run](../README.md#start-here) · [Endpoints](#other-models-and-endpoints) · [Full Code Mode](#full-code-mode) · [Tool grants](#tool-grants) · [Recovery](#stop-approve-recover)

Run `target/tinker --help` for the command list. For a compact release binary, use `blood build tinker_cli.main --opt z --lto full -o target/tinker`. Ship Full Code Mode with the matching `sandbox/` directory and its locked dependencies.

## Model and session settings

The default is [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) (`gpt-6-luna`) on OpenAI Responses. Set `OPENAI_API_KEY` in your environment or secret manager. No model, protocol, or URL configuration is required for Luna. `target/tinker model` shows the selected profile offline, without printing credentials or calling the provider.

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

The provider counts tokens and enforces the window. Tinker sends the conversation and tools without silently dropping older turns. `TINKER_MAX_TOKENS` controls **output**, not context. Set it to `8192` for a smaller reply budget. The CLI defaults to 128,000 for Luna on Responses or Chat Completions and 4,096 for all other configurations, including Messages. `0` omits the output cap on OpenAI-compatible endpoints. `persistent … status` reports the saved profile and cumulative session usage, not the number of tokens in the current request.

## Other models and endpoints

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
| `chat` (OpenRouter) | `https://openrouter.ai/api/v1/chat/completions` | Bearer; `OPENROUTER_API_KEY` only for this exact URL |
| `messages` | `https://api.anthropic.com/v1/messages` | `x-api-key` and `anthropic-version: 2023-06-01` |

`TINKER_API_KEY` takes precedence. Tinker uses `OPENAI_API_KEY` only for the two exact OpenAI URLs above and `OPENROUTER_API_KEY` only for the exact OpenRouter Chat URL, never as fallbacks for gateways or other providers. For Messages, set both `TINKER_MODEL` and `TINKER_URL`. Luna's optional Chat Completions mode uses `reasoning_effort: "none"` with tools. Responses keeps the provider's default reasoning behavior.

For any model on the OpenRouter Chat route, set `TINKER_MODEL` to that model's id and `TINKER_MAX_TOKENS` to the output budget you want for it. Set `OPENROUTER_API_KEY` in your environment; it is used only for the exact URL below, and `HTTP-Referer`/`X-Title` are not set by default — supply them via `TINKER_HEADERS` if wanted:

```sh
export OPENROUTER_API_KEY=...
TINKER_URL=https://openrouter.ai/api/v1/chat/completions \
TINKER_MODEL=vendor/model \
TINKER_MAX_TOKENS=2048 \
TINKER_HEADERS='[{"name":"HTTP-Referer","value":"https://example.com"},{"name":"X-Title","value":"Tinker"}]' \
  target/tinker agent 'What is 12 times 15?'
```

Use any other model id and budget the same way on the same route — for example, `TINKER_MODEL=vendor/other-model` with `TINKER_MAX_TOKENS=4096`.

`target/tinker model` with the same `TINKER_URL`/`TINKER_MODEL`/`TINKER_MAX_TOKENS` shows the selected Chat profile offline, without a key or a network call.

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

## Tool grants

### Intake

`target/tinker intake [--json]` reads the next intake action without a model.
Set `HUDGER_AGENT_TOKEN` privately to the owner's 24-hour **Intake agent**
grant from Hudger Account. This takes the owner's one agent slot. The
Worker needs migration `0030` and a Crew fit shift with the `callback`
skill for the day in question. `HUDGER_MCP_URL` follows
the same production-or-loopback restrictions as suite mode. Both output modes
return the same minimized JSON: action, version, date, clock, minutes and reason.
No property or contact details are sent to a model.

After a human reviews the action, `target/tinker intake --advance VERSION`
checks the live grant and refreshes the action before making one request. The
version must still match. The Worker separately enforces the owner grant and
customer confirmation. An offer appears in the private inbox, a booking
reserves a real 30-minute call, and a handoff ends automation. No SMS,
email or phone call is sent by Tinker. An interrupted or
malformed advance response may represent a completed write: investigate in
Hudger before taking any further action, rather than retrying blindly.

For a persistent model session set `TINKER_INTAKE=1`. Its catalog contains only
`get_intake_action({})`. Set `TINKER_HUDGER_WRITES=1` to additionally expose
`advance_intake({version})`, which pauses for human approval. Approval checks
the grant and refreshes the action again. A changed token or endpoint requires a
new session; an uncertain write enters `NeedsResolution` and is not replayed.
Intake rejects suite, rounds, dispatch, estimate, file and network modes rather
than combining their tools. Protect the persistent checkpoint directory.

For unattended scheduling, start a dedicated process with the intake grant:

```sh
TINKER_INTAKE=1 TINKER_HUDGER_WRITES=1 target/tinker intake serve 15
```

This command grants standing approval to advance **one eligible action per
scan** without a model. It does not override customer consent or confirm an
offer for them. The interval is 5–300 seconds. Output is one JSON state per
transition (`offered`, `booked`, `human`) plus `idle` on entering an empty
queue. Keep one runner per token. Stop it before rotating the grant. A stale
version, revoked grant, failed request or unexpected receipt stops the
process. Inspect the Callback desk before restarting. Do not auto-restart
on failure. See [tested behavior and limitations](intake-benchmark.md).

### Other tool grants

| Opt-in grant | Tools and limits |
| --- | --- |
| `TINKER_FILES=/absolute/dedicated/directory` | `read_file`, `file_exists`, `glob`. Relative paths, non-hidden regular files, UTF-8, 1 MiB reads. `Bun.file(path).text()`, `.json()`, `.exists()`, `new Bun.Glob("**/*.txt").scan()`. |
| Also `TINKER_WRITE=1` | `write_file` / `Bun.write(path,text)` and `delete_file` / `Bun.file(path).delete()`. Single files in existing folders; each call needs approval. |
| `TINKER_ORIGIN=https://api.example.org` | `fetch_url` / `fetch`: exact origin, GET or POST, text body, Accept and Content-Type only. Each request needs approval. |
| `HUDGER_AGENT_TOKEN` | Discover the current grant at Hudger's authenticated MCP server. Read-only by default. See [Hudger integration](embedding.md#hudger-mcp). |

Use a dedicated private files directory controlled exclusively by the host, separate from the executable, runtime, credentials, and checkpoint directory. Do not let other processes swap directories or links under it during a run. Tool outputs may be sent to the model. Only grant data the provider is allowed to see. Set `TINKER_ENGINE` to an absolute, trusted `sandbox/run.mjs` when relocating the binary; otherwise the CLI looks one directory above the binary directory.

### Dispatch fit

`tinker dispatch YYYY-MM-DD [--json]` reads both services without invoking a
model. The date must be today or later in the services' shared operational
date. Set `HUDGER_AGENT_TOKEN` and `IRONBARK_AGENT_TOKEN`. At issuance the
Hudger token needs both **Field operations** and the new **Crew fit**
(`dispatch_fit`) checkbox; the old desk grant is not sufficient and existing
grants do not gain access automatically. The Ironbark token needs **Field desk
only**. The standard suite endpoint overrides also apply.

The command checks a Hudger fit, reads urgent Ironbark field groups, and
matches nonempty site keys locally. It re-reads the pinned Hudger fit with all
same-site visits as advisory priority, then rechecks Ironbark's pinned
snapshot. A changed or invalid snapshot, denial, or date mismatch fails the
whole report. These reads are not a distributed transaction. JSON includes
only anonymous row/crew/field slots, counts, times and reason codes; no site
keys, visit IDs or versions. Human-readable output includes authenticated
links to the pinned fit and field desk. A same-site match does not imply the
same job. Travel allowances are 0–240 minutes per leg, not routing. Nothing
is scheduled or written.

For a model, set `TINKER_SUITE=1 TINKER_DISPATCH=1`; the only exposed tool is
`suite_dispatch({"date":"YYYY-MM-DD"})`. It returns the same minimized JSON.
Dispatch rejects `TINKER_ROUNDS=1` or `TINKER_HUDGER_WRITES=1` instead of
mixing tools or approvals. Do not treat linked priority as an instruction to
change work.

### Measured estimate

`tinker estimate [--json]` reads Ironbark inventory measurements and previews
pricing on one empty Hudger draft without invoking a model. Set
`HUDGER_AGENT_TOKEN` (measured-preparation-only grant),
`IRONBARK_AGENT_TOKEN` (inventory read grant), `TINKER_ESTIMATE_ID` (positive
canonical draft ID), and `TINKER_SCOPE_ID` (lowercase UUID). The target pair is
chosen locally by the host and is never a model input. Standard suite endpoint
overrides (`HUDGER_MCP_URL`, `IRONBARK_MCP_URL`) apply. To find the work
sheet ID, use `sites_scopes({})` in a trusted Ironbark client and select
the matching label and property locally. Do not send that list to the model.

Tinker validates Ironbark's `get_estimate_measures` reply strictly (1–500 total
entries across measured counts, `unmeasured`, and `unsupported`; unique metric
codes from `tree`, `turf_sqft`, `bed_sqft`, `path_ft`, `boundary_ft`;
`tree` at `1000` milli per record; `quantity_milli` in `1..999999999`; exact
scope match; lowercase 64-hex `site_key`, `version`, and `proof`; canonical
positive `issuer`; no unknown fields) and forwards the exact JSON object string
as `evidence` to Hudger's `preview_measured_estimate`. It then validates that
Hudger rows match every metric, count, and quantity, that `priced` amounts use
positive rates and exact half-up milli-unit rounding, that prices and totals
stay within Hudger's limits, that held `no_rate` rows have zero rate and
amount, that `subtotal - discount + tax == total` with no overflow or unknown
fields, and that no partial result is emitted on failure.

`tinker estimate --json` outputs only `{version, rows:[{metric, quantity_milli,
count, reason}], unmeasured, unsupported}` with no IDs, keys, proof, money,
rates, notes, or links. Human plain output includes formatted prices, totals,
held `no_rate` reasons, and the preview `version` for staging.

To stage with explicit human approval (no provider needed):

```sh
target/tinker estimate --stage "$VERSION"
```

`--stage` checks that the Hudger grant exposes `stage_measured_estimate`,
re-reads both Ironbark measures and the Hudger preview live, confirms the
preview version still matches `VERSION` and has at least one `priced` row,
stages once with no auto-retry, validates `{proposal}`, and prints an
authenticated review link (`/estimates/measured?id=ID&proposal=N`) without
secrets.

For a model, set `TINKER_SUITE=1 TINKER_ESTIMATE=1`. The only exposed tool is
`suite_estimate({})`, returning the minimized JSON above. Adding
`TINKER_HUDGER_WRITES=1` also exposes approval-gated
`stage_measured_estimate({"version":"..."})`, which re-previews both services
live on approval/resume, checks the version and at least one priced row, and
returns only `{"queued":1}`. Estimate mode rejects `TINKER_ROUNDS=1` and
`TINKER_DISPATCH=1`, binds `TINKER_ESTIMATE_ID`, `TINKER_SCOPE_ID`, endpoints,
and grants into the checkpoint route hash, never writes drafts or issues
estimates, and enters `NeedsResolution` without replay on an uncertain staging
reply.

### Restricted suite brief

Set `TINKER_SUITE=1`, `HUDGER_AGENT_TOKEN` (24-hour **Agent desk only** grant) and `IRONBARK_AGENT_TOKEN` (24-hour **Field desk only** grant) to use `suite_brief`. Start with `{}`. It calls both authenticated desks, validates their structured replies, and sends the model only minimized rows and matching slot links. A match means the same workspace, property and revision, not the same task. Site keys and raw MCP replies are not included. The regular file, network, Hudger and installed-plugin tools are not exposed in suite mode.

For another comparison, supply both `hudger_version` and `ironbark_version` from the first results, then use the respective `next_offset` as `hudger_offset` or `ironbark_offset` (24-row pages). Omitted offsets mean first page. Zero in a response means no more rows. Restart the brief after a change. A page pair only describes matches on those two pages.

With `TINKER_HUDGER_WRITES=1` as well, the suite additionally exposes `propose_agent_work` for staging only. It accepts the Hudger page's 64-character lowercase hexadecimal `version` and a comma-separated `selection` of one to five distinct, canonical, one-based absolute slots (for example `"1,3"`; maximum slot 9007199254740991). Tinker pauses for human approval before dispatch. After approval it checks the live Hudger grant and desk version, then asks Hudger to stage the selection; Hudger must revalidate both atomically when staging. The model receives only `{ "queued": number }`. The owner reviews staged proposals in the Hudger app: suite mode cannot apply them. A rejected or stale proposal does not stage work; an interrupted or malformed staging response is uncertain and must be reconciled rather than replayed.

By default the MCP destinations are `https://app.hudger.com/api/mcp` and `https://ironbark.hudger.com/api/mcp`. `HUDGER_MCP_URL` and `IRONBARK_MCP_URL` may instead each specify a distinct `http://127.0.0.1:PORT/api/mcp` for local fixtures. Other destinations and redirects are rejected. Credentials are read from the environment, not passed as process arguments or put in the model prompt. The persistent definition is bound to both endpoints and grants; changing either requires a new session. As with other Tinker sessions, protect the checkpoint directory because it contains the conversation and minimized results.

### Morning rounds

Use the two **desk-only** grants above. Set them in a private environment,
not on the command line. Start with read-only access. Neither a provider
key nor a model is needed for these commands:

```sh
export TINKER_SUITE=1 TINKER_ROUNDS=1
target/tinker rounds
target/tinker rounds --json
target/tinker rounds watch 900
```

The first command prints links to signed-in web pages. Each link pins the
desk version, page and row. If the desk changed, run rounds again instead
of looking up the old slot. JSON includes counts and both versions, not
links, names, notes, credentials or site keys.

For a morning briefing, schedule the first command with a private local
scheduler while the grants are valid. For a shift, `watch` runs immediately,
then waits 60–3,600 seconds after each scan. It prints only changed briefings
to standard output. Keep output private. Stop with Ctrl+C. Watch exits on a
failed scan, including revocation or expiry. It never renews the 24-hour
grants, sends messages, invokes a model or stages work.

Every scan uses 24-row pages and rechecks both first pages before publishing.
The Denver date must agree. A changed version, invalid page or more than
2,400 signals on either desk stops the report. The two services do not share
a transaction. Tinker matches only exact nonempty site keys locally, counts
all matches, then shows up to five office priorities and five unmatched field
signals. It ranks urgent work on both sides first, then urgent office work,
office work at an urgent field site, other matches and remaining office work.
Investigate an unmatched field signal before creating work: an existing job
may be unlinked, on a different site revision or outside the desk.

**Optional preparation uses a model.** Choose a tool-capable
[provider and model](#other-models-and-endpoints). Issue a Hudger desk
grant with staging allowed. To follow decisions, separately opt into
review counts at issuance. Use a fresh session name for each new briefing:

```sh
export TINKER_MODE=direct TINKER_HUDGER_WRITES=1
target/tinker rounds prepare morning01
# Inspect the tool and arguments. Use the returned key only if you agree.
target/tinker persistent morning01 approve "$KEY"
# Or: target/tinker persistent morning01 deny "$KEY"
```

Rounds replaces `suite_brief` with `suite_rounds({})` and adds
`get_agent_work_status`. Preparation asks the model for the first priority.
Check its actual choice before approving. In rounds mode,
`propose_agent_work` requires the Hudger `version`, `ironbark_version`
and `selection` (one to five distinct **office** priority slots). Tinker
rescans both desks after approval, refuses changed versions or slots outside
the priorities and forwards only the Hudger version and selection. Hudger
checks the grant and version again when staging. The owner still decides in
**Agent desk → Pending**. No action here applies a proposal or books a job.

With receipt consent, use the **original** Hudger version and exact ordered
selection from that approved tool call, not a new report:

```sh
target/tinker rounds receipt "$VERSION" "$SELECTION"
# Example: {"queued":2,"pending":1,"approved":0,"dismissed":0,"stale":1}
```

This read contacts only Hudger and does not use a model. The four decision
counts must add up to the original batch size. A different grant cannot
read the batch, even for the same owner. Approval confirms an office edit,
not field completion. If a receipt is unavailable, check Pending and History
instead of repeating the write. See the [workflow benchmark](agent-benchmark.md)
for the test case and limits.

## Stop, approve, recover

A persistent run returns the answer or a JSON status. At an approval pause, review the exact `tool` and `arguments`. Set `KEY` to the returned `key`, not the model’s call ID. Choose the operation that matches the current state:

```sh
target/tinker persistent estimate42 approve "$KEY"  # authorize this call and continue
target/tinker persistent estimate42 deny "$KEY"     # decline it instead, then resume
target/tinker persistent estimate42 resume          # continue without granting approval
target/tinker persistent estimate42 cancel          # stop the turn
```

The persistent CLI records `deny`, `resolve`, `reject`, and `cancel` locally without needing model credentials or a working MCP grant. Use `resume` to continue after a denial or reconciliation. Approving and resuming always recheck the live configuration. The ephemeral CLI asks for `approve` on stdin. In an application, feed a trusted human decision back through the typed command; don't give these operations to the model.

- A provider attempt is recorded before dispatch. Explicit resume can repeat an interrupted model request and may incur another charge. Default limits: 3 attempts per request, 16 model rounds and 32 calls per turn (including nested calls). The native adapter automatically retries throttling and service unavailability, not timeouts.
- Before a tool effect, Tinker saves the call and any suspended VM. A completed result and plugin state are saved together. A crash in between yields `NeedsResolution`, **not** an automatic retry. Inspect the external system using the operation key.
- **If plugin state changed**, use the [embedding API](embedding.md#run-a-turn) to supply the confirmed state in `ToolResult.state` with `.Resolve`. The CLI leaves the previous state intact.
- Otherwise, append `resolve KEY 'result'` or `reject KEY 'reason'` to `persistent SESSION` to record the observed success or failure.
- `Busy` means another writer holds the session lock. `Conflict` covers stale decisions, a different active turn, or changed configuration. `Limit` requires stopping or starting a new turn after cancellation. Storage errors require reloading the last checkpoint. Never patch snapshots to force a resume.
- Snapshots are plaintext with owner/session checks and a corruption checksum, not a trust boundary. Use private local storage with stable file locking, rename and fsync. Keep the same model, routing, plugin contracts and Psychoscript build when resuming. There is no background daemon: the host drives each run.
