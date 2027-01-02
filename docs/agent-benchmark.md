# Field-service agent benchmark

**January 2, 2027 · Seven comparison products · Ten vendor sources.**
An office manager starts the day with a missed tree visit. Can an agent find
related office work, prepare one action, leave the decision to the owner and
find out what happened? We tested that sequence on Hudger App, Ironbark and
Tinker. We also looked at what other products document about winning and
scheduling a new job.

The [intake benchmark](intake-benchmark.md) starts with a customer request.
With the customer's permission, Tinker offered a time in a private web
inbox and booked a 30-minute estimate call after confirmation. No dispatcher
had to advance the request. We did not make a call, send a text or book
field work. The separate [measured estimate test](estimate-benchmark.md)
starts with a saved work sheet and owner-approved rates. All 28 quantities
matched the reference.

The separate [dispatch benchmark](dispatch-benchmark.md) covers crew
recommendations and dispatcher review. Crew fit placed all 10 urgent
visits that could fit across ten synthetic days. Four urgent visits
still needed attention. The agent cannot book them.

## Comparison

Each column asks for an observable action, not the presence of a chat box.

- **Intake:** an AI answers a customer call or chat and captures a lead or request.
- **Outreach:** an agent initiates a customer follow-up, not just a reminder to staff.
- **Book:** the agent puts an appointment on a live calendar without a dispatcher.
- **Quote:** the agent drafts an estimate or proposal, not just a reminder to write one.
- **Dispatch:** the system recommends suitable crew work using at least two operational constraints.
- **Brief:** a new work summary can arrive without another prompt from the operator.
- **Review:** a person can inspect an agent-prepared action before it takes effect.
- **Track:** a person or an authorized agent can look up the result or status of an earlier agent action.

**Test** = observed here against local Workers. **Sim** = observed using
a real clock and fixture services. **Doc** = vendor operating instructions.
**Claim** = product marketing or a case study. **Beta** = announced with
limited access. **Part** = a related capability falls short of the test.
**?** = inconclusive or not described in the cited sources. **Out** = our
tested workflow does not perform this action.

| Product | Intake | Outreach | Book | Quote | Dispatch | Brief | Review | Track |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Hudger + Ironbark + Tinker | Part | Part | [Test: call](intake-benchmark.md) | [Test](estimate-benchmark.md) | [Test](dispatch-benchmark.md) | Sim | Test | Test |
| Jobber [1][2][10] | Claim | Claim | Claim | Doc | ? | Beta | Doc | Part |
| ServiceTitan [3][4] | ? | Doc | Doc | ? | Doc | ? | ? | Doc |
| Housecall Pro [5] | Doc | ? | ? | ? | ? | ? | ? | Doc |
| ArboStar [6] | Beta | Beta | ? | Beta | Beta | ? | ? | Part |
| Arborgold [7] | Claim | ? | Part | ? | ? | ? | ? | ? |
| SingleOps [8] | ? | Part | ? | ? | Part | ? | ? | ? |
| AskLMN [9] | ? | ? | ? | ? | ? | Part | ? | ? |

The references below describe different plans, versions and audiences.
We did not operate competitors' accounts. Blank evidence is not a failed
capability. We do not add the cells into a league table or infer market
leadership from this sample.

## Morning rounds: what changed and how to reproduce it

We prioritized proactive review and decision tracking because they were
missing between two already connected queues. An operator previously had
to choose each page pair and then check Hudger separately after staging.
Neither improvement requires sending a customer message or granting an
agent permission to apply changes.

| Measure | Before: restricted suite brief | Now: morning rounds |
| --- | --- | --- |
| Find every shared site across two pages on each desk | Four page-pair comparisons for complete coverage; the first pair alone finds zero | One report reads four pages and rechecks both heads. Six office signals match one field signal at slot 25. |
| Avoid false matches | Nonempty site keys only | All 24 unlinked field signals stay unmatched despite 24 same-named tasks. No matches based on labels. |
| Surface changes during a shift | Start another comparison | Four timed scans: initial report, one identical report suppressed, one new urgent finding reported, then stop on revocation. |
| Hand off evidence | Slots in a tool result | Both signed-in web pages contain the pinned row. The old office version returns HTTP 409 after staging. |
| Stage under human control | Permission check and Hudger version | After the pause, check both grants, both versions and priority membership. The owner still has to apply the proposal. |
| Verify the result | Queued count only | One pending, then one approved; separate native read confirms the edit. Tests also cover dismissal, stale work and isolation between grants. |

**Test setup.** Two disposable local Cloudflare Workers with D1, separate
desk grants, 30 office and 25 field signals. A match means a shared
workspace, property and revision, not proof of the same job. Tinker joins
locally and shows at most five office priorities and five field exceptions.
It refuses a partial scan or more than 2,400 rows per service. The last
reread cannot lock two independent services. Hudger checks authority and
its own version in the staging transaction.

