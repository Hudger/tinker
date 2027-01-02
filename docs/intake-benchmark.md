# From a customer request to a booked call

**January 2, 2027 · Hudger App and Tinker · Synthetic customers**

Can an agent offer an actual opening and book it without a dispatcher,
without giving the model a prospect's phone number? We tested a **30-minute
estimate call**. The owner set up a crew shift and privately shared an
invitation. The customer chose a service and a time window, opted in, then
confirmed the exact time in the same browser. The call is staff work, not
an accepted landscaping job.

## Observed results

| Test | Result |
| --- | --- |
| Dedicated runner, five-second scan interval | One inbox offer in 5,110 ms from request submission. One calendar reservation in 5,095 ms from customer confirmation. No dispatcher edits between submission and booking. |
| Two model actions | A configured OpenRouter model read the next action and requested the exact version twice: once to offer, once to book. Both paused for approval. After approval the inbox and calendar showed the expected results. |
| Six simultaneous attempts to reserve the same confirmed call | One success, five conflicts, one calendar block. A further replay failed. |
| Two customers confirmed offers for the same person and time | One reservation. The other went to staff instead of moving to an unapproved slot. An adjacent start succeeded. |
| A real visit and a confirmed call competed for 09:00 | The solver skipped a saved 08:00–09:00 visit. The new 09:00 visit won the race. The customer saw a handoff, with zero overlaps. |
| Same number formatted differently on another request that day | Sent to staff. No second booking. This is a duplicate guard, not identity verification. |
| No shift, wrong skill or shift changed after confirmation | No booking on an unavailable shift. A changed confirmation went to staff. |
| No consent, two withdrawals, customer handoff, office takeover, request edit, logout and revoked grant | Zero bookings. A stale inbox could still stop a pending exchange. Revoking the runner's grant ended the process on the next scan. |
| Stop after booking, then cancel | Stopping left the call scheduled. Explicit cancellation released the slot. |
| Existing calendar surfaces | Checks covered visit creation and editing, openings, Crew fit, batch moves, series and day routes. Unbooked offers did not reserve time. |

The runner used no model. It checked Hudger at startup and after each
interval. The two times measure one local run, including HTTP readback,
not customer response time, production medians or service guarantees.
The customer still had to check the inbox. There were no SMS, email,
voice or push deliveries. Nobody called a real number.

The **separate model path** used the same local calendar and a fresh
grant. The second call started at 08:30 after the runner booked 08:00.
Recorded usage for the offer was 2,162 input and 634 output tokens.
Booking used 2,169 input and 652 output tokens. The harness checked the
actual tool history and looked for the synthetic name, phone, invitation,
owner email and credentials in both checkpoints. The model received the
action, reason, date, time, minutes and version. Hudger chose the slot,
checked consent and committed the reservation. The model could not change
the customer, employee or time.

## What the comparison supports

These are **documented capabilities**, not trials of competitors' accounts.
We compared the same steps where possible. We did not compare vendors'
response times, booking rates, prices or overall rank.

| Product and source | What the source describes | Difference from this test |
| --- | --- | --- |
| [ServiceTitan Outbound Agents](https://help.servicetitan.com/docs/growth-ai-overview-1) | Speed to Lead can send personalized SMS, offer times using Adaptive Capacity and book without a CSR. Staff takeover stops the agent. Reporting includes median response time and opt-out rate. Requires a supported lead source and configuration. | Our runner also advances a consented request without staff edits, but the customer has to open the inbox. We booked a call, not a job, and measured one run rather than operating a production campaign. |
| [Jobber request forms](https://help.getjobber.com/en/articles/request-basics) | Customers can use request, job booking or assessment booking forms. Assessments can require business approval. | Our form is invitation-only and the customer approves a specific offer. A business can require per-action review in Tinker. This source describes online forms, not proof of AI operation. |
| [Housecall Pro CSR AI](https://help.housecallpro.com/en/articles/9740104-csr-ai-overview) | Phone intake, call summaries and a booking permission that checks technician availability. The overview also describes booking as “coming soon.” | We did not test voice intake. The conflicting language does not establish general booking availability. |
| [ArboStar RAI](https://arbostar.com/rai) | Advertises phone or chat intake, collecting details and photos, and crew scheduling. Some modules are in beta. | Our test used structured fields and a private web inbox, not conversational triage or media. |

**Next comparison:** measure an authorized external test channel against
the same private-inbox baseline. Record delivery failures, time to first
response, opt-outs, takeovers, duplicate reservations and human interventions.
Use consented test recipients, an isolated calendar and an approved sender.
Do not translate success here into a claim about delivery or market leadership.

## Reproduce

Use Hudger App through migration `0030`, with its dependencies installed
and Loom initialized, beside this Tinker checkout. The Worker fixture builds
a disposable database. No production credentials are required.

```sh
# From Tinker, after the normal local setup
mkdir -p target
blood build tinker_cli.main --dev -o target/tinker
node --test tests/intake.test.mjs
export INTAKE_TINKER_BIN="$PWD/target/tinker"
cd ../hudger-app
bun run check
node --test --test-name-pattern='Callback ' tests/workspace.test.mjs
```

`Callback connected` only runs when `INTAKE_TINKER_BIN` is set. It tests the
service, revocation and explicit CLI advances without inference by default.
For a separate **paid** model check, set `INTAKE_LIVE_ENV` to an absolute
private file containing `OPENROUTER_API_KEY`, `AI_MODEL` and optionally
`AI_MAX_TOKENS`, then run just `Callback connected`. Never use live customer
records. The model must support tool calls. See [CLI permissions](cli.md#intake).

The tests use authenticated HTTP, server-rendered forms, real D1 transactions
and a separate native API read. They do not exercise browser layout, physical
devices, external telephony, production migrations or a hosted runner.
