// All Channels budget mix (Layer 3): rebalance, totals, per-channel rows, n/a rules, brand defaults, formatted input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  channelsOf, channelBasics, runForecast, rebalanceLocked, rescaleLocked, splitWhole, mixRow, mixTotals,
  mixScenario, isBrandByDefault, normalizeChannelName, parseMoneyInput, DAYS_PER_MONTH, BRAND_CHANNEL_DEFAULTS,
} from '../../src/components/tools/paidMediaForecastMath.js';
import { loadSample, makeContext } from './helpers.mjs';

const sample = loadSample();
const CHS = channelsOf(sample.rows);
const resetBudget = (ch, horizon = 30) => Math.round(channelBasics(sample.rows, ch).pace * horizon);
const sumOf = o => Object.values(o).reduce((a, v) => a + v, 0);

test('lock rebalance: 50/30/20 of $100,000, first moves to $70,000 -> $18,000 and $12,000', () => {
  const out = rebalanceLocked({ a: 50000, b: 30000, c: 20000 }, ['a', 'b', 'c'], 'a', 70000, 100000);
  assert.deepEqual(out, { a: 70000, b: 18000, c: 12000 });
});

test('lock rebalance: sum is exactly the total after rounding (1,000 random moves), never negative', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const keys = ['a', 'b', 'c', 'd', 'e'];
  let budgets = { a: 20000, b: 20000, c: 20000, d: 20000, e: 20001 };
  const total = 100001;
  for (let i = 0; i < 1000; i += 1) {
    const k = keys[Math.floor(rnd() * keys.length)];
    budgets = rebalanceLocked(budgets, keys, k, rnd() * total, total);
    assert.equal(sumOf(budgets), total, `move ${i}`);
    for (const v of Object.values(budgets)) { assert.ok(Number.isInteger(v) && v >= 0, `move ${i}: ${v}`); }
  }
});

test('lock rebalance: all others at 0 split the remainder equally; leftover dollar goes to the largest share', () => {
  assert.deepEqual(rebalanceLocked({ a: 100000, b: 0, c: 0 }, ['a', 'b', 'c'], 'a', 40000, 100000), { a: 40000, b: 30000, c: 30000 });
  const odd = rebalanceLocked({ a: 10, b: 0, c: 0, d: 0 }, ['a', 'b', 'c', 'd'], 'a', 0, 10);
  assert.equal(sumOf(odd), 10);
  assert.deepEqual(odd, { a: 0, b: 4, c: 3, d: 3 });
});

test('lock rebalance: channels outside the included list keep their budgets and stay out of the total', () => {
  const out = rebalanceLocked({ a: 50, b: 50, x: 999 }, ['a', 'b'], 'a', 80, 100);
  assert.deepEqual(out, { a: 80, b: 20, x: 999 });
});

test('lock: editing the total rescales every included channel proportionally, summing exactly', () => {
  const out = rescaleLocked({ a: 50000, b: 30000, c: 20000 }, ['a', 'b', 'c'], 123457);
  assert.equal(sumOf(out), 123457);
  assert.deepEqual(out, { a: 61729, b: 37037, c: 24691 });
  assert.deepEqual(splitWhole(5, [], {}), {});
});

test('unlocked: the total equals the sum and each channel row ignores the others', () => {
  const rows = CHS.map((ch, i) => ({ ...mixRow(makeContext(sample, ch), 10000 * (i + 1)), included: true }));
  assert.equal(mixTotals(rows).spend, 10000 + 20000 + 30000);
  const alone = mixRow(makeContext(sample, 'Google Search'), 20000);
  assert.deepEqual(rows[1].base, alone.base);
});

test('isolation: changing LinkedIn settings leaves Google Search identical to a fresh load', () => {
  const fresh = mixRow(makeContext(sample, 'Google Search'), 59247);
  makeContext(sample, 'LinkedIn', { costChange: 20, penalty: 25, baseChoice: 'median' }); // a different channel's settings
  const again = mixRow(makeContext(sample, 'Google Search'), 59247);
  assert.deepEqual(again, fresh);
});

test('per-channel rows equal each channel\'s single-channel summary at the same budget, exactly', () => {
  for (const ch of CHS) {
    for (const budget of [0, 12345, resetBudget(ch), 80000]) {
      const ctx = makeContext(sample, ch);
      const { ens } = runForecast(ctx, budget);
      const row = mixRow(ctx, budget, 'base');
      assert.equal(row.cons, ens.floorConv, `${ch} ${budget}`);
      assert.equal(row.base, ens.conv, `${ch} ${budget}`);
      assert.equal(row.stretch, ens.ceilConv, `${ch} ${budget}`);
      if (budget > 0) assert.equal(row.cost, ens.cpa, `${ch} ${budget}`);
    }
  }
});

