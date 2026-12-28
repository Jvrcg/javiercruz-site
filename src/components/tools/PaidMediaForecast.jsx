import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, ComposedChart, Area, Line, Scatter, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ReferenceLine, ReferenceDot,
} from 'recharts';
import {
  Upload, Target, Lightbulb, AlertTriangle, Clock, Copy, Check, Table2, Layers, SlidersHorizontal,
} from 'lucide-react';
import HowItWorksGuide from './HowItWorksGuide.jsx';
import {
  parseCsv, qaReport, MIN_DAYS, channelsOf, dailySeries, futureDates,
  weeklyView, periodTable, trailing, trailingDailyAvg, downstreamSchedule, channelBasics, forecastContext, runForecast, solveScenarioBudgets, solveContext, SCENARIO_KEYS, BASE_OPTIONS, isNum, HORIZONS, REQUIRED_COLS, OPTIONAL_COLS,
  mixRow, mixTotals, mixScenario, rebalanceLocked, rescaleLocked, isBrandByDefault, parseMoneyInput, DAYS_PER_MONTH,
} from './paidMediaForecastMath.js';
import { downloadForecastWorkbook } from './paidMediaForecastXlsx.js';

// Paid Media Forecasting Tool
// Privacy rules:
// 1. Uploaded files are read in the browser only (FileReader). Nothing is sent anywhere.
// 2. Data lives in React state only. No localStorage, sessionStorage or IndexedDB.
// 3. Nothing from the file is pushed to the dataLayer.
// 4. The template download and the .xlsx exports are built client-side with a Blob URL.
// The only network requests are loading the public Syncflow sample file and the spreadsheet library from this site.

const MODELS = [
  { key: 'A', name: 'A. Diminishing returns curve', short: 'Power curve', color: '#2563eb', desc: 'Fits a curve to your daily spend and conversions to show how CPA rises as you scale.' },
  { key: 'B', name: 'B. Bottom-up funnel', short: 'Funnel', color: '#0d9488', desc: 'Assumes trailing 30-day CPC and CVR hold steady at the new budget.' },
  { key: 'C', name: 'C. Seasonality + trend', short: 'Seasonal trend', color: '#d97706', desc: 'Projects your conversion trend and day-of-week pattern, scaled to the new budget.' },
  { key: 'D', name: 'D. Trailing pace anchor', short: 'Pace anchor', color: '#7c3aed', desc: 'Starts from your recent CPA and adds a penalty as the budget rises.' },
];
const DEFAULT_MODELS = { A: { active: true }, B: { active: true }, C: { active: true }, D: { active: true } };
// Settings each channel keeps for itself (SPEC 5.1). budget null = the channel's default, round(pace x horizon x 1.25).
// brand null = use the default from the channel's name until the user clicks the asterisk.
const newChannelState = () => ({
  budget: null, baseChoice: 'A', settings: DEFAULT_MODELS, useFitB: true, customElasticity: 1, weight14: 50, penalty: 5, step: 20,
  excluded: new Set(), dsOn: false, dsName: '', dsPct: '', dsLag: '', brand: null,
});
const CHANNEL_DEFAULT = newChannelState();
// Selector value for the All Channels view (never a channel name passed to the engine).
const MIX = '__all_channels__';
const SAMPLE_URL = '/data/syncflow_paid_media_forecast.csv';
const SAMPLE_NAME = 'Syncflow Paid Media Forecast';
const TEMPLATE = 'date,channel,spend,impressions,clicks,conversions,revenue\n2026-09-01,LinkedIn,1400.00,36800,200,45,9450.00\n2026-09-02,LinkedIn,1250.50,33100,182,41,8610.00\n';

// == plain-English reads of the spend curve: one shared rule for the chart banner and Recommendations ==
// Rules of thumb, not numbers derived from the data: R² cutoffs 0.65 / 0.35; b cutoffs 1.0 / 0.90 / 0.70 / 0.40.
export function fitBand(raw) {
  if (!isNum(raw)) return null;
  const r2 = Math.round(raw * 100) / 100, v = r2.toFixed(2); // compare on the shown value so label and number agree
  if (r2 >= 0.65) return { key: 'strong', lead: `Strong historical pattern (R² = ${v}).`, text: 'Spend has reliably driven your daily volume.' };
  if (r2 >= 0.35) return { key: 'moderate', lead: `Moderate historical pattern (R² = ${v}).`, text: 'Spend is a solid directional driver, though daily results bounce around.' };
  return { key: 'noisy', lead: `Noisy historical pattern (R² = ${v}).`, text: 'Spend explains less of your daily swings, which is common in B2B. Use this for directional decisions and plan against the conservative case.' };
}
export function scaleBand(raw) {
  if (!isNum(raw)) return null;
  const b = Math.round(raw * 100) / 100, v = b.toFixed(2); // compare on the shown value so label and number agree
  if (b >= 1) return { key: 'faster', lead: `Grew faster than spend in your history (b = ${v}).`, text: "Usually something else moved with your budget, so don't count on it when you scale." };
  if (b >= 0.9) return { key: 'linear', lead: `Scales almost one for one (b = ${v}).`, text: 'More budget should bring nearly proportional volume with little CPA increase.' };
  if (b >= 0.7) return { key: 'well', lead: `Scales well (b = ${v}).`, text: 'Each extra dollar still works, with CPA creeping up gradually as spend rises.' };
  if (b >= 0.4) return { key: 'saturating', lead: `Starting to saturate (b = ${v}).`, text: 'Bigger budget increases will push CPA up noticeably, so start testing or expanding into other channels and efforts.' };
  return { key: 'ceiling', lead: `Hitting a ceiling (b = ${v}).`, text: 'Extra spend has added little volume in your history, so test new audiences or creative before raising the budget.' };
}

// Weekly chart tooltip. On actual weeks it shows only the actual (the expected point there is just the join).
function WeeklyTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const items = isNum(row.actual) ? payload.filter(p => p.dataKey === 'actual') : payload.filter(p => p.dataKey !== 'actual');
  return (
    <div className="rounded-md border border-gray-200 bg-white px-3 py-2 text-xs shadow-sm">
      <p className="mb-1 font-semibold text-gray-900">Week of {label}</p>
      {items.map(p => (
        <p key={p.dataKey} style={{ color: p.dataKey === 'range' ? '#2563eb' : p.color }}>
          {p.name}: {Array.isArray(p.value) ? `${fInt(p.value[0])} to ${fInt(p.value[1])}` : fInt(p.value)}
        </p>
      ))}
    </div>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fDay = iso => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
const daysInMonth = iso => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0)).getUTCDate();
function periodLabel(r, mode) {
  if (mode === 'week') return r.days === 7 ? `${fDay(r.start)} to ${fDay(r.end)}` : `${fDay(r.start)} to ${fDay(r.end)} (${r.days} day${r.days > 1 ? 's' : ''})`;
  const m = `${MONTHS[+r.start.slice(5, 7) - 1]} ${r.start.slice(0, 4)}`;
  return r.days === daysInMonth(r.start) ? m : `${m} (${r.days} day${r.days > 1 ? 's' : ''})`;
}

const notYet = r => ({ ok: false, reason: `Not enough history. Available ${r?.readyDate}.`, totalConv: NaN, totalRev: NaN, daily: [] });

const fInt = v => (isNum(v) ? Math.round(v).toLocaleString('en-US') : 'n/a');
const fMoney = v => (isNum(v) ? '$' + Math.round(v).toLocaleString('en-US') : 'n/a');
const fMoney2 = v => (isNum(v) ? '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'n/a');
const fX = v => (isNum(v) ? v.toFixed(2) + 'x' : 'n/a');
const fPct = v => (isNum(v) ? (v * 100).toFixed(2) + '%' : 'n/a');
const fSigned = v => (v > 0 ? '+' : '') + v + '%';

// Accordion: same markup and styles as the one on /tools/noise-vs-signal, so the two pages match.
function AccChevron({ open }) {
  return (
    <svg width="10" height="10" viewBox="0 0 12 12" style={{ flexShrink: 0, transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.15s ease' }}>
      <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Accordion({ title, teaser, children, marginTop = 12 }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div style={{ border: '1px solid #e5e7eb', borderRadius: 6, overflow: 'hidden', marginTop }}>
      <button
        type="button"
        onClick={() => setIsOpen(o => !o)}
        aria-expanded={isOpen}
        style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, background: '#f8f8f7', border: 'none', padding: '12px 16px', fontSize: 13, fontWeight: 600, color: '#1a1a19', cursor: 'pointer', textAlign: 'left' }}
      >
        <span>
          <span style={{ display: 'block' }}>{title}</span>
          {teaser && !isOpen && <span style={{ display: 'block', marginTop: 3, fontSize: 12, fontWeight: 400, fontStyle: 'italic', color: '#6b7280' }}>{teaser}</span>}
        </span>
        <AccChevron open={isOpen} />
      </button>
      {/* Always rendered so the text is in the page HTML for search engines; hidden when closed. */}
      <div hidden={!isOpen} style={{ padding: '14px 16px', fontSize: 13, color: '#4b5563', lineHeight: 1.7 }}>{children}</div>
    </div>
  );
}

// Primary conversion labels and the cost metric each one maps to. A custom label gets "Cost per {label}".
const CONV_LABELS = ['Conversions', 'Leads', 'Purchases', 'Sign-ups'];
const COST_LABELS = { Conversions: 'CPA', Leads: 'CPL', Purchases: 'Cost per purchase', 'Sign-ups': 'Cost per sign-up' };

function Card({ children, className = '' }) {
  return <section className={`mt-6 rounded-xl border border-gray-200 bg-white p-5 ${className}`}>{children}</section>;
}

// A spend input that shows thousands separators. While typing, "$37,589", "37,589" and "37589" all count;
// anything else is ignored and the last valid value stays (parseMoneyInput).
function MoneyInput({ value, onChange, label, className, readOnly = false, prefix = '' }) {
  const [text, setText] = useState(null); // null = not editing, show the formatted value
  const formatted = isNum(value) ? prefix + Math.round(value).toLocaleString('en-US') : '';
  return (
    <input type="text" inputMode="numeric" value={text ?? formatted} readOnly={readOnly} aria-label={label}
      onFocus={() => { if (!readOnly) setText(formatted); }} onBlur={() => setText(null)}
      onChange={e => { setText(e.target.value); const v = parseMoneyInput(e.target.value); if (isNum(v)) onChange(v); }}
      className={className} />
  );
}

// Slim range input for the All Channels table: 4px track, 8px thumb.
const SLIM_RANGE_CSS = `
.pmf-slim-range{-webkit-appearance:none;appearance:none;height:4px;border-radius:9999px;background:#e5e7eb;outline:none}
.pmf-slim-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:8px;height:8px;border-radius:9999px;background:#2563eb;cursor:pointer}
.pmf-slim-range::-moz-range-thumb{width:8px;height:8px;border:0;border-radius:9999px;background:#2563eb;cursor:pointer}
.pmf-slim-range::-moz-range-track{height:4px;border-radius:9999px;background:#e5e7eb}
.pmf-slim-range:focus-visible{box-shadow:0 0 0 2px #fff,0 0 0 4px #3b82f6}
`;

function Eyebrow({ icon: Icon, children }) {
  return <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-blue-600">{Icon && <Icon size={14} />}{children}</p>;
}

function SliderRow({ label, value, min, max, step, onChange, display, extra }) {
  return (
    <label className="block">
      <span className="flex items-center justify-between text-sm text-gray-700"><span>{label}{extra}</span><span className="font-semibold text-gray-900">{display}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} className="mt-1 w-full accent-blue-600" />
    </label>
  );
}

// Small grey sources line at the end of an explanation (same format as the A/B test and Noise vs Signal tools).
function Sources({ children }) {
  return <p style={{ fontSize: 12, color: '#9b9a97', marginTop: 12 }}>Sources: {children}</p>;
}
function L({ href, children }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: '#2563EB' }}>{children}</a>;
}

function BlendNote() {
  return (
    <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">Why each channel gets its own forecast</p>
      <p className="mt-2 text-sm text-gray-800">Channels should be evaluated separately, not blended. You wouldn't lump Content Syndication in with Google Search, and the same logic applies here. Think of your mix like an orchestra: each instrument plays its own role, and they build on each other instead of competing for the same solo.</p>
      <Sources><L href="https://developers.google.com/meridian/docs/basics/roi-mroi-response-curves">Google Meridian: Incremental Outcome, ROI, mROI &amp; Response Curves</L></Sources>
    </div>
  );
}

