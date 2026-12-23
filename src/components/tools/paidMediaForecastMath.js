// Paid Media Forecasting Tool math. Pure functions, no React, no network.
// Every model returns { ok, reason, totalConv, totalRev, daily[] } so the UI can
// drop a model that cannot be computed instead of showing NaN.

// Required to run any model. The optional columns unlock Model B (clicks, impressions), revenue and ROAS, and the channel filter.
export const REQUIRED_COLS = ['date', 'spend', 'conversions'];
export const OPTIONAL_COLS = ['clicks', 'impressions', 'revenue', 'channel'];
const NUM_COLS = ['spend', 'impressions', 'clicks', 'conversions', 'revenue'];
export const HORIZONS = [14, 30, 60, 90, 180, 365];
export const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const ALL = '__all__';
// Model C and Model D both need a 14-day window, so 14 days per channel is the floor.
export const MIN_DAYS = 14;
const DAY_MS = 86400000;

// == small helpers ==
const num = v => (Number.isFinite(v) ? v : NaN);
const sum = (arr, f) => arr.reduce((s, r) => s + f(r), 0);
export const safeDiv = (a, b) => (b > 0 && Number.isFinite(a) ? a / b : NaN);
export const isNum = v => typeof v === 'number' && Number.isFinite(v);

export function toISO(d) {
  const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0'), dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
const fromISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const dowOf = iso => fromISO(iso).getUTCDay();
const dayIndex = (iso, firstIso) => Math.round((fromISO(iso) - fromISO(firstIso)) / DAY_MS);

// == CSV parsing ==
function splitCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function parseNumber(s) {
  if (s == null) return NaN;
  const clean = String(s).replace(/[$,%\s]/g, '');
  if (clean === '' || clean === '-') return 0;
  return Number(clean);
}

function parseDate(s) {
  const t = String(s).trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return toISO(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); // M/D/YYYY (US format)
  if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return toISO(new Date(Date.UTC(y, +m[1] - 1, +m[2]))); }
  return null;
}

// Returns { rows, errors[], badRows[], dupes }. Rows with the same date + channel are summed.
export function parseCsv(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (lines.length < 2) return { rows: [], errors: ['The file has no data rows.'] };
  const header = splitCsvLine(lines[0]).map(h => h.toLowerCase().replace(/[^a-z]/g, ''));
  const idx = {};
  for (const col of [...REQUIRED_COLS, ...OPTIONAL_COLS]) idx[col] = header.indexOf(col);
  const missing = REQUIRED_COLS.filter(c => idx[c] < 0);
  if (missing.length) return { rows: [], errors: [`Missing column(s): ${missing.join(', ')}. Required: ${REQUIRED_COLS.join(', ')}. Optional: ${OPTIONAL_COLS.join(', ')}.`] };
  // Which optional columns the file has. A missing numeric column reads as 0 on every row.
  const columns = Object.fromEntries(OPTIONAL_COLS.map(c => [c, idx[c] >= 0]));

  const map = new Map(); const errors = []; const badRows = []; let dupes = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const date = parseDate(cells[idx.date]);
    const vals = {};
    for (const c of NUM_COLS) vals[c] = idx[c] >= 0 ? parseNumber(cells[idx[c]]) : 0;
    if (!date || Object.values(vals).some(v => !Number.isFinite(v) || v < 0)) { badRows.push(i + 1); continue; }
    const channel = idx.channel >= 0 && cells[idx.channel] ? cells[idx.channel] : 'All data';
    const key = `${date}|${channel}`;
    if (map.has(key)) dupes++;
    const prev = map.get(key) || { date, channel, spend: 0, impressions: 0, clicks: 0, conversions: 0, revenue: 0 };
    for (const c of NUM_COLS) prev[c] += vals[c];
    map.set(key, prev);
  }
  const rows = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { rows, errors, badRows, dupes, columns };
}

export const channelsOf = rows => [...new Set(rows.map(r => r.channel))];