test('reset to 30-day avg.: each budget = round(pace x horizon)', () => {
  assert.deepEqual(CHS.map(ch => resetBudget(ch)), [37589, 59247, 17670]);
  for (const h of [14, 60, 90, 180, 365]) {
    for (const ch of CHS) assert.equal(resetBudget(ch, h), Math.round(channelBasics(sample.rows, ch).pace * h));
  }
});

test('scenario selector: cost and value follow the selected scenario; All behaves as Expected', () => {
  assert.equal(mixScenario('all'), 'base');
  assert.equal(mixScenario('base'), 'base');
  assert.equal(mixScenario('cons'), 'cons');
  assert.equal(mixScenario('stretch'), 'stretch');
  const ctx = makeContext(sample, 'LinkedIn');
  const { ens } = runForecast(ctx, 37589);
  const cons = mixRow(ctx, 37589, 'cons'), base = mixRow(ctx, 37589, mixScenario('all')), stretch = mixRow(ctx, 37589, 'stretch');
  assert.equal(cons.cost, 37589 / ens.floorConv); assert.equal(cons.value, ens.floorRev);
  assert.equal(base.cost, 37589 / ens.conv); assert.equal(base.value, ens.rev);
  assert.equal(stretch.cost, 37589 / ens.ceilConv); assert.equal(stretch.value, ens.ceilRev);
});

test('per-channel ratio at reset, 30 days: LinkedIn 7.27x, Google Search 9.13x, Programmatic 4.34x', () => {
  const got = CHS.map(ch => mixRow(makeContext(sample, ch), resetBudget(ch)).ratio.toFixed(2));
  assert.deepEqual(got, ['7.27', '9.13', '4.34']);
  for (const ch of CHS) {
    const r = mixRow(makeContext(sample, ch), resetBudget(ch));
    assert.equal(r.ratio, r.value / r.budget);
  }
});

test('n/a: a $0 channel has no cost; no revenue column means no value and no ratio', () => {
  const zero = mixRow(makeContext(sample, 'LinkedIn'), 0);
  assert.ok(Number.isNaN(zero.cost));
  const noRev = mixRow(makeContext(sample, 'LinkedIn'), 37589, 'base', false);
  assert.ok(Number.isNaN(noRev.value) && Number.isNaN(noRev.ratio));
  assert.ok(Number.isNaN(mixTotals([{ ...noRev, included: true }], false).value));
});

test('footer: additive sums of included channels only, no blended cost or ratio', () => {
  const rows = CHS.map(ch => ({ ...mixRow(makeContext(sample, ch), resetBudget(ch)), included: true }));
  const t = mixTotals(rows);
  assert.equal(t.spend, 114506);
  assert.equal(Math.round(t.cons), 4695);
  assert.equal(Math.round(t.base), 4775);
  assert.equal(Math.round(t.stretch), 4858);
  assert.equal(Math.round(t.value), 890765);
  assert.deepEqual(Object.keys(t).sort(), ['base', 'cons', 'spend', 'stretch', 'value']);
  const excl = mixTotals(rows.map((r, i) => (i === 2 ? { ...r, included: false } : r)));
  assert.equal(excl.spend, 37589 + 59247);
  assert.equal(excl.base, rows[0].base + rows[1].base);
});

test('/d and /m: /m = /d x 30.4375 (average days per month)', () => {
  assert.equal(DAYS_PER_MONTH, 30.4375);
  assert.equal(Math.round((37589 / 30) * DAYS_PER_MONTH), 38137);
});

test('brand asterisk defaults from the channel name', () => {
  const marked = ['Programmatic', 'DV360 - Programmatic', 'Google Display', 'Display & Video 360', 'Native', 'OOH', 'Out-of-Home',
    'CTV', 'Connected TV', 'Podcast Ads', 'Reddit Ads', 'Quora', 'Twitter', 'X', 'X (Twitter)', 'X (t.co)'];
  const unmarked = ['LinkedIn', 'Google Search', 'Meta', 'Xandr', 'Box', 'Nextdoor', 'Displayed Leads Co'];
  for (const n of marked) assert.equal(isBrandByDefault(n), true, n);
  for (const n of unmarked) assert.equal(isBrandByDefault(n), false, n);
  assert.deepEqual(CHS.filter(isBrandByDefault), ['Programmatic']);
  assert.equal(normalizeChannelName('  X (t.co) '), 'x t co');
  assert.ok(BRAND_CHANNEL_DEFAULTS.wholeNames.includes('x'));
});

test('formatted spend input: "$37,589", "37,589" and "37589" read as 37589; anything else is ignored', () => {
  for (const t of ['$37,589', '37,589', '37589', ' $37,589 ', '$ 37589', '0']) {
    assert.equal(parseMoneyInput(t), t.trim() === '0' ? 0 : 37589, t);
  }
  for (const t of ['', 'abc', '37,58', '3,7589', '-500', '37589.5', '$', '1e5', '37 589']) {
    assert.ok(Number.isNaN(parseMoneyInput(t)), t);
  }
});
