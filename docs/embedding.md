# Embedding Tinker

## Add a dependency

`core/` is `tinker` with no ambient capabilities. `native/` is `tinker.native` for the local checkpoint store, curl, plugins and the Node/Psychoscript binding. `plugin/` is the standalone `tinker.plugin` SDK and wire protocol. The CLI and examples are separate applications. To vendor as a Git submodule under `deps/tinker`, include `deps/tinker/core` in your `workspace.blood` members. For a native host also include `deps/tinker/native` and `deps/tinker/plugin`. Pin the checkout. A native app's `package.blood` then includes:

```blood
deps: [
    Dep { name: "tinker" },
    Dep { name: "tinker.native", caps: [.Fs, .Process, .Clock] },
]
```

You can instead use Blood's Git dependency source with the same pinned revision and `path: "core"` or `path: "native"`. Code Mode needs the matching `sandbox/` directory and `npm ci --prefix sandbox --ignore-scripts` separately. A host that only supplies its own model and tools can use `tinker` alone.

## Run a turn

The host derives `owner` from its authenticated principal. Assign `session` within that owner's scope. Both are identifiers, not bearer credentials. `tinker.Definition {}` defaults to `tinker.Model.luna()` on Responses. `definition.model.limits()` supplies the provider's input, output and context limits, or `.None` for an unknown model. For an app using `std.sys.Host`, the following is the central call:

```blood
let definition = tinker.Definition {
    route: "openai-responses",
    system: "Help estimate lawn care.",
}
let endpoint = tinker.native.Endpoint.openai(api_key)
let agent = tinker.Agent.new(definition, owner, session)?
provide { tinker.native.Http(endpoint), tinker.Empty } {
    agent.run(.Prompt { id: request_id, text: prompt })?
}
```

For a compatible alternative, set `definition.model` explicitly, e.g. `tinker.Model { protocol: .Messages, name: model_name }`, and use `tinker.native.Endpoint { url: provider_url, key: api_key }` with a distinct route. Explicit model records keep a 4,096-token output default; `Model.luna()` sets Luna's 128,000-token maximum. For persistent execution, replace `Agent.new` and `agent.run` with:

```blood
let store = tinker.native.Persistent { directory: private_dir, owner, session }
let agent = provide { tinker.native.Http(endpoint), tinker.Empty } {
    store.run(definition, .Prompt { id: request_id, text: prompt })?
}
```

Call `agent.answer()` only at `.Done`. At `.Approval`, `agent.pending()` returns the tool name, arguments, plugin, state, principal, session, turn, and unique operation key. Present only the necessary fields, never plugin-private state. Check the human's authority again before passing `.Approve(key)` or `.Deny(key)`. `.Resume` never implies approval. `.Cancel` stops work at a safe boundary. `.Resolve { key, result }` is for trusted reconciliation of `.Executing` only; the result includes any confirmed state change. Never accept arbitrary serialized `Agent`, `Script`, VM, or receipt data from a client.

`store.load()` reads the last committed snapshot without driving execution. Use `.revision` as the ordering cursor. For a trusted host-only decision, `store.control(command)` accepts only cancel, deny or resolve. It records the decision without running tools, scripts or provider calls, even after a grant expires. Use `store.run` with the matching definition and current authorization to continue.

The private file backend serializes a whole run and returns `Busy` rather than waiting for a second writer. Callers can supply another `tinker.Journal` and call `agent.drive(command)` instead. Use an exclusive session lease and revision-checked writes. A save must durably commit before returning. On a failed save discard the local instance and reload. Each snapshot includes the full transcript and current state; the file backend caps it at 64 MiB. Start a fresh session for long conversations before hitting context or storage limits.

## Compose extensions

Use [installable plugins](plugins.md) for separately distributed executables with manifests and events. Use an in-process layer for app-owned behavior, for example when a host needs to inject scoped credentials or wrap the provider directly. You can mix the two.

[The working example](../examples/main.blood) pairs a `Plugin` with an `Extensions` layer. The serializable plugin declares its name, version, instructions, tool schemas, and initial private state. Change the version when tool behavior or state format changes. Duplicate tool and plugin names are rejected. Instructions are appended in registration order.

