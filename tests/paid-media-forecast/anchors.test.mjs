// Regression anchors (SPEC.md section 2): Syncflow sample, LinkedIn, 30 days, default settings. Tolerance 1e-3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSample, makeContext, defaultBudget, forward, downstreamAt } from './helpers.mjs';

const parsed = loadSample();
const TOL = 1e-3;
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= TOL, `${label}: got ${actual}, expected ${expected}`);

test('default budget is $46,986', () => {
  assert.equal(defaultBudget(makeContext(parsed, 'LinkedIn')), 46986);
});

const ROWS = [
  ['Defaults', {}, [1545.0666, 1545.0666, 1636.2382, 30.4103], [1545.0666, 1636.2382, 1595.1307, 1585.4582]],
  ['Conversion rate change +10%', { cvrChange: 10 }, [1699.5733, 1699.5733, 1799.8621, 27.6458], [1699.5733, 1799.8621, 1754.6438, 1744.0040]],
  ['Cost per click change +20%', { costChange: 20 }, [1321.2152, 1339.5502, 1382.9551, 35.0760], [1339.5502, 1363.5319, 1382.9551, 1321.2152]],
];
for (const [name, opts, [cons, exp, stretch, cpa], models] of ROWS) {
  test(`anchor: ${name}`, () => {
    const ctx = makeContext(parsed, 'LinkedIn', opts);
    const { ens, results } = forward(ctx, 46986);
    near(ens.floorConv, cons, 'Conservative');
    near(ens.conv, exp, 'Expected');
    near(ens.ceilConv, stretch, 'Stretch');
    near(ens.cpa, cpa, 'Expected CPA');
    ['A', 'B', 'C', 'D'].forEach((k, i) => near(results[k].totalConv, models[i], `Model ${k}`));
  });
}

test('anchor: SQLs, 25%, lag 10', () => {
  const s = downstreamAt(makeContext(parsed, 'LinkedIn'), 46986, 25, 10);
  near(s.consInPeriod, 362.2611, 'cons in period');
  near(s.baseInPeriod, 362.2611, 'expected in period');
  near(s.stretchInPeriod, 377.4564, 'stretch in period');
  near(s.baseGenerated, 386.2667, 'expected generated');
});

test('anchor: SQLs, 25%, lag 45', () => {
  const s = downstreamAt(makeContext(parsed, 'LinkedIn'), 46986, 25, 45);
  near(s.consInPeriod, 349.75, 'cons in period');
  near(s.baseInPeriod, 349.75, 'expected in period');
  near(s.stretchInPeriod, 349.75, 'stretch in period');
  near(s.baseGenerated, 386.2667, 'expected generated');
});