// One row per date for the chosen channel (or every channel summed when channel === ALL).
export function dailySeries(rows, channel) {
  const map = new Map();
  for (const r of rows) {
    if (channel !== ALL && r.channel !== channel) continue;
    const p = map.get(r.date) || { date: r.date, spend: 0, impressions: 0, clicks: 0, conversions: 0, revenue: 0 };
    p.spend += r.spend; p.impressions += r.impressions; p.clicks += r.clicks; p.conversions += r.conversions; p.revenue += r.revenue;
    map.set(r.date, p);
  }
  return [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Days whose date falls within the last n calendar days of the series.
export function trailing(series, n) {
  if (!series.length) return [];
  const last = fromISO(series[series.length - 1].date);
  const cutoff = last - (n - 1) * DAY_MS;
  return series.filter(d => fromISO(d.date) >= cutoff);
}

// Trailing 30-day spend per calendar day: the "historical pace".
export function dailyPace(series) {
  const t = trailing(series, 30);
  if (!t.length) return NaN;
  const span = Math.min(30, dayIndex(series[series.length - 1].date, t[0].date) + 1);
  return safeDiv(sum(t, d => d.spend), span);
}

// Trailing 30-day daily average of any column, over the same span as dailyPace (first date in the window to the last date).
export function trailingDailyAvg(series, key) {
  const t = trailing(series, 30);
  if (!t.length) return NaN;
  const span = Math.min(30, dayIndex(series[series.length - 1].date, t[0].date) + 1);
  return safeDiv(sum(t, d => d[key]), span);
}

export function funnelAverages(series) {
  const t = trailing(series, 30);
  const s = sum(t, d => d.spend), i = sum(t, d => d.impressions), c = sum(t, d => d.clicks), v = sum(t, d => d.conversions), r = sum(t, d => d.revenue);
  return { cpm: safeDiv(s, i) * 1000, cpc: safeDiv(s, c), ctr: safeDiv(c, i), cvr: safeDiv(v, c), aov: safeDiv(r, v), days: t.length, conversions: v, clicks: c };
}

// Future calendar dates, starting the day after the last date in the data.
export function futureDates(series, horizon) {
  if (!series.length) return [];
  const last = fromISO(series[series.length - 1].date);
  return Array.from({ length: horizon }, (_, k) => toISO(new Date(+last + (k + 1) * DAY_MS)));
}

const flatDaily = (total, horizon) => Array.from({ length: horizon }, () => total / horizon);
const fail = reason => ({ ok: false, reason, totalConv: NaN, totalRev: NaN, daily: [] });


// == Statistics helpers (no external packages) ==
// Checked against scipy.stats 1.18.1 (t p-values, t critical values, Poisson intervals, OLS slope tests) on 2026-12-10.
export const CONF = 0.95; // the standard 95% convention

function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5; tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const v of c) ser += v / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

// Regularized incomplete beta I_x(a, b) (continued fraction).
function betacf(a, b, x) {
  const EPS = 1e-14, FPMIN = 1e-300;
  let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
function ibeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}

// Two-sided p-value for a t statistic with df degrees of freedom.
export function tPValue(t, df) { return ibeta(df / (df + t * t), df / 2, 0.5); }

// Critical t value: two-sided, so P(|T| > tcrit) = 1 - conf.
export function tCrit(conf, df) {
  let lo = 0, hi = 1000;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; tPValue(mid, df) > 1 - conf ? (lo = mid) : (hi = mid); }
  return (lo + hi) / 2;
}

// Regularized lower incomplete gamma P(a, x).
function gammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a, sumv = 1 / a, del = sumv;
    for (let n = 0; n < 1000; n++) { ap++; del *= x / ap; sumv += del; if (Math.abs(del) < Math.abs(sumv) * 1e-15) break; }
    return sumv * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300; c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}
function chi2Inv(prob, k) {
  let lo = 0, hi = Math.max(10, k * 10 + 100);
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; gammaP(k / 2, mid / 2) < prob ? (lo = mid) : (hi = mid); }
  return (lo + hi) / 2;
}

// Exact (Garwood) interval for a Poisson count k.
export function poissonCI(k, conf = CONF) {
  const a = 1 - conf;
  return [k === 0 ? 0 : chi2Inv(a / 2, 2 * k) / 2, chi2Inv(1 - a / 2, 2 * k + 2) / 2];
}

// Slope test summary: CI at CONF, p-value, and the highest confidence at which the slope is distinguishable from 0 (= 1 - p).
function slopeTest(est, se, df) {
  if (!(df >= 1) || !(se > 0)) return null;
  const t = est / se, tc = tCrit(CONF, df), p = tPValue(Math.abs(t), df);
  return { se, df, t, p, ci: [est - tc * se, est + tc * se], significant: p < 1 - CONF, confidence: 1 - p };
}

// == Model A: power regression, ln(conv) = ln(a) + b ln(spend) ==
export function fitPower(points) {
  const p = points.filter(d => d.spend > 0 && d.conversions > 0); // Math.log(0) guard
  const n = p.length;
  if (n < 3) return { ok: false, reason: `Needs 3+ days with spend and conversions above 0 (has ${n}).`, n };
  const X = p.map(d => Math.log(d.spend)), Y = p.map(d => Math.log(d.conversions));
  const mx = X.reduce((a, b) => a + b, 0) / n, my = Y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (X[i] - mx) * (Y[i] - my); sxx += (X[i] - mx) ** 2; syy += (Y[i] - my) ** 2; }
  if (sxx === 0) return { ok: false, reason: 'All included days have the same spend, so no curve can be fit.', n };
  const b = sxy / sxx;
  const lnA = my - b * mx;
  const r2 = syy === 0 ? NaN : (sxy * sxy) / (sxx * syy);
  const spends = p.map(d => d.spend);
  // Residual standard error in log space, for the slope test and the projection interval.
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (Y[i] - (lnA + b * X[i])) ** 2;
  const df = n - 2, s = df > 0 ? Math.sqrt(sse / df) : NaN;
  const test = slopeTest(b, s / Math.sqrt(sxx), df);
  return { ok: true, a: Math.exp(lnA), b, r2, n, minSpend: Math.min(...spends), maxSpend: Math.max(...spends), lnA, mx, sxx, s, df, test };
}

