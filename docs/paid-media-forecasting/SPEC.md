# Paid Media Forecasting Tool: Specification (Layers 1 to 4)

Repo: `Jvrcg/javiercruz-site` · Branch: `claude/paid-media-forecasting` · Page: `/tools/paid-media-forecasting`

This spec covers only what is still to be built. Everything listed under "Already shipped" exists on the branch and must not change unless a layer below says so.

## 0. Ground rules (apply to every layer)

- **Push to `claude/paid-media-forecasting` only.** Never open a pull request, never merge, never commit to `main`.
- **No em dashes** (U+2014) anywhere: code, copy, comments, workbook cells. Where a metric does not apply, show `n/a`.
- **Never change existing copy.** All copy in this spec was approved by Javier on 2026-12-28. Any new copy added later is marked `[COPY TO APPROVE]` until he approves it: build it exactly as written and list it in the layer report so he can approve or replace it.
- **No invented numbers.** No benchmark defaults, no preset rates. Judgment-call thresholds are labeled as judgment calls in the UI or in a code comment.
- **Strict channel isolation.** Each channel's forecast uses only that channel's history. Channels are never blended into one curve. The All Channels table (Layer 3) only adds up finished per-channel results.
- **The math is client-side.** Nothing about the uploaded data leaves the browser.

## 1. Files

| File | Role |
|---|---|
| `src/components/tools/paidMediaForecastMath.js` | Engine. Pure functions, no React. All new math goes here. |
| `src/components/tools/PaidMediaForecast.jsx` | React island: state, UI, charts (Recharts). |
| `src/components/tools/paidMediaForecastXlsx.js` | Live-formula `.xlsx` builder (exceljs 4.4.0, loaded with a dynamic import). |
| `src/pages/tools/paid-media-forecasting.astro` | Page shell and hero copy. |
| `src/data/tools.js` | Tools page card. |
| `tests/paid-media-forecast/*.test.mjs` | New. Engine tests run with `node --test` (no new dependency). |

## 2. Already shipped (baseline, do not change)

Base commit: `f44a314` (Push 2), plus v13 (yellow 1-year note box, workbook tab renamed `The_Math`; commit message "Forecasting tool: 1-year note yellow box, workbook tab renamed to The_Math"). **v13 must be on the branch before Layer 1.**

Visual reference: Javier's mockup canvas "Paid Media Forecasting Tool: Layers 1 to 3 mockup" (private to Javier; this spec is written to match it).

