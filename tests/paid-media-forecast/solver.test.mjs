// Layer 1 acceptance tests for the backward solver (CLAUDE.md, Layer 1).
// Syncflow sample, LinkedIn, 30 days, default settings unless a test says otherwise. Budgets within +/- $1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solveBudget } from '../../src/components/tools/paidMediaForecastMath.js';
import { loadSample, makeContext, solve, scenarioValue, forward } from './helpers.mjs';

const parsed = loadSample();
const base = makeContext(parsed, 'LinkedIn');
const only = key => ({ A: { active: key === 'A' }, B: { active: key === 'B' }, C: { active: key === 'C' }, D: { active: key === 'D' } });
const within1 = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: got ${actual}, expected ${expected}`);
const KEYS = ['cons', 'base', 'stretch'];
const SQL = { pct: 25, lag: 10 };

const TABLE = [
  ['1,545 conversions', 1545, 'conv', null, [46984, 46984, 44367]],
  ['2,000 conversions', 2000, 'conv', null, [66518, 65334, 57432]],
  ['3,000 conversions', 3000, 'conv', null, [141515, 109666, 86148]],
  ['400 SQLs in period (25%, lag 10)', 400, 'ds', SQL, [55955, 55955, 50871]],
];

for (const [name, target, metric, ds, budgets] of TABLE) {
  test(`solve: ${name}`, () => {
    const r = solve(base, target, metric, ds);
    KEYS.forEach((k, i) => { assert.ok(r[k].ok, `${k} solved`); within1(r[k].budget, budgets[i], k); });
  });

  test(`round trip: ${name}`, () => {
    const r = solve(base, target, metric, ds);
    for (const k of KEYS) {
      const B = r[k].budget;
      assert.ok(scenarioValue(base, k, B, metric, ds) >= target, `${k} at B reaches the target`);
      assert.ok(scenarioValue(base, k, B - 1, metric, ds) < target, `${k} at B - 1 misses the target`);
    }
  });
}

test('Model A closed form oracle (no stress): target 2,000 gives $65,334', () => {
  const ctx = makeContext(parsed, 'LinkedIn', { settings: only('A'), baseChoice: 'A' });
  const { a, b } = ctx.fit;
  for (const target of [800, 2000, 3500]) {
    const oracle = Math.ceil(ctx.horizon * Math.pow(target / (a * ctx.horizon), 1 / b));
    within1(solve(ctx, target).base.budget, oracle, `target ${target}`);
  }
  assert.equal(Math.ceil(30 * Math.pow(2000 / (a * 30), 1 / b)), 65334);
  within1(solve(ctx, 2000).base.budget, 65334, 'target 2000');
});

test('Model B oracle: target x cpc x (1 + cost change) / (cvr x max(0, 1 + cvr change))', () => {
  for (const [costChange, cvrChange] of [[0, 0], [20, 0], [0, 10], [-15, -20]]) {
    const ctx = makeContext(parsed, 'LinkedIn', { settings: only('B'), baseChoice: 'B', costChange, cvrChange });
    const { cpc, cvr } = ctx.funnel;
    const oracle = 2000 * cpc * (1 + costChange / 100) / (cvr * Math.max(0, 1 + cvrChange / 100));
    within1(solve(ctx, 2000).base.budget, oracle, `cost ${costChange}%, cvr ${cvrChange}%`);
  }
});

test('stress: cost per click +20% makes every solved budget larger', () => {
  const now = solve(base, 2000), up = solve(makeContext(parsed, 'LinkedIn', { costChange: 20 }), 2000);
  for (const k of KEYS) assert.ok(up[k].budget > now[k].budget, `${k}: ${up[k].budget} > ${now[k].budget}`);
});

test('stress: conversion rate +10% makes every solved budget smaller', () => {
  const now = solve(base, 2000), up = solve(makeContext(parsed, 'LinkedIn', { cvrChange: 10 }), 2000);
  for (const k of KEYS) assert.ok(up[k].budget < now[k].budget, `${k}: ${up[k].budget} < ${now[k].budget}`);
});

test('stress: Model B alone, +10% conversion rate divides the budget by 1.1', () => {
  const b0 = solve(makeContext(parsed, 'LinkedIn', { settings: only('B'), baseChoice: 'B' }), 2000).base.budget;
  const b1 = solve(makeContext(parsed, 'LinkedIn', { settings: only('B'), baseChoice: 'B', cvrChange: 10 }), 2000).base.budget;
  within1(b1, b0 / 1.1, 'budget with +10% CVR');
});

test('Model D ceiling: 6,000 in 30 days with only Model D is unreachable', () => {
  const ctx = makeContext(parsed, 'LinkedIn', { settings: only('D'), baseChoice: 'D' });
  const r = solve(ctx, 6000);
  for (const k of KEYS) assert.deepEqual(r[k], { ok: false, reason: 'unreachable' });
  // D flattens near 5,385 in 30 days (SPEC.md 3.3); it never passes 5,400 even at $1B.
  const top = forward(ctx, 1e9).ens.conv;
  assert.ok(top > 5385 && top < 5400, `Model D at $1B: ${top}`);
});

test('downstream target already covered by in-flight SQLs returns budget 0', () => {
  for (const target of [50, 104.75]) {
    const r = solve(base, target, 'ds', SQL);
    for (const k of KEYS) assert.deepEqual(r[k], { ok: true, budget: 0 }, `target ${target}, ${k}`);
  }
  const r = solve(base, 104.76, 'ds', SQL);
  for (const k of KEYS) assert.ok(r[k].budget > 0, `just above the in-flight SQLs, ${k} needs spend`);
});

test('invalid targets: empty, 0, negative or not a number', () => {
  for (const target of ['', 0, -5, NaN, undefined, null, '2000']) {
    assert.deepEqual(solveBudget(() => 1e9, target), { ok: false, reason: 'invalid' }, `target ${JSON.stringify(target)}`);
    const r = solve(base, target);
    for (const k of KEYS) assert.deepEqual(r[k], { ok: false, reason: 'invalid' });
  }
});

test('Model A exponent not above 0: A and C (on A\'s exponent) are left out of the solve', () => {
  const ctx = { ...base, fit: { ...base.fit, b: -0.2 }, elasticity: -0.2 };
  const r = solve({ ...ctx, settings: only('A'), baseChoice: 'A' }, 2000);
  for (const k of KEYS) assert.deepEqual(r[k], { ok: false, reason: 'unreachable' });
  const both = solve(ctx, 2000); // B and D still solve
  for (const k of KEYS) assert.ok(both[k].ok, k);
});

test('180 days: forward path runs for 180 days and the solver round-trips', () => {
  const ctx = makeContext(parsed, 'LinkedIn', { horizon: 180 });
  const { ens } = forward(ctx);
  assert.ok(ens.ok);
  assert.equal(ens.daily.base.length, 180);
  const r = solve(ctx, 10000);
  for (const k of KEYS) {
    assert.ok(scenarioValue(ctx, k, r[k].budget) >= 10000);
    assert.ok(scenarioValue(ctx, k, r[k].budget - 1) < 10000);
  }
});