export function modelA({ fit, dailyTarget, horizon, aov }) {
  if (!fit.ok) return fail(fit.reason);
  const perDay = fit.a * Math.pow(dailyTarget, fit.b);
  if (!isNum(perDay)) return fail('Projection is not a number.');
  const totalConv = perDay * horizon;
  // 95% interval for the fitted (mean) log response at the target spend, transformed back.
  let range = null;
  if (fit.df >= 1 && fit.s > 0 && dailyTarget > 0) {
    const x0 = Math.log(dailyTarget), se = fit.s * Math.sqrt(1 / fit.n + (x0 - fit.mx) ** 2 / fit.sxx), tc = tCrit(CONF, fit.df);
    const mid = fit.lnA + fit.b * x0;
    range = [Math.exp(mid - tc * se) * horizon, Math.exp(mid + tc * se) * horizon];
  }
  return { ok: true, totalConv, totalRev: totalConv * aov, daily: flatDaily(totalConv, horizon), range };
}

// == Model B: bottom-up funnel ==
// costLever 'cpc': clicks = budget / CPC, then clicks x CVR.
// costLever 'cpm': impressions = budget / CPM x 1000, then x CTR x CVR.
// With no stress-test change both give the same baseline (budget x trailing conversions / trailing spend);
// the lever only decides which cost the slider moves.
export function modelB({ funnel, budget, horizon, costLever = 'cpc', costChange = 0, cvrChange = 0 }) {
  const { cpm, cpc, ctr, cvr, aov } = funnel;
  const adjCvr = cvr * (1 + cvrChange);
  let totalConv, adjCpm = NaN, adjCpc = NaN, impressions = NaN, clicks = NaN;
  if (costLever === 'cpm') {
    if (![cpm, ctr, cvr].every(isNum) || cpm <= 0) return fail('Trailing 30 days need spend, impressions, clicks and conversions above 0.');
    adjCpm = cpm * (1 + costChange);
    if (adjCpm <= 0) return fail('Adjusted CPM must stay above 0.');
    impressions = (budget / adjCpm) * 1000;
    clicks = impressions * ctr;
  } else {
    if (![cpc, cvr].every(isNum) || cpc <= 0) return fail('Trailing 30 days need spend, clicks and conversions above 0.');
    adjCpc = cpc * (1 + costChange);
    if (adjCpc <= 0) return fail('Adjusted CPC must stay above 0.');
    clicks = budget / adjCpc;
  }
  totalConv = clicks * Math.max(0, adjCvr);
  // Precision: exact Poisson interval on the trailing 30-day conversion count, scaled to the projection.
  const k = funnel.conversions, ci = poissonCI(k);
  const range = k > 0 ? [totalConv * ci[0] / k, totalConv * ci[1] / k] : null;
  const cvrRange = funnel.clicks > 0 ? [ci[0] / funnel.clicks, ci[1] / funnel.clicks] : null;
  return { ok: true, totalConv, totalRev: totalConv * (isNum(aov) ? aov : 0), daily: flatDaily(totalConv, horizon), adjCpm, adjCpc, adjCvr, impressions, clicks, range, cvrRange, k };
}

// == Model C: day-of-week seasonality + linear trend ==
export function seasonality(series) {
  if (series.length < 14) return { ok: false, reason: `Needs 14+ days of history (has ${series.length}).` };
  const first = series[0].date;
  const overall = sum(series, d => d.conversions) / series.length;
  if (!(overall > 0)) return { ok: false, reason: 'No conversions in the history.' };
  const byDow = Array.from({ length: 7 }, () => []);
  for (const d of series) byDow[dowOf(d.date)].push(d.conversions);
  if (byDow.some(a => a.length === 0)) return { ok: false, reason: 'Every day of the week must appear at least once.' };
  const index = byDow.map(a => (a.reduce((x, y) => x + y, 0) / a.length) / overall);
  // Trend on deseasonalized conversions vs calendar day index (gaps allowed).
  const pts = series.map(d => ({ t: dayIndex(d.date, first), y: index[dowOf(d.date)] > 0 ? d.conversions / index[dowOf(d.date)] : d.conversions }));
  const n = pts.length, mt = sum(pts, p => p.t) / n, my = sum(pts, p => p.y) / n;
  let stt = 0, sty = 0;
  for (const p of pts) { stt += (p.t - mt) ** 2; sty += (p.t - mt) * (p.y - my); }
  const slope = stt > 0 ? sty / stt : 0;
  const intercept = my - slope * mt;
  let sse = 0;
  for (const q of pts) sse += (q.y - (intercept + slope * q.t)) ** 2;
  const df = n - 2;
  const test = stt > 0 && df >= 1 ? slopeTest(slope, Math.sqrt(sse / df) / Math.sqrt(stt), df) : null;
  return { ok: true, index, slope, intercept, first, test, resid: { s: df >= 1 ? Math.sqrt(sse / df) : NaN, n, mt, stt, df } };
}

export function modelC({ seas, series, dailyTarget, pace, elasticity, horizon, aov }) {
  if (!seas.ok) return fail(seas.reason);
  if (!isNum(elasticity)) return fail('Budget elasticity is not set (Model A unavailable). Turn off "Use Model A exponent" and set it by hand.');
  if (!(pace > 0)) return fail('Trailing 30-day spend is 0, so the budget change cannot be scaled.');
  const scale = Math.pow(dailyTarget / pace, elasticity);
  const dates = futureDates(series, horizon);
  const daily = dates.map(iso => {
    const t = dayIndex(iso, seas.first);
    return Math.max(0, seas.intercept + seas.slope * t) * seas.index[dowOf(iso)] * scale;
  });
  const totalConv = daily.reduce((a, b) => a + b, 0);
  // Per-day weight on the fitted trend line (day-of-week index x budget scale) and its day index, for intervals.
  const w = dates.map(iso => seas.index[dowOf(iso)] * scale);
  const tv = dates.map(iso => dayIndex(iso, seas.first));
  const cInfo = { w, tv, resid: seas.resid };
  return { ok: true, totalConv, totalRev: totalConv * aov, daily, scale, cInfo, range: cRange(cInfo, daily, 0, daily.length) };
}

