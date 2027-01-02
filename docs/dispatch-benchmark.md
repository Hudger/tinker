# Can a qualified crew actually make the visit?

January 2, 2027 · 10 synthetic days · two crew members · 23 requests

**Crew fit proposed 18 visits. All 18 were feasible.** It covered 10 of
14 urgent requests. An independent search found that 10 was the most
any schedule could cover: three urgent requests were impossible even on
their own, and two others competed for the same specialist in the same
hour. One routine visit also stayed unplaced.

| Policy | Proposed | Infeasible | Feasible urgent covered | Achievable urgent missed |
| --- | ---: | ---: | ---: | ---: |
| Earliest opening, in request order | 22 | 10 | 5 | 5 |
| Crew fit | 18 | 0 | 10 | 0 |
| Exhaustive reference | 18 | 0 | 10 | 0 |

The opening policy is a local baseline, **not a competitor's scheduler**.
It calls Hudger's existing `find_visit_openings` equivalent over HTTP,
takes the earliest service time from the first gap offered for each
person, breaks ties in roster order and avoids reusing service minutes.
It does not account for qualifications, assigned kit, actual shifts or
the two travel legs. A dispatcher doing those checks manually could
reject a suggested opening.

## How we scored it

The [fixture](https://github.com/Hudger/hudger-app/blob/3525bd1ae303eb3f570f4e021a6ed4bd6a0a2f46/tests/fit-benchmark.mjs)
creates real jobs, pending visits, shifts and fixed appointments on an
isolated local Worker and D1. One person can mow and do tree work with
rigging, a saw and a lift. The other can mow but cannot do the tree work.
Each day is scored separately.

For each proposal, reconstruct the occupied interval from the service
start, duration and both travel allowances. Check the assigned person's
full skill and equipment sets, service window, shift, fixed stops and
earlier proposals. An overlap counts against the later proposal. Only
valid urgent placements earn credit. The preview must leave every visit
unassigned.

The independent reference enumerates every eligible person and service
start minute, including the option to skip a visit. It maximizes urgent
count first, total count second. **Achievable urgent missed** is that
day's best urgent count minus the policy's valid urgent count. It differs
from the product's `missed_urgent`, which includes *all* urgent visits
left unplaced so a dispatcher still sees impossible work.

| Case | Crew fit / best total | Urgent / best urgent | Invalid / proposed openings |
| --- | ---: | ---: | ---: |
| Specialist needed at the same time | 2/2 | 1/1 | 1/2 |
| Multiple skills and equipment tags | 2/2 | 1/1 | 1/2 |
| Short shift | 2/2 | 1/1 | 1/2 |
| Trip times compete | 1/1 | 1/1 | 2/2 |
| Fixed stop blocks the specialist | 1/1 | 0/0 | 1/2 |
| No crane | 1/1 | 0/0 | 1/2 |
| One slot for two urgent visits | 2/2 | 1/1 | 1/3 |
| Two urgent windows | 3/3 | 3/3 | 1/3 |
| Return leg past shift end | 1/1 | 0/0 | 1/2 |
| Reorder for an urgent pair | 3/3 | 2/2 | 0/3 |

These are small, deliberately difficult cases, not a random sample of
working days. Hudger uses a bounded search, not the exhaustive reference.
A perfect result here is not a guarantee on a larger day. Travel is
entered in minutes for each visit, not inferred from addresses or traffic.
Equipment is carried by one person, not allocated from shared stock.

## From an Ironbark alert to a confirmed booking

In a separate two-Worker run, a routine visit held the only available
slot. An overdue Ironbark follow-up at a second visit's linked property
changed which visit Hudger recommended. The third visit needed a lift
the crew didn't carry. Tinker matched the sites locally. It exposed only
`suite_dispatch` and returned no names, site keys, visit IDs or tokens to
the model.

One live OpenRouter session used 1,341 input and 917 output tokens. The
configured model called the tool once and proposed slot 2 at 08:15,
holding slot 1 for capacity and slot 3 for equipment. It correctly said
nothing had been booked. This was a single synthetic example, not a
model accuracy estimate.

The schedule was unchanged until the owner submitted the signed form.
A separate native API session then read back 60 minutes at 08:15, with
the trip filling the 08:00–09:30 shift. A second submission returned
409. Revoking the office grant stopped the CLI from reading a report.
These were authenticated HTTP checks, not a visual or device test.

## What other products document

Public vendor pages checked January 2, 2027. We did not operate competitor
accounts. None of these pages gives a comparable infeasible-placement or
missed-urgent count. Unknown means unmeasured, not zero.

| Source and evidence | Relevant capability | What this test covers or leaves open |
| --- | --- | --- |
| [ServiceTitan Dispatch Pro Assist](https://help.servicetitan.com/docs/find-job-suggestions-for-a-technician-in-dispatch-pro), operating instructions, gradual rollout | Starts from a technician and considers skills, zone, availability, arrival window and business hours. | We tested skills, availability and a window covering the **whole** service. Hudger has no separate zone rule in this workflow. |
| [ArboStar RAI](https://arbostar.com/rai), vendor description, limited beta for selected modules | Describes balancing workloads with traffic, equipment needs and duration, and sending ETAs. | We tested equipment, duration and explicit travel allowances. We did not test traffic, workload fairness or customer ETAs. |
| [SingleOps scheduling and routing](https://singleops.com/features/scheduling-routing/), product page | Describes route optimization, batch rescheduling and optional customer notifications. | We tested placing new stops around existing work, not shortening a route, moving a booked day or sending messages. |

A head-to-head test would require authorized accounts on named plans,
the same jobs and crews, explicit mappings for unsupported inputs, and
recording dispatcher interventions as well as raw recommendations.
No market ranking follows from this comparison.

## Reproduce

Use the three repositories side by side. Build the current Tinker CLI
and Ironbark Worker. Ironbark stages **committed** Hudger App code with
migrations through `0028`, not your working changes.

```sh
# From hudger-app
bun run check
node --test --test-name-pattern='Crew fit benchmark' tests/workspace.test.mjs

# From ironbark
bun run check
export CONNECT_TINKER_BIN="$(realpath ../tinker/target/tinker)"
node tests/connect.mjs --rounds --dispatch
```

The [dispatch report](cli.md#dispatch-fit) and these checks need no
model. `--live-dispatch` separately exercises a billable model turn on
synthetic data with `CONNECT_AI_ENV` pointing to private provider settings.
The model can request a report, not change the schedule.
