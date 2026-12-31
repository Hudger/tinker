# Writing a Tinker plugin

Use a [Blood layer](embedding.md#compose-extensions) when you own the app build. Use a plugin when you want to distribute a feature separately. You can add a tool, a command, a listener, or any combination. Both Agent and Persistent use the same plugin host.

**Install only trusted native code.** A plugin is a separate executable running with the operator's OS privileges. It is not a Psychoscript guest. An empty environment and a narrow protocol reduce accidental disclosure, not OS access. Keep the installation directory private, immutable during use, and outside tool workspaces and storage. Don't let a model choose executables, enable plugins, grant automatic calls, or run operator commands.

## Try the example

From the Tinker checkout, with the [build prerequisites](../README.md#start-here):

```sh
mkdir -p target
blood build tinker_cli.main --dev -o target/tinker
export TINKER_PLUGINS="$(mktemp -d)"
mkdir "$TINKER_PLUGINS/lawn"
blood build lawn.main --dev -o "$TINKER_PLUGINS/lawn/plugin"
cp examples/lawn/plugin.json "$TINKER_PLUGINS/lawn/"
target/tinker plugins
export TINKER_ENABLE=lawn
target/tinker command lawn:area '{"width":30,"length":40}'
```

The first command lists the installed but disabled plugin. The last prints `1200`, with no model, grant, or Node process required. A model can now call `lawn_area`. By default, even this read-only example pauses for approval. To allow just this calculation without prompting:

```sh
export TINKER_AUTO_TOOLS=lawn_area
target/tinker plugins
```

With a [model configured](../README.md#talk-to-a-model), try `target/tinker agent 'Use lawn_area to measure a 30 by 40 foot lawn.'` In Full Code Mode the model can `return await tools.lawn_area({width:30, length:40})`. In direct mode it gets the function schema instead. Unset `TINKER_ENABLE` and `TINKER_AUTO_TOOLS` to disable the plugin. Registration is read on the next invocation, not changed under a running agent.

## Authoring

Copy the [example package](../examples/lawn/package.blood), [handler](../examples/lawn/main.blood), and [manifest](../examples/lawn/plugin.json). Give your package a unique name. Include `plugin/` and `plugin-stdio/` in your Blood workspace. Only executables need `tinker.plugin.stdio` and its `.Stdio` capability; embedding apps use the pure `tinker.plugin` contract. Implement only the callbacks you use:

```blood
priv layer Audit: tinker.plugin.Plugin {
    fn event(request: tinker.plugin.Request) -> tinker.plugin.EventReply {
        if request.name == "before_tool" {
            // A veto can stop an approved call. It cannot grant permission.
            return tinker.plugin.EventReply { cancel: true, text: "Maintenance window." }
        }
        tinker.plugin.EventReply {}
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host, Audit } {
        tinker.plugin.stdio.serve("audit")
    }
}
```

A listener-only plugin needs no model tools. This manifest subscribes to the built-in veto point and a custom event from the lawn plugin:

```json
{
  "api": 1,
  "name": "audit",
  "version": "1.0.0",
  "description": "Pause tools during maintenance and observe area calculations.",
  "soft_depends": ["lawn"],
  "listeners": [
    {"event": "before_tool", "priority": 10},
    {"event": "lawn:measured"}
  ]
}
```

The example vetoes **all** tools, so no measurements will be published while that veto is active. A production listener should check its maintenance policy. `request.arguments` on tool events is a JSON string with just `{"name":"lawn_area"}`. A `lawn:measured` notification carries the publisher's explicit payload, e.g. `{"area":1200}`. Use typed `@std.Json(deny_unknown_fields)` argument decoders in your handler. Do not trust model input just because it matched an advertised name.

### Manifest v1

Each installation is exactly `<absolute-root>/<name>/plugin.json` and an executable named `plugin`. Use a regular file, not a link or shell command. Names use 1–64 ASCII letters, digits, `_` or `-`. The folder name, manifest name and SDK's `serve` argument must match. `files`, `network` and `hudger` are reserved. Unknown fields are rejected.

| Field | Contract |
| --- | --- |
| `api`, `name`, `version`, `description` | Required. API integer `1`; version and description are nonempty strings. |
| `depends`, `soft_depends`, `load_before` | Arrays of names. Required dependencies must be explicitly enabled. Optional dependencies load first if present. `load_before` reverses that ordering for the named targets. Cycles fail before launch; ties sort by name. |
| `instructions`, `initial_state` | Optional strings. Instructions go to the model. Initial state is private to the plugin and session. Neither is a secret store. |
| `tools` | `{name,description,schema,approval}` entries. Prefix names with `<plugin>_`. `schema` is a JSON object with `type: "object"`. `approval` defaults to true. Only set it false for harmless calls. The operator must also grant the exact name in `TINKER_AUTO_TOOLS`. |
| `commands` | `{name,description}` entries; invoke `tinker command <plugin>:<name> '<JSON object>'` from a trusted host. Commands never enter the model catalog, have no session state or recovery journal, and should be used for local inspection and calculation, not durable effects. |
| `listeners` | `{event,priority}` entries; priority defaults to 50. Values 0–100 run lowest first, then dependency order. Register each event at most once. |
| `publishes` | Local event names, e.g. `["measured"]`. A consumer declares the publisher in `depends` or `soft_depends` and subscribes to `publisher:name`. |

`TINKER_ENABLE` and `TINKER_AUTO_TOOLS` are comma-separated, with no whitespace or wildcards. `tinker plugins` prints JSON including the manifest, `enabled` and the effective `automatic` list without executing any plugin. Limits: 32 enabled, 128 listed, 256 KiB per manifest, 64 MiB per executable.

### Lifecycle and events

One process per enabled plugin lives for the active drive or operator command. All `load` callbacks finish before `enable` starts. Tinker calls `disable` in reverse order on normal exit, approval, errors and partial startup, then reaps the children. Use lifecycle callbacks for temporary resources, not durable mutations. A broken process or abrupt host exit may prevent `disable` from running. A resumed session gets a new process.

| Event | Timing / effect |
| --- | --- |
| `turn_start` | New user prompt committed, not a retry of the same turn. |
| `before_model` | Before each provider attempt. A veto cancels the turn without charging an attempt. |
| `after_model` | Model reply accepted and committed. |
| `approval` | The agent has paused for a human decision. |
| `before_tool` | After any required approval, before marking the call as executing. A veto becomes a failed result; no handler runs. |
| `after_tool` | The active driver committed a tool result, veto, denial or reconciliation. Includes the operation `key` and `failed` flag. Cancelling a turn does not emit this event for skipped calls. |
| `publisher:name` | After `after_tool` on a successful tool. Only explicitly declared data is forwarded. |
| `turn_end` | The driver reached done or cancelled, not merely paused. |

A veto stops remaining listeners for that event. Listeners receive metadata, not transcripts, raw tool inputs, provider keys, or other plugins' state. To publish, include `notices: [tinker.plugin.Notice { name: "measured", arguments: ... }]` in a successful `ToolReply`. Up to 16 notifications per call; each payload must be a JSON object string of at most 64 KiB. Only tool replies can publish, so observers cannot cause recursive broadcasts.

Events are synchronous, **not a durable queue**. Before hooks can run again on a retry. After hooks can be missed on a crash and aren't replayed. A listener failure stops the drive without undoing a committed result. Don't put required external effects in observers. Offline `status`, `deny`, `cancel`, `resolve` and `reject` do not require plugins or execute callbacks.

### State and recovery

`tool(request)` receives only that plugin's previous `request.state` plus its own call arguments and identifiers. Return `ToolReply { text, state: .Some(next) }` to replace the state with the receipt. Omit `state` to leave it unchanged. The invocation key, not the line number, is the idempotency key for external effects. Return `failed: true` only for a known failure.

Check the saved session before deciding how to recover:

- **No receipt:** If Tinker cannot read a valid tool response after dispatch, it reports `NeedsResolution`. [Reconcile the outcome](cli.md#stop-approve-recover) instead of retrying the call.
- **Receipt saved:** Tinker checks the notice count, declared names and payloads after committing the result and state. Too many notices cause `Limit`; an undeclared name or invalid payload causes `InvalidReply`. Neither error undoes the tool call. Some notices may already have reached listeners.

Tinker binds persistent sessions to the enabled plugin definitions, manifest and executable digests, and effective approvals. Keep old builds available to finish a pending session. If they change, `Conflict` prevents resuming under the replacement. Start a new session for upgrades; there is no automatic state migration. A digest identifies the build, not its publisher.

### Embedding and other languages

```blood
let registry = tinker.native.PluginRegistry.open(directory, ["lawn"], ["lawn_area"])?
registry.install(mut definition)?
let agent = tinker.Agent.new(definition, owner, session)?
provide { tinker.native.Http(endpoint), tinker.Empty, tinker.native.CodeMode(engine), tinker.native.Modules(registry) } {
    agent.run(command)?
}
```

For durable execution pass the installed definition to `Persistent.run` instead. Place `Modules` outside the tool layers and give each active driver its own scope. Open a fresh registry against a trusted, stable directory before each run. The library also exposes `registry.inventory()` and `registry.command(owner, "lawn:area", arguments)`.

Any executable can implement the [wire records](../plugin/protocol.blood). The host starts `plugin` directly in its installation directory with an empty environment. Use UTF-8 JSON lines on stdin/stdout, exactly one reply per request, no unsolicited output. Each side is limited to 1 MiB per line excluding LF.

The host allows 10 seconds per exchange except for `disable`. Reply to `disable` within 1 second. The host then closes stdin and waits up to 250 ms for the process to exit with code 0.

`kind` is `load`, `enable`, `tool`, `event`, `command` or `disable`. Echo `id`. Only `tool` may set `state` or publish notices; only `before_model` and `before_tool` events may return `cancel: true`. See the [SDK callbacks](../plugin/service.blood) and [integration tests](../tests/plugins.test.mjs).