// 95% interval for Model C's projection over days [i, i + len), from the trend regression.
// The projection is a weighted sum of the fitted trend line, so its variance is
// s^2 * [ (sum w)^2 / n + (sum w * (t - mean t))^2 / Stt ], exact for a straight-line OLS fit.
// Seasonality indices are treated as fixed (not re-estimated), so the range covers trend uncertainty only.
function cRange(cInfo, daily, i, len) {
  const { w, tv, resid } = cInfo;
  if (!(resid.df >= 1) || !(resid.s > 0) || !(resid.stt > 0)) return null;
  let sw = 0, swt = 0, pt = 0;
  for (let k = i; k < i + len; k++) { sw += w[k]; swt += w[k] * (tv[k] - resid.mt); pt += daily[k]; }
  const hw = tCrit(CONF, resid.df) * resid.s * Math.sqrt((sw * sw) / resid.n + (swt * swt) / resid.stt);
  return [Math.max(0, pt - hw), pt + hw];
}

// 95% range for one model over days [i, i + len) of the horizon.
// A, B and D spread evenly across days, so their range scales with the share of days. C uses its own formula.
export function periodRange(r, i, len) {
  if (!r?.ok) return null;
  if (r.cInfo) return cRange(r.cInfo, r.daily, i, len);
  if (!r.range || !(r.totalConv > 0)) return null;
  const pt = r.daily.slice(i, i + len).reduce((a, b) => a + b, 0);
  return [pt * r.range[0] / r.totalConv, pt * r.range[1] / r.totalConv];
}

// Projected numbers by period. mode 'week' = 7-day weeks from the day after the data ends (last one may be short);
// mode 'month' = calendar months (first and last may be partial). Consensus uses the same weights as the forecast cards.
export function periodTable(series, results, ens, horizon, mode, dailySpend, aov, ds = null) {
  const dates = futureDates(series, horizon);
  const groups = [];
  if (mode === 'week') {
    for (let i = 0; i < dates.length; i += 7) groups.push({ i, len: Math.min(7, dates.length - i) });
  } else {
    dates.forEach((d, k) => { const key = d.slice(0, 7); if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, i: k, len: 0 }); groups[groups.length - 1].len++; });
  }
  const part = (arr, g) => arr.slice(g.i, g.i + g.len).reduce((a, b) => a + b, 0);
  return groups.map(g => {
    const conv = part(ens.daily.base, g);
    const spend = dailySpend * g.len;
    const start = dates[g.i], end = dates[g.i + g.len - 1];
    const models = Object.fromEntries(Object.keys(results).map(k => [k, results[k].ok ? part(results[k].daily, g) : NaN]));
    return {
      start, end, days: g.len, spend, conv, models,
      floor: part(ens.daily.cons, g), ceil: part(ens.daily.stretch, g),
      rev: conv * aov, cpa: safeDiv(spend, conv), roas: safeDiv(conv * aov, spend),
      ds: ds ? part(ds.base, g) : NaN,
    };
  });
}

// == Model D: trailing CPA with scaling decay penalty ==
export function modelD({ series, budget, horizon, pace, dailyTarget, weight14, penalty, step, aov }) {
  const t14 = trailing(series, 14), t30 = trailing(series, 30);
  const cpa14 = safeDiv(sum(t14, d => d.spend), sum(t14, d => d.conversions));
  const cpa30 = safeDiv(sum(t30, d => d.spend), sum(t30, d => d.conversions));
  if (!isNum(cpa14) || !isNum(cpa30)) return fail('Trailing 14 or 30 days have no conversions, so CPA is undefined.');
  const base = weight14 * cpa14 + (1 - weight14) * cpa30;
  const increase = pace > 0 ? dailyTarget / pace - 1 : 0;
  // Penalty applies to increases only. A budget cut keeps the base CPA (conservative choice).
  const mult = increase > 0 && step > 0 ? 1 + penalty * (increase / step) : 1;
  const cpa = base * mult;
  const totalConv = safeDiv(budget, cpa);
  if (!isNum(totalConv)) return fail('CPA is 0.');
  // Precision: exact Poisson interval on each window's conversion count gives a CPA range per window.
  // The two ranges are blended with the same weight as the point estimate. This is an approximation:
  // it treats both windows' bounds as moving together (they share 14 days of data).
  const k14 = sum(t14, d => d.conversions), k30 = sum(t30, d => d.conversions);
  const c14 = poissonCI(k14), c30 = poissonCI(k30), s14 = sum(t14, d => d.spend), s30 = sum(t30, d => d.spend);
  const cpaHi = (weight14 * s14 / Math.max(c14[0], 1e-9) + (1 - weight14) * s30 / Math.max(c30[0], 1e-9)) * mult;
  const cpaLo = (weight14 * s14 / c14[1] + (1 - weight14) * s30 / c30[1]) * mult;
  const cpaRange = [cpaLo, cpaHi];
  const range = [budget / cpaHi, budget / cpaLo];
  return { ok: true, totalConv, totalRev: totalConv * aov, daily: flatDaily(totalConv, horizon), cpa14, cpa30, base, mult, cpa, cpaRange, range, k14, k30 };
}

