# What a measured estimate gets right

**January 2, 2027 · Two local Workers and the Tinker CLI · Synthetic data.**

An owner approved a rate for mowing, then suspended the rate for trimming
a fence. Given a saved work sheet with both, the agent should be able to
prepare the mowing line, explain what it held back and leave the estimate
alone until a person checks it.

## Results

| Check | Observed |
| --- | --- |
| Quantities | 28/28 metric groups matched the reference, including the eight held groups. |
| Pricing | 20/20 priced rows matched the approved unit price and rounded line amount. The sum of absolute line errors was 0 cents. |
| Totals | 11/11 subtotals, discounts, tax amounts and totals matched. |
| Exceptions | Eight groups had no active rate. Twenty record occurrences were unmeasured or unsupported. Zero unexpected priced lines. |
| Owner decision | The example stayed empty through staging. One of two simultaneous approvals applied four lines, the other returned HTTP 409. |
| Readback | The native API returned a **draft** totaling **$4,803.41**, with **$2,056.51** internal cost. Customer print showed the four priced descriptions and omitted the held work, proof and internal figures. |

The eleven cases reuse nine saved selections of thirteen records. These
are regression checks on controlled inputs, not eleven independent field
jobs. In particular, zero unexpected lines is **not** a general estimate
of a model's hallucination rate. The model doesn't invent quantities or
prices. Its role is to request the preview and ask to stage that exact version.

**One live model run.** The configured OpenRouter model called
`suite_estimate` once, requested `stage_measured_estimate`, paused, then
received `{"queued":1}` after approval. It used 2,446 input and 696 output
tokens. The tool result contained quantities and statuses, not prices,
source IDs or proof. Two trees, 18,963 ft² of turf, 1,254.01 ft² of beds
and 131.33 ft of path were priced. The 102.15 ft boundary was held, as
were two missing measurements and two unsupported assets. Moving the deal
to a different property blocked preview, customer print and issue.

## Reference

The [connected check](https://github.com/Hudger/ironbark/blob/feat/site-operations/tests/connect-estimate.mjs)
creates two trees, two turf polygons (one under maintenance), two bed
polygons, two path segments and one boundary. Four deliberate exceptions
are a lawn without geometry, a path with area but no linear measurement,
lighting and hardscape. It saves individual, combined and exception-only
selections. It tests the combined selection before any price approvals,
with all five rates, and with the boundary rate suspended. The other
selections use the suspended-boundary configuration.

The reference starts with the fixture coordinates and categories, never
with the server's measurements. For a sphere of radius 6,371,008.8 meters:

- A north-south line is `R × latitude span` in radians.
- A rectangle is `R² × longitude span × (sin(north) − sin(south))`.
- Convert to feet or square feet, round each record to hundredths and
  aggregate in thousandths. Count a tree once. A polygon perimeter is
  never treated as a path length.

| Service | Unit | Price | Cost |
| --- | --- | ---: | ---: |
| Inspect trees | tree | $27.35 | $13.13 |
| Mow lawn | ft² | $0.13 | $0.06 |
| Mulch beds | ft² | $1.57 | $0.63 |
| Edge paths | ft | $2.25 | $0.78 |
| Trim fence line | ft | $3.05 | $1.07 |

The JavaScript reference uses integer `BigInt` half-up arithmetic,
independent of the Blood editor. It rounds each line's price and cost,
then a 7.25% discount and an 8.25% tax on the remaining sales. The test
compares every preview field other than the opaque version, checks the
version through staging, and compares the applied lines and totals using
the independent owner login. It rejects an altered quantity, a different
draft, a stale field snapshot, changed rates and a repeated approval.
A duplicate pending request returns the same proposal.

## What other products document

These are capabilities described by vendors, **not** results from running
their software. The pages were checked on January 2, 2027.

| Product | Evidence | Difference worth testing |
| --- | --- | --- |
| [Jobber Automations](https://help.getjobber.com/en/articles/automations) | Builds a draft from a request, templates and prior quotes for review and sending. | Can the workflow start with an unstructured customer request? Ours requires an existing draft and work sheet. |
| [Aspire PropertyIntel](https://youraspire.com/products/propertyintel) | Advertises aerial layer detection, area measurements and conversion to catalog materials. | Measure a property directly from imagery. Our test begins with saved geometry. |
| [Attentive AutoMeasure](https://attentive.ai/help-center/elevate-your-takeoffs-introducing-custom-split-features-on-automeasure) | Its help page distinguishes annotated custom features that the service won't measure. | Check how clearly a reviewer can identify and fix excluded work. |
| [LMN estimating FAQ](https://intercom.help/lmn/en/articles/15939077-estimating-faq) | Refresh Pricing applies the current price list and can override custom prices. | A Hudger rate change invalidates a pending version and never reprices applied lines automatically. |
| [ArboStar RAI](https://arbostar.com/rai) | Describes an estimator preparing a proposal from photos, with annotated visuals. | Compare photo-based tree assessment with the current tree-count rate. Counting trees is not a risk or labor assessment. |

None of those pages supplies results on these fixtures. There is no
head-to-head ranking here. A field comparison needs independently surveyed
quantities, real estimator decisions, labor and material allowances, and
the same test properties in authorized vendor accounts. Report omissions
as well as extra lines, absolute dollar error and time to a reviewed draft.

## Reproduce

Use the connected versions of Tinker, Ironbark and Hudger App in sibling
checkouts. The harness archives **Hudger App HEAD**, including migration
`0029`. Install each project's documented dependencies first.

```sh
# From the Tinker checkout
blood build tinker_cli.main --dev -o target/tinker
export CONNECT_TINKER_BIN="$PWD/target/tinker"
cd ../ironbark
bun run check
node tests/connect.mjs --estimate
```

The ordinary run needs no provider. For the separate **billable** test,
set `CONNECT_AI_ENV` to a private environment file containing `AI_MODEL`,
`OPENROUTER_API_KEY` and optionally `AI_MAX_TOKENS`. Run
`node tests/connect.mjs --live-estimate` instead. Tinker receives these
settings only for the live turn. It must pause before staging. The separate
Hudger owner still has to review and apply. See [CLI controls](cli.md#measured-estimate).
