# Paid Media Forecasting Tool: Execution Plan for Claude Code

Read `docs/paid-media-forecasting/SPEC.md` first. It is the source of truth; this file is the order of work and how each layer is accepted.

## How to run this

- **One layer per session.** Build it, run every check in that layer, commit, push, report, then **stop**. Don't start the next layer until Javier says so.
- **Branch:** `claude/paid-media-forecasting` only. **DO NOT open a pull request. DO NOT merge. DO NOT commit to main.**
- **Before any work:** `git fetch origin && git checkout claude/paid-media-forecasting && git pull --ff-only`, then confirm the head matches the commit in Javier's message.
- **Before Layer 1 only:** the branch must already contain v13 (commit message "Forecasting tool: 1-year note yellow box, workbook tab renamed to The_Math"). If it doesn't, stop and say so.
- **No em dashes** anywhere: `grep -rn $'\xe2\x80\x94' src/components/tools src/pages/tools tests` must print nothing.
- **Copy:**
  - Never change existing copy.
  - Build `[COPY TO APPROVE]` drafts exactly as written in SPEC.md, and list them in your report.
  - If something in SPEC.md looks wrong or ambiguous, stop and ask. Do not guess.
- **Numbers:** no invented numbers, presets or benchmark defaults.
- **Regression anchors** (SPEC.md section 2) must pass in every layer.
- **Independent check:** after each push, Javier sends the SHA for an independent check: byte-level review, a full workbook recalculation and a browser walkthrough. Report exactly what you ran; never claim a check you didn't run.

## Test setup (Layer 1 creates it, every later layer extends it)

- **Location:** `tests/paid-media-forecast/`, run with `node --test tests/paid-media-forecast/`. Node 22 is required by `package.json`, so no new dependency is needed.
- **Inputs:**
  - Load `public/data/` sample CSVs with `fs`.
  - Parse with `parseCsv`, then build `dailySeries` for a channel.
- **`helpers.mjs`:** one function that runs the forward path exactly like the component, with the same inputs (`budget`, `horizon`, stress, settings, `baseChoice`, `excluded`, downstream) and the same order of operations. Every test uses it.
  - If you factor the component's forward path into an exported engine function so both share it, the component must produce identical numbers. The anchors prove that.
- **`anchors.test.mjs`:** the regression anchors table from SPEC.md section 2 (tolerance 1e-3).

---

## Layer 1: Single-channel math and inputs (SPEC.md section 3)

**Build**
1. `HORIZONS` gains 180. At 180 days the yellow box shows the "Directional estimate only..." sentence.
2. `solveBudget` in `paidMediaForecastMath.js` (SPEC.md 3.3).
3. The planning mode toggle and target inputs (3.2), the target-mode summary card, sentence, copy button and unreachable line (3.4), and target-mode export (3.5).

**Acceptance tests** (`tests/paid-media-forecast/solver.test.mjs`). Syncflow sample, LinkedIn, 30 days, default settings; budgets within ±$1:

| Target | Conservative | Expected | Stretch |
|---|---|---|---|
| 1,545 conversions | $46,984 | $46,984 | $44,367 |
| 2,000 conversions | $66,518 | $65,334 | $57,432 |
| 3,000 conversions | $141,515 | $109,666 | $86,148 |
| 400 SQLs in period (25%, lag 10) | $55,955 | $55,955 | $50,871 |

**Edge cases (must pass)**
- **Round trip:** for each solved scenario budget `B`, the forward scenario value at `B` is >= target, and at `B - 1` it is < target.
- **Model A closed form oracle:** with no stress, Model A's budget = `horizon × (target / (a × horizon))^(1/b)`, rounded up. Example: target 2,000 gives 65,333.89, so $65,334.
- **Model B oracle:** budget = `target × cpc × (1 + costChange) / (cvr × max(0, 1 + cvrChange))`.
- **Stress moves the solve the right way:**
  - Cost per click change +20% makes every solved budget larger.
  - Conversion rate change +10% makes every solved budget smaller.
  - For Model B alone, +10% conversion rate divides the budget by exactly 1.1, within ±$1.