// == Stress test (applies to all four models) ==
// costChange: +20 means each click costs 20% more, so the same budget buys 1 / 1.2 of the clicks.
// cvrChange: -10 means 10% fewer of those clicks convert. Spend curve and Seasonality run on the effective spend
// (spend / (1 + cost change)); every model's conversions are then scaled by (1 + CVR change).
export function stressFactors(costChange = 0, cvrChange = 0) {
  return { spend: 1 / (1 + costChange), conv: Math.max(0, 1 + cvrChange) };
}
// Scale a model result's conversions (daily, totals, 95% range) by f. Model D's cost per conversion moves the other way.
export function applyStress(r, f) {
  if (!r?.ok || f === 1) return r;
  const out = { ...r, totalConv: r.totalConv * f, totalRev: r.totalRev * f, daily: r.daily.map(v => v * f) };
  if (r.range) out.range = [r.range[0] * f, r.range[1] * f];
  if (r.cInfo) out.cInfo = { ...r.cInfo, w: r.cInfo.w.map(v => v * f) };
  if (isNum(r.cpa) && f > 0) { out.cpa = r.cpa / f; if (r.cpaRange) out.cpaRange = [r.cpaRange[0] / f, r.cpaRange[1] / f]; }
  return out;
}

// == Downstream stage with a lag ==
// A stage (for example SQLs) lands `lag` days after the conversion. For forecast day d (1..horizon):
//   d <= lag: the conversion happened before the forecast starts, so use the actual conversions on (last date + d - lag).
//   d >  lag: use the scenario's forecast conversions from day d - lag.
// Both are multiplied by the stage rate. Separately for Conservative, Expected and Stretch.
export function downstreamSchedule(series, ens, rate, lag, horizon) {
  if (!ens?.ok || !series.length || !(rate > 0)) return null;
  const L = Math.max(0, Math.floor(lag || 0));
  const last = fromISO(series[series.length - 1].date);
  const byDate = new Map(series.map(d => [d.date, d.conversions]));
  const shift = arr => Array.from({ length: horizon }, (_, i) => {
    const day = i + 1;
    if (day <= L) return (byDate.get(toISO(new Date(+last + (day - L) * DAY_MS))) || 0) * rate;
    return arr[i - L] * rate;
  });
  const out = { lag: L, cons: shift(ens.daily.cons), base: shift(ens.daily.base), stretch: shift(ens.daily.stretch) };
  const tot = a => a.reduce((x, y) => x + y, 0);
  for (const k of ['cons', 'base', 'stretch']) {
    const fc = k === 'base' ? ens.daily.base : ens.daily[k];
    out[`${k}InPeriod`] = tot(out[k]);                                            // lands inside the dates, incl. in-flight from past spend
    out[`${k}Generated`] = tot(fc) * rate;                                          // everything this spend generates
    out[`${k}After`] = tot(fc.slice(Math.max(0, horizon - L))) * rate;              // generated by this spend, lands after the window
    out[`${k}InFlight`] = tot(out[k].slice(0, Math.min(L, horizon)));               // from conversions before the window
  }
  return out;
}

// == Ensemble ==

// == Conservative / Expected / Stretch ==
// Models in use = available (result.ok) and switched on. Each scenario is a whole model (or, for the median,
// the average of the middle one or two models), picked by its total over the horizon. Using whole models means
// the weekly or monthly rows of each scenario add up exactly to its total.
//   Conservative = model with the lowest total. Stretch = model with the highest total.
//   Expected = the chosen model (default Model A), or the median of the models in use. If the chosen model is
//   off or unavailable, Expected falls back to the median.
// Ties keep model order (A, B, C, D): the earliest model wins.
export const BASE_OPTIONS = [
  { key: 'A', label: 'Model A: Diminishing returns (Default)' },
  { key: 'median', label: 'Median of all 4 models (Middle of the road)' },
  { key: 'B', label: 'Model B: Bottom-up funnel' },
  { key: 'C', label: 'Model C: Seasonality + trend' },
  { key: 'D', label: 'Model D: Trailing pace' },
];
export function medianKeys(live) {
  const sorted = [...live].sort((a, b) => a.result.totalConv - b.result.totalConv); // stable: ties keep model order
  const n = sorted.length, mid = Math.floor(n / 2);
  return (n % 2 ? [sorted[mid]] : [sorted[mid - 1], sorted[mid]]).map(m => m.key);
}
export function ensemble(models, settings, budget, horizon, baseChoice = 'A') {
  const live = models.filter(m => m.result.ok && settings[m.key].active);
  if (!live.length) return { ok: false, reason: 'Turn on at least one model.' };
  const byKey = Object.fromEntries(live.map(m => [m.key, m]));
  let consKey = live[0].key, stretchKey = live[0].key;
  for (const m of live) {
    if (m.result.totalConv < byKey[consKey].result.totalConv) consKey = m.key;
    if (m.result.totalConv > byKey[stretchKey].result.totalConv) stretchKey = m.key;
  }
  const baseFallback = baseChoice !== 'median' && !byKey[baseChoice];
  const baseKeys = baseChoice !== 'median' && byKey[baseChoice] ? [baseChoice] : medianKeys(live);
  const avg = (keys, f) => keys.reduce((a, k) => a + f(byKey[k].result), 0) / keys.length;
  const daily = keys => Array.from({ length: horizon }, (_, i) => avg(keys, r => r.daily[i]));
  const conv = avg(baseKeys, r => r.totalConv), rev = avg(baseKeys, r => r.totalRev);
  return {
    ok: true, live: live.map(m => m.key), baseKeys, baseFallback, consKey, stretchKey,
    conv, rev, cpa: safeDiv(budget, conv), roas: safeDiv(rev, budget),
    floorConv: byKey[consKey].result.totalConv, ceilConv: byKey[stretchKey].result.totalConv,
    floorRev: byKey[consKey].result.totalRev, ceilRev: byKey[stretchKey].result.totalRev,
    daily: { base: daily(baseKeys), cons: daily([consKey]), stretch: daily([stretchKey]) },
  };
}