Two provider-free JSON scans on loopback took **143 ms** and **138 ms**.
A separate preparation in the first run used a live configurable OpenRouter
model (3,488 input and 1,444 output tokens across the session). The model
requested one matching slot. Tinker paused, and no proposal appeared until
the test approved staging. The native API returned unchanged tasks and deals
until the owner approved the edit. The test checked for private fixture text,
site keys and credentials in the output and checkpoint. These timings
are individual local observations, not production latency estimates.

To reproduce, build [Tinker](../README.md#start-here) including the CLI,
use a committed Hudger App checkout through migration `0030` and build
Ironbark with `bun run check`. With the three repositories side by side:

```sh
# From Tinker. The second check uses three real 60-second intervals.
node --test tests/rounds.test.mjs
node --test tests/rounds-watch.mjs
export CONNECT_TINKER_BIN="$PWD/target/tinker"
cd ../ironbark
node tests/connect.mjs --rounds
# Optional paid run: CONNECT_AI_ENV points to private provider settings.
# node tests/connect.mjs --rounds --live-suite
```

The no-model integration run stages directly through MCP and repeats the
same request to check idempotency. The paid variant tests the model, tool
approval and resume path. Neither uses production accounts. Web checks use
authenticated HTTP and HTML assertions, not an interactive browser. The
native read is an API request, not a physical-device test. The watch test
does not establish overnight operation or delivery to a phone.

## Next comparisons

1. **Reach a test recipient outside the inbox.** Compare a consented
   external channel against the [private-inbox baseline](intake-benchmark.md).
   Check delivery failure, opt-out and takeover across channels before
   comparing response times. Never reuse an inbox-only consent.
2. **Dispatch at scale.** Extend the two-person cases to larger days.
   Compare entered travel allowances with measured trips, and test
   territory restrictions and shared equipment contention separately.
3. **Field accuracy.** Compare surveyed properties with independent
   estimator decisions. Measure missing work, labor allowances and review
   time in addition to the synthetic quantity and pricing checks.

For a comparative claim, run the same cases in authorized accounts on
identified plans. Record failures, interventions, time to decision and
cost per correct result, including nights and changed grants.

## Source notes

1. [Jobber AI](https://www.getjobber.com/features/ai/) describes answering
   calls, creating requests, booking, follow-ups and quote drafting.
   Notifications about activity do not establish a queryable outcome log.
2. [Jobber Teammate announcement, September 23, 2026](https://www.prnewswire.com/news-releases/jobber-unveils-jobber-teammate-the-first-ai-agent-for-home-and-commercial-service-businesses-to-plan-act-and-learn-like-a-real-team-member-302886414.html)
   describes a Daily Digest and Action Board with human review, in beta.
3. [ServiceTitan Outbound Agents](https://help.servicetitan.com/docs/growth-ai-overview-1):
   Speed to Lead uses a supported lead source, personalized SMS and
   configured Adaptive Capacity for booking. The dashboard tracks
   interactions. Staff takeover stops the agent. Enablement is required;
   private-preview campaigns are not the basis of this comparison.
4. [ServiceTitan Dispatch Pro Assist](https://help.servicetitan.com/docs/find-job-suggestions-for-a-technician-in-dispatch-pro)
   suggests work using skills, zone, availability and time windows, subject
   to package, permissions and rollout.
5. [Housecall Pro CSR AI](https://help.housecallpro.com/en/articles/9740104-csr-ai-overview)
   describes call handling, urgency, summaries and a call log. Its booking
   instructions and coming-soon language conflict, so booking is uncertain.
6. [ArboStar RAI](https://arbostar.com/rai) advertises phone/chat triage,
   customer campaigns, photo proposals and crew scheduling using equipment,
   traffic and duration. It describes logged actions but does not establish
   the outcome lookup tested here. Beta covers selected modules.
7. [Arborgold chatbot case](https://arborgold.com/blog/build-your-business/ai-chatbot-booked-20k-in-jobs)
   describes qualification and guiding visitors toward scheduling. One
   customer's bookings do not establish autonomous calendar writes.
8. [SingleOps scheduling and routing](https://singleops.com/features/scheduling-routing/)
   describes optimized routes and batch notifications. These are useful
   baselines, not proof of agent-led intake or crew eligibility checks.
9. [Granum AskLMN](https://granum.com/lp/asklmn-coming-soon/) describes
   closed-beta questions over account data. Users ask for the answers;
   the page explicitly excludes record changes.
10. [Jobber Automations](https://help.getjobber.com/en/articles/automations)
    documents draft quotes from requests, templates and past quotes,
    followed by review and sending. This is separate from Teammate beta.