- **Model D ceiling:** on the sample, a target of 6,000 in 30 days with only Model D active returns `unreachable`, and the UI shows the unreachable line with `n/a`.
- **Downstream target already covered** by in-flight SQLs (target <= 104.75 at 25%, lag 10) returns budget `0`.
- **Invalid targets:** empty, 0 or negative targets return `invalid`. The UI shows no numbers and no errors.
- **Pace line under the target inputs:** a target of 2,000 conversions shows "Expected budget: $65,334 · $2,178/day vs $1,253/day pace (+74%)". It shows "Expected budget: n/a" in the Model D ceiling case and nothing for an invalid target.
- **Baseline unchanged:**
  - Budget mode is unchanged: all anchors pass.
  - Switching modes back and forth keeps the user's typed budget.
- **At 180 days:** the forecast renders, the weekly chart has 26 weeks, the yellow box shows, and the workbook downloads.

**Report:** SHA, the test output (pass counts), the `[COPY TO APPROVE]` list, and the em dash grep result.

---

## Layer 2: Page flow and sticky summary bar (SPEC.md section 4)

**Build** the page flow (upload card, compact top bar, Scenario inputs card, Your forecast) and the read-only bar exactly as specified.

**Acceptance (manual or Playwright, report which)**
- Before a file loads, the full upload card shows (Prepare your data, Upload and submit). After the sample loads it is replaced by the top bar: "Your data:" with `Change file`, the data check line, then the horizon pills and the channel pills. No "Step 1/2/3" labels anywhere.
- `Change file` reopens the upload card; "Keep this file" closes it; loading a new file closes it by itself.
- The horizon pills are only in the top bar (not in the Scenario inputs card). The 180-day and 1-year notes show under them.
- After the sample loads, the All Channels pill is selected and the All Channels table shows first under "Your forecast". Clicking LinkedIn shows the one-channel forecast (anchors unchanged).
- After the sample loads, the data check is one line with `Details`. Details opens the full table; a file with a flagged channel opens it by itself.
- In All Channels the planning mode toggle is not shown.
- The first block under "Your forecast" is the All Channels table (All Channels) or the forecast summary (one channel, after any warnings).
- The bar is hidden before data loads and appears after scrolling past the top bar. It contains no inputs or selects. Its readout matches the summary card (budget mode), the Expected budget (target mode) or the table's Expected total (All Channels).
- `Edit` scrolls the top bar into view and moves focus to the first channel pill.
- The How it works guide shows above the upload card on load with its three steps. Its headline reads "From CSV to forecast in 3 steps" with no tagline line. "Hide guide" collapses it to the headline and a "How it works" button (`aria-expanded="false"`); that button reopens it. Collapsed steps can't be reached with Tab.
- The Advanced accordion title reads "Advanced: Model methodology (4 active)" on load and drops to (3 active) when one model is unchecked. Each Model breakdown row shows its one-line description.
- Mobile at 390px: `document.documentElement.scrollWidth <= innerWidth`, and Edit is visible.
- All anchors still pass.

---

## Layer 3: All Channels budget mix (SPEC.md section 5)

**Build**
1. Per-channel state refactor first, in its own commit, with no visual change. All anchors must still pass after it.
2. The All Channels entry, toolbar, lock logic and 7-column table.

**Acceptance tests** (`tests/paid-media-forecast/mix.test.mjs` for the pure functions: rebalance and totals)
- **Isolation:** set LinkedIn to $60,000 and switch to Google Search. Its numbers are identical to a fresh load. Switch back: LinkedIn is still $60,000.
- **Per-channel rows match:** each channel row's Conservative, Expected and Stretch equals that channel's single-channel summary at the same budget, exactly.
- **Lock rebalance:**
  - With a total of $100,000 and channels at 50/30/20, moving the first to $70,000 gives the others $18,000 and $12,000.
  - The sum is always exactly the total after rounding (test 1,000 random moves).
  - If all the other channels are at 0, the remainder splits equally.