export default function PaidMediaForecast() {
  // == data ==
  const [rows, setRows] = useState(null);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [notes, setNotes] = useState([]);
  const [qa, setQa] = useState([]);
  // Optional columns present in the loaded file (clicks, impressions, revenue, channel).
  const [cols, setCols] = useState({ clicks: true, impressions: true, revenue: true, channel: true });
  const [pending, setPending] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const channels = useMemo(() => (rows ? channelsOf(rows) : []), [rows]);
  const [channel, setChannel] = useState('');
  // Channels with under MIN_DAYS days: what the user chose to do with each ('partial' | 'exclude' | 'wait').
  const [newChoice, setNewChoice] = useState({});
  const qaOf = ch => qa.find(r => r.channel === ch);
  const isNew = ch => { const r = qaOf(ch); return !!r && !r.enough; };
  const choiceOf = ch => newChoice[ch] || 'partial';
  const listed = qa.filter(r => !(isNew(r.channel) && choiceOf(r.channel) === 'exclude'));
  // Channels are always evaluated one at a time (no blended view). A file without a channel column is one series.
  // == per-channel state ==
  // Each channel keeps its own budget and settings (channelState[channel]); switching away and back keeps them.
  const [channelState, setChannelState] = useState({});
  const cs = channelState[channel] || CHANNEL_DEFAULT;
  // A setter for one per-channel field of the current channel. Takes a value or an updater, like a useState setter.
  const setCs = key => v => setChannelState(m => {
    const cur = m[channel] || newChannelState();
    return { ...m, [channel]: { ...cur, [key]: typeof v === 'function' ? v(cur[key]) : v } };
  });
  const excluded = cs.excluded, setExcluded = setCs('excluded');
  const basics = useMemo(() => channelBasics(rows || [], channel, excluded), [rows, channel, excluded]);
  const series = basics.series;
  // == All Channels (Layer 3) ==
  // A separate view, not a channel: the single-channel parts keep running on `channel` behind it, and the mix table
  // adds up each channel's own finished forecast. It is never passed to dailySeries (no blended series).
  const [mixOn, setMixOn] = useState(false);
  const canMix = channels.length >= 2;
  const mix = mixOn && canMix;
  const selectChannel = v => { if (v === MIX) setMixOn(true); else { setMixOn(false); setChannel(v); } };
  const [mixLocked, setMixLocked] = useState(true); // Lock total budget starts on
  const [mixSel, setMixSel] = useState('base'); // 'all' | 'cons' | 'base' | 'stretch'
  const newSelected = isNew(channel);
  const waiting = newSelected && choiceOf(channel) === 'wait';
  // Partial: Models C and D need a MIN_DAYS window, so they sit out for a new channel.
  const partial = newSelected && choiceOf(channel) === 'partial';

  // == scenario inputs ==
  const [horizon, setHorizonRaw] = useState(30);
  // A horizon change resets every channel's budget to its own default (SPEC 5.1).
  const setHorizon = h => { setHorizonRaw(h); setChannelState(m => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, budget: null }]))); };
  const pace = basics.pace;
  const defaultBudget = isNum(pace) ? Math.round(pace * horizon * 1.25) : 0;
  // The budget the user typed (budget mode), per channel. Target mode leaves it alone, so switching back keeps it.
  const budgetInput = cs.budget ?? defaultBudget, setBudget = setCs('budget');
  // Planning mode: 'budget' = Plan from budget (forecast a budget), 'target' = Hit a target goal (solve for the budget).
  const [planMode, setPlanMode] = useState('budget');
  const [target, setTarget] = useState('');
  const [targetMetric, setTargetMetric] = useState('conv'); // 'conv' or 'ds' (the downstream stage, when one is set)
  const [costLever, setCostLever] = useState('cpc');
  const [costChange, setCostChange] = useState(0);
  const [cvrChange, setCvrChange] = useState(0);
  const [stressOn, setStressOn] = useState(false);
  const [valueType, setValueType] = useState('pipeline');
  const [tuneOpen, setTuneOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  useEffect(() => {
    if (!docsOpen) return undefined;
    const onKey = e => { if (e.key === 'Escape') setDocsOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [docsOpen]); // 'pipeline' or 'closed': only changes labels, never the math

  // == labels and optional downstream step ==
  const [labelChoice, setLabelChoice] = useState('Conversions');
  const [customLabel, setCustomLabel] = useState('');
  const convLabel = labelChoice === 'custom' ? (customLabel.trim() || 'Conversions') : labelChoice;
  const convLower = convLabel.toLowerCase();
  const costLabel = COST_LABELS[convLabel] || `Cost per ${convLower}`;
  const blendedCostLabel = /^[A-Z]{3}$/.test(costLabel) ? `Blended ${costLabel}` : `Blended ${costLabel.charAt(0).toLowerCase()}${costLabel.slice(1)}`;
  const { dsOn, dsName, dsPct, dsLag } = cs;
  const setDsOn = setCs('dsOn'), setDsName = setCs('dsName'), setDsPct = setCs('dsPct'), setDsLag = setCs('dsLag');
  const dsRate = Number(dsPct) / 100;
  const dsActive = dsOn && dsName.trim() !== '' && dsRate > 0;
  const dsLabel = dsName.trim();
  const dsLagN = Math.max(0, Math.min(365, Math.floor(Number(dsLag) || 0))); // empty = 0 = same day
  // Revenue and ROAS only show when the uploaded file has revenue.
  const hasRevenue = !!rows && rows.some(r => r.revenue > 0);

  // == editable assumptions (judgment calls) ==
  const { useFitB, customElasticity, weight14, penalty, step } = cs;
  const setUseFitB = setCs('useFitB'), setCustomElasticity = setCs('customElasticity');
  const setWeight14 = setCs('weight14'), setPenalty = setCs('penalty'), setStep = setCs('step');

  // == model settings ==
  const { settings, baseChoice } = cs;
  const setSettings = setCs('settings'), setBaseChoice = setCs('baseChoice');
  const [tab, setTab] = useState('scatter');

  const { funnel, aov, fit, seas } = basics;

  // Everything the forward path needs except the budget. Stress test applies to all four models: Spend curve and
  // Seasonality run on the effective spend (fewer clicks per dollar), and every model's conversions scale with the
  // conversion rate change. Funnel applies both directly. The math lives in runForecast (shared with the solver).
  const fctx = useMemo(() => forecastContext(basics, cs, {
    horizon, costChange, cvrChange, hasClicks: !!cols.clicks, partialReason: partial ? notYet(qaOf(channel)).reason : '',
  }), [basics, cs, horizon, costChange, cvrChange, cols, partial, channel, qa]);

  // == target mode: solve for the budget each scenario needs ==
  const targetN = typeof target === 'string' && target.trim() !== '' ? Number(target) : NaN;
  const metricDs = targetMetric === 'ds' && dsActive;
  const inTarget = planMode === 'target' && !mix; // All Channels is budget mode only
  const solved = useMemo(() => (inTarget && series.length
    ? solveScenarioBudgets(fctx, targetN, metricDs ? 'ds' : 'conv', metricDs ? { rate: dsRate, lag: dsLagN } : null)
    : null), [inTarget, series, fctx, targetN, metricDs, dsRate, dsLagN]);
  // The forward path at each scenario's solved budget (same settings the solver used), for the target-mode summary.
  const solvedRuns = useMemo(() => {
    if (!solved) return null;
    const sc = solveContext(fctx);
    return Object.fromEntries(SCENARIO_KEYS.map(k => [k, solved[k].ok ? runForecast(sc, solved[k].budget).ens : null]));
  }, [solved, fctx]);
  // The budget the rest of the page runs on: the typed budget, or in target mode the Expected solved budget
  // (the export uses the same one). With no Expected solve, the page stays on the typed budget.
  const budget = inTarget && solved?.base.ok ? solved.base.budget : budgetInput;

  const { results, ens, dailyTarget } = useMemo(() => runForecast(fctx, budget), [fctx, budget]);
  const models = MODELS.map(m => ({ ...m, result: results[m.key] }));
  // Significance applies to Models A (spend curve) and C (trend) only. B and D estimate rates: precision, not significance.
  const sigOf = key => (key === 'A' ? (fit.ok ? fit.test : null) : key === 'C' ? (!partial && seas.ok ? seas.test : null) : null);
  // Downstream stage per day for each scenario, shifted by the lag (first days use conversions already in the data).
  const dsSched = useMemo(() => (dsActive && ens.ok ? downstreamSchedule(series, ens, dsRate, dsLagN, horizon) : null), [dsActive, ens, series, dsRate, dsLagN, horizon]);

  const trajectoryData = useMemo(() => {
    const live = ens.ok ? ens.live : [];
    const all = weeklyView(series, results, ens, horizon);
    // Chart full weeks only, so a short final week doesn't read as a drop. Its days stay in every total above.
    const rows = all.filter(r => !r.forecast || r.days === 7).map(r => {
      const out = { label: r.label, actual: r.actual, base: r.base, range: r.range };
      for (const m of MODELS) if (live.includes(m.key) && isNum(r[m.key])) out[m.key] = r[m.key];
      return out;
    });
    // Join the expected line and band to the last actual week so the forecast reads as a continuation.
    const lastActual = rows.filter(r => isNum(r.actual)).pop();
    if (lastActual && ens.ok) { lastActual.base = lastActual.actual; lastActual.range = [lastActual.actual, lastActual.actual]; }
    const short = all.find(r => r.forecast && r.days < 7);
    return { rows, shortDays: short ? short.days : 0 };
  }, [series, horizon, results, ens]);
  const firstForecastLabel = trajectoryData.rows.find(r => !isNum(r.actual))?.label;


  // Projected numbers table (weekly or monthly), for copying into a deck or doc.
  const [periodMode, setPeriodMode] = useState('week');
  // Dollar labels: pipeline (B2B default) or closed-won revenue. Same numbers either way.
  const isPipeline = valueType === 'pipeline';
  const valueLabel = isPipeline ? 'Pipeline value' : 'Revenue';
  const ratioLabel = isPipeline ? 'Pipeline-to-spend' : 'ROAS';
  const valueLower = isPipeline ? 'pipeline' : 'revenue';
  const ratioLower = isPipeline ? 'pipeline-to-spend' : 'ROAS';
  const [copied, setCopied] = useState(false);
  const [sentenceCopied, setSentenceCopied] = useState(false);
  const periods = useMemo(() => {
    if (!ens.ok) return [];
    return periodTable(series, results, ens, horizon, periodMode, dailyTarget, aov, dsSched);
  }, [ens, series, results, horizon, periodMode, dailyTarget, aov, dsSched]);
  const periodTotal = periods.length ? {
    days: periods.reduce((a, r) => a + r.days, 0), spend: periods.reduce((a, r) => a + r.spend, 0), conv: periods.reduce((a, r) => a + r.conv, 0),
    rev: periods.reduce((a, r) => a + r.rev, 0), ds: periods.reduce((a, r) => a + (isNum(r.ds) ? r.ds : 0), 0),
  } : null;
  // Columns for the projected numbers table. copyOnly columns go into Copy table but show on screen as a sub-line.
  const periodCols = [
    { h: 'Period', c: r => periodLabel(r, periodMode), t: () => 'Total' },
    { h: 'Days', c: r => String(r.days), t: t => String(t.days) },
    { h: 'Spend', c: r => fMoney(r.spend), t: t => fMoney(t.spend) },
    { h: 'Conservative', c: r => fInt(r.floor), t: () => fInt(ens.floorConv) },
    { h: 'Expected', c: r => fInt(r.conv), t: t => fInt(t.conv), sub: dsSched ? (r => `${fInt(r.ds)} ${dsLabel}`) : null, raw: r => r.conv },
    ...(dsSched ? [{ h: dsSched.lag > 0 ? `${dsLabel} (landing)` : dsLabel, c: r => fInt(r.ds), t: t => fInt(t.ds), copyOnly: true }] : []),
    { h: 'Stretch', c: r => fInt(r.ceil), t: () => fInt(ens.ceilConv) },
    ...(hasRevenue ? [{ h: valueLabel, c: r => fMoney(r.rev), t: t => fMoney(t.rev) }] : []),
    { h: costLabel, c: r => fMoney2(r.cpa), t: t => fMoney2(t.spend / t.conv) },
    ...(hasRevenue ? [{ h: ratioLabel, c: r => fX(r.roas), t: t => fX(t.rev / t.spend) }] : []),
  ];
  const PERIOD_HEAD = periodCols.map(c => c.h);
  const periodCells = r => periodCols.map(c => c.c(r));
  const totalCells = t => periodCols.map(c => c.t(t));
  async function copyTable() {
    const tsv = [PERIOD_HEAD, ...periods.map(periodCells), totalCells(periodTotal)].map(r => r.join('\t')).join('\n');
    try { await navigator.clipboard.writeText(tsv); }
    catch {
      const ta = document.createElement('textarea'); ta.value = tsv; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  }

  const scatterIn = series.filter(d => !excluded.has(d.date)).map(d => ({ spend: d.spend, conversions: d.conversions, date: d.date }));
  const scatterOut = series.filter(d => excluded.has(d.date)).map(d => ({ spend: d.spend, conversions: d.conversions, date: d.date }));
  const curve = useMemo(() => {
    if (!fit.ok) return [];
    const maxX = Math.max(dailyTarget, ...series.map(d => d.spend)) * 1.05;
    const lo = Math.max(1, Math.min(...series.map(d => d.spend).filter(v => v > 0)) * 0.9);
    return Array.from({ length: 60 }, (_, k) => { const x = lo + (k * (maxX - lo)) / 59; return { spend: x, fitted: fit.a * Math.pow(x, fit.b) }; });
  }, [fit, series, dailyTarget]);

  const toggleDot = p => {
    const date = p?.payload?.date ?? p?.date;
    if (!date) return;
    setExcluded(prev => { const n = new Set(prev); n.has(date) ? n.delete(date) : n.add(date); return n; });
  };

  // Load parsed text. Rejects the file (keeps the previous data) when nothing usable is in it.
  function fromText(text, name) {
    setError(''); setNotes([]);
    const p = parseCsv(text);
    if (p.errors.length) { setError(p.errors[0]); return; }
    if (!p.rows.length) { setError("We couldn't find any rows. Each row needs a date (YYYY-MM-DD or M/D/YYYY) and numbers for every column."); return; }
    const report = qaReport(p.rows);
    const usable = report.filter(r => r.enough);
    const n = [];
    if (p.badRows.length) n.push(`Skipped ${p.badRows.length} row(s) we couldn't read (bad date, text, or a negative number): row ${p.badRows.slice(0, 5).join(', ')}${p.badRows.length > 5 ? ', ...' : ''}.`);
    if (p.dupes) n.push(`${p.dupes} row(s) repeated a date and channel already in the file. We added them together.`);
    setRows(p.rows); setSource(name); setQa(report); setNotes(n); setPending(null); setCols(p.columns);
    if (!p.columns.impressions) setCostLever('cpc');
    setNewChoice({});
    setChannelState({});
    setMixOn(true); // opens on All Channels; a one-channel file falls back to that channel (mix needs 2+)
    setChannel((usable[0] || report[0]).channel);
  }

  function pick(file) { setPending(file || null); setError(''); }

  function submit() {
    if (!pending) { setError('Choose a CSV first, then press Submit.'); return; }
    if (!/\.csv$/i.test(pending.name)) { setError("That file isn't a CSV. Export your data as .csv and try again."); return; }
    const reader = new FileReader();
    reader.onload = () => fromText(String(reader.result || ''), pending.name);
    reader.readAsText(pending);
  }

  async function loadSample() {
    try {
      const res = await fetch(SAMPLE_URL);
      if (!res.ok) throw new Error('fetch failed');
      fromText(await res.text(), SAMPLE_NAME);
    } catch {
      setError("We couldn't load the sample file. Refresh the page and try again.");
    }
  }

  function downloadTemplate() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    a.download = 'paid_media_forecast_template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // == live .xlsx exports (the spreadsheet library loads only on click) ==
  const [xlsxBusy, setXlsxBusy] = useState('');
  const [xlsxError, setXlsxError] = useState('');
  const XLSX_DEFAULTS = { convLabel: 'Conversions', costLabel: 'CPA', budget: null, horizon: 30, costLever: 'cpc', costChange: 0, cvrChange: 0, settings: DEFAULT_MODELS, baseChoice: 'A', useFitB: true, customElasticity: 1, weight14: 50, penalty: 5, step: 20, excluded: [] };
  const fileSlug = v => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'data';
  async function runExport(which, makePayload, filename) {
    setXlsxError(''); setXlsxBusy(which);
    try { await downloadForecastWorkbook(await makePayload(), filename); }
    catch { setXlsxError("We couldn't build the spreadsheet. Refresh the page and try again."); }
    finally { setXlsxBusy(''); }
  }
  const channelName = channel;
  const exportCurrent = () => runExport('current', () => ({
    kind: 'current', title: `Paid Media Forecast: ${channelName}`, series, excluded: [...excluded],
    convLabel, costLabel, budget, horizon, costLever: 'cpc', costChange, cvrChange, dsLag: dsActive ? dsLagN : 0,
    dsName: dsActive ? dsLabel : '', dsPct: dsActive ? Number(dsPct) : null,
    settings, baseChoice, useFitB, customElasticity, weight14, penalty, step, valueType: hasRevenue ? valueType : 'closed',
  }), `paid-media-forecast-${fileSlug(channelName)}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  const exportTemplate = () => runExport('template', () => ({ ...XLSX_DEFAULTS, kind: 'template', title: 'Paid Media Forecast', series: [] }), 'paid-media-forecast-template.xlsx');
  const exportSample = () => runExport('sample', async () => {
    const res = await fetch(SAMPLE_URL);
    if (!res.ok) throw new Error('fetch failed');
    const p = parseCsv(await res.text());
    const report = qaReport(p.rows);
    const ch = (report.find(r => r.enough) || report[0]).channel;
    return { ...XLSX_DEFAULTS, kind: 'sample', title: `Paid Media Forecast: ${SAMPLE_NAME} (${ch}, sample data)`, series: dailySeries(p.rows, ch) };
  }, 'paid-media-forecast-sample-syncflow.xlsx');

  // == All Channels rows ==
  const csOf = c => channelState[c] || CHANNEL_DEFAULT;
  const mixRows = useMemo(() => {
    if (!mix) return null;
    return channels.map(c => {
      const st = csOf(c);
      const b = channelBasics(rows, c, st.excluded);
      const budgetC = st.budget ?? (isNum(b.pace) ? Math.round(b.pace * horizon * 1.25) : 0);
      const brand = st.brand ?? isBrandByDefault(c);
      const choice = isNew(c) ? choiceOf(c) : null;
      // Channels under MIN_DAYS days follow their existing choice: partial runs A and B only; exclude and wait sit out.
      if (choice === 'exclude' || choice === 'wait') return { channel: c, included: false, notIncluded: true, budget: budgetC, pace: b.pace, brand };
      const ctx = forecastContext(b, st, { horizon, costChange, cvrChange, hasClicks: !!cols.clicks, partialReason: choice === 'partial' ? notYet(qaOf(c)).reason : '' });
      return { channel: c, included: true, pace: b.pace, brand, ...mixRow(ctx, budgetC, mixScenario(mixSel), hasRevenue) };
    });
  }, [mix, channels, channelState, rows, horizon, costChange, cvrChange, cols, qa, newChoice, mixSel, hasRevenue]);
  const mixTot = mixRows ? mixTotals(mixRows, hasRevenue) : null;
  const mixIncluded = mixRows ? mixRows.filter(r => r.included).map(r => r.channel) : [];
  const mixBudgets = () => Object.fromEntries((mixRows || []).map(r => [r.channel, r.budget]));
  const setBudgets = obj => setChannelState(m => {
    const next = { ...m };
    for (const [k, v] of Object.entries(obj)) next[k] = { ...(m[k] || newChannelState()), budget: v };
    return next;
  });
  // Lock total budget on: the others share the rest (rebalanceLocked). Off: channels move on their own.
  const moveChannel = (c, v) => {
    const x = Math.max(0, Math.round(Number(v) || 0));
    if (mixLocked) setBudgets(rebalanceLocked(mixBudgets(), mixIncluded, c, x, mixTot.spend));
    else setBudgets({ [c]: x });
  };
  const setMixTotal = v => { if (mixLocked) setBudgets(rescaleLocked(mixBudgets(), mixIncluded, v)); };
  const resetMixToPace = () => setBudgets(Object.fromEntries((mixRows || []).filter(r => isNum(r.pace)).map(r => [r.channel, Math.round(r.pace * horizon)])));
  const toggleBrand = (c, marked) => setChannelState(m => ({ ...m, [c]: { ...(m[c] || newChannelState()), brand: !marked } }));
  // Shortest history among the included channels, for the 1-year note in All Channels.
  const mixMinDays = mix ? Math.min(...mixIncluded.map(c => dailySeries(rows, c).length)) : 0;

  // == sticky context bar (Layer 2) ==
  // Shows once the data card has scrolled out of view, pinned under the site header when the header is sticky.
  // Its controls write to the same state as the main inputs, so both always match.
  const dataCardRef = useRef(null);
  const barRef = useRef(null);
  const step2Ref = useRef(null); // the Scenario inputs card
  const [dataOpen, setDataOpen] = useState(false); // Change file reopens the full upload card
  useEffect(() => { setDataOpen(false); setQaOpen(null); }, [rows]);
  const [qaOpen, setQaOpen] = useState(null); // null = open only when the data check flags something
  const [headerH, setHeaderH] = useState(0);
  const [pastData, setPastData] = useState(false);
  useEffect(() => {
    const h = document.querySelector('header');
    if (!h) return undefined;
    const measure = () => {
      const pos = getComputedStyle(h).position;
      setHeaderH(pos === 'sticky' || pos === 'fixed' ? Math.round(h.getBoundingClientRect().height) : 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(h);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = dataCardRef.current;
    if (!el || !rows) { setPastData(false); return undefined; }
    // Out of view above the header line = scrolled past (not merely below the fold).
    const io = new IntersectionObserver(([e]) => setPastData(!e.isIntersecting && e.boundingClientRect.bottom <= headerH + 1), { rootMargin: `-${headerH}px 0px 0px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [rows, headerH]);
  const showBar = !!rows && pastData;
  // Keep a focused control in the page body from sitting under the bar.
  useEffect(() => {
    if (!showBar) return undefined;
    const root = document.documentElement, prev = root.style.scrollPaddingTop;
    const pad = () => { const b = barRef.current; if (b) root.style.scrollPaddingTop = `${Math.ceil(b.getBoundingClientRect().bottom) + 8}px`; };
    pad();
    const onFocus = e => {
      const b = barRef.current, t = e.target;
      if (!b || !(t instanceof Element) || b.contains(t)) return;
      requestAnimationFrame(() => {
        const limit = b.getBoundingClientRect().bottom + 8, top = t.getBoundingClientRect().top;
        if (top < limit) window.scrollBy(0, top - limit);
      });
    };
    document.addEventListener('focusin', onFocus);
    window.addEventListener('resize', pad);
    return () => { document.removeEventListener('focusin', onFocus); window.removeEventListener('resize', pad); root.style.scrollPaddingTop = prev; };
  }, [showBar, headerH]);
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1';

  const setModel = (key, patch) => setSettings(s => ({ ...s, [key]: { ...s[key], ...patch } }));
  const sliderMax = isNum(pace) && pace > 0 ? Math.round(pace * horizon * 3) : Math.max(1000, budget * 2);
  const warnings = [];
  const solvedMaxDaily = solved ? Math.max(...SCENARIO_KEYS.map(k => (solved[k].ok ? solved[k].budget / horizon : 0))) : 0;
  if (fit.ok && (fit.maxSpend < Math.max(dailyTarget, solvedMaxDaily) || (dailyTarget > 0 && dailyTarget < fit.minSpend))) warnings.push('Heads up: This daily spend is outside your historical range, so projections rely on curve extrapolation.');
  if (fit.ok && !(fit.b > 0 && fit.b < 1)) warnings.push(`Fitted exponent b = ${fit.b.toFixed(3)} is outside 0 to 1, so this data does not show diminishing returns.`);
  if (rows && series.length < 30) warnings.push(`Only ${series.length} days of history. Trailing 30-day averages use what is there.`);

  return (
    <div className="text-gray-900">
      {/* == sticky context bar == */}
      {showBar && (
        // Read-only summary: no inputs here. Edit jumps back to the top bar (horizon and channel).
        <div ref={barRef} role="region" aria-label="Forecast at a glance" className="fixed inset-x-0 z-40 border-b border-gray-200 bg-white/95 shadow-sm backdrop-blur-sm" style={{ top: headerH }}>
          <div className="mx-auto flex max-w-[1168px] items-center justify-between gap-3 px-6 py-2 text-sm">
            <p className="min-w-0 truncate text-gray-700" data-testid="bar-readout">
              <span className="font-medium text-gray-900">{mix ? 'All Channels' : channel}</span>
              {' · '}{horizon === 365 ? '1 year' : `${horizon} days`}
              {' · '}
              {mix
                ? <>{fMoney(mixTot?.spend)} planned spend → Expected: <span className="font-medium text-gray-900">{fInt(mixTot?.base)} {convLower}</span></>
                : !inTarget
                ? <>{fMoney(budgetInput)} planned spend → Expected: <span className="font-medium text-gray-900">{fInt(ens.ok ? ens.conv : NaN)} {convLower}</span> · {costLabel} {fMoney2(ens.ok ? ens.cpa : NaN)}</>
                : <>Target {fInt(Number(target))} {metricDs ? dsLabel : convLower} → Expected budget: <span className="font-medium text-gray-900">{fMoney(solved?.base.ok ? solved.base.budget : NaN)}</span></>}
            </p>
            <button type="button" onClick={() => { const el = dataCardRef.current; if (!el) return; el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); (el.querySelector('[aria-label="Channel"] button') || el.querySelector('button'))?.focus({ preventScroll: true }); }} className={`shrink-0 rounded-md border border-gray-300 bg-white px-3 py-1 text-gray-700 hover:bg-gray-50 ${focusRing}`}>Edit</button>
          </div>
        </div>
      )}
      <HowItWorksGuide />

      {/* == data: full upload card before a file loads (or after Change file), then a compact top bar == */}
      <div ref={dataCardRef} className="scroll-mt-24">
      {(!rows || dataOpen) && (
      <Card className="mt-0">
        <h3 className="mb-2 text-lg font-semibold">Prepare your data</h3>
        <p className="text-xs text-gray-500">Required: {REQUIRED_COLS.join(', ')} (at least {MIN_DAYS} days of data).<br />Optional: {OPTIONAL_COLS.join(', ')} (one row per day per channel).</p>
        <p className="mt-1.5"><button type="button" onClick={downloadTemplate} className="text-sm text-blue-600 underline">Download template</button></p>
        <hr className="my-4 border-gray-200" />
        <h3 className="mb-2 flex items-center gap-2 text-lg font-semibold"><Upload size={16} className="text-blue-600" aria-hidden="true" />Upload and submit</h3>
        <div
          onDragEnter={e => { e.preventDefault(); setDragOver(true); }}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={e => { e.preventDefault(); setDragOver(false); }}
          onDrop={e => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files[0]); }}
          className={`rounded-lg border-2 border-dashed px-4 py-5 text-center ${dragOver ? 'border-blue-600 bg-blue-50' : 'border-slate-300 bg-slate-50'}`}
        >
          <p className="font-semibold">Drag your CSV here</p>
          <p className="text-sm text-gray-500">or <label className="cursor-pointer text-blue-600 underline">choose a file<input type="file" accept=".csv" className="hidden" onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} /></label></p>
          {pending && <p className="mt-2 text-sm text-gray-500">Selected: {pending.name}</p>}
        </div>
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={submit} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700">Submit</button>
        </div>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
        <p className="mt-2 text-sm text-gray-500">Want to see the tool in action before uploading your data? <button type="button" onClick={loadSample} className="text-blue-600 underline">Load the sample (Syncflow Paid Media Forecast)</button></p>
        <p className="mt-1 text-sm text-gray-500">Prefer a spreadsheet? <button type="button" onClick={exportSample} disabled={!!xlsxBusy} className="text-blue-600 underline disabled:text-gray-400">{xlsxBusy === 'sample' ? 'Preparing the sample workbook...' : 'Download the sample workbook (.xlsx)'}</button></p>
        {xlsxError && !rows && <p className="mt-1 text-sm text-red-700">{xlsxError}</p>}
        {rows && <p className="mt-3 text-xs text-gray-500">Loaded: {source}. Your file stays in your browser. <button type="button" onClick={() => setDataOpen(false)} className="text-blue-600 underline">Keep this file</button></p>}
      </Card>
      )}
      {rows && !dataOpen && (
      <Card className="mt-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p className="text-gray-700"><span className="font-medium text-gray-900">Your data:</span> {source}. Your file stays in your browser.</p>
          <button type="button" onClick={() => setDataOpen(true)} className="text-blue-600 underline">Change file</button>
        </div>
        {notes.map(n => <p key={n} className="mt-1 text-xs text-amber-800">{n}</p>)}
            {(() => {
              // One-line data check; the full table sits behind Details and opens by itself when something needs a look.
              const days = qa.map(r => r.days), lo = Math.min(...days), hi = Math.max(...days);
              const flagged = qa.filter(r => !r.enough || r.missingDays || r.zeroSpend || r.zeroConv || (cols.clicks && cols.impressions && r.clicksOverImpr)).length;
              const open = qaOpen ?? flagged > 0;
              return (
                <>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">
                    <span className={flagged ? 'text-amber-800' : 'text-gray-700'}>
                      <span className="font-medium">Data check:</span> {qa.length} {qa.length === 1 ? 'channel' : 'channels'} · {lo === hi ? `${fInt(lo)} days${qa.length > 1 ? ' each' : ''}` : `${fInt(lo)} to ${fInt(hi)} days`} · {flagged ? `${flagged} to review` : 'no gaps or flags'}
                    </span>
                    <button type="button" onClick={() => setQaOpen(!open)} aria-expanded={open} className="text-blue-600 underline">{open ? 'Hide details' : 'Details'}</button>
                  </p>
                  {open && (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[560px] text-xs">
                  <thead><tr className="border-b border-gray-200 text-left text-gray-500"><th className="py-1 pr-2">Data check</th><th className="py-1 pr-2">Days</th><th className="py-1 pr-2">Date range</th><th className="py-1 pr-2">Missing days</th><th className="py-1 pr-2">0-spend days</th><th className="py-1 pr-2">0-conversion days</th><th className="py-1">Clicks above impressions</th></tr></thead>
                  <tbody>
                    {qa.map(r => (
                      <tr key={r.channel} className="border-b border-gray-100">
                        <td className="py-1 pr-2 font-medium">{r.channel}{!r.enough && <span className="ml-1 text-amber-800">(under {MIN_DAYS} days)</span>}</td>
                        <td className="py-1 pr-2">{r.days}</td><td className="py-1 pr-2">{r.first} to {r.last}</td>
                        <td className={`py-1 pr-2 ${r.missingDays ? 'text-amber-800' : ''}`}>{r.missingDays}</td>
                        <td className={`py-1 pr-2 ${r.zeroSpend ? 'text-amber-800' : ''}`}>{r.zeroSpend}</td>
                        <td className={`py-1 pr-2 ${r.zeroConv ? 'text-amber-800' : ''}`}>{r.zeroConv}</td>
                        <td className={`py-1 ${cols.clicks && cols.impressions && r.clicksOverImpr ? 'text-red-700' : ''}`}>{cols.clicks && cols.impressions ? r.clicksOverImpr : 'n/a'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-1 text-xs text-gray-500">Missing days are left as gaps, not filled in. Days with 0 spend or 0 conversions are left out of Model A's curve fit.</p>
              </div>
                  )}
                </>
              );
            })()}
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-gray-100 pt-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">How far out?</span>
            <div role="group" aria-label="Forecast horizon" className="flex flex-wrap gap-2">
              {HORIZONS.map(h => (
                <button key={h} type="button" onClick={() => setHorizon(h)} aria-pressed={h === horizon} className={`rounded-md border px-3 py-1 text-sm ${focusRing} ${h === horizon ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>{h === 365 ? '1 year' : `${h} days`}</button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Channel</span>
            <div role="group" aria-label="Channel" className="flex flex-wrap gap-2">
              {[...(canMix ? [[MIX, 'All Channels']] : []), ...listed.map(r => [r.channel, r.enough ? r.channel : `${r.channel} (new, ${r.days} days)`])].map(([v, l]) => {
                const on = v === MIX ? mix : !mix && v === channel;
                return <button key={v} type="button" onClick={() => selectChannel(v)} aria-pressed={on} className={`rounded-full border px-3 py-1 ${focusRing} ${on ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>{l}</button>;
              })}
            </div>
          </div>
        </div>
        {(horizon === 365 || horizon === 180) && (
              // History is the days of data for the selected channel: what the models run on.
              // The "Based on N days ... 1-year projection" wording is for 1 year only; 180 days always gets the directional note.
              <p role="note" className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{horizon === 365 && (mix ? mixMinDays : series.length) < 365
                ? `Based on ${fInt(mix ? mixMinDays : series.length)} days of data. Annual seasonality (like Q4 spikes) is not factored into this 1-year projection.`
                : 'Directional estimate only. Forecasts beyond 90 days do not adjust for annual seasonality.'}</span></p>
            )}
        {qa.some(r => isNew(r.channel) && choiceOf(r.channel) === 'exclude') && (
          <p className="mt-2 text-sm text-gray-500">
            Left out: {qa.filter(r => isNew(r.channel) && choiceOf(r.channel) === 'exclude').map(r => r.channel).join(', ')}.{' '}
            <button type="button" onClick={() => setNewChoice(c => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== 'exclude')))} className="text-blue-600 underline">Add back</button>
          </p>
        )}
        {newSelected && !mix && (() => {
          const r = qaOf(channel);
          const others = listed.filter(o => o.channel !== channel);
          const opts = [
            ['partial', 'Partial forecast', 'Run Models A and B only (recommended). C and D sit out until there are enough days.'],
            ...(others.length ? [['exclude', 'Leave it out', 'Forecast the other channels and skip this one.']] : []),
            ['wait', 'Wait', `Come back on ${r.readyDate}, when this channel reaches ${MIN_DAYS} days.`],
          ];
          return (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="flex items-start gap-2 font-medium"><Clock size={16} className="mt-0.5 shrink-0" />{channel} has {r.days} days of data, starting {r.first}. Two of the four models need {MIN_DAYS} days, so a full forecast unlocks on {r.readyDate}.</p>
              <p className="mt-2">How do you want to move forward?</p>
              <div className="mt-2 space-y-2">
                {opts.map(([k, label, desc]) => (
                  <label key={k} className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name={`new-${channel}`} checked={choiceOf(channel) === k} onChange={() => {
                      setNewChoice(c => ({ ...c, [channel]: k }));
                      if (k === 'exclude') setChannel(others.find(o => o.enough)?.channel || others[0].channel);
                    }} className="mt-1 accent-blue-600" />
                    <span><span className="font-medium">{label}.</span> {desc}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })()}
      </Card>
      )}
      </div>

      {rows && (mix || !waiting) && (<>
      {/* == scenario == */}
      <div ref={step2Ref} className="scroll-mt-24">
      <Card>
        <Eyebrow icon={SlidersHorizontal}>Scenario inputs</Eyebrow>
        <div className="mb-5">
          {!waiting && !mix && <p className="text-sm text-gray-500">{series.length} days, pace {fMoney(pace)}/day (your 30-day avg. spend)</p>}
        <BlendNote />
        </div>
        <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor="conv-label" className="font-medium">Your conversions are</label>
          <select id="conv-label" value={labelChoice} onChange={e => setLabelChoice(e.target.value)} className="rounded-md border border-gray-300 bg-white px-2 py-1">
            {CONV_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
            <option value="custom">Custom</option>
          </select>
          {labelChoice === 'custom' && <input type="text" value={customLabel} onChange={e => setCustomLabel(e.target.value)} placeholder="Demo request" aria-label="Custom conversion label" className="w-44 rounded-md border border-gray-300 px-2 py-1" />}
        </div>
        {/* In All Channels the left column has nothing to show (spend is set in the table), so the grid becomes one column. */}
        <div className={`grid gap-6 ${mix ? '' : 'md:grid-cols-2'}`}>
          {!mix && (
          <div>
            {/* All Channels is budget mode only, so the toggle is hidden there. */}
            {!mix && (
              <div className="mb-3 inline-flex rounded-md border border-gray-300 p-0.5" role="group" aria-label="Planning mode">
                {[['budget', 'Plan from budget'], ['target', 'Hit a target goal']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setPlanMode(k)} aria-pressed={planMode === k} className={`rounded px-3 py-1 text-sm ${planMode === k ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>{l}</button>
                ))}
              </div>
            )}
            {/* In All Channels, each channel's spend is set in the table below. */}
            {mix ? null : !inTarget ? (
              <>
                <span className="block text-sm text-gray-700">Total planned spend</span>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-gray-500">$</span>
                  <input type="number" min={0} value={budgetInput} onChange={e => setBudget(Math.max(0, Number(e.target.value) || 0))} aria-label="Total planned spend" className="w-36 rounded-md border border-gray-300 px-2 py-1 text-sm" />
                  <button type="button" onClick={() => setBudget(defaultBudget)} className="text-xs text-blue-600 underline">Reset to +25% of pace</button>
                </div>
                <input type="range" min={0} max={sliderMax} step={Math.max(1, Math.round(sliderMax / 300))} value={Math.min(budgetInput, sliderMax)} onChange={e => setBudget(Number(e.target.value))} aria-label="Total planned spend slider" className="mt-2 w-full accent-blue-600" />
                <p className="text-xs text-gray-500">{fMoney(dailyTarget)}/day vs {fMoney(pace)}/day pace ({isNum(pace) && pace > 0 ? fSigned(Math.round((dailyTarget / pace - 1) * 100)) : 'n/a'})</p>
              </>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="text-sm text-gray-700">Target</span>
                  <input type="number" min={0} value={target} onChange={e => setTarget(e.target.value)} className="mt-1 block w-36 rounded-md border border-gray-300 px-2 py-1 text-sm" />
                </label>
                <label className="block">
                  <span className="text-sm text-gray-700">Target metric</span>
                  <select value={metricDs ? 'ds' : 'conv'} onChange={e => setTargetMetric(e.target.value)} className="mt-1 block rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
                    <option value="conv">{convLabel}</option>
                    {dsActive && <option value="ds">{dsLabel}</option>}
                  </select>
                </label>
                {/* What the target asks of spend: the Expected solved budget against the current pace, same math as the budget-mode line. */}
                {isNum(targetN) && targetN > 0 && (
                  <p className="basis-full text-xs text-gray-500">{solved?.base.ok
                    ? <>Expected budget: <span className="font-medium text-gray-900">{fMoney(solved.base.budget)}</span> · {fMoney(dailyTarget)}/day vs {fMoney(pace)}/day pace ({isNum(pace) && pace > 0 ? fSigned(Math.round((dailyTarget / pace - 1) * 100)) : 'n/a'})</>
                    : <>Expected budget: n/a</>}</p>
                )}
              </div>
            )}
          </div>
          )}
          <div>
            {hasRevenue && (
              <div>
                <p className="text-sm text-gray-700">Value type</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {[['pipeline', 'Pipeline ($)'], ['closed', 'Closed-won revenue ($)']].map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setValueType(k)} aria-pressed={valueType === k} className={`rounded-md border px-3 py-1 text-sm ${valueType === k ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>{l}</button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-gray-500">Changes the labels only. The dollar figures come from the revenue column in your file.</p>
              </div>
            )}
          </div>
        </div>
        <div className="mt-5 space-y-4 border-t border-gray-100 pt-4 text-sm">
          <p className="text-xs font-bold uppercase tracking-wide text-gray-900">Optional</p>
          {((!dsOn && !mix) || !stressOn) && (
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {!dsOn && !mix && <button type="button" onClick={() => setDsOn(true)} className="text-blue-600 underline">+ Add downstream pipeline stage (e.g., MQLs, SQLs)</button>}
              {!stressOn && <button type="button" onClick={() => setStressOn(true)} className="text-blue-600 underline">+ Stress-test CPC / CVR assumptions</button>}
            </div>
          )}
          {dsOn && !mix && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="text-gray-700">Stage name</span>
                <input type="text" value={dsName} onChange={e => setDsName(e.target.value)} placeholder="e.g., SQLs or Opportunities" className="mt-1 block w-56 rounded-md border border-gray-300 px-2 py-1" />
              </label>
              <label className="block">
                <span className="text-gray-700">% of {convLower} that become {dsLabel || 'this stage'}</span>
                <span className="mt-1 flex items-center gap-1"><input type="number" min={0} max={100} step={0.1} value={dsPct} onChange={e => setDsPct(e.target.value)} className="w-24 rounded-md border border-gray-300 px-2 py-1" />%</span>
              </label>
              <label className="block">
                <span className="text-gray-700">Avg. lag (days)</span>
                <input type="number" min={0} max={365} step={1} value={dsLag} onChange={e => setDsLag(e.target.value)} className="mt-1 block w-24 rounded-md border border-gray-300 px-2 py-1" />
              </label>
              <button type="button" onClick={() => { setDsOn(false); setDsName(''); setDsPct(''); setDsLag(''); }} className="pb-1 text-xs text-blue-600 underline">Remove</button>
              <p className="w-full text-xs text-gray-500">Applies your conversion rate to the forecast to project a later pipeline stage. The lag shifts it later by that many days; the first days use conversions you already have. The rate and lag are your inputs, not calculated from the uploaded data.</p>
            </div>
          )}
          {stressOn && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <p className="font-medium text-gray-900">Stress test</p>
                <button type="button" onClick={() => { setStressOn(false); setCostChange(0); setCvrChange(0); }} className="text-xs text-blue-600 underline">Remove</button>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <SliderRow label="Cost per click change" value={costChange} min={-50} max={50} step={1} onChange={setCostChange} display={fSigned(costChange)} />
                <SliderRow label="Conversion rate change" value={cvrChange} min={-50} max={50} step={1} onChange={setCvrChange} display={fSigned(cvrChange)} />
              </div>
              <p className="text-xs text-gray-500">Applies to all four models. A higher cost per click means each dollar buys fewer clicks.</p>
            </div>
          )}
        </div>
        <p className="mt-4 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs leading-relaxed text-gray-600"><b className="text-gray-800">Tip for leadership decks:</b> Run three scenarios and click Copy table after each to compare side-by-side: (1) Minimum spend for your conservative case, (2) Flat spend matched to your prior period as a baseline, and (3) +X% growth spend to show expected lift alongside diminishing returns.</p>
      </Card>

      </div>

      {/* == the forecast starts here == */}
      <div className="mt-10 border-t border-gray-200 pt-6">
        <h3 className="text-lg font-semibold">Your forecast</h3>
      </div>


      {/* == All Channels: budget mix table (Layer 3) == */}
      {mix && mixRows && (() => {
        const scen = mixScenario(mixSel);
        const scenName = { cons: 'Conservative', base: 'Expected', stretch: 'Stretch' }[scen];
        const costHead = /^[A-Z]{3}$/.test(costLabel) ? costLabel : costLabel.charAt(0).toLowerCase() + costLabel.slice(1);
        const hi = k => (k === scen ? 'bg-[#EFF6FF]' : '');
        const total = mixTot.spend;
        const perDay = v => v / horizon;
        const dm = v => `${fMoney(perDay(v))}/d · ${fMoney(perDay(v) * DAYS_PER_MONTH)}/m`; // /m = /d x 30.4375, the average days per month
        const anyBrand = mixRows.some(r => r.included && r.brand);
        const frozen = 'sticky left-0 z-10 min-w-[230px] bg-white shadow-[inset_-1px_0_0_#e5e7eb,6px_0_8px_-6px_rgba(0,0,0,0.12)]';
        const num = 'px-3 py-2 text-right tabular-nums';
        return (
          // Same width as every other card (the page column is 1120px), so all 7 columns fit without sideways scrolling.
          <Card>
            <style>{SLIM_RANGE_CSS}</style>
            <Eyebrow icon={Layers}>All Channels</Eyebrow>
            {/* toolbar: one row at 1024px and wider */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm lg:flex-nowrap">
              <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
                <label className="flex shrink-0 items-center gap-1.5">
                  <span className="text-gray-700">Total planned spend</span>
                  <span className="text-gray-500">$</span>
                  <MoneyInput value={total} onChange={setMixTotal} readOnly={!mixLocked} className={`w-28 rounded-md border border-gray-300 px-2 py-1 ${mixLocked ? 'bg-white' : 'bg-gray-50 text-gray-600'} ${focusRing}`} />
                </label>
                <button type="button" role="switch" aria-checked={mixLocked} onClick={() => setMixLocked(v => !v)} className={`flex shrink-0 items-center gap-2 rounded-md px-1 py-1 text-gray-700 ${focusRing}`}>
                  <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${mixLocked ? 'bg-blue-600' : 'bg-gray-300'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${mixLocked ? 'left-3.5' : 'left-0.5'}`} /></span>
                  Lock total budget
                </button>
                <button type="button" onClick={resetMixToPace} className={`shrink-0 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-gray-700 hover:bg-gray-50 ${focusRing}`}>Reset to 30-day avg.</button>
              </div>
              <div className="inline-flex shrink-0 rounded-md border border-gray-300 p-0.5" role="group" aria-label="Scenario">
                {[['all', 'All'], ['cons', 'Conservative'], ['base', 'Expected'], ['stretch', 'Stretch']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setMixSel(k)} aria-pressed={mixSel === k} className={`rounded px-2.5 py-1 ${focusRing} ${mixSel === k ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>{l}</button>
                ))}
              </div>
            </div>
            {/* table: frozen Channel column, scrolls sideways inside this box only */}
            <div className="mt-4 overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full min-w-[1040px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
                    <th scope="col" className={`${frozen} px-3 py-2 text-left font-semibold`}>Channel</th>
                    <th scope="col" className="py-2 pl-[28px] pr-3 text-left font-semibold">Planned spend</th>
                    <th scope="col" className={`${num} font-semibold ${hi('cons')}`}>Conservative</th>
                    <th scope="col" className={`${num} font-semibold ${hi('base')}`}>Expected</th>
                    <th scope="col" className={`${num} font-semibold ${hi('stretch')}`}>Stretch</th>
                    <th scope="col" className={`${num} font-semibold bg-[#EFF6FF]`}>{`${scenName} ${costHead}`}</th>
                    <th scope="col" className={`${num} font-semibold bg-[#EFF6FF]`}>{`${scenName} ${valueLabel.toLowerCase()}`}</th>
                  </tr>
                </thead>
                <tbody>
                  {mixRows.map(r => {
                    const label = r.brand ? 'Marked as a brand channel. Select to change.' : 'Not marked as a brand channel. Select to change.';
                    const name = (
                      <span className="flex items-center gap-0.5 font-medium text-gray-900">
                        <span>{r.channel}</span>
                        <button type="button" onClick={() => toggleBrand(r.channel, r.brand)} aria-pressed={r.brand} aria-label={label} title={label}
                          className={`rounded px-0.5 text-base leading-none ${focusRing} ${r.brand ? 'text-amber-500' : 'text-gray-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}>*</button>
                      </span>
                    );
                    if (r.notIncluded) {
                      return (
                        <tr key={r.channel} className="group border-b border-gray-100 text-gray-400">
                          <td className={`${frozen} px-3 py-2`}>{name}</td>
                          <td colSpan={6} className="py-2 pl-[28px] pr-3">Not included</td>
                        </tr>
                      );
                    }
                    const share = total > 0 ? r.budget / total : NaN;
                    // Slider ceiling. Locked: 0 to Total. Unlocked: max(2 x budget, 3 x pace x horizon), a judgment call.
                    const max = mixLocked ? total : Math.max(2 * r.budget, isNum(r.pace) ? 3 * r.pace * horizon : 0, 1);
                    return (
                      <tr key={r.channel} className="group border-b border-gray-100">
                        <td className={`${frozen} px-3 py-2`}>
                          <div className="flex items-center justify-between gap-2">
                            {name}
                            <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{isNum(share) ? `${(share * 100).toFixed(1)}%` : 'n/a'}</span>
                          </div>
                          <input type="range" min={0} max={Math.round(max)} step={1} value={Math.min(r.budget, Math.round(max))} onChange={e => moveChannel(r.channel, Number(e.target.value))} aria-label={`${r.channel} planned spend slider`} className="pmf-slim-range mt-2 w-full" />
                        </td>
                        <td className="py-2 pl-[28px] pr-3 align-top">
                          <MoneyInput prefix="$" value={r.budget} onChange={v => moveChannel(r.channel, v)} label={`${r.channel} planned spend`} className={`w-28 border-0 border-b border-dashed border-gray-400 bg-transparent px-0 py-0.5 font-medium text-gray-900 ${focusRing}`} />
                          <p className="mt-0.5 whitespace-nowrap text-xs text-gray-500">{dm(r.budget)}</p>
                        </td>
                        <td className={`${num} ${hi('cons')}`}>{fInt(r.cons)}</td>
                        <td className={`${num} ${hi('base')}`}>{fInt(r.base)}</td>
                        <td className={`${num} ${hi('stretch')}`}>{fInt(r.stretch)}</td>
                        <td className={`${num} bg-[#EFF6FF]`}>{fMoney2(r.cost)}</td>
                        <td className={`${num} bg-[#EFF6FF]`}>
                          <span className="block">{fMoney(r.value)}</span>
                          <span className="block text-xs text-gray-500">{isNum(r.ratio) ? `${fX(r.ratio)} ${ratioLower}` : 'n/a'}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  {/* Additive totals only: no blended cost or ratio is computed for this view. */}
                  <tr className="border-t-2 border-gray-300 font-semibold text-gray-900">
                    <th scope="row" className={`${frozen} px-3 py-2 text-left`}>Total</th>
                    <td className="py-2 pl-[28px] pr-3">
                      <span className="block">{fMoney(total)}</span>
                      <span className="block whitespace-nowrap text-xs font-normal text-gray-500">{dm(total)}</span>
                    </td>
                    <td className={`${num} ${hi('cons')}`}>{fInt(mixTot.cons)}</td>
                    <td className={`${num} ${hi('base')}`}>{fInt(mixTot.base)}</td>
                    <td className={`${num} ${hi('stretch')}`}>{fInt(mixTot.stretch)}</td>
                    <td className={`${num} bg-[#EFF6FF]`}>n/a</td>
                    <td className={`${num} bg-[#EFF6FF]`}>{fMoney(mixTot.value)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {anyBrand && <p className="mt-3 text-xs text-gray-600">* Brand channels or efforts should not be measured against acquisition channels. In growth stages, brand spend can't be tied to acquisition results through attribution; measure it with holdouts and incrementality tests.</p>}
            {anyBrand && <Sources><L href="https://support.google.com/google-ads/answer/12003020?hl=en">Google Ads Help: About Conversion Lift</L>, <L href="https://ipa.co.uk/knowledge/documents/the-long-and-the-short-of-it-presentation">IPA: Presentation: The long and short of it</L></Sources>}
            <Accordion title="Why the totals don't show a blended CPA or pipeline-to-spend">
              <ul style={{ margin: 0, paddingLeft: 20, listStyleType: 'disc' }}>
                <li style={{ marginBottom: 6 }}><b>Additive totals only:</b> The total row sums spend, conversions, and pipeline, while keeping CPA and pipeline-to-spend isolated per channel.</li>
                <li style={{ marginBottom: 6 }}><b>No blended averages:</b> Averaging efficiency across channels lets a low-cost channel mask an underperforming one, hiding where to shift the budget.</li>
                <li><b>Brand isn't direct response:</b> Brand spend builds demand over a longer window and rarely gets last click credit. Evaluate it with holdout or incrementality tests rather than acquisition CPA.</li>
              </ul>
              <Sources><L href="https://business.google.com/en-all/think/measurement/marketing-saturation-curve-growth-strategy/">Think with Google: Capture demand, don't cap it: Why every CMO needs a saturation curve</L></Sources>
            </Accordion>
          </Card>
        );
      })()}

      {!mix && (<>
      {/* == KPIs == */}
      {warnings.map(w => <p key={w} className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{w}</p>)}
      {ens.ok ? (() => {
        // == forecast summary: conservative / expected / stretch, one row per metric ==
        const n = ens.live.length;
        // Pace comparisons: volume vs the trailing 30-day daily average x horizon days; efficiency vs trailing 30-day CPA / ROAS.
        const t30 = trailing(series, 30);
        const s30 = t30.reduce((x, d) => x + d.spend, 0), v30 = t30.reduce((x, d) => x + d.conversions, 0), r30 = t30.reduce((x, d) => x + d.revenue, 0);
        const paceConv = trailingDailyAvg(series, 'conversions') * horizon, paceRev = trailingDailyAvg(series, 'revenue') * horizon;
        const cpa30 = v30 > 0 ? s30 / v30 : NaN, roas30 = s30 > 0 ? r30 / s30 : NaN;
        const delta = (now, was) => (isNum(now) && isNum(was) && was > 0 ? (now / was - 1) * 100 : NaN);
        const fDelta = d => { const r = Math.round(d * 10) / 10 || 0; return `${r >= 0 ? '+' : ''}${r.toFixed(1)}%`; };
        // good: 'up' = higher is better, 'down' = lower is better, null = neutral (volume grows with spend).
        const Badge = ({ d, good }) => {
          if (!isNum(d)) return null;
          const tone = good == null || Math.abs(d) < 0.05 ? 'bg-gray-100 text-gray-600'
            : (good === 'up' ? d > 0 : d < 0) ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800';
          return <span className={`mt-0.5 block text-right`}><span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>{fDelta(d)} vs. pace</span></span>;
        };
        // Each row: label, conservative, expected, stretch, format, pace baseline (for the badges), good direction, optional sub-label.
        const cpaOf = c => budget / c, roasOf = r => r / budget;
        const dsRows = !dsSched ? [] : dsSched.lag > 0 ? [
          [`${dsLabel} landing in this period`, dsSched.consInPeriod, dsSched.baseInPeriod, dsSched.stretchInPeriod, fInt, NaN, null, 'Includes ones already in flight from earlier conversions'],
          [`${dsLabel} generated by this spend`, dsSched.consGenerated, dsSched.baseGenerated, dsSched.stretchGenerated, fInt, NaN, null, 'Includes ones that land after the period'],
        ] : [[dsLabel, dsSched.consInPeriod, dsSched.baseInPeriod, dsSched.stretchInPeriod, fInt, NaN, null]];
        const rowsS = [
          [convLabel, ens.floorConv, ens.conv, ens.ceilConv, fInt, paceConv, null],
          ...dsRows,
          ...(hasRevenue ? [[valueLabel, ens.floorRev, ens.rev, ens.ceilRev, fMoney, paceRev, null]] : []),
          [blendedCostLabel, cpaOf(ens.floorConv), ens.cpa, cpaOf(ens.ceilConv), fMoney2, cpa30, 'down'],
          ...(hasRevenue ? [[ratioLabel, roasOf(ens.floorRev), ens.roas, roasOf(ens.ceilRev), fX, roas30, 'up']] : []),
        ];
        const lastDate = futureDates(series, horizon).slice(-1)[0];
        const horizonLabel = horizon === 365 ? '1 year' : `${horizon} days`;
        const summaryTable = list => (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
                  <th className="py-2 pr-3 text-left font-semibold">Metric</th>
                  <th className="py-2 pr-3 text-right font-semibold">Conservative</th>
                  <th className="bg-blue-50 px-3 py-2 text-right font-semibold text-blue-800">Expected</th>
                  <th className="py-2 pl-3 text-right font-semibold">Stretch</th>
                </tr>
              </thead>
              <tbody>
                {list.map(([label, lo, mid, hi, f, was, good, sub]) => (
                  <tr key={label} className="border-b border-gray-100">
                    <td className="py-2 pr-3 text-gray-700">{label}{sub && <span className="block text-xs text-gray-500">{sub}</span>}</td>
                    <td className="py-2 pr-3 text-right">{f(lo)}<Badge d={delta(lo, was)} good={good} /></td>
                    <td className="bg-blue-50 px-3 py-2 text-right text-base font-semibold text-gray-900">{f(mid)}<Badge d={delta(mid, was)} good={good} /></td>
                    <td className="py-2 pl-3 text-right">{f(hi)}<Badge d={delta(hi, was)} good={good} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        if (inTarget) {
          // == target mode: the budget each scenario needs, and the forecast at that budget ==
          // An empty, 0 or negative target is 'invalid' for all three: show no numbers and no errors.
          if (!solved || SCENARIO_KEYS.every(k => solved[k].reason === 'invalid')) return null;
          const B = k => (solved[k].ok ? solved[k].budget : NaN);
          const convAt = { cons: e => e.floorConv, base: e => e.conv, stretch: e => e.ceilConv };
          const revAt = { cons: e => e.floorRev, base: e => e.rev, stretch: e => e.ceilRev };
          const at = (k, f) => (solvedRuns?.[k]?.ok ? f(solvedRuns[k], B(k)) : NaN);
          const per = f => SCENARIO_KEYS.map(k => at(k, (e, b) => f(k, e, b)));
          const rowsT = [
            ['Total planned spend', B('cons'), B('base'), B('stretch'), fMoney, pace * horizon, null],
            ['Planned daily spend', B('cons') / horizon, B('base') / horizon, B('stretch') / horizon, fMoney, pace, null],
            [blendedCostLabel, ...per((k, e, b) => b / convAt[k](e)), fMoney2, cpa30, 'down'],
            ...(hasRevenue ? [
              [valueLabel, ...per((k, e) => revAt[k](e)), fMoney, paceRev, null],
              [ratioLabel, ...per((k, e, b) => revAt[k](e) / b), fX, roas30, 'up'],
            ] : []),
          ];
          const tgt = targetN.toLocaleString('en-US', { maximumFractionDigits: 2 });
          const metricLabel = metricDs ? dsLabel : convLower;
          const rest = ` To reach ${tgt} ${metricLabel} in ${horizonLabel}, plan for about ${fMoney(B('base'))} (expected), with a range of ${fMoney(B('stretch'))} to ${fMoney(B('cons'))}.`;
          const copySentence = async () => {
            const text = `Forecast:${rest}`;
            try { await navigator.clipboard.writeText(text); }
            catch {
              const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
              try { document.execCommand('copy'); } finally { ta.remove(); }
            }
            setSentenceCopied(true); setTimeout(() => setSentenceCopied(false), 2000);
          };
          const NAMES = { cons: 'Conservative', base: 'Expected', stretch: 'Stretch' };
          return (
            <div className="mt-6 rounded-xl border-2 border-gray-900 bg-white p-5">
              <Eyebrow icon={Target}>{partial ? `Forecast summary (partial forecast: ${n} of 4 models)` : 'Forecast summary'}</Eyebrow>
              <div className="mt-1 flex flex-wrap items-start gap-x-3 gap-y-1">
                <p className="flex-1 text-sm leading-relaxed text-gray-700"><b className="text-gray-900">Forecast:</b>{rest}</p>
                <button type="button" onClick={copySentence} className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1 text-sm text-gray-700 hover:bg-gray-50">
                  {sentenceCopied ? <Check size={14} /> : <Copy size={14} />}{sentenceCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
              {summaryTable(rowsT)}
              {SCENARIO_KEYS.filter(k => solved[k].reason === 'unreachable').map(k => (
                <p key={k} className="mt-3 text-sm text-gray-700">{NAMES[k]}: n/a. Your current history doesn't show this target as reachable at any budget.</p>
              ))}
              {solved.base.ok && dsSched && dsSched.lag > 0 && <p className="mt-3 text-sm text-gray-700">Another <b className="text-gray-900">{fInt(dsSched.baseAfter)} {dsLabel}</b> from this spend will land after {fDay(lastDate)} (expected case).</p>}
              <p className="mt-3 text-xs text-gray-500">{horizonLabel} · {n} of 4 models in use · Pace = your last 30 days of data.</p>
              {ens.baseFallback && <p className="mt-1 text-xs text-amber-800">{BASE_OPTIONS.find(o => o.key === baseChoice).label.replace(' (Default)', '')} is off or unavailable, so Expected uses the median of the models in use.</p>}
            </div>
          );
        }
        return (
          <div className="mt-6 rounded-xl border-2 border-gray-900 bg-white p-5">
            <Eyebrow icon={Target}>{partial ? `Forecast summary (partial forecast: ${n} of 4 models)` : 'Forecast summary'}</Eyebrow>
            {(() => {
              const dConv = delta(ens.conv, paceConv);
              const pace = !isNum(dConv) ? '' : Math.abs(dConv) < 0.05 ? ', in line with your current pace' : `, ${dConv > 0 ? 'up' : 'down'} ${Math.abs(dConv).toFixed(1)}% vs. your current pace`;
              return (
                <p className="mt-1 text-sm leading-relaxed text-gray-700">
                  <b className="text-gray-900">Forecast:</b> Spending <b className="text-gray-900">{fMoney(budget)}</b> over <b className="text-gray-900">{horizon === 365 ? '1 year' : `${horizon} days`}</b> is expected to drive <b className="text-gray-900">{fInt(ens.conv)} {convLower}</b> at a <b className="text-gray-900">{fMoney2(ens.cpa)} {costLabel}</b>{hasRevenue && isNum(ens.roas) ? ` (${fMoney(ens.rev)} ${valueLower}, ${fX(ens.roas)} ${ratioLower})` : ''}{pace}, with a range of <b className="text-gray-900">{fInt(ens.floorConv)} to {fInt(ens.ceilConv)}</b>.
                </p>
              );
            })()}
            {summaryTable(rowsS)}
            {dsSched && dsSched.lag > 0 && <p className="mt-3 text-sm text-gray-700">Another <b className="text-gray-900">{fInt(dsSched.baseAfter)} {dsLabel}</b> from this spend will land after {fDay(lastDate)} (expected case).</p>}
            <p className="mt-3 text-xs text-gray-500">{horizon === 365 ? '1 year' : `${horizon} days`} · {fMoney(budget)} planned spend · {n} of 4 models in use · Pace = your last 30 days of data.</p>
            {ens.baseFallback && <p className="mt-1 text-xs text-amber-800">{BASE_OPTIONS.find(o => o.key === baseChoice).label.replace(' (Default)', '')} is off or unavailable, so Expected uses the median of the models in use.</p>}
          </div>
        );
      })() : <p className="mt-6 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{ens.reason}</p>}

      {/* == what sits behind the three scenarios (closed by default) == */}
      {ens.ok && (
        <Accordion title="What assumptions sit behind Conservative, Expected and Stretch?" marginTop={12}>
          <p>The three scenarios aren't three sets of guesses. The tool runs four different forecasting methods on your own data, for the same budget. <b>Conservative</b> is whichever method comes out lowest, <b>Stretch</b> is whichever comes out highest, and <b>Expected</b> is the spend-curve method by default (you can pick another in Advanced).</p>
          <p className="mt-3">What each method assumes:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li><b>Spend curve:</b> the relationship between daily spend and {convLower} in your history still holds at the new budget, with each extra dollar buying a little less.</li>
            <li><b>Funnel:</b> your last 30 days of cost per click and conversion rate stay the same, and volume grows in a straight line with budget.</li>
            <li><b>Seasonality + trend:</b> your weekday pattern and overall trend continue, scaled to the budget.</li>
            <li><b>Pace:</b> your recent cost per conversion holds, but gets {penalty}% worse for every {step}% budget increase. That penalty is a judgment call, and you can change it.</li>
          </ul>
          <p className="mt-3">All four use the same base: the budget spread evenly by day, the selected channel's history only, no yearly seasonality, and dollar value from your last 30 days' average value per conversion. If you use the stress test, the cost per click and conversion rate changes apply to all four.</p>
          <Sources><L href="https://marketing.wharton.upenn.edu/wp-content/uploads/2020/07/96-JSA-Combining-Forecasts.pdf">J. Scott Armstrong (Wharton): Combining Forecasts</L></Sources>
        </Accordion>
      )}

      {/* == charts == */}
      <Card>
        <div className="mb-4 flex gap-2 border-b border-gray-200">
          {[['scatter', 'Spend curve & outliers'], ['trajectory', 'Weekly forecast trajectory']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === k ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>{l}</button>
          ))}
        </div>
        {tab === 'trajectory' ? (
          <>
            <p className="mb-2 text-xs text-gray-500">Gray = your last {trajectoryData.rows.filter(r => isNum(r.actual)).length} weeks of actuals. After the divider: Expected, with the shaded band running from Conservative to Stretch.{trajectoryData.shortDays > 0 && ` The last ${trajectoryData.shortDays} days of the horizon don't make a full week, so they're left off the chart. They're included in every total above.`}</p>
            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={trajectoryData.rows} margin={{ top: 22, right: 16, bottom: 4, left: 8 }}>
                  <CartesianGrid stroke="#e5e7eb" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#6b7280' }} interval="preserveStartEnd" minTickGap={8} />
                  <YAxis domain={[0, 'auto']} tick={{ fontSize: 11, fill: '#6b7280' }} tickFormatter={v => v.toLocaleString('en-US')} width={56} />
                  {firstForecastLabel && <ReferenceLine x={firstForecastLabel} stroke="#9ca3af" strokeDasharray="3 3" />}
                  <Tooltip content={<WeeklyTip />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area dataKey="range" name="Conservative to stretch" fill="#93c5fd" fillOpacity={0.35} stroke="none" isAnimationActive={false} />
                  <Line dataKey="actual" name="Actual" stroke="#9ca3af" strokeWidth={2.5} dot={{ r: 2.5 }} isAnimationActive={false} connectNulls={false} />
                  <Line dataKey="base" name="Expected" stroke="#111827" strokeWidth={3} dot={{ r: 2.5 }} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </>
        ) : (
          <>
            {fit.ok ? (() => {
              const fb = fitBand(fit.r2), sb = scaleBand(fit.b);
              return (
                <div className="mb-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-gray-800">
                  {fb && <p><b className="text-gray-900">{fb.lead}</b> {fb.text}</p>}
                  {sb && <p className="mt-1"><b className="text-gray-900">{sb.lead}</b> {sb.text}</p>}
                  <p className="mt-1.5 text-xs text-gray-500"><code>{convLabel} = {fit.a.toFixed(4)} * Spend^{fit.b.toFixed(3)}</code> · {fit.n} days in fit{excluded.size > 0 && <> · <button type="button" onClick={() => setExcluded(new Set())} className="text-blue-600 underline">Restore {excluded.size} excluded</button></>}</p>
                </div>
              );
            })() : (
              <div className="mb-2 text-sm"><span className="text-red-700">{fit.reason}</span>{excluded.size > 0 && <button type="button" onClick={() => setExcluded(new Set())} className="ml-3 text-blue-600 underline">Restore {excluded.size} excluded</button>}</div>
            )}
            <p className="mb-2 text-xs text-gray-500">Click a dot to exclude it as an outlier (click again to restore). The curve refits on every click. Days with 0 spend or 0 {convLower} cannot be log-transformed and are left out of the fit.</p>
            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart margin={{ top: 24, right: 16, bottom: 20, left: 8 }}>
                  <CartesianGrid stroke="#e5e7eb" />
                  <XAxis type="number" dataKey="spend" domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#6b7280' }} tickFormatter={v => '$' + Math.round(v).toLocaleString('en-US')} label={{ value: 'Daily spend', position: 'insideBottom', offset: -8, fontSize: 12, fill: '#374151' }} />
                  <YAxis type="number" tick={{ fontSize: 11, fill: '#6b7280' }} width={48} label={{ value: convLabel, angle: -90, position: 'insideLeft', fontSize: 12, fill: '#374151' }} />
                  <Tooltip formatter={(v, n) => [n === 'Daily spend' ? fMoney(v) : Number(v).toFixed(1), n]} labelFormatter={() => ''} />
                  <Legend wrapperStyle={{ fontSize: 12, paddingTop: 16 }} formatter={v => (v === 'Excluded day' ? <span style={{ color: '#6b7280' }}>{v}</span> : v)} />
                  <Scatter name="Included day" data={scatterIn} dataKey="conversions" fill="#2563eb" onClick={toggleDot} cursor="pointer" isAnimationActive={false} />
                  <Scatter name="Excluded day" data={scatterOut} dataKey="conversions" fill="#d1d5db" stroke="#9ca3af" onClick={toggleDot} cursor="pointer" isAnimationActive={false} />
                  {fit.ok && <Line data={curve} dataKey="fitted" name="Fitted curve" stroke="#111827" strokeWidth={2} dot={false} isAnimationActive={false} />}
                  <ReferenceLine x={dailyTarget} stroke="#dc2626" strokeDasharray="4 3" label={{ value: 'Planned daily spend', position: 'top', fontSize: 11, fill: '#dc2626' }} />
                  {fit.ok && <ReferenceDot x={dailyTarget} y={fit.a * Math.pow(dailyTarget, fit.b)} r={6} fill="#dc2626" stroke="#fff" />}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <Sources><L href="https://developers.google.com/meridian/docs/advanced-modeling/media-saturation-lagging">Google Meridian: Media saturation and lagging</L>, <L href="https://openstax.org/books/introductory-business-statistics-2e/pages/13-5-interpretation-of-regression-coefficients-elasticity-and-logarithmic-transformation">OpenStax: Interpretation of Regression Coefficients: Elasticity and Logarithmic Transformation</L></Sources>
          </>
        )}
      </Card>

      {/* == projected numbers == */}
      {ens.ok && periodTotal && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Eyebrow icon={Table2}>Projected numbers</Eyebrow>
            <div className="flex items-center gap-2">
              {[['week', 'Weekly'], ['month', 'Monthly']].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setPeriodMode(k)} className={`rounded-md border px-3 py-1 text-sm ${periodMode === k ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>{l}</button>
              ))}
              <button type="button" onClick={copyTable} className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1 text-sm text-gray-700 hover:bg-gray-50">
                {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy table'}
              </button>
            </div>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-500">{periodCols.filter(c => !c.copyOnly).map((c, k) => <th key={c.h} className={`py-2 pr-3 ${k > 0 ? 'text-right' : ''} ${c.muted ? 'font-normal' : ''}`}>{c.h}</th>)}</tr></thead>
              <tbody>
                {periods.map(r => (
                  <tr key={r.start} className="border-b border-gray-100">
                    {periodCols.filter(c => !c.copyOnly).map((c, k) => (
                      <td key={c.h} className={`py-1.5 pr-3 ${k > 0 ? 'text-right' : ''} ${c.muted ? 'text-gray-500' : ''}`}>{c.c(r)}{c.sub && <span className="block text-xs font-normal text-gray-500">{c.sub(r)}</span>}</td>
                    ))}
                  </tr>
                ))}
                <tr className="font-semibold">
                  {periodCols.filter(c => !c.copyOnly).map((c, k) => (
                    <td key={c.h} className={`py-2 pr-3 ${k > 0 ? 'text-right' : ''} ${c.muted ? 'font-normal text-gray-500' : ''}`}>{c.t(periodTotal)}{c.sub && <span className="block text-xs font-normal text-gray-500">{c.sub(periodTotal)}</span>}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-gray-500">{hasRevenue ? `${convLabel}, ${valueLower}, ${costLabel} and ${ratioLower} are` : `${convLabel} and ${costLabel} are`} the expected scenario. Conservative and stretch are the models with the lowest and highest total over the horizon, so each column adds up to its total. Spend is the target budget spread evenly by day.{dsActive && ` ${dsLabel} = ${convLower} x ${dsPct}%, your input.`} Copy table pastes straight into Google Sheets, Excel, Docs, or a slide table.</p>
        </Card>
      )}

      {/* == recommendations and next steps (driven by this channel's forecast) == */}
      {ens.ok && (() => {
        const t30 = trailing(series, 30);
        const s30 = t30.reduce((x, d) => x + d.spend, 0), v30 = t30.reduce((x, d) => x + d.conversions, 0), r30 = t30.reduce((x, d) => x + d.revenue, 0);
        const cpa30 = v30 > 0 ? s30 / v30 : NaN, roas30 = s30 > 0 ? r30 / s30 : NaN;
        const spread = ens.conv > 0 ? (ens.ceilConv - ens.floorConv) / ens.conv : NaN;
        const pctShift = (now, was) => (isNum(now) && isNum(was) && was !== 0 ? `${now >= was ? '+' : ''}${((now / was - 1) * 100).toFixed(1)}%` : null);
        const recs = [];
        const sb = fit.ok ? scaleBand(fit.b) : null, fb = fit.ok ? fitBand(fit.r2) : null;
        if (sb) recs.push([sb.lead, ` ${sb.text}`]);
        const noisy = fb?.key === 'noisy', wide = isNum(spread) && spread > 0.2;
        const stats = `${fb ? `R² is ${fit.r2.toFixed(2)}` : 'R² is not available'} and the conservative-to-stretch spread is ${isNum(spread) ? (spread * 100).toFixed(1) + '%' : 'n/a'}`;
        recs.push(noisy || wide
          ? [`Low forecast confidence.`, ` ${stats}. Click outliers on the Spend curve & outliers chart to exclude them, or add more days of history before committing to the stretch goal.`]
          : [`Forecast confidence looks solid.`, ` ${stats}.`]);
        const cpaShift = pctShift(ens.cpa, cpa30), roasShift = pctShift(ens.roas, roas30);
        if (cpaShift) {
          recs.push([`Efficiency at ${fMoney(budget)} planned spend.`, ` Expected ${costLabel} is ${fMoney2(ens.cpa)} vs ${fMoney2(cpa30)} over the last 30 days (${cpaShift})${hasRevenue && roasShift ? `, and ${ratioLower} is ${fX(ens.roas)} vs ${fX(roas30)} (${roasShift})` : ''}.`]);
        }
        return (
          <Card>
            <Eyebrow icon={Lightbulb}>Recommendations & next steps</Eyebrow>
            <ul className="mt-2 list-disc space-y-2 pl-5 text-sm text-gray-700">
              {recs.map(([lead, rest]) => <li key={lead}><b className="text-gray-900">{lead}</b>{rest}</li>)}
            </ul>
            <p className="mt-3 text-xs text-gray-500">Based on {channel} and the expected scenario. The cutoffs (R² of 0.65 and 0.35; b of 1.0, 0.90, 0.70 and 0.40; spread of 20%) are rules of thumb, not numbers derived from your data.</p>
          </Card>
        );
      })()}

      </>)}

      {/* == organic seasonality guidance (closed by default) == */}
      <Accordion title="When should you factor in organic traffic fluctuations?">
        <p style={{ margin: '0 0 10px' }}>This tool projects forward from your paid media baseline, meaning you will need to manually adjust projections according to last year’s organic fluctuations. You should compare them when:</p>
        <ul style={{ margin: 0, paddingLeft: 20, listStyleType: 'disc' }}>
          <li style={{ marginBottom: 6 }}><b>You have less than a year of paid data:</b> If you recently launched or paused campaigns, your non-branded organic traffic is often the cleanest indicator of natural demand.</li>
          <li style={{ marginBottom: 6 }}><b>You're planning around major seasonal peaks:</b> Use last year's month-over-month organic traffic changes (like Q4 holidays or back-to-school spikes) to sanity-check whether your projected volume is too conservative or aggressive. And yes, even B2B experiences seasonality!</li>
          <li><b>Your paid conversions track closely with search intent:</b> This works best for high-intent Search campaigns and is less reliable for top-of-funnel Paid Social (content downloads, etc.) where creative fatigue and auction bids drive performance.</li>
        </ul>
        <Sources><L href="https://developers.google.com/search/docs/monitor-debug/trends-start">Google Search Central: Get started with Google Trends</L>, <L href="https://business.google.com/uk/resources/articles/how-search-data-improves-marketing-performance/">Google Ads: Understanding demand: How search data can improve your marketing performance</L></Sources>
      </Accordion>

      {/* == live .xlsx export (closed by default) == */}
      <Accordion title="Export live model & template (.xlsx)" teaser="Excel & Google Sheets compatible" marginTop={24}>
        <p>Every number is driven by live formulas, not static values. Change your budget, expected model, or assumptions and the entire forecast recalculates automatically. Opens directly in Excel and Google Sheets.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={exportCurrent} disabled={mix || !ens.ok || !!xlsxBusy || (inTarget && !solved?.base.ok)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300">{xlsxBusy === 'current' ? 'Preparing...' : 'Download Current Forecast (.xlsx)'}</button>
          <button type="button" onClick={exportTemplate} disabled={!!xlsxBusy} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:text-gray-400">{xlsxBusy === 'template' ? 'Preparing...' : 'Download Blank Template (.xlsx)'}</button>
        </div>
        {mix && <p className="mt-2 text-xs text-gray-500">Pick a channel to download its forecast workbook.</p>}
        {!mix && !ens.ok && <p className="mt-2 text-xs text-gray-500">Get a forecast above to export it. Turn on at least one model.</p>}
        {ens.ok && inTarget && !solved?.base.ok && <p className="mt-2 text-xs text-gray-500">Set a reachable target to download this forecast.</p>}
        {xlsxError && rows && <p className="mt-2 text-xs text-red-700">{xlsxError}</p>}
      </Accordion>

      {/* == advanced: model methodology and expected model (closed by default) == */}
      {!mix && (
      <Accordion title={`Advanced: Model methodology (${MODELS.filter(m => settings[m.key].active).length} active)`}>
          <div>

            <label className="mb-4 block text-sm"><span className="mb-1 block font-semibold text-gray-900">Expected model</span>
              <select value={baseChoice} onChange={e => setBaseChoice(e.target.value)} aria-label="Expected model" className="w-full max-w-md rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm">
                {BASE_OPTIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </label>

            <p className="mb-2 text-sm font-semibold text-gray-900">Model breakdown</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-500">
                    <th className="py-2 pr-3">Model</th><th className="py-2 pr-3 text-right">{convLabel}</th>{hasRevenue && <th className="py-2 pr-3 text-right">{valueLabel}</th>}
                    <th className="py-2 pr-3 text-right">{costLabel}</th>{hasRevenue && <th className="py-2 pr-3 text-right">{ratioLabel}</th>}<th className="py-2">Active</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map(m => {
                    const r = m.result, st = settings[m.key];
                    return (
                      <tr key={m.key} className={`border-b border-gray-100 ${st.active ? '' : 'opacity-50'}`}>
                        <td className="py-2 pr-3"><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: m.color }} />{m.name}{(m.key === 'A' || m.key === 'C') && sigOf(m.key) && !sigOf(m.key).significant && r.ok && <span title="The data doesn't clear the standard 95% confidence level. See How reliable is this forecast? below." className="ml-2 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Low confidence: {Math.floor(sigOf(m.key).confidence * 100)}% (95% standard)</span>}<p className="mt-0.5 pl-[18px] text-xs text-gray-500">{m.desc}</p>{!r.ok && <p className="text-xs text-red-700">{r.reason}</p>}</td>
                        <td className="py-2 pr-3 text-right">{fInt(r.totalConv)}</td>
                        {hasRevenue && <td className="py-2 pr-3 text-right">{fMoney(r.totalRev)}</td>}
                        <td className="py-2 pr-3 text-right">{r.ok ? fMoney2(budget / r.totalConv) : 'n/a'}</td>
                        {hasRevenue && <td className="py-2 pr-3 text-right">{r.ok ? fX(r.totalRev / budget) : 'n/a'}</td>}
                        <td className="py-2"><input type="checkbox" checked={st.active} onChange={e => setModel(m.key, { active: e.target.checked })} className="h-4 w-4 accent-blue-600" aria-label={`${m.short} active`} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-gray-500">Turn a model off to leave it out of conservative, expected and stretch.{hasRevenue && ` Every model converts ${convLower} to ${valueLower} with the trailing 30-day AOV (${fMoney2(funnel.aov)}).`}</p>

            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <button type="button" onClick={() => setTuneOpen(v => !v)} aria-expanded={tuneOpen} className="text-blue-600 underline">{tuneOpen ? 'Hide model parameters' : 'Tune model parameters'}</button>
              <button type="button" onClick={() => setDocsOpen(true)} className="text-blue-600 underline">How these models work ↗</button>
            </div>

            <div hidden={!tuneOpen} className="mt-4">
            <p className="mb-4 text-xs text-gray-500">These defaults are judgment calls, not numbers derived from your data: the Model D penalty (5% for every 20% budget increase, applied to increases only), the 50/50 blend of 14-day and 30-day {costLabel}, and the custom budget elasticity for Model C. Change them to match your account.</p>
            <p className="mb-3 text-sm font-semibold text-gray-900">Model inputs and editable assumptions</p>
            <div className="grid gap-6 md:grid-cols-2">
              <div className="text-sm">
                <p className="font-semibold">B. Trailing 30-day funnel ({funnel.days} days)</p>
                <p className="text-gray-700">{costLever === 'cpc' ? `CPC ${fMoney2(funnel.cpc)}` : `CPM ${fMoney2(funnel.cpm)} · CTR ${fPct(funnel.ctr)}`} · CVR {fPct(funnel.cvr)}{hasRevenue && ` · AOV ${fMoney2(funnel.aov)}`}</p>
                {results.B.ok && <p className="text-gray-500">After stress test: {costLever === 'cpc' ? `CPC ${fMoney2(results.B.adjCpc)}` : `CPM ${fMoney2(results.B.adjCpm)}`}, CVR {fPct(results.B.adjCvr)}</p>}
                <p className="mt-4 font-semibold">D. Trailing {costLabel}</p>
                {results.D.ok ? (
                  <p className="text-gray-700">14-day {fMoney2(results.D.cpa14)} · 30-day {fMoney2(results.D.cpa30)} · after penalty {fMoney2(results.D.cpa)} (x{results.D.mult.toFixed(4)})</p>
                ) : <p className="text-red-700">{results.D.reason}</p>}
                <p className="mt-4 font-semibold">C. Day-of-week index</p>
                {seas.ok ? (
                  <p className="text-gray-700">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, k) => `${d} ${seas.index[k].toFixed(2)}`).join(' · ')}<br />Trend: {seas.slope >= 0 ? '+' : ''}{seas.slope.toFixed(3)} {convLower}/day per day</p>
                ) : <p className="text-red-700">{seas.reason}</p>}
              </div>
              <div className="space-y-4">
                <div>
                  <p className="text-sm font-semibold">C. Budget elasticity</p>
                  <label className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" checked={useFitB} onChange={e => setUseFitB(e.target.checked)} className="accent-blue-600" /> Use Model A exponent (b = {fit.ok ? fit.b.toFixed(3) : 'n/a'})</label>
                  {!useFitB && <SliderRow label="Custom elasticity (1.0 = fully proportional)" value={customElasticity} min={0} max={1.5} step={0.01} onChange={setCustomElasticity} display={customElasticity.toFixed(2)} />}
                </div>
                <SliderRow label={`D. Weight on 14-day ${costLabel} (rest on 30-day)`} value={weight14} min={0} max={100} step={5} onChange={setWeight14} display={`${weight14}%`} />
                <SliderRow label={`D. ${costLabel} penalty per budget step`} value={penalty} min={0} max={25} step={0.5} onChange={setPenalty} display={`${penalty}%`} />
                <SliderRow label="D. Budget step size" value={step} min={5} max={50} step={5} onChange={setStep} display={`${step}%`} />
                <p className="text-xs text-gray-500">The penalty applies to budget increases only. A budget cut keeps the trailing {costLabel}.</p>
              </div>
            </div>
            </div>

            {/* Methodology docs: a modal, always in the page HTML (hidden when closed) so the text stays indexable. */}
            <div hidden={!docsOpen} className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8" onClick={e => { if (e.target === e.currentTarget) setDocsOpen(false); }}>
              <div role="dialog" aria-modal="true" aria-labelledby="pmf-docs-title" className="w-full max-w-2xl rounded-xl bg-white p-6 text-sm leading-relaxed text-gray-700 shadow-xl">
                <div className="mb-3 flex items-start justify-between gap-4">
                  <p id="pmf-docs-title" className="text-base font-semibold text-gray-900">How these models work</p>
                  <button type="button" onClick={() => setDocsOpen(false)} aria-label="Close" className="rounded-md px-2 text-lg leading-none text-gray-500 hover:bg-gray-100">×</button>
                </div>
              <div className="space-y-3">
                <p>Every range below is a 95% range: the values your data supports, given how noisy it is. A narrow range means the data pins the number down. A wide range means treat the number as rough.</p>
                <p>Models A and C also get a significance check: is the effect (the spend curve, the trend) really there, or could it be noise? Models B and D estimate rates, so they get a range only.</p>
                <div>
                  <p className="font-semibold text-gray-900">A. Diminishing returns curve</p>
                  {fit.ok && fit.test ? (
                    <>
                      <p>Curve exponent b = {fit.b.toFixed(3)}, 95% range {fit.test.ci[0].toFixed(3)} to {fit.test.ci[1].toFixed(3)}.</p>
                      <p>{fit.test.significant ? `Significant at 95%: spend and ${convLower} move together in this data.` : `Not significant at 95%. The link between spend and ${convLower} shows up at ${Math.floor(fit.test.confidence * 100)}% confidence.`}</p>
                      {results.A.ok && results.A.range && <p>Projected {convLower}: {fInt(results.A.totalConv)}, 95% range {fInt(results.A.range[0])} to {fInt(results.A.range[1])}.</p>}
                    </>
                  ) : <p>No range: {fit.ok ? 'not enough days in the fit.' : fit.reason}</p>}
                </div>
                <div>
                  <p className="font-semibold text-gray-900">B. Bottom-up funnel</p>
                  {results.B.ok && results.B.range ? (
                    <p>Based on {fInt(results.B.k)} {convLower} in the trailing 30 days. CVR {fPct(funnel.cvr)}, 95% range {fPct(results.B.cvrRange[0])} to {fPct(results.B.cvrRange[1])}. Projected {convLower}: {fInt(results.B.totalConv)}, 95% range {fInt(results.B.range[0])} to {fInt(results.B.range[1])}.</p>
                  ) : <p>No range: {results.B.ok ? `no ${convLower} in the trailing 30 days.` : results.B.reason}</p>}
                </div>
                <div>
                  <p className="font-semibold text-gray-900">C. Seasonality + trend</p>
                  {!partial && seas.ok && seas.test ? (
                    <p>Trend: {seas.slope >= 0 ? '+' : ''}{seas.slope.toFixed(3)} {convLower}/day per day, 95% range {seas.test.ci[0].toFixed(3)} to {seas.test.ci[1].toFixed(3)}. {seas.test.significant ? 'Significant at 95%: the trend is real in this data.' : `Not significant at 95%. The trend shows up at ${Math.floor(seas.test.confidence * 100)}% confidence, so it may be noise.`}{results.C.ok && results.C.range && ` Projected ${convLower}: ${fInt(results.C.totalConv)}, 95% range ${fInt(results.C.range[0])} to ${fInt(results.C.range[1])}.`}</p>
                  ) : <p>No range: {results.C.ok ? 'not enough data.' : results.C.reason}</p>}
                </div>
                <div>
                  <p className="font-semibold text-gray-900">D. Trailing pace anchor</p>
                  {results.D.ok ? (
                    <p>Based on {fInt(results.D.k14)} {convLower} in the last 14 days and {fInt(results.D.k30)} in the last 30. {costLabel} after penalty {fMoney2(results.D.cpa)}, approximate 95% range {fMoney2(results.D.cpaRange[0])} to {fMoney2(results.D.cpaRange[1])}. Projected {convLower}: {fInt(results.D.totalConv)}, approximate 95% range {fInt(results.D.range[0])} to {fInt(results.D.range[1])}.</p>
                  ) : <p>No range: {results.D.reason}</p>}
                </div>
                <p className="text-xs text-gray-500">How these are calculated: Models A and C use the regression's own standard error and a t distribution; Model C's range covers the trend, with the day-of-week pattern held fixed. Models B and D use an exact Poisson interval on the {convLower} count. Model D's range is approximate because its 14-day and 30-day windows overlap. 95% is the standard convention, not a number derived from your data.</p>
              </div>
              </div>
            </div>
          </div>
          <Sources><L href="https://openstax.org/books/introductory-business-statistics-2e/pages/13-5-interpretation-of-regression-coefficients-elasticity-and-logarithmic-transformation">OpenStax: Interpretation of Regression Coefficients: Elasticity and Logarithmic Transformation</L>, <L href="https://support.google.com/google-ads/answer/2684489?hl=en">Google Ads Help: Conversion rate: Definition</L>, <L href="https://otexts.com/fpp3/forecasting-decomposition.html">Hyndman &amp; Athanasopoulos: Forecasting: Principles and Practice (3rd ed), 5.7 Forecasting with decomposition</L>, <L href="https://support.google.com/google-ads/answer/9230124?hl=en">Google Ads Help: About Performance Planner</L></Sources>
      </Accordion>
      )}
      </>)}

      {/* == common questions (always rendered, same format as the Noise vs Signal page) == */}
      <Accordion title="How much should I spend on ads/channels?" teaser="Work backward from the conversions you need, using your own history.">
        <p style={{ margin: 0 }}>There's no universal number, and your forecasted number will need to be adjusted as you introduce new campaigns and tactics. In short, it depends on what a conversion costs you and how many you need. Switch to &quot;Hit a target goal&quot;, enter the conversions you need, and the tool works backward from your own history to the budget it would take.</p>
      </Accordion>
      <Accordion title="How does this ad budget calculator work?" teaser="Four models, one budget, three scenarios.">
        <p style={{ margin: 0 }}>It runs four forecasting models on your data for the same budget: a spend curve, a funnel, seasonality plus trend, and a trailing pace. Conservative is the lowest result, Stretch the highest, and Expected is the spend curve by default.</p>
      </Accordion>
      <Accordion title="What data do I need?" teaser="A daily CSV with date, spend, and conversions.">
        <p style={{ margin: 0 }}>A CSV with one row per day: date, spend and conversions, with at least 14 days per channel. Clicks, impressions, revenue and channel are optional. Feeding the tool more history will help it provide a better forecast.</p>
      </Accordion>
      <Accordion title="Why does CPA go up when I raise the budget?" teaser="Diminishing returns, and where they show up in your data.">
        <p style={{ margin: 0 }}>Diminishing returns. Each extra dollar usually buys a little less, so the cost per conversion creeps up as you scale. The spend curve shows where that happens in your own data. Think of your audience and its subgroups; each is finite (within that window), and the faster you burn through them, the more you risk degrading your sales pipeline quality.</p>
      </Accordion>
      <Accordion title="Can I forecast LinkedIn, Google and Meta together?" teaser="Yes, one forecast per channel, added up in All Channels.">
        <p style={{ margin: 0 }}>Yes, but each channel gets its own forecast. All Channels adds up spend, conversions and pipeline without blending CPA across channels.</p>
      </Accordion>
      <Accordion title="Is my data uploaded anywhere?" teaser="No. Your file stays in your browser.">
        <p style={{ margin: 0 }}>No. Your file stays in your browser. Also, keep in mind that whenever you refresh the page, you will have to re-upload it again and tweak your analysis again. Or you can easily download the workbook template and build the forecast on your own.</p>
      </Accordion>
    </div>
  );
}