// == Forward path at one budget ==
// The four models (stress test applied) and the Conservative / Expected / Stretch scenarios for one total budget.
// The tool's budget mode and the target-mode solver both run this, so the two always agree.
// == Per-channel inputs ==
// Everything about one channel that comes from its own history only (strict channel isolation: no blending).
// excluded: the dates left out of Model A's curve fit for this channel.
export function channelBasics(rows, channel, excluded) {
  const series = dailySeries(rows, channel);
  const fit = fitPower(series.filter(d => !(excluded && excluded.has(d.date))));
  const seas = seasonality(series);
  const funnel = funnelAverages(series);
  const pace = dailyPace(series);
  return { series, fit, seas, funnel, pace, aov: isNum(funnel.aov) ? funnel.aov : 0 };
}

// The forward-path context for one channel. cs is that channel's own settings (weight14, penalty and step in percent),
// g the shared ones: horizon, costChange and cvrChange (percent), hasClicks, partialReason.
// The single-channel view and the All Channels table both build contexts here, so a channel's numbers are the same in both.
export function forecastContext(b, cs, g) {
  return {
    series: b.series, fit: b.fit, seas: b.seas, funnel: b.funnel, pace: b.pace, aov: b.aov, horizon: g.horizon,
    hasClicks: !!g.hasClicks, partialReason: g.partialReason || '',
    costChange: g.costChange / 100, cvrChange: g.cvrChange / 100,
    weight14: cs.weight14 / 100, penalty: cs.penalty / 100, step: cs.step / 100,
    useFitB: cs.useFitB, elasticity: cs.useFitB ? (b.fit.ok ? b.fit.b : NaN) : cs.customElasticity,
    settings: cs.settings, baseChoice: cs.baseChoice,
  };
}

// ctx (everything that does not depend on the budget):
//   series, fit (fitPower), seas (seasonality), funnel (funnelAverages), pace, aov, horizon,
//   hasClicks, partialReason (string when Models C and D sit out for a new channel, else ''),
//   costChange, cvrChange, weight14, penalty, step (all fractions: 0.2 = 20%),
//   elasticity (Model C), settings ({ A: { active }, ... }), baseChoice.
export const MODEL_KEYS = ['A', 'B', 'C', 'D'];
export function runForecast(ctx, budget) {
  const { series, fit, seas, funnel, pace, aov, horizon, hasClicks, partialReason, costChange, cvrChange, weight14, penalty, step, elasticity, settings, baseChoice } = ctx;
  const dailyTarget = horizon > 0 ? budget / horizon : 0;
  const stress = stressFactors(costChange, cvrChange);
  const sitOut = () => fail(partialReason);
  const results = {
    A: applyStress(modelA({ fit, dailyTarget: dailyTarget * stress.spend, horizon, aov }), stress.conv),
    B: !hasClicks ? fail('Needs a clicks column in the uploaded file.')
      : modelB({ funnel, budget, horizon, costLever: 'cpc', costChange, cvrChange }),
    C: partialReason ? sitOut() : applyStress(modelC({ seas, series, dailyTarget: dailyTarget * stress.spend, pace, elasticity, horizon, aov }), stress.conv),
    D: partialReason ? sitOut() : applyStress(modelD({ series, budget, horizon, pace, dailyTarget, weight14, penalty, step, aov }), stress.spend * stress.conv),
  };
  const ens = ensemble(MODEL_KEYS.map(key => ({ key, result: results[key] })), settings, budget, horizon, baseChoice);
  return { results, ens, dailyTarget };
}