- **Unlocked:** the total equals the sum and the channels are independent.
- **Reset to 30-day avg.:** each budget = `round(pace_c × horizon)`.
- **Scenario selector:** the CPA and value columns recompute from the selected scenario and the right trio is highlighted. `All` behaves the same as `Expected`.
- **Per-channel ratio:** each channel's value line equals value ÷ spend to 2 decimals. On the sample at "Reset to 30-day avg." for 30 days: LinkedIn 7.27x, Google Search 9.13x, Programmatic 4.34x.
- **n/a cases:**
  - A $0 channel shows `n/a` for cost, never a number.
  - With no revenue column, every value cell and every ratio line shows `n/a`.
- **Footer (additive only):**
  - Spend, the three conversion totals and value are plain sums of the included channels.
  - The total cost cell shows `n/a`, and there is no total ratio line. Check that no code path computes a blended CPA or pipeline-to-spend for this view.
  - Excluded channels are left out of every total.
  - Sample check at "Reset to 30-day avg." for 30 days: total $114,506; Conservative 4,695, Expected 4,775, Stretch 4,858; value $890,765.
- **Brand asterisk** (put the name matching in `mix.test.mjs`):
  - Marked by default: `Programmatic`, `DV360 - Programmatic`, `Google Display`, `Display & Video 360`, `Native`, `OOH`, `Out-of-Home`, `CTV`, `Connected TV`, `Podcast Ads`, `Reddit Ads`, `Quora`, `Twitter`, `X`, `X (Twitter)`, `X (t.co)`.
  - Not marked by default: `LinkedIn`, `Google Search`, `Meta`, `Xandr`, `Box`, `Nextdoor`, `Displayed Leads Co`.
  - On the Syncflow sample, only Programmatic starts marked.
  - Clicking the asterisk flips it, and the choice is saved per channel: unmark Programmatic, switch to LinkedIn and back, and it stays unmarked. Other channels are unaffected.
  - Marking or unmarking changes no number anywhere.
  - The footnote shows only while at least one included channel is marked, and its text matches SPEC.md 5.5 word for word. The accordion copy matches too, and the accordion starts collapsed.
  - Keyboard: the faded asterisk on an unmarked channel can be reached with Tab and becomes visible when focused.
- **Formatted spend inputs:** `$37,589`, `37,589` and `37589` all read as 37589. Invalid text leaves the last valid value. Values display with thousands separators.
- **Channels under 14 days** follow their existing choice (partial, exclude or wait).
- **Frozen column:** it stays visible while the table scrolls horizontally, with a solid background so no text shows through. Nothing in `Planned spend` (header, amount, `/d · /m` line) is ever covered or clipped. There is no page-level overflow at 390px.
- **Toolbar:** one row at 1024px and wider.
- The target mode toggle is limited to `Plan from budget` in All Channels.
- All anchors still pass.

**Report:** both SHAs (the refactor commit and the feature commit), test output, and the `[COPY TO APPROVE]` list.

---

## Layer 4: Workbook restructure and sync (SPEC.md section 6)

**Build** the tab order, move Daily into `The_Math`, add the Monthly breakdown and the Models tab, and handle target-mode export and 180 days.

**Acceptance**
- **Tabs, exactly:** `Forecast`, `Models`, `Assumptions`, `Historical_Data`, `The_Math`. There is no `Daily` tab.
- `The_Math` ends with "Daily breakdown (helper)", and no formula anywhere references a sheet called `Daily`.
- **Weekly and Monthly totals:**
  - The Weekly rows sum to the Forecast summary totals.
  - The Monthly rows sum to the same totals, and the monthly day counts sum to the horizon.
  - This holds at 30, 90, 180 and 365 days.
- **Models tab:** each block's total equals the model's engine total. The description text matches the "How these models work" modal word for word.
- **Target-mode export:** Total planned spend in Assumptions = the Expected solved budget.
- **Full recalculation:** if `soffice` is available, recalculate each generated workbook headless and compare every Forecast value with the engine (relative 1e-6, zero formula errors). If it isn't available, say so and skip. The independent check covers it.
- **Blank template:** opens with every summary value blank and no errors.
- All anchors still pass.

**Report:** SHA, the recalculation result (or "skipped: soffice not available"), and the `[COPY TO APPROVE]` list.