- **Models**
  - A: diminishing returns, a log-log power fit `conv/day = a * spend^b` (`fitPower`, `modelA`).
  - B: bottom-up funnel on CPC (`modelB`, always `costLever: 'cpc'`).
  - C: seasonality + trend with elasticity (`seasonality`, `modelC`; elasticity = Model A's `b` unless "Use Model A exponent" is off).
  - D: trailing pace anchor (`modelD`): 14/30-day blended CPA with a cost penalty per budget step, applied to increases only.
- **Scenarios** (`ensemble`):
  - Conservative = lowest active model.
  - Stretch = highest active model.
  - Expected = the chosen model (`baseChoice`, default `'A'`), or the median of the active models.
- **Stress test:** `stressFactors(costChange, cvrChange)` gives `spend = 1/(1+costChange)` and `conv = max(0, 1+cvrChange)`.
  - A and C run on `dailyTarget * spend`, then `applyStress(..., conv)`.
  - D uses `applyStress(..., spend * conv)`.
  - B applies both through CPC and CVR internally.
  - UI: two sliders, "Cost per click change" and "Conversion rate change", under the bold "OPTIONAL" heading.
- **Downstream stage** (`downstreamSchedule`):
  - Inputs: stage name, rate and "Avg. lag (days)". All are empty by default, with no presets.
  - Days `d <= lag` use actual conversions on `last + d - lag` × rate. Days after that use the scenario's daily series shifted by `lag`.
  - Outputs per scenario: `InPeriod`, `Generated`, `After` and `InFlight`.
- **Guardrail:** daily spend outside the historical range, either above the highest day (`fit.maxSpend < dailyTarget`, or any solved scenario's daily budget in target mode) or below the lowest day (`dailyTarget < fit.minSpend`), shows: "Heads up: This daily spend is outside your historical range, so projections rely on curve extrapolation."
- **Plain-English scatterplot banner:**
  - Values are rounded to 2 decimals before comparing.
  - R² bands: >= 0.65 strong, >= 0.35 moderate, else noisy.
  - b bands: >= 1, >= 0.90, >= 0.70, >= 0.40, else ceiling.
  - The raw equation shows as a small caption.
- **Forecast summary card:**
  - No model names in it, and the Expected column highlighted.
  - Bold "Forecast:" takeaway and "vs. pace" badges on all three columns.
  - One-line footer.
  - Accordion "What assumptions sit behind Conservative, Expected and Stretch?"
- **Weekly chart:** Actuals, Expected and the Conservative-to-Stretch band only.
- **Advanced:** Expected model selector, a 4-row model table with toggles, a "Tune model parameters" toggle, and the "How these models work ↗" modal.
- **Spend wording:** "Total planned spend" for the horizon, "Planned spend" per period, "Planned daily spend" per day.
- **Workbook tabs today:** Forecast, Daily, Assumptions, Historical_Data, The_Math.

### Regression anchors (Syncflow sample, channel LinkedIn, 30 days, default settings)

Default budget = `round(30-day pace × horizon × 1.25)` = **$46,986**. These values must not move in any layer (tolerance 1e-3):

| Setting | Conservative | Expected | Stretch | Expected CPA | Models A / B / C / D |
|---|---|---|---|---|---|
| Defaults | 1545.0666 | 1545.0666 | 1636.2382 | 30.4103 | 1545.0666 / 1636.2382 / 1595.1307 / 1585.4582 |
| Conversion rate change +10% | 1699.5733 | 1699.5733 | 1799.8621 | 27.6458 | 1699.5733 / 1799.8621 / 1754.6438 / 1744.0040 |
| Cost per click change +20% | 1321.2152 | 1339.5502 | 1382.9551 | 35.0760 | 1339.5502 / 1363.5319 / 1382.9551 / 1321.2152 |
| SQLs, 25%, lag 10 | in period: 362.2611 (cons), 362.2611 (exp), 377.4564 (stretch); generated (exp): 386.2667 | | | | |
| SQLs, 25%, lag 45 | in period: 349.75 for all three (all in flight); generated (exp): 386.2667 | | | | |

## 3. Layer 1: Single-channel math and inputs

### 3.1 180-day horizon
- Change `HORIZONS` to `[14, 30, 60, 90, 180, 365]`. Button label: `180 days`, styled like the other buttons.
- **Yellow note box:**
  - At 180 days, show the existing yellow box with the existing sentence "Directional estimate only. Forecasts beyond 90 days do not adjust for annual seasonality." whatever the data length.
  - The "Based on N days of data ... 1-year projection" variant stays 1-year only, because its wording says 1-year.
- The workbook already supports up to 365 days. Confirm 180 exports and recalculates.

### 3.2 Planning mode toggle
- **Two-option segmented control** above the planned spend input: `Plan from budget` (default) and `Hit a target goal`.
- **Plan from budget:** today's behavior, unchanged.
- **Hit a target goal:**
  - The planned spend input is replaced by:
    - **Target:** a number input, empty by default.
    - **Target metric:** a select with the conversion label (e.g., "Conversions", or the custom label) and, when a downstream stage is set, the stage name.
    - **Pace line**, one line under them: "Expected budget: {Expected budget} · {daily}/day vs {pace}/day pace ({+X%})". The daily figure is the Expected solved budget divided by the horizon; the percentage uses the same math as the budget-mode pace line. "Expected budget: n/a" when Expected is unreachable; nothing when the target is empty, 0 or negative.
  - The tool solves for the budget each scenario needs (3.3) and shows it in the summary card (3.4).
- **Mode is UI state only** (`planMode: 'budget' | 'target'`, `target`, `targetMetric: 'conv' | 'ds'`). Switching back to budget mode keeps the last budget the user typed.

### 3.3 Backward solver (engine)

Add to `paidMediaForecastMath.js`:

```js
// Returns the smallest whole-dollar budget at which f(budget) >= target, or a reason it can't.
export function solveBudget(f, target, { hiStart = 1000, hiMax = 1e9, tol = 0.01 } = {})
  // -> { ok: true, budget } | { ok: false, reason: 'unreachable' | 'invalid' }
```

- **`f` is the exact forward path the tool already uses**, run at a candidate budget `B`:
  - `dailyTarget = B / horizon`
  - the four models with the stress test applied exactly as today
  - `ensemble(...)` with the same `settings`, `baseChoice` and excluded outlier days
- **Scenario functions, conversions target:**
  - Conservative: `ens.floorConv`
  - Expected: `ens.conv`
  - Stretch: `ens.ceilConv`
- **Scenario functions, downstream target:** use `downstreamSchedule(...)`.
  - Conservative: `consInPeriod`
  - Expected: `baseInPeriod`
  - Stretch: `stretchInPeriod`
  - The target counts only what lands inside the period. The in-flight part is fixed and doesn't depend on budget.
- **Algorithm:**
  1. If `target` is not a number > 0, return `invalid`.
  2. If `f(0) >= target`, return `budget: 0`. This happens with downstream targets already covered by in-flight conversions.
  3. Double `hi` from `hiStart` until `f(hi) >= target`. If `hi > hiMax`, return `unreachable`.
  4. Bisect until `hi - lo <= tol`, then return `Math.ceil(hi)`.
- **Why bisection and not closed forms:** it uses the same code path as budget mode, so the round trip always holds. Closed forms are test oracles only (see tests).
- **Monotonic by construction:**
  - A, B and C are non-decreasing in budget when `b > 0` and elasticity > 0.
  - Conservative, Expected (including the median) and Stretch are a pointwise min, avg or median of non-decreasing functions, so they are also non-decreasing.
  - If `fit.b <= 0`, Model A and Model C (when it uses Model A's b) are excluded from solving. Show their scenario as `n/a`.
- **Model D has a ceiling:**
  - With a cost penalty, D's conversions flatten as spend grows. With defaults on the sample, D tops out near 5,385 in 30 days.
  - Targets above it are `unreachable`. That is expected behavior, not a bug.
- **Scenario budgets:**
  - **Conservative budget** = solve(Conservative function). This is the largest budget, because the lowest curve reaches the target last.
  - **Expected budget** = solve(Expected function).
  - **Stretch budget** = solve(Stretch function). This is the smallest budget.
  - If a scenario is unreachable, show `n/a` with the reason line in 3.4.

### 3.4 Target mode output (summary card)
- **Same card, same three columns** (Conservative, Expected, Stretch), Expected highlighted, no model names.
- **Rows:**
  - `Total planned spend` (the solved budget)
  - `Planned daily spend`
  - the cost-per row (e.g., CPA) at that budget
  - the value row (pipeline or closed-won) and its ratio row, at that budget, when revenue exists
  - Each value is computed by running the forward path at that scenario's solved budget.
- **Badges:** keep the "vs. pace" badges, comparing each solved budget with the 30-day pace × horizon.
- **Takeaway sentence** (replaces the "Forecast:" sentence in target mode):
  "**Forecast:** To reach {target} {metric label} in {horizon label}, plan for about {Expected budget} (expected), with a range of {Stretch budget} to {Conservative budget}."
- **Copy button** next to the sentence, labeled "Copy". It copies the sentence as plain text without the bold.
- **Downstream lag > 0:** keep the existing line, "Another X {stage} from this spend will land after {date} (expected case)."
- **Unreachable scenario line**: "{Scenario}: n/a. Your current history doesn't show this target as reachable at any budget."
- **Guardrail:** if a solved daily spend exceeds the historical max, show the existing guardrail message unchanged.

### 3.5 Export in target mode
- The workbook stays budget-driven. Export uses the **Expected solved budget** as `Total planned spend`.
- If Expected is `n/a`, disable the "current forecast" download and show "Set a reachable target to download this forecast."

## 4. Layer 2: Page flow and sticky summary bar

### 4.1 Page flow (no step labels)
- **How it works guide** (`HowItWorksGuide.jsx`), first on the page above the upload card or top bar. Open on every visit. Headline: "From CSV to forecast in 3 steps" (no second line; the page header above already has the tool name and tagline). Three steps, side by side on desktop and stacked on a phone:
  1. "Add your data": "Drop in a CSV of daily spend and conversions. The more the better."
  2. "Set your plan": "Pick a horizon and channel, then a budget or goal. Avoid overcomplicating it!"
  3. "Read the forecast": "See conservative, expected and stretch, then export the model."
  A bordered "Hide guide" button collapses the steps (no animation under reduced motion); a "How it works" button reopens them. Both carry `aria-expanded`, and the collapsed steps are `inert`.
- **Before a file loads: the full upload card.** "Prepare your data", then "Upload and submit" in the same card, with the template, drop zone and sample links.
- **After a file loads: a compact top bar** replaces the upload card:
  - Line 1: "Your data: {source}. Your file stays in your browser." and a `Change file` button. `Change file` reopens the full upload card, which adds a "Keep this file" button to close it again. Loading a new file closes it by itself.
  - Line 2: the data check, one line: "Data check: {n} channels · {days} days each (or {min} to {max} days) · no gaps or flags (or {k} to review)", with `Details` / `Hide details` for the full table. The table starts open only when something needs a look.
  - Then "How far out?" with the horizon pills (14 days to 1 year, `aria-pressed`), and "Channel" with the channel pills (`All Channels` first, then each channel; a channel under 14 days shows "(new, N days)").
  - The 180-day and 1-year notes, the "Left out" line and the under-14-days choice box sit in the top bar, under the pills.
- **Scenario inputs card** (eyebrow "Scenario inputs"): the pace line, the "Why each channel gets its own forecast" callout, "Your conversions are", the planning mode toggle with spend or target, value type, then OPTIONAL (downstream stage and stress test) and the leadership tip. The planning mode toggle and the downstream stage are hidden in All Channels (budget mode only).
- **"Your forecast"** heading: starts with the All Channels table, or the warnings and forecast summary for one channel. Charts, projected numbers, recommendations, the organic traffic accordion, export and Advanced follow, in that order.
- **Advanced: Model methodology** stays collapsed on load. Its title shows the live count of active models: "Advanced: Model methodology ({n} active)". Each row of the Model breakdown table has a one-line description under the model name:
  - A: "Fits a curve to your daily spend and conversions to show how CPA rises as you scale."
  - B: "Assumes trailing 30-day CPC and CVR hold steady at the new budget."
  - C: "Projects your conversion trend and day-of-week pattern, scaled to the new budget."
  - D: "Starts from your recent CPA and adds a penalty as the budget rises."
- **Sources lines** (approved by Javier 2026-12-28; same format as the A/B test and Noise vs Signal tools): one small grey line, `Sources:` then links named "Publisher: Title", comma separated, opening in a new tab (`Sources` and `L` helpers in `PaidMediaForecast.jsx`). Every link was opened and checked against the claim it sits under. Seven places:
  1. "Why each channel gets its own forecast" callout: Google Meridian: Incremental Outcome, ROI, mROI & Response Curves.
  2. Spend curve tab, under the chart: Google Meridian: Media saturation and lagging; OpenStax: Interpretation of Regression Coefficients: Elasticity and Logarithmic Transformation.
  3. "What assumptions sit behind Conservative, Expected and Stretch?": J. Scott Armstrong (Wharton): Combining Forecasts.
  4. Under the brand footnote (only when a channel is marked brand): Google Ads Help: About Conversion Lift; IPA: Presentation: The long and short of it.
  5. "Why the totals don't show a blended CPA or pipeline-to-spend": Think with Google: Capture demand, don't cap it: Why every CMO needs a saturation curve.
  6. "When should you factor in organic traffic fluctuations?": Google Search Central: Get started with Google Trends; Google Ads: Understanding demand: How search data can improve your marketing performance.
  7. "Advanced: Model methodology", last line, one per model in A to D order: OpenStax (as above); Google Ads Help: Conversion rate: Definition; Hyndman & Athanasopoulos: Forecasting: Principles and Practice (3rd ed), 5.7 Forecasting with decomposition; Google Ads Help: About Performance Planner. Performance Planner backs Model D's recent-performance anchor only. The scaling penalty is Javier's own judgment call and stays labeled as one in the UI.
- **SEO pass** (approved by Javier 2026-12-28; primary keyword "ad budget calculator", from his Google Ads Keyword Planner exports): title tag "Ad Budget Calculator & Paid Media Forecasting Tool"; a separate `metaDescription` for the meta tag and schema, while the visible intro (`description`) is unchanged; schema `alternateName: 'Ad Budget Calculator'`. H1 and subheading unchanged. No FAQPage schema (Google no longer shows FAQ rich results).
- **Common questions:** six question accordions at the very end of the tool, always rendered (no data needed), no heading, same `Accordion` format with an italic teaser as the Noise vs Signal page. Copy approved by Javier 2026-12-28. Questions: "How much should I spend on ads/channels?", "How does this ad budget calculator work?", "What data do I need?", "Why does CPA go up when I raise the budget?", "Can I forecast LinkedIn, Google and Meta together?", "Is my data uploaded anywhere?"

### 4.2 Sticky summary bar (read-only)
- Appears once the top bar scrolls out of view, pinned under the site header. Hidden when no data is loaded.
- **No inputs.** One line, then an `Edit` button that scrolls to the top bar and focuses the first channel pill:
  - One channel, budget mode: "{channel} · {horizon} · {spend} planned spend → Expected: {conversions} {label} · {cost label} {value}"
  - Target mode: "{channel} · {horizon} · Target {n} {metric} → Expected budget: {value}"
  - All Channels: "All Channels · {horizon} · {total} planned spend → Expected: {conversions} {label}" (a sum only, no blended cost)
- `role="region"` with `aria-label="Forecast at a glance"`. On narrow screens the line truncates with an ellipsis and `Edit` stays visible. No page-level horizontal overflow.

## 5. Layer 3: All Channels (budget mix) table

### 5.1 Per-channel state
- **Refactor channel-specific settings** into a map keyed by channel: `channelState[channel] = { budget, baseChoice, settings, useFitB, customElasticity, weight14, penalty, step, excluded, dsOn, dsName, dsPct, dsLag, brand }`. `brand` is `null` (use the default from the name list in 5.5) until the user clicks the asterisk; then it holds the user's `true` or `false`.
- **Global settings** (shared across channels): `horizon`, `costChange`, `cvrChange`, `valueType`, `labelChoice`, `customLabel`, `planMode`.
- **First visit to a channel** initializes it with today's defaults: budget `round(pace × horizon × 1.25)`, and everything else as `DEFAULT_MODELS` and the current defaults.
- **Isolation:** changing LinkedIn's settings must not change Google Search's numbers.
- **Horizon change:** when the horizon changes, every channel's budget resets to its own default, `round(pace_c × horizon × 1.25)`. That matches today's behavior (`useEffect(() => setBudget(defaultBudget), [defaultBudget])`).
- **Channel switch:** this changes. A budget typed for a channel is kept when the user switches away and back. Today it resets.
- **Locked total:** if `Lock total budget` is on during a horizon change, the new total is the sum of the new defaults.

### 5.2 Entry and scope
- **Entry:** an `All Channels` pill in the sticky bar, plus an option at the top of the main channel selector. It only appears when the CSV has 2 or more channels.
- **Starting view:** a file with 2 or more channels opens on All Channels. The first usable channel is still selected behind it, so clicking a channel pill drills into that channel. A one-channel file opens on that channel.
- **Scope:** All Channels is budget mode only. When it is selected, the planning mode toggle shows only `Plan from budget`.
- **Channels with under 14 days** follow the existing per-channel choice:
  - `partial`: Models A and B only.
  - `exclude` or `wait`: a muted row reading "Not included", left out of totals.

### 5.3 Toolbar (one slim row above the table)
- **One row on desktop:** at 1024px and wider, everything stays on a single row (no wrapping). Below 1024px it may wrap.
- **Left:**
  - `Total planned spend` input. When locked, editing it rescales every channel proportionally.
  - `Lock total budget` toggle.
  - `Reset to 30-day avg.` button: sets each channel's budget to `round(pace_c × horizon)`, which is 1.0x pace, as named.
- **Right:** scenario selector `All | Conservative | Expected | Stretch`, default `Expected`.

### 5.4 Lock total budget (push and pull)
- **Starts on.**
- **When locked** and one channel moves to `x`:
  - Distribute the remainder `R = Total - x` across the other included channels in proportion to their current budgets.
  - If all the others are 0, split `R` equally.
  - Round to whole dollars and give any leftover dollars to the largest other channel, so the sum equals `Total` exactly.
- **Locked bounds:** a channel's slider runs from 0 to `Total`.
- **When unlocked:** channels move independently and `Total` = the sum of channel budgets (read-only).
- **Unlocked slider max:** `max(2 × current budget, 3 × pace_c × horizon)`. That ceiling is a judgment call; label it in a code comment. The numeric input accepts any value >= 0.

### 5.5 Table (7 columns)

| Column | Content |
|---|---|
| `Channel` | **Frozen left** (`position: sticky; left: 0`, solid background, right shadow divider, `min-width: 230px`). Shows the channel name with its brand asterisk (5.5), a `% share` pill and a slim slider (4px track, 8px thumb). No checkbox and no number box in this column: the amount is typed in `Planned spend`. |
| `Planned spend` | The channel's budget as an **editable, formatted input** (e.g. `$37,589`, dashed underline), and `$X/d · $Y/m` below it, where `/d = budget / horizon` and `/m = /d × 30.4375` (average days per month; say so in a code comment). Left padding of 28px, so the frozen column's shadow never covers it. |
| `Conservative` | Conversions |
| `Expected` | Conversions |
| `Stretch` | Conversions |
| `{Scenario} {cost label}` | Channel spend ÷ the selected scenario's conversions. Header follows the selector, e.g. `Expected CPA`. |
| `{Scenario} {value label}` | The selected scenario's revenue from `ensemble` (`floorRev`, `rev` or `ceilRev`), which equals conversions × the channel's AOV. Under it, a second line: `{value ÷ spend, 2 decimals}x {ratio label, lower case}`, e.g. `7.27x pipeline-to-spend`. Header example: `Expected pipeline value`. |

- **Table width:** `min-width: 1040px` inside an `overflow-x: auto` box, so nothing in `Planned spend` is ever clipped.
- **Highlighting:** highlight the selected scenario's conversions, cost and value columns together in `#EFF6FF`. `All` and `Expected` both highlight the Expected trio.
- **Formatted amounts:** every spend input in the tool (this table, the toolbar's `Total planned spend`, and the sticky bar) shows thousands separators (`114,506`). Typing `$37,589`, `37,589` or `37589` all read as 37589; anything else is ignored and the last valid value stays.
- **n/a rules:**
  - Cost is `n/a` when conversions are 0 or not a number. Example: a channel at $0 spend shows `n/a`, never a CPA.
  - Value and the per-channel ratio line are `n/a` when the CSV has no revenue column.
- **Brand channels: a default from the channel name, the final call with the user.**
  - **Default list.** A channel starts marked when its name matches the list below. Normalize the name first: lower case, every run of non-letters and non-digits becomes one space, then trim.
    - Whole-word match anywhere in the name: `programmatic`, `display`, `native`, `ooh`, `ctv`, `podcast`, `podcasts`, `reddit`, `quora`, `twitter`.
    - Phrase match anywhere in the name: `out of home`, `connected tv`.
    - Whole-name match only (the entire normalized name): `x`, `x twitter`, `x t co`, `t co`. Never match `x` inside a longer name.
    - Keep the list in one exported constant in `paidMediaForecastMath.js`, with a comment saying it is Javier's starting list and only sets defaults.
  - **The asterisk is the switch.** A marked channel shows an amber asterisk button right after its name (`aria-pressed="true"`). Clicking it unmarks the channel. An unmarked channel has the same button, faded out until the row is hovered or the button has keyboard focus (`aria-pressed="false"`). Clicking it marks the channel.
    - The button's `aria-label` and `title`, when marked: "Marked as a brand channel. Select to change." When unmarked: "Not marked as a brand channel. Select to change."
    - The user's choice is saved in `channelState[channel].brand` and beats the default from then on.
  - **No effect on numbers.** Marking a channel never changes any calculation, total or visibility.
  - **Footnote, shown only while at least one included channel is marked** (approved copy): "\* Brand channels or efforts should not be measured against acquisition channels. In growth stages, brand spend can't be tied to acquisition results through attribution; measure it with holdouts and incrementality tests."
- **Footer row (totals, additive only):**
  - Sums: total planned spend (with total `/d` and `/m`), total Conservative, Expected and Stretch conversions, and total value.
  - **No blended ratios:** the total cost cell shows `n/a`, and the total value cell has no ratio line. A total CPA or pipeline-to-spend is never computed or shown anywhere in this view.
  - Excluded channels (5.2) are left out of every total.
- **Methodology accordion** below the table, **collapsed by default**. Approved copy:
  - Title: "Why the totals don't show a blended CPA or pipeline-to-spend"
  - Three bullets, each starting with its label in bold:
    - "**Additive totals only:** The total row sums spend, conversions, and pipeline, while keeping CPA and pipeline-to-spend isolated per channel."
    - "**No blended averages:** Averaging efficiency across channels lets a low-cost channel mask an underperforming one, hiding where to shift the budget."
    - "**Brand isn't direct response:** Brand spend builds demand over a longer window and rarely gets last click credit. Evaluate it with holdout or incrementality tests rather than acquisition CPA."
- **Width:** the forecasting page column is 1120px of content (`max-w-[1168px]` with `px-6`), so the All Channels card and every other card share the same width and edges, and all 7 columns fit without sideways scrolling. The sticky bar's inner row uses the same width.
- **Responsive:** the table scrolls horizontally inside its container with the frozen column, and the page itself never overflows.

## 6. Layer 4: Workbook restructure and sync (`paidMediaForecastXlsx.js`)

- **Tabs, in this order:** `Forecast`, `Models`, `Assumptions`, `Historical_Data`, `The_Math`.
  - Remove the `Daily` tab. Move its rows, unchanged, to the bottom of `The_Math` under a heading `Daily breakdown (helper)`, and repoint every formula. There is no daily forecast anywhere a reader would look.
- **Forecast tab:**
  - Summary as today, then a **Weekly breakdown** (as today), then a **Monthly breakdown** by calendar month. Each month shows its day count; partial first and last months are labeled by their days.
  - Both breakdowns include planned spend, Conservative, Expected and Stretch conversions, the three downstream columns, value and cost, plus the existing Trajectory bars.
  - **No insight line** in the workbook. The plain-English banner stays in the web app.
- **Models tab:** one block per model with:
  - a plain-English description reused word for word from the "How these models work" modal (no new copy)
  - live formula results: total conversions, cost per conversion, value, whether it's on, and whether it currently sets Conservative, Expected or Stretch
- **Target mode export:** Total planned spend = the Expected solved budget (3.5). No other workbook change.
- **180 days:** confirm the breakdowns, the monthly roll-up and the downstream columns at 180.
- **Parity:** every value the workbook shows must equal the engine within a relative 1e-6 after a full recalculation (LibreOffice or Excel), with zero formula errors. This covers the blank template (all summary values blank) and pasted, shuffled data.
- **All Channels export:** not in scope. In the All Channels view the export section shows "Pick a channel to download its forecast workbook."

## 7. Copy

### Approved (build exactly as written)

- Brand footnote and methodology accordion title and bullets: see 5.5.
- Existing labels stay as they are, including "Blended CPA" in the single-channel summary card.

### New copy to approve (summary)

| Where | Draft |
|---|---|
| Mode toggle | `Plan from budget` · `Hit a target goal` (from Javier's spec) |
| Target sentence | "**Forecast:** To reach {target} {metric} in {horizon}, plan for about {Expected} (expected), with a range of {Stretch} to {Conservative}." |
| Copy button | `Copy` |
| Unreachable | "{Scenario}: n/a. Your current history doesn't show this target as reachable at any budget." |
| Export, unreachable | "Set a reachable target to download this forecast." |
| Excluded channel row | "Not included" |
| Brand asterisk button labels | "Marked as a brand channel. Select to change." · "Not marked as a brand channel. Select to change." |
| All Channels export | "Pick a channel to download its forecast workbook." |
| Toolbar | `Lock total budget` · `Reset to 30-day avg.` (from Javier's spec) |
