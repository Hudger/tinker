# Tinker

In a Hudger workspace, also follow the parent `AGENTS.md`.
Tinker is an embeddable Blood harness, not an account service or a web server.

## Boundaries

- Keep `core/` host-independent. Both runners use `Agent.drive`; don't fork
  the loop in `native/` or the CLI. Use [the embedding contract](docs/embedding.md)
  for the host's provider, extension, and storage responsibilities.
- Commit before dispatch and before notifying observers. Never replay an
  uncertain tool effect, invent a receipt, or accept checkpoints from clients.
  A script's VM keys are local to that script; use the Blood invocation key
  for external idempotency.
- Keep cancellation, denial and reconciliation available offline through
  `Persistent.control`. Approval and resume require the original definition
  and revalidated access.
- Keep tool policy and I/O in Blood. `sandbox/` only binds Psychoscript.
  Ship `sandbox/run.mjs` and `native/sandbox.blood` together (`--frames`).
  Interpreter upgrades can invalidate suspended sessions; test resume with
  the pinned build and plan for existing checkpoints before changing it.
- Use Hudger App's scoped agent grants. Keep endpoint keys, headers, and
  grants out of prompts, snapshots, test fixtures, and process arguments.
- [Suite mode](docs/cli.md#restricted-suite-brief) replaces the regular
  tool catalog. Match exact, nonempty site keys locally; never expose
  them to the model. Keep both grants bound to the checkpoint. Test stale
  pages, denied grants and uncertain staging with `tests/suite.test.mjs`.
- [Morning rounds](docs/cli.md#morning-rounds) scans both complete desks.
  Never publish a partial scan or stage on a changed priority. Reports,
  watch and receipt reads must work without inference. Run
  `node --test tests/rounds-watch.mjs` for the separate real-clock check.
- [Dispatch fit](docs/cli.md#dispatch-fit) uses a different Hudger grant:
  Field operations and Crew fit, plus Ironbark Field desk only. Keep
  `suite_dispatch` read-only and exclusive. Recheck both snapshots and
  omit identities, keys, versions and links from model output. Run
  `node --test tests/dispatch.test.mjs` and the
  [two-Worker check](docs/dispatch-benchmark.md#reproduce).
- [Measured estimates](docs/cli.md#measured-estimate) use an inventory
  reader and a single-draft Hudger preparation token. Bind both targets
  and grants to approvals. Keep prices, IDs and proofs out of model tools.
  Recheck on resume. Run `node --test tests/estimate.test.mjs` and the
  [estimate benchmark](docs/estimate-benchmark.md#reproduce).
- [Intake](docs/cli.md#intake) uses one exclusive Hudger intake grant.
  Keep contact data out of tools. Model writes require approval. Only
  `intake serve` has standing authority; stop on stale or uncertain writes.
  Run `node --test tests/intake.test.mjs` and the
  [local Worker journey](docs/intake-benchmark.md#reproduce).
- `target/tinker model` inspects the GPT-6 Luna / Responses defaults offline.
  Scope ambient provider keys to their exact URLs in `native/config.blood`.
  OpenRouter Chat requires an explicit `TINKER_MODEL`.
- `plugin/` owns the [plugin SDK and protocol](docs/plugins.md).
  Keep standard I/O in `plugin-stdio/`, out of embedding app dependencies.
  The host in `native/` owns enablement, ordering, approval and event delivery.
  Load trusted installations only, never code from a model's workspace.
  Deliver notifications after committing results, not as durable effects.

## From this root

- Use Blood 0.0.26, Clang 16+, curl and Node 24+. Run `blood pkg fetch`
  and `npm ci --prefix sandbox --ignore-scripts`.
- Run `blood check`, `blood lint`, `blood test --engine native`, and
  `npm test --prefix sandbox`. Rebuild with
  `mkdir -p target && blood build tinker_cli.main --dev -o target/tinker`
  and `blood build lawn.main --dev -o target/lawn` before
  `node --test tests/*.test.mjs`; the tests use both binaries on disk.
  See the [README](README.md) for demos.