- Register the plugin in `definition.plugins`. `Tool.approval` defaults to true. Declare only explicitly authorized, harmless tools as automatic.
- Wrap `tinker.Empty` with your `tinker.Extensions` layers. Handle your plugin in `invoke(job)` and delegate others to `tinker.Extensions.invoke(job)`. Forward unrelated hooks with `..`. The last layer is outermost.
- Decode `job.call.arguments` into a typed `@derive(std.Json)` record with `@std.Json(deny_unknown_fields)`. The runtime checks names, JSON object shape and budgets; the **handler** enforces the actual schema, ranges, permission and business rules. Use `job.key` to deduplicate remote mutations. Return `ToolResult { text, failed, state }`. A known failure is data. A thrown error signals an uncertain effect and stops the run. The optional state string replaces only that plugin's state. Do not put credentials in plugin state, model inputs, or results.
- `observe(agent)` runs after each commit, so a UI can show actual progress. `cancelled(agent)` requests cooperative stop between effects; it does not interrupt a blocking HTTP request. A custom `Provider` can implement its own streaming transport or model routing, returning one normalized `Reply` per round. `request_body` and `parse_reply` are reusable pure codecs.
- `begin_run(agent)` acquires per-drive resources. Roll back partial startup on failure. Each successful start is paired with `end_run()` even on a pause or error. Override `event(agent, event)` to listen for `TurnStart`, `BeforeModel`, `AfterModel`, `Approval`, `BeforeTool`, `AfterTool` and `TurnEnd`. Return `.None` to proceed. Only `BeforeModel` and `BeforeTool` may return `.Some(reason)`: the former cancels the turn and the latter records a failed result without dispatching the tool. Post-commit events are notifications, not a replayable queue. Offline `control` does not start extensions.
- For Full Code Mode set `definition.mode = .Full` and install `tinker.native.CodeMode(absolute_engine_path)` in the layer stack. Only `execute` goes to the model. The interpreter suspends at every nested tool boundary; Blood persists the VM bytes and request, applies the normal approval and invocation path, then resumes with a keyed receipt. Only the final script result enters model history. Treat saved snapshots as private, build-specific host data.
- Scope the native layer to one active driver. Ship `native/sandbox.blood` with its matching `sandbox/run.mjs` (`--frames`). It keeps at most one child for consecutive automatic calls to the same script. It never needs a resident service. `tinker.native.evaluate` is also available for isolated, single-step evaluation.

## Hudger MCP

The optional Hudger integration connects to the app’s stateless MCP endpoint. You don’t need a Hudger account to run Tinker or build a plugin. It does not start another account system or HTTP server. Create a scoped agent grant in Account. Never pass a password, web cookie or native token. The CLI uses `HUDGER_AGENT_TOKEN`, optional `HUDGER_MCP_URL` (default `https://app.hudger.com/api/mcp`), and `TINKER_HUDGER_WRITES=1` to opt into available writes. The selected endpoint must be trusted to receive this credential.

In Blood, build a `tinker.native.Grant { endpoint, writes }`, add `grant.discover()?` to the definition and wrap `tinker.Empty` with `tinker.native.Hudger(grant)`. Keep separate owner-scoped stores and bind the definition's `route` to the authenticated integration and provider destination. Revalidate discovery on each run. The CLI binds sessions to the provider URL, file root and MCP destination/grant. Local `TINKER_OWNER` is a namespace for a trusted CLI operator, not authentication.

| Tool | Input | Result / effect |
| --- | --- | --- |
| `get_workspace` | `{}` | Current account's properties and tasks |
| `create_property` | `request_id`, `name`, `address` | Create one property; returns `ok`, `id` |
| `create_task` | `request_id`, `title`, optional `property` | Create one open task; returns `ok`, `id` |
| `set_task_status` | `id`, `done` | Set completion; returns `ok`, `id` |

The catalog is the intersection of the server's current scoped tools and the host allowlist. Each write still needs human approval. Use a unique `request_id` per create, preserved when reconciling that create. The server checks ownership, grant expiry, revocation and scope. A denied discovery stops before model dispatch; explicit tool errors become failed results. Ambiguous transport outcomes require reconciliation, never a blind write retry. No grant management tool is exposed.