// == Backward solver (target mode) ==
// Returns the smallest whole-dollar budget at which f(budget) >= target, or a reason it can't.
// f is a scenario value from the exact forward path above (conversions, or a downstream stage landing in the period),
// so a solved budget always round-trips through budget mode. f must be non-decreasing in budget.
export function solveBudget(f, target, { hiStart = 1000, hiMax = 1e9, tol = 0.01 } = {}) {
  if (!isNum(target) || !(target > 0)) return { ok: false, reason: 'invalid' };
  const reached = b => { const v = f(b); return isNum(v) && v >= target; };
  if (reached(0)) return { ok: true, budget: 0 };
  let lo = 0, hi = hiStart;
  while (!reached(hi)) {
    lo = hi;
    hi *= 2;
    if (hi > hiMax) return { ok: false, reason: 'unreachable' };
  }
  while (hi - lo > tol) {
    const mid = (lo + hi) / 2;
    if (reached(mid)) hi = mid; else lo = mid;
  }
  // Bisection leaves hi a little above the exact crossing; the whole-dollar answer is the first dollar that reaches it.
  let b = Math.ceil(hi);
  while (b > 0 && reached(b - 1)) b -= 1;
  return { ok: true, budget: b };
}

// Budget the scenario needs to reach a target. metric 'conv' = conversions over the horizon;
// metric 'ds' = downstream stage landing inside the period (in-flight from past conversions included, see
// downstreamSchedule). Returns { cons, base, stretch }, each a solveBudget result.
// If Model A's exponent is not above 0, more budget does not add conversions on the curve, so Model A (and Model C
// when it uses Model A's exponent) are left out of the solve. A scenario with no model left is 'unreachable'.
export const SCENARIO_KEYS = ['cons', 'base', 'stretch'];
export function solveContext(ctx) {
  if (ctx.fit?.ok && ctx.fit.b > 0) return ctx;
  const settings = { ...ctx.settings, A: { ...ctx.settings.A, active: false } };
  if (ctx.useFitB !== false) settings.C = { ...settings.C, active: false };
  return { ...ctx, settings };
}
export function solveScenarioBudgets(ctx, target, metric = 'conv', ds = null) {
  const c = solveContext(ctx);
  const pick = { cons: ['floorConv', 'consInPeriod'], base: ['conv', 'baseInPeriod'], stretch: ['ceilConv', 'stretchInPeriod'] };
  const value = (key, budget) => {
    const { ens } = runForecast(c, budget);
    if (!ens.ok) return NaN;
    if (metric !== 'ds') return ens[pick[key][0]];
    const s = ds ? downstreamSchedule(c.series, ens, ds.rate, ds.lag, c.horizon) : null;
    return s ? s[pick[key][1]] : NaN;
  };
  return Object.fromEntries(SCENARIO_KEYS.map(key => [key, solveBudget(b => value(key, b), target)]));
}

// == All Channels budget mix (Layer 3) ==
// The mix table only adds up finished per-channel results. Each row comes from that channel's own forward path,
// and no blended CPA or pipeline-to-spend is ever computed for the view.

// Average days per month (365.25 / 12), for the "$Y/m" line under each planned spend.
export const DAYS_PER_MONTH = 30.4375;

// Javier's starting list of brand channel names. It only sets each channel's default mark; the user's click on the
// asterisk always wins, and marking never changes a number.
export const BRAND_CHANNEL_DEFAULTS = {
  words: ['programmatic', 'display', 'native', 'ooh', 'ctv', 'podcast', 'podcasts', 'reddit', 'quora', 'twitter'], // whole word, anywhere
  phrases: ['out of home', 'connected tv'], // whole phrase, anywhere
  wholeNames: ['x', 'x twitter', 'x t co', 't co'], // the entire name only
};
// Lower case, every run of non-letters and non-digits becomes one space, then trim.
export const normalizeChannelName = name => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function isBrandByDefault(name) {
  const n = normalizeChannelName(name);
  if (!n) return false;
  if (BRAND_CHANNEL_DEFAULTS.wholeNames.includes(n)) return true;
  const padded = ` ${n} `;
  return [...BRAND_CHANNEL_DEFAULTS.words, ...BRAND_CHANNEL_DEFAULTS.phrases].some(w => padded.includes(` ${w} `));
}

// Spend typed into a formatted input: "$37,589", "37,589" and "37589" all read as 37589.
// Anything else returns NaN, so the caller keeps the last valid value.
export function parseMoneyInput(text) {
  const t = String(text ?? '').trim();
  if (!/^\$?\s*(\d{1,3}(,\d{3})+|\d+)$/.test(t)) return NaN;
  return Number(t.replace(/[$,\s]/g, ''));
}

// Split R whole dollars across keys in proportion to weights (equally when every weight is 0).
// Each share is rounded down and the leftover dollars go to the largest share (first one on a tie),
// so the shares always add up to R exactly.
export function splitWhole(R, keys, weights) {
  const out = {};
  if (!keys.length) return out;
  const total = keys.reduce((a, k) => a + Math.max(0, weights[k] || 0), 0);
  const raw = keys.map(k => (total > 0 ? (R * Math.max(0, weights[k] || 0)) / total : R / keys.length));
  let big = 0;
  keys.forEach((k, i) => { out[k] = Math.floor(raw[i]); if (raw[i] > raw[big]) big = i; });
  out[keys[big]] += R - keys.reduce((a, k) => a + out[k], 0);
  return out;
}

// Lock total budget: one channel moves to x, the other included channels share Total - x in proportion to their
// current budgets. Channels not in `included` keep their budgets. Returns a new budgets object.
export function rebalanceLocked(budgets, included, moved, x, total) {
  const v = Math.max(0, Math.min(total, Math.round(Number(x) || 0)));
  const others = included.filter(k => k !== moved);
  if (!others.length) return { ...budgets, [moved]: total };
  return { ...budgets, ...splitWhole(total - v, others, budgets), [moved]: v };
}

