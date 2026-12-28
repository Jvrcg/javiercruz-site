// Test helpers: build the same inputs the component builds (channelBasics + forecastContext), then run the shared
// forward path (runForecast). The component uses the same calls, so these numbers are the tool's numbers.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseCsv, channelBasics, forecastContext,
  runForecast, downstreamSchedule, solveScenarioBudgets,
} from '../../src/components/tools/paidMediaForecastMath.js';

export const DEFAULT_SETTINGS = { A: { active: true }, B: { active: true }, C: { active: true }, D: { active: true } };

export function loadSample(file = 'syncflow_paid_media_forecast.csv') {
  const path = fileURLToPath(new URL(`../../public/data/${file}`, import.meta.url));
  return parseCsv(readFileSync(path, 'utf8'));
}

// Inputs use the component's units: costChange, cvrChange, weight14, penalty and step in percent.
export function makeContext(parsed, channel, opts = {}) {
  const {
    horizon = 30, costChange = 0, cvrChange = 0, weight14 = 50, penalty = 5, step = 20,
    useFitB = true, customElasticity = 1, settings = DEFAULT_SETTINGS, baseChoice = 'A',
    excluded = new Set(), partialReason = '',
  } = opts;
  // The same two engine calls the component makes.
  const b = channelBasics(parsed.rows, channel, excluded);
  return forecastContext(b, { weight14, penalty, step, useFitB, customElasticity, settings, baseChoice },
    { horizon, costChange, cvrChange, hasClicks: !!parsed.columns.clicks, partialReason });
}

export const defaultBudget = ctx => Math.round(ctx.pace * ctx.horizon * 1.25);

export function forward(ctx, budget = defaultBudget(ctx)) {
  return runForecast(ctx, budget);
}

export function downstreamAt(ctx, budget, pct, lag) {
  const { ens } = runForecast(ctx, budget);
  return downstreamSchedule(ctx.series, ens, pct / 100, lag, ctx.horizon);
}

export function solve(ctx, target, metric = 'conv', ds = null) {
  return solveScenarioBudgets(ctx, target, metric, ds ? { rate: ds.pct / 100, lag: ds.lag } : null);
}

// Scenario value at a budget, for round-trip checks.
export function scenarioValue(ctx, key, budget, metric = 'conv', ds = null) {
  const { ens } = runForecast(ctx, budget);
  if (!ens.ok) return NaN;
  if (metric === 'ds') {
    const s = downstreamSchedule(ctx.series, ens, ds.pct / 100, ds.lag, ctx.horizon);
    return s[{ cons: 'consInPeriod', base: 'baseInPeriod', stretch: 'stretchInPeriod' }[key]];
  }
  return ens[{ cons: 'floorConv', base: 'conv', stretch: 'ceilConv' }[key]];
}