// Lock total budget: a new total rescales every included channel in proportion to its current budget.
export function rescaleLocked(budgets, included, total) {
  return { ...budgets, ...splitWhole(Math.max(0, Math.round(Number(total) || 0)), included, budgets) };
}

// One channel's row: its three scenarios at its budget, plus cost and value for the selected scenario
// ('cons', 'base' or 'stretch'; the 'All' selector uses 'base'). Cost is n/a (NaN) when conversions are 0 or not a
// number, or the channel has no spend. Value and the ratio line are n/a when the file has no revenue.
// Scenario selector: 'all' | 'cons' | 'base' | 'stretch'. 'All' reads the same as Expected.
export const mixScenario = sel => (sel === 'cons' || sel === 'stretch' ? sel : 'base');
export const MIX_PICK = { cons: ['floorConv', 'floorRev'], base: ['conv', 'rev'], stretch: ['ceilConv', 'ceilRev'] };
export function mixRow(ctx, budget, scenario = 'base', hasRevenue = true) {
  const { ens } = runForecast(ctx, budget);
  if (!ens.ok) return { ok: false, reason: ens.reason, budget, cons: NaN, base: NaN, stretch: NaN, cost: NaN, value: NaN, ratio: NaN };
  const [convKey, revKey] = MIX_PICK[scenario] || MIX_PICK.base;
  const conv = ens[convKey];
  const value = hasRevenue ? ens[revKey] : NaN;
  return {
    ok: true, budget, cons: ens.floorConv, base: ens.conv, stretch: ens.ceilConv,
    cost: budget > 0 && isNum(conv) && conv > 0 ? budget / conv : NaN,
    value, ratio: hasRevenue ? safeDiv(value, budget) : NaN,
  };
}

// Footer totals: plain sums over the included rows only. There is deliberately no total cost or ratio here.
// Conversions add the unrounded values. Dollar value adds each channel's whole-dollar value (as shown in its row),
// so the value column adds up on screen. Javier's choice, matching the spec's sample totals.
export function mixTotals(rows, hasRevenue = true) {
  const inc = rows.filter(r => r.included);
  const add = (key, f = v => v) => inc.reduce((a, r) => a + (isNum(r[key]) ? f(r[key]) : 0), 0);
  return { spend: add('budget'), cons: add('cons'), base: add('base'), stretch: add('stretch'), value: hasRevenue ? add('value', Math.round) : NaN };
}

// == Data entry QA ==
// Per-channel checks run after a file loads. Nothing here changes the data; it only reports.
export function qaReport(rows) {
  return channelsOf(rows).map(ch => {
    const s = dailySeries(rows, ch);
    const span = s.length ? dayIndex(s[s.length - 1].date, s[0].date) + 1 : 0;
    return {
      channel: ch,
      days: s.length,
      first: s[0]?.date, last: s[s.length - 1]?.date,
      missingDays: span - s.length,
      zeroSpend: s.filter(d => d.spend === 0).length,
      zeroConv: s.filter(d => d.conversions === 0).length,
      clicksOverImpr: s.filter(d => d.clicks > d.impressions).length,
      enough: s.length >= MIN_DAYS,
      // Date the channel reaches MIN_DAYS days, if a row is added every day after the last one.
      readyDate: s.length >= MIN_DAYS ? null : toISO(new Date(+fromISO(s[s.length - 1].date) + (MIN_DAYS - s.length) * DAY_MS)),
    };
  });
}

// == Weekly view for the trajectory chart ==
// Actuals: up to `weeksBack` complete 7-day weeks ending on the last date in the data.
// Forecast: the horizon cut into 7-day weeks starting the day after; a final short week keeps its true day count.
export function weeklyView(series, results, ens, horizon, weeksBack = 8) {
  if (!series.length) return [];
  const last = fromISO(series[series.length - 1].date), first = fromISO(series[0].date);
  const byDate = new Map(series.map(d => [d.date, d.conversions]));
  const rows = [];
  for (let w = weeksBack - 1; w >= 0; w--) {
    const end = +last - w * 7 * DAY_MS, start = end - 6 * DAY_MS;
    if (start < +first) continue; // only complete weeks
    let v = 0;
    for (let t = start; t <= end; t += DAY_MS) v += byDate.get(toISO(new Date(t))) || 0;
    rows.push({ label: toISO(new Date(start)).slice(5), actual: v, days: 7 });
  }
  const part = (arr, i, days) => arr.slice(i, i + days).reduce((a, b) => a + b, 0);
  for (let i = 0; i < horizon; i += 7) {
    const days = Math.min(7, horizon - i);
    const start = toISO(new Date(+last + (i + 1) * DAY_MS)).slice(5);
    const row = { label: days < 7 ? `${start} (${days} days)` : start, days, forecast: true };
    for (const k of Object.keys(results)) if (results[k].ok) row[k] = part(results[k].daily, i, days);
    if (ens?.ok) {
      row.base = part(ens.daily.base, i, days);
      const c = part(ens.daily.cons, i, days), st = part(ens.daily.stretch, i, days);
      row.range = [Math.min(c, st), Math.max(c, st)];
    }
    rows.push(row);
  }
  return rows;
}

