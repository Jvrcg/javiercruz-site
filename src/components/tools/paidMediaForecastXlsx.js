// Live-formula .xlsx export for the Paid Media Forecasting Tool.
// Builds a 5-tab workbook (Forecast, Models, Assumptions, Historical_Data, The_Math) whose numbers are all
// spreadsheet formulas that mirror paidMediaForecastMath.js. Nothing is hardcoded except the inputs
// and the raw daily data. Formulas stick to functions that Excel 2010+, Google Sheets and LibreOffice
// all support (no XLOOKUP, LET, FILTER, MINIFS or array entry).
//
// The ExcelJS constructor is passed in, so the component can load the library only when a visitor
// clicks download, and the test harness can use the Node build.

const PREFILL_DAYS = 500;   // Historical_Data rows that get helper formulas (more if the export has more days)
const AGG_DAYS = 5000;      // rows the Assumptions formulas read, so helper formulas dragged further down still count
const DATA_ROW = 3;         // row 1 = banner, row 2 = headers, data starts here
const MAX_DAYS = 365;       // longest horizon the tool offers
const MAX_WEEKS = Math.ceil(MAX_DAYS / 7);
const MAX_MONTHS = 13;      // calendar months a 365-day horizon can touch (partial first and last months included)
const BAR_MAX = 20;         // longest Trajectory bar, in characters
const H = 'Historical_Data';

const C = {
  input: 'FFFFF4CC', calc: 'FFF3F4F6', head: 'FFF8F8F7', line: 'FFD1D5DB', title: 'FF111827', muted: 'FF6B7280',
  paste: 'FFDBEAFE', helper: 'FFE5E7EB', banner: 'FFFEF3C7', bar: 'FF2563EB',
};
const FMT = {
  int: '#,##0', dec: '#,##0.00', money: '$#,##0', money2: '$#,##0.00', pct: '0.0%', x: '0.00"x"',
  date: 'mmm d, yyyy', iso: 'yyyy-mm-dd', num4: '0.0000',
  // Helper columns hold 0 on empty rows (safe for SUMPRODUCT); these formats hide the zeros so empty rows look blank.
  hideInt: '0;-0;;@', hideNum: '0.0000;-0.0000;;@',
};
const thin = { style: 'thin', color: { argb: C.line } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const isoToDate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };

function set(ws, addr, value, { fmt, kind, bold, color, size, italic } = {}) {
  const cell = ws.getCell(addr);
  cell.value = typeof value === 'string' && value.startsWith('=') ? { formula: value.slice(1) } : value;
  if (fmt) cell.numFmt = fmt;
  if (kind === 'input') { cell.fill = fill(C.input); cell.border = box; }
  if (kind === 'calc') { cell.fill = fill(C.calc); cell.border = box; }
  if (kind === 'head') { cell.fill = fill(C.head); cell.border = { bottom: thin }; }
  if (bold || color || size || italic || kind === 'head') cell.font = { bold: bold || kind === 'head', italic, size, color: color ? { argb: color } : undefined };
  return cell;
}

// payload: {
//   kind: 'current' | 'template' | 'sample', title, series: [{date, spend, impressions, clicks, conversions, revenue}],
//   excluded: [iso dates], convLabel, costLabel, budget (number, or null for the default formula), horizon,
//   costLever 'cpc' | 'cpm', costChange, cvrChange (percent numbers, e.g. -10), dsName, dsPct (percent number),
//   settings { A: { active }, ... }, baseChoice 'A' | 'median' | 'B' | 'C' | 'D', useFitB, customElasticity, weight14, penalty, step (percent numbers)
// }
export function buildForecastWorkbook(ExcelJS, p) {
  // Dollar labels follow the tool's Value type: pipeline (default) or closed-won revenue. The math is the same.
  const pipe = p.valueType !== 'closed';
  const VAL = pipe ? 'Pipeline value' : 'Revenue', RAT = pipe ? 'Pipeline-to-spend' : 'ROAS', VAL_LOWER = pipe ? 'pipeline' : 'revenue';
  const series = p.series || [];
  const prefill = Math.max(PREFILL_DAYS, series.length);
  const aggLast = DATA_ROW - 1 + Math.max(AGG_DAYS, prefill);
  const hcol = c => `${H}!$${c}$${DATA_ROW}:$${c}$${aggLast}`;
  const R = {
    date: hcol('A'), spend: hcol('B'), impr: hcol('C'), clicks: hcol('D'), conv: hcol('E'), rev: hcol('F'),
    has: hcol('H'), wd: hcol('I'), t: hcol('J'), flag: hcol('K'), lx: hcol('L'), ly: hcol('M'), y: hcol('N'),
  };

  const wb = new ExcelJS.Workbook();
  wb.creator = 'jjcruzgalera.com Paid Media Forecasting Tool';
  wb.calcProperties.fullCalcOnLoad = true; // Excel recalculates every formula when the file opens
  const fc = wb.addWorksheet('Forecast', { properties: { tabColor: { argb: 'FF2563EB' } } });
  const mo = wb.addWorksheet('Models');
  const as = wb.addWorksheet('Assumptions');
  const hd = wb.addWorksheet(H, { views: [{ state: 'frozen', ySplit: 2 }] });

  // ---------------- Assumptions (inputs and summaries) + The_Math (everything else) ----------------
  // Rows are placed top to bottom. Formulas refer to any row through @@key@@ tokens, which are swapped for
  // real addresses (Assumptions!$B$n or 'The_Math'!$B$n) once every row is placed.
  const A = {};
  const ref = k => `@@${k}@@`;
  const E = f => `=IFERROR(${f},"")`;
  const pct = v => (Number.isFinite(v) ? v / 100 : 0);
  const KEYS = ['A', 'B', 'C', 'D'];
  const MODEL_NAMES = { A: 'A. Diminishing returns curve', B: 'B. Bottom-up funnel', C: 'C. Seasonality + trend', D: 'D. Trailing pace anchor' };
  const BASE_LABELS = { A: 'Model A: Diminishing returns (Default)', median: 'Median of all 4 models (Middle of the road)', B: 'Model B: Bottom-up funnel', C: 'Model C: Seasonality + trend', D: 'Model D: Trailing pace' };
  const REASON = {
    A: 'Not available: needs 3+ days with spend and conversions above 0, at different spend levels.',
    B: 'Not available: needs clicks (and impressions for CPM) and conversions in the last 30 days.',
    C: 'Not available: needs 14+ days covering every weekday, and a budget elasticity.',
    D: 'Not available: needs 14+ days and conversions in both the last 14 and last 30 days.',
  };
  const MQ = 'The_Math'; // quoted sheet reference for formulas
  const ms = wb.addWorksheet('The_Math', { properties: { tabColor: { argb: 'FF9CA3AF' } } });
  // A writer for one sheet: section headers and key/value lines in columns A (label), B (value), C (note).
  const writer = (ws, sheetName, startRow) => {
    const w = { row: startRow };
    w.section = (title, heads) => {
      const cols = heads ? heads.length : 3;
      for (let k = 0; k < cols; k++) set(ws, `${'ABCDEFGH'[k]}${w.row}`, k === 0 ? title : (heads ? heads[k] : ''), { kind: 'head' });
      w.row += 1;
    };
    w.line = (key, label, value, fmt, kind, note) => {
      A[key] = { sheet: sheetName, row: w.row };
      set(ws, `A${w.row}`, label);
      set(ws, `B${w.row}`, value, { fmt, kind });
      if (note) set(ws, `C${w.row}`, note, { color: C.muted });
      w.row += 1;
    };
    w.gap = () => { w.row += 1; };
    return w;
  };

  // ===== Assumptions =====
  set(as, 'A1', 'Assumptions', { bold: true, size: 14, color: C.title });
  set(as, 'C1', `Yellow cells are inputs you can edit. Everything else is calculated (the working is on The_Math tab). Dollar values are ${pipe ? 'pipeline' : 'closed-won revenue'}.`, { italic: true, color: C.muted });
  const aw = writer(as, 'Assumptions', 2);
  aw.section('1. Scenario inputs (yellow cells)');
  aw.line('budget', 'Total planned spend', Number.isFinite(p.budget) ? p.budget : `=IFERROR(ROUND(${ref('pace')}*${ref('hz')}*1.25,0),"")`, FMT.money, 'input',
    Number.isFinite(p.budget) ? 'Total spend for the whole horizon.' : 'Starts at 25% above your trailing 30-day pace. Type over it.');
  aw.line('hz', 'Horizon (days)', p.horizon || 30, FMT.int, 'input', 'Whole number from 1 to 365.');
  aw.line('baseSel', 'Expected model', BASE_LABELS[p.baseChoice] || BASE_LABELS.A, null, 'input');
  as.mergeCells(`B${A.baseSel.row}:D${A.baseSel.row}`);
  as.getCell(`B${A.baseSel.row}`).font = { bold: true };
  set(as, `E${A.baseSel.row}`, 'Pick from the list. If that model is off or unavailable, the median is used.', { color: C.muted });
  aw.line('costChg', 'Cost per click change', pct(p.costChange), FMT.pct, 'input', 'Applies to all four models. Each dollar buys fewer clicks when this goes up.');
  aw.line('cvrChg', 'Conversion rate change', pct(p.cvrChange), FMT.pct, 'input', 'Applies to all four models.');
  aw.line('dsName', 'Downstream stage name (optional)', p.dsName || null, null, 'input', 'For example MQLs. Leave blank for none.');
  aw.line('dsRate', 'Downstream stage rate (optional)', Number.isFinite(p.dsPct) && p.dsPct > 0 ? p.dsPct / 100 : null, FMT.pct, 'input', 'Your input, not calculated from the data.');
  aw.line('dsLag', 'Downstream stage lag (days)', Number.isFinite(p.dsLag) && p.dsLag > 0 ? Math.floor(p.dsLag) : 0, FMT.int, 'input', 'Whole days from conversion to this stage. 0 = same day.');
  aw.line('convLabel', 'Conversion label', p.convLabel || 'Conversions', null, 'input', 'Used in the Forecast headers.');
  aw.line('costLabel', 'Cost metric label', p.costLabel || 'CPA', null, 'input', 'Used in the Forecast headers.');
  aw.line('useB', 'Optional, Model C: use Model A exponent as elasticity (1 or 0)', p.useFitB === false ? 0 : 1, FMT.int, 'input');
  aw.line('custE', 'Optional, Model C: custom elasticity (when the cell above is 0)', Number.isFinite(p.customElasticity) ? p.customElasticity : 1, FMT.dec, 'input', '1.0 = fully proportional.');
  aw.line('w14', 'Optional, Model D: weight on 14-day cost (rest on 30-day)', pct(Number.isFinite(p.weight14) ? p.weight14 : 50), FMT.pct, 'input');
  aw.line('pen', 'Optional, Model D: cost penalty per budget step', pct(Number.isFinite(p.penalty) ? p.penalty : 5), FMT.pct, 'input', 'Budget increases only.');
  aw.line('step', 'Optional, Model D: budget step size', pct(Number.isFinite(p.step) ? p.step : 20), FMT.pct, 'input');
  aw.gap();
  aw.section('2. Model comparison', ['2. Model comparison', 'Active (1 or 0)', 'Total conversions', 'Projected CPA', 'Status']);
  const W = {};
  KEYS.forEach(k => { W[k] = aw.row; aw.row += 1; });
  aw.section('3. Baseline data summary (trailing 30 days)');
  aw.line('pace', 'Spend per day (pace)', null, FMT.money2, 'calc');
  aw.line('cpc', 'CPC', null, FMT.money2, 'calc');
  aw.line('cpm', 'CPM', null, FMT.money2, 'calc');
  aw.line('ctr', 'CTR', null, '0.00%', 'calc');
  aw.line('cvr', 'CVR', null, '0.00%', 'calc');
  aw.line('aov', `AOV (${VAL_LOWER} per conversion)`, null, FMT.money2, 'calc', '0 when the revenue column is empty.');
  aw.line('a', 'Model A curve fit: a', null, FMT.num4, 'calc', 'Conversions per day = a x spend ^ b');
  aw.line('b', 'Model A curve fit: b', null, FMT.num4, 'calc', 'Between 0 and 1 means diminishing returns.');
  aw.line('r2', 'Model A curve fit: R squared', null, FMT.num4, 'calc', 'On the log scale.');
  const asRows = aw.row - 1;

  // ===== The_Math =====
  set(ms, 'A1', 'The_Math', { bold: true, size: 14, color: C.title });
  set(ms, 'A2', 'The working behind every number. All formulas, nothing to edit here.', { italic: true, color: C.muted });
  const mw = writer(ms, MQ, 4);
  // Model table: availability, totals, ranking and scenario shares.
  mw.section('Models', ['Model', 'Available', 'In use', 'Forecast (total)', 'Median share', 'Conservative share', 'Expected share', 'Stretch share']);
  const MW = {};
  KEYS.forEach(k => { MW[k] = mw.row; mw.row += 1; });
  const useOf = k => `${MQ}!$C$${MW[k]}`;
  const availOf = k => `${MQ}!$B$${MW[k]}`;
  const totOf = k => `${MQ}!$D$${MW[k]}`;
  const shareCol = { cons: 'F', base: 'G', stretch: 'H' };
  const shareOf = (sc, k) => `${MQ}!$${shareCol[sc]}$${MW[k]}`;
  const mix = (sc, cellOf) => KEYS.map(k => `${shareOf(sc, k)}*N(${cellOf(k)})`).join('+');
  const anyUse = ref('nUse');
  const AVAIL = {
    A: `=IFERROR(IF(AND(${ref('nA')}>=3,${ref('sxx')}>1E-12,ISNUMBER(${ref('totA')})),1,0),0)`,
    B: `=IFERROR(IF(AND(ISNUMBER(${ref('cpc')}),ISNUMBER(${ref('cvr')})),IF(AND(${ref('cpc')}>0,${ref('adjCpc')}>0,ISNUMBER(${ref('totB')})),1,0),0),0)`,
    C: `=IFERROR(IF(AND(${ref('n')}>=14,${ref('avgC')}>0,${ref('wdays')}=7,ISNUMBER(${ref('elas')}),ISNUMBER(${ref('pace')}),ISNUMBER(${ref('scale')})),IF(${ref('pace')}>0,1,0),0),0)`,
    D: `=IFERROR(IF(AND(${ref('n')}>=14,ISNUMBER(${ref('cpa14')}),ISNUMBER(${ref('cpa30')}),ISNUMBER(${ref('totD')})),1,0),0)`,
  };
  for (const k of KEYS) {
    const r = MW[k], ar = W[k], s0 = p.settings?.[k] || { active: true };
    set(ms, `A${r}`, MODEL_NAMES[k]);
    set(ms, `B${r}`, AVAIL[k], { fmt: FMT.int, kind: 'calc' });
    set(ms, `C${r}`, `=IF(AND(Assumptions!$B$${ar}=1,B${r}=1),1,0)`, { fmt: FMT.int, kind: 'calc' });
    set(ms, `D${r}`, `=IF(B${r}=1,${ref('tot' + k)},"")`, { fmt: FMT.dec, kind: 'calc' });
    // Rank among models in use, by total (ties keep model order). Median share: 1 for the middle model
    // (odd count), 0.5 for each of the two middle models (even count).
    const rank = `(${KEYS.map(j => (j === k ? null : `IF(AND(C${MW[j]}=1,${KEYS.indexOf(j) < KEYS.indexOf(k) ? `D${MW[j]}<=D${r}` : `D${MW[j]}<D${r}`}),1,0)`)).filter(Boolean).join('+')}+1)`;
    set(ms, `E${r}`, `=IF(C${r}<>1,0,IF(MOD(${ref('nUse')},2)=1,IF(${rank}=(${ref('nUse')}+1)/2,1,0),IF(OR(${rank}=${ref('nUse')}/2,${rank}=${ref('nUse')}/2+1),0.5,0)))`, { fmt: FMT.dec, kind: 'calc' });
    set(ms, `F${r}`, `=IF(${ref('consKey')}="${k}",1,0)`, { fmt: FMT.dec, kind: 'calc' });
    set(ms, `G${r}`, `=IF(AND(${ref('baseCode')}="${k}",C${r}=1),1,IF(${ref('baseOn')}=1,0,E${r}))`, { fmt: FMT.dec, kind: 'calc' });
    set(ms, `H${r}`, `=IF(${ref('stretchKey')}="${k}",1,0)`, { fmt: FMT.dec, kind: 'calc' });
    // Assumptions comparison row for this model.
    set(as, `A${ar}`, MODEL_NAMES[k]);
    set(as, `B${ar}`, s0.active ? 1 : 0, { fmt: FMT.int, kind: 'input' });
    set(as, `C${ar}`, `=${totOf(k)}`, { fmt: FMT.int, kind: 'calc' });
    set(as, `D${ar}`, `=IF(ISNUMBER(C${ar}),IFERROR(${ref('budget')}/C${ar},""),"")`, { fmt: FMT.money2, kind: 'calc' });
    set(as, `E${ar}`, `=IF(${availOf(k)}=1,IF(B${ar}=1,"In use","Turned off"),"${REASON[k]}")`, { kind: 'calc' });
    as.getCell(`B${ar}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"1,0"'], showErrorMessage: true, errorTitle: 'Active', error: 'Enter 1 (on) or 0 (off).' };
  }
  mw.gap();
  mw.section('Scenario selection');
  mw.line('nUse', 'Models in use', `=SUM(C${MW.A}:C${MW.D})`, FMT.int, 'calc');
  mw.line('baseCode', 'Expected code', `=IF(${ref('baseSel')}="${BASE_LABELS.B}","B",IF(${ref('baseSel')}="${BASE_LABELS.C}","C",IF(${ref('baseSel')}="${BASE_LABELS.D}","D",IF(${ref('baseSel')}="${BASE_LABELS.median}","M","A"))))`, null, 'calc', 'A, B, C, D, or M for the median.');
  mw.line('baseOn', 'Chosen expected model is in use', `=IF(${ref('baseCode')}="M",0,${KEYS.map(k => `IF(${ref('baseCode')}="${k}",${useOf(k)},`).join('')}0${')'.repeat(KEYS.length)})`, FMT.int, 'calc', '0 means Expected falls back to the median.');
  mw.line('consTot', 'Conservative (lowest model in use)', `=IF(${ref('nUse')}>0,MIN(${KEYS.map(k => `IF(${useOf(k)}=1,${totOf(k)},1E+99)`).join(',')}),"")`, FMT.dec, 'calc');
  mw.line('stretchTot', 'Stretch (highest model in use)', `=IF(${ref('nUse')}>0,MAX(${KEYS.map(k => `IF(${useOf(k)}=1,${totOf(k)},-1E+99)`).join(',')}),"")`, FMT.dec, 'calc');
  mw.line('consKey', 'Conservative model', `=IF(${ref('nUse')}>0,${KEYS.map(k => `IF(AND(${useOf(k)}=1,${totOf(k)}=${ref('consTot')}),"${k}",`).join('')}""${')'.repeat(KEYS.length)},"")`, null, 'calc', 'Ties go to the earlier model.');
  mw.line('stretchKey', 'Stretch model', `=IF(${ref('nUse')}>0,${KEYS.map(k => `IF(AND(${useOf(k)}=1,${totOf(k)}=${ref('stretchTot')}),"${k}",`).join('')}""${')'.repeat(KEYS.length)},"")`, null, 'calc');
  mw.line('baseTot', 'Expected (total)', `=IF(${ref('nUse')}>0,${KEYS.map(k => `${shareOf('base', k)}*N(${totOf(k)})`).join('+')},"")`, FMT.dec, 'calc');
  mw.line('baseShort', 'Expected short label', `=IF(${ref('baseOn')}=1,"Model "&${ref('baseCode')},"The median")`, null, 'calc');
  // Matching notes, shown on the Forecast tab when Expected lands on Conservative or Stretch (more than 1 model in use).
  const sameAs = k => `ABS(${ref(k)}-${ref('baseTot')})<=1E-9*MAX(1,ABS(${ref('baseTot')}))`;
  mw.line('matchNote', 'Matching note', `=IFERROR(IF(${ref('nUse')}>1,TRIM(IF(${sameAs('consTot')},"Note: "&${ref('baseShort')}&" is currently the most conservative of the "&${ref('nUse')}&" models, so Conservative and Expected end up matching.","")&" "&IF(${sameAs('stretchTot')},"Note: "&${ref('baseShort')}&" is currently the most optimistic of the "&${ref('nUse')}&" models, so Expected and Stretch end up matching.","")),""),"")`, null, 'calc');
  mw.line('baseUsed', 'Expected model used', `=IF(${ref('nUse')}=0,"",IF(${ref('baseOn')}=1,"Model "&${ref('baseCode')},IF(${ref('baseCode')}="M","Median of the models in use","Median (chosen model is off or unavailable)")))`, null, 'calc');
  mw.gap();
  mw.section('Model totals and settings in use');
  mw.line('stressSpend', 'Stress test: spend factor', E(`1/(1+${ref('costChg')})`), FMT.num4, 'calc', 'Clicks per dollar vs today. 1 = no change.');
  mw.line('stressConv', 'Stress test: conversion factor', `=MAX(0,1+${ref('cvrChg')})`, FMT.num4, 'calc', '1 = no change.');
  mw.line('totA', 'Model A forecast (total)', E(`${ref('a')}*POWER(${ref('target')}*${ref('stressSpend')},${ref('b')})*${ref('hz')}*${ref('stressConv')}`), FMT.dec, 'calc', 'a x (planned daily spend x spend factor) ^ b x horizon days x conversion factor');
  mw.line('totB', 'Model B forecast (total)', E(`${ref('budget')}/${ref('adjCpc')}*MAX(0,${ref('adjCvr')})`), FMT.dec, 'calc', '(budget / adjusted CPC) x adjusted CVR');
  mw.line('totC', 'Model C forecast (total)', null, FMT.dec, 'calc', 'Sum of the day-by-day values in the Daily breakdown (helper) below.'); // formula set once the daily rows are placed
  mw.line('totD', 'Model D forecast (total)', E(`IF(${ref('cpaD')}>0,${ref('budget')}/${ref('cpaD')}*${ref('stressSpend')}*${ref('stressConv')},"")`), FMT.dec, 'calc', 'budget / cost per conversion used x both stress factors');
  mw.line('target', 'Planned daily spend', E(`IF(${ref('hz')}>0,${ref('budget')}/${ref('hz')},0)`), FMT.money2, 'calc', 'Total planned spend divided by horizon days.');
  mw.line('dsOn', 'Downstream stage active', `=IF(AND(${ref('dsName')}<>"",N(${ref('dsRate')})>0),1,0)`, FMT.int, 'calc');
  mw.gap();
  mw.section('Data window');
  mw.line('n', 'Days of history', `=SUM(${R.has})`, FMT.int, 'calc');
  mw.line('first', 'First date', E(`IF(COUNT(${R.date})=0,"",MIN(${R.date}))`), FMT.date, 'calc');
  mw.line('last', 'Last date', E(`IF(COUNT(${R.date})=0,"",MAX(${R.date}))`), FMT.date, 'calc');
  mw.line('s30', 'Trailing 30-day spend', E(`SUMIFS(${R.spend},${R.date},">="&(${ref('last')}-29))`), FMT.money2, 'calc', 'The 30 calendar days ending on the last date.');
  mw.line('i30', 'Trailing 30-day impressions', E(`SUMIFS(${R.impr},${R.date},">="&(${ref('last')}-29))`), FMT.int, 'calc');
  mw.line('c30', 'Trailing 30-day clicks', E(`SUMIFS(${R.clicks},${R.date},">="&(${ref('last')}-29))`), FMT.int, 'calc');
  mw.line('v30', 'Trailing 30-day conversions', E(`SUMIFS(${R.conv},${R.date},">="&(${ref('last')}-29))`), FMT.int, 'calc');
  mw.line('r30', 'Trailing 30-day revenue', E(`SUMIFS(${R.rev},${R.date},">="&(${ref('last')}-29))`), FMT.money2, 'calc');
  mw.line('span', 'Days in the 30-day window', E(`MIN(30,${ref('last')}-SMALL(${R.date},COUNTIF(${R.date},"<"&(${ref('last')}-29))+1)+1)`), FMT.int, 'calc', 'From the first date inside the window to the last date.');
  mw.line('hasRev', 'Data has revenue', `=IF(SUM(${R.rev})>0,1,0)`, FMT.int, 'calc', `${VAL} and ${RAT} stay blank on the Forecast tab when this is 0.`);
  mw.gap();
  mw.section('Model A: diminishing returns (regression internals)');
  mw.line('nA', 'Days in the fit', `=SUM(${R.flag})`, FMT.int, 'calc', 'Days with spend and conversions above 0, not marked exclude_from_curve.');
  mw.line('mx', 'Mean ln(spend)', E(`SUM(${R.lx})/${ref('nA')}`), FMT.num4, 'calc');
  mw.line('my', 'Mean ln(conversions)', E(`SUM(${R.ly})/${ref('nA')}`), FMT.num4, 'calc');
  mw.line('sxx', 'Sxx', E(`SUMPRODUCT(${R.lx},${R.lx})-${ref('nA')}*${ref('mx')}^2`), FMT.num4, 'calc', 'Least squares on the logs of spend and conversions.');
  mw.line('sxy', 'Sxy', E(`SUMPRODUCT(${R.lx},${R.ly})-${ref('nA')}*${ref('mx')}*${ref('my')}`), FMT.num4, 'calc');
  mw.line('syy', 'Syy', E(`SUMPRODUCT(${R.ly},${R.ly})-${ref('nA')}*${ref('my')}^2`), FMT.num4, 'calc');
  mw.gap();
  mw.section('Model B: bottom-up funnel');
  mw.line('adjCpc', 'Adjusted CPC', E(`${ref('cpc')}*(1+${ref('costChg')})`), FMT.money2, 'calc');
  mw.line('adjCvr', 'Adjusted CVR', E(`${ref('cvr')}*(1+${ref('cvrChg')})`), '0.00%', 'calc');
  mw.gap();
  mw.section('Model C: seasonality + trend');
  mw.line('avgC', 'Average conversions per day (all history)', E(`SUMIFS(${R.conv},${R.has},1)/${ref('n')}`), FMT.dec, 'calc');
  A.idx1 = { sheet: MQ, row: mw.row };
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach((d, k) => {
    mw.line(`idx${k + 1}`, `Day-of-week index, ${d}`, E(`AVERAGEIFS(${R.conv},${R.wd},${k + 1})/${ref('avgC')}`), FMT.num4, 'calc', k === 0 ? "Each weekday's average conversions divided by the overall daily average." : null);
  });
  const idxRange = `${MQ}!$B$${A.idx1.row}:$B$${A.idx1.row + 6}`;
  mw.line('wdays', 'Weekdays present in the data', `=${[1, 2, 3, 4, 5, 6, 7].map(k => `IF(COUNTIF(${R.wd},${k})>0,1,0)`).join('+')}`, FMT.int, 'calc', 'Needs all 7.');
  mw.line('mt', 'Mean day index', E(`SUM(${R.t})/${ref('n')}`), FMT.num4, 'calc');
  mw.line('myC', 'Mean deseasonalized conversions', E(`SUM(${R.y})/${ref('n')}`), FMT.num4, 'calc');
  mw.line('stt', 'Stt', E(`SUMPRODUCT(${R.t},${R.t})-${ref('n')}*${ref('mt')}^2`), FMT.num4, 'calc');
  mw.line('sty', 'Sty', E(`SUMPRODUCT(${R.t},${R.y})-${ref('n')}*${ref('mt')}*${ref('myC')}`), FMT.num4, 'calc');
  mw.line('slope', 'Daily trend (conversions per day, per day)', E(`IF(${ref('stt')}>0,${ref('sty')}/${ref('stt')},0)`), FMT.num4, 'calc', 'Straight line fitted to conversions after removing the weekday pattern.');
  mw.line('icpt', 'Trend intercept', E(`${ref('myC')}-${ref('slope')}*${ref('mt')}`), FMT.num4, 'calc', 'Trend value at day index 0 (the first date is day 1).');
  mw.line('elas', 'Elasticity used', E(`IF(${ref('useB')}=1,IF(${availOf('A')}=1,${ref('b')},""),${ref('custE')})`), FMT.num4, 'calc');
  mw.line('scale', 'Spend scale', E(`POWER(${ref('target')}*${ref('stressSpend')}/${ref('pace')},${ref('elas')})`), FMT.num4, 'calc', '(planned daily spend x spend factor / pace) ^ elasticity');
  mw.gap();
  mw.section('Model D: trailing pace anchor');
  mw.line('s14', 'Trailing 14-day spend', E(`SUMIFS(${R.spend},${R.date},">="&(${ref('last')}-13))`), FMT.money2, 'calc');
  mw.line('v14', 'Trailing 14-day conversions', E(`SUMIFS(${R.conv},${R.date},">="&(${ref('last')}-13))`), FMT.int, 'calc');
  mw.line('cpa14', '14-day cost per conversion', E(`IF(${ref('v14')}>0,${ref('s14')}/${ref('v14')},"")`), FMT.money2, 'calc');
  mw.line('cpa30', '30-day cost per conversion', E(`IF(${ref('v30')}>0,${ref('s30')}/${ref('v30')},"")`), FMT.money2, 'calc');
  mw.line('baseD', 'Blended cost per conversion', E(`${ref('w14')}*${ref('cpa14')}+(1-${ref('w14')})*${ref('cpa30')}`), FMT.money2, 'calc');
  mw.line('incr', 'Spend change vs pace', E(`IF(ISNUMBER(${ref('pace')}),IF(${ref('pace')}>0,${ref('target')}/${ref('pace')}-1,0),0)`), FMT.pct, 'calc');
  mw.line('mult', 'Penalty multiplier', E(`IF(AND(${ref('incr')}>0,${ref('step')}>0),1+${ref('pen')}*${ref('incr')}/${ref('step')},1)`), FMT.num4, 'calc');
  mw.line('cpaD', 'Cost per conversion used', E(`${ref('baseD')}*${ref('mult')}`), FMT.money2, 'calc');

  // Formulas for the Assumptions baseline summary (Section 3).
  const setA = (k, f) => { as.getCell(`B${A[k].row}`).value = { formula: f.replace(/^=/, '') }; };
  setA('pace', E(`IF(${ref('span')}>0,${ref('s30')}/${ref('span')},"")`));
  setA('cpc', E(`IF(${ref('c30')}>0,${ref('s30')}/${ref('c30')},"")`));
  setA('cpm', E(`IF(${ref('i30')}>0,${ref('s30')}/${ref('i30')}*1000,"")`));
  setA('ctr', E(`IF(${ref('i30')}>0,${ref('c30')}/${ref('i30')},"")`));
  setA('cvr', E(`IF(${ref('c30')}>0,${ref('v30')}/${ref('c30')},"")`));
  setA('aov', `=IFERROR(${ref('r30')}/${ref('v30')},0)`);
  setA('b', E(`${ref('sxy')}/${ref('sxx')}`));
  setA('a', E(`EXP(${ref('my')}-${ref('b')}*${ref('mx')})`));
  setA('r2', E(`${ref('sxy')}^2/(${ref('sxx')}*${ref('syy')})`));

  as.getCell(`B${A.baseSel.row}`).dataValidation = { type: 'list', allowBlank: false, formulae: [`"${['A', 'median', 'B', 'C', 'D'].map(k => BASE_LABELS[k]).join(',')}"`], showErrorMessage: true, error: 'Pick an expected model from the list.' };
  as.getCell(`B${A.dsLag.row}`).dataValidation = { type: 'whole', operator: 'between', allowBlank: true, formulae: [0, MAX_DAYS], showErrorMessage: true, error: 'Enter a whole number of days from 0 to 365.' };
  as.getCell(`B${A.useB.row}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"1,0"'], showErrorMessage: true, error: 'Enter 1 or 0.' };
  as.getCell(`B${A.hz.row}`).dataValidation = { type: 'whole', operator: 'between', allowBlank: false, formulae: [1, MAX_DAYS], showErrorMessage: true, error: 'Enter a whole number from 1 to 365.' };
  as.getCell(`B${A.budget.row}`).dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], showErrorMessage: true, error: 'Total planned spend must be 0 or more.' };
  [58, 16, 17, 15, 70].forEach((w, k) => { as.getColumn(k + 1).width = w; });
  [44, 16, 12, 16, 13, 18, 16, 14].forEach((w, k) => { ms.getColumn(k + 1).width = w; });
  if (asRows > 34) throw new Error(`Assumptions has ${asRows} rows; keep it under 35.`);

  // ---------------- Historical_Data ----------------
  // Columns A:G are the paste zone. Columns H:N are helper formulas; on empty rows they return 0 (hidden by format).
  hd.mergeCells('A1:N1');
  const banner = set(hd, 'A1', 'Paste raw CSV data in A:G only. Drag formulas in H:N down to match your last row.', { bold: true, color: C.title });
  banner.fill = fill(C.banner);
  hd.getRow(1).height = 22;
  banner.alignment = { vertical: 'middle' };
  const HEAD = ['date', 'spend', 'impressions', 'clicks', 'conversions', 'revenue', 'exclude_from_curve',
    'calc: has date', 'calc: weekday (1 = Sun)', 'calc: day index', 'calc: in curve fit', 'calc: ln(spend)', 'calc: ln(conversions)', 'calc: deseasonalized conversions'];
  HEAD.forEach((h, k) => {
    const cell = set(hd, hd.getCell(2, k + 1).address, h);
    const helper = k >= 7;
    cell.fill = fill(helper ? C.helper : C.paste);
    cell.font = { bold: true, italic: helper, color: { argb: helper ? C.muted : C.title } };
    cell.border = { bottom: thin, left: k === 7 ? { style: 'medium', color: { argb: C.muted } } : undefined };
    cell.alignment = { wrapText: true, vertical: 'bottom' };
  });
  hd.getRow(2).height = 30;
  hd.getCell('G2').note = 'Type 1 to leave a day out of the Model A curve (an outlier). Leave blank to include it.';
  const ex = new Set(p.excluded || []);
  for (let i = 0; i < prefill; i++) {
    const r = DATA_ROW + i, d = series[i];
    if (d) {
      set(hd, `A${r}`, isoToDate(d.date), { fmt: FMT.iso });
      set(hd, `B${r}`, d.spend); set(hd, `C${r}`, d.impressions); set(hd, `D${r}`, d.clicks);
      set(hd, `E${r}`, d.conversions); set(hd, `F${r}`, d.revenue);
      if (ex.has(d.date)) set(hd, `G${r}`, 1);
    } else {
      hd.getCell(`A${r}`).numFmt = FMT.iso;
    }
    set(hd, `H${r}`, `=IF(A${r}="",0,IF(ISNUMBER(A${r}),1,0))`, { kind: 'calc', fmt: FMT.hideInt });
    set(hd, `I${r}`, `=IF(A${r}="",0,IF(H${r}=1,WEEKDAY(A${r},1),0))`, { kind: 'calc', fmt: FMT.hideInt });
    set(hd, `J${r}`, `=IF(A${r}="",0,IF(H${r}=1,A${r}-${ref('first')}+1,0))`, { kind: 'calc', fmt: FMT.hideInt });
    set(hd, `K${r}`, `=IF(A${r}="",0,IF(H${r}=1,IF(AND(N(G${r})<>1,N(B${r})>0,N(E${r})>0),1,0),0))`, { kind: 'calc', fmt: FMT.hideInt });
    set(hd, `L${r}`, `=IF(A${r}="",0,IF(K${r}=1,LN(B${r}),0))`, { kind: 'calc', fmt: FMT.hideNum });
    set(hd, `M${r}`, `=IF(A${r}="",0,IF(K${r}=1,LN(E${r}),0))`, { kind: 'calc', fmt: FMT.hideNum });
    set(hd, `N${r}`, `=IF(A${r}="",0,IF(H${r}=1,IF(N(INDEX(${idxRange},I${r}))>0,N(E${r})/INDEX(${idxRange},I${r}),N(E${r})),0))`, { kind: 'calc', fmt: FMT.hideNum });
    hd.getCell(`H${r}`).border = { ...box, left: { style: 'medium', color: { argb: C.muted } } };
  }
  [12, 11, 12, 10, 12, 12, 18, 13, 14, 12, 13, 13, 15, 18].forEach((w, k) => { hd.getColumn(k + 1).width = w; });

  // ---------------- Daily breakdown (helper), at the bottom of The_Math ----------------
  // The day-by-day rows the Forecast tab adds up by week and by month. Nothing a reader needs to look at.
  const DS = mw.row + 1; // one blank row after the last The_Math section
  set(ms, `A${DS}`, 'Daily breakdown (helper)', { bold: true, size: 12, color: C.title });
  set(ms, `A${DS + 1}`, 'Day by day breakdown the Forecast tab adds up by week and month. Rows past the horizon stay blank.', { italic: true, color: C.muted });
  const DH = ['Day', 'Date', 'Week', 'Planned spend', 'Model A', 'Model B', 'Model C', 'Model D', 'Conservative', 'Expected', 'Stretch', 'Downstream conservative', 'Downstream expected', 'Downstream stretch'];
  DH.forEach((h, k) => set(ms, ms.getCell(DS + 3, k + 1).address, h, { kind: 'head' }));
  const D0 = DS + 4, D1 = D0 + MAX_DAYS - 1;
  const dr = col => `${MQ}!$${col}$${D0}:$${col}$${D1}`;
  // Model C's total is the sum of its daily values, now that the daily rows have a home.
  ms.getCell(`B${A.totC.row}`).value = { formula: `IF(${availOf('C')}=1,SUM(${dr('G')}),"")` };
  for (let i = 1; i <= MAX_DAYS; i++) {
    const r = D0 + i - 1;
    set(ms, `A${r}`, i);
    set(ms, `B${r}`, `=IFERROR(IF(A${r}<=${ref('hz')},${ref('last')}+A${r},""),"")`, { fmt: FMT.date });
    set(ms, `C${r}`, `=IF(B${r}="","",INT((A${r}-1)/7)+1)`);
    set(ms, `D${r}`, `=IF(B${r}="","",${ref('target')})`, { fmt: FMT.money2 });
    set(ms, `E${r}`, `=IF(B${r}="","",IF(${availOf('A')}=1,${ref('totA')}/${ref('hz')},""))`, { fmt: FMT.dec });
    set(ms, `F${r}`, `=IF(B${r}="","",IF(${availOf('B')}=1,${ref('totB')}/${ref('hz')},""))`, { fmt: FMT.dec });
    set(ms, `G${r}`, `=IF(B${r}="","",IF(${availOf('C')}=1,MAX(0,${ref('icpt')}+${ref('slope')}*(B${r}-${ref('first')}+1))*INDEX(${idxRange},WEEKDAY(B${r},1))*${ref('scale')}*${ref('stressConv')},""))`, { fmt: FMT.dec });
    set(ms, `H${r}`, `=IF(B${r}="","",IF(${availOf('D')}=1,${ref('totD')}/${ref('hz')},""))`, { fmt: FMT.dec });
    const mcell = k => `${({ A: 'E', B: 'F', C: 'G', D: 'H' })[k]}${r}`;
    set(ms, `I${r}`, `=IF(OR(B${r}="",${anyUse}=0),"",${mix('cons', mcell)})`, { fmt: FMT.dec });
    set(ms, `J${r}`, `=IF(OR(B${r}="",${anyUse}=0),"",${mix('base', mcell)})`, { fmt: FMT.dec, bold: true });
    set(ms, `K${r}`, `=IF(OR(B${r}="",${anyUse}=0),"",${mix('stretch', mcell)})`, { fmt: FMT.dec });
    // Downstream stage landing on this day: days up to the lag use actual conversions from the data (last date + day - lag);
    // later days use the scenario's forecast from (day - lag). Both x the stage rate.
    for (const [dc, src] of [['L', 'I'], ['M', 'J'], ['N', 'K']]) {
      set(ms, `${dc}${r}`, `=IF(OR(B${r}="",${ref('dsOn')}<>1),"",IFERROR(IF(A${r}<=${ref('dsLag')},SUMIFS(${R.conv},${R.date},${ref('last')}+A${r}-${ref('dsLag')}),INDEX(${dr(src)},A${r}-${ref('dsLag')}))*${ref('dsRate')},""))`, { fmt: FMT.dec });
    }
  }
  [13, 11, 11, 15, 15, 15].forEach((w, k) => { ms.getColumn(k + 9).width = w; }); // columns I:N (A:H keep The_Math widths)

  // ---------------- Forecast ----------------
  set(fc, 'A1', p.title || 'Paid Media Forecast', { bold: true, size: 14, color: C.title });
  set(fc, 'A2', 'Live formulas. Edit the yellow cells on the Assumptions tab, or paste new rows into Historical_Data.', { italic: true, color: C.muted });
  const cols = 'ABCDEFGHIJKLMNOPQR';
  const [cP, cDays, cSp, cFl, cBase, cCe, cA, cB, cC, cD, cDsC, cDsE, cDsS, cRev, cCpa, cRoas, cBar, cStart] = cols.split('');
  const modelCol = { A: cA, B: cB, C: cC, D: cD };
  const dailyCol = { A: 'E', B: 'F', C: 'G', D: 'H', cons: 'I', base: 'J', stretch: 'K', dsC: 'L', dsE: 'M', dsS: 'N' };

  // Summary block: plain-text labels in column A, formulas in column B, live details (which model, labels) in column C.
  // Row positions below the summary follow its length: title, header row, total row, then the weeks.
  const S_LEN = 12, TITLE = 4 + S_LEN + 1, HDR = TITLE + 1, T = HDR + 1;
  const F0 = T + 1, F1 = F0 + MAX_WEEKS - 1;
  const S = [
    ['Expected', `=IF(${anyUse}>0,${cBase}${T},"")`, FMT.int, `=${ref('convLabel')}`],
    ['Expected model', `=${ref('baseUsed')}`, null],
    ['Downstream: landing in this period', `=IF(${ref('dsOn')}=1,${cDsE}${T},"")`, FMT.int, `=IF(${ref('dsOn')}=1,${ref('dsName')}&" (includes ones already in flight from earlier conversions)","None set")`],
    ['Downstream: generated by this spend', `=IF(AND(${ref('dsOn')}=1,${anyUse}>0),${cBase}${T}*${ref('dsRate')},"")`, FMT.int, `=IF(${ref('dsOn')}=1,${ref('dsName')}&" (includes ones that land after the period)","None set")`],
    [VAL, `=${cRev}${T}`, FMT.money],
    ['Blended cost per conversion', `=${cCpa}${T}`, FMT.money2, `=${ref('costLabel')}`],
    [RAT, `=${cRoas}${T}`, FMT.x],
    ['Conservative', `=${cFl}${T}`, FMT.int, `=IF(${ref('consKey')}="","","Model "&${ref('consKey')}&" (lowest model)")`],
    ['Stretch', `=${cCe}${T}`, FMT.int, `=IF(${ref('stretchKey')}="","","Model "&${ref('stretchKey')}&" (highest model)")`],
    ['Spread', `=IFERROR((${cCe}${T}-${cFl}${T})/${cBase}${T},"")`, FMT.pct, '(stretch minus conservative) divided by expected'],
    ['Total planned spend', `=${ref('budget')}`, FMT.money],
    ['Horizon (days)', `=${ref('hz')}`, FMT.int],
  ];
  if (S.length !== S_LEN) throw new Error('Forecast summary length changed; update S_LEN.');
  S.forEach(([label, f, fmt, detail], k) => {
    const r = 4 + k;
    set(fc, `A${r}`, label, { bold: k === 0 });
    set(fc, `B${r}`, f, { fmt, kind: 'calc', bold: k === 0 });
    if (detail) set(fc, `C${r}`, detail, { color: C.muted });
  });
  set(fc, 'A3', `=${ref('matchNote')}`, { italic: true, color: 'FF374151' });
  set(fc, `A${TITLE}`, 'Weekly breakdown', { bold: true, size: 12, color: C.title });

  const HEADS = {
    [cP]: 'Period', [cDays]: 'Days', [cSp]: 'Planned spend', [cFl]: 'Conservative', [cBase]: 'Expected', [cCe]: 'Stretch',
    [cA]: 'Model A', [cB]: 'Model B', [cC]: 'Model C', [cD]: 'Model D',
    [cDsC]: `=IF(${ref('dsOn')}=1,${ref('dsName')},"Downstream")&" (conservative)"`, [cDsE]: `=IF(${ref('dsOn')}=1,${ref('dsName')},"Downstream")&" (expected)"`, [cDsS]: `=IF(${ref('dsOn')}=1,${ref('dsName')},"Downstream")&" (stretch)"`,
    [cRev]: VAL, [cCpa]: `=${ref('costLabel')}`, [cRoas]: RAT, [cBar]: 'Trajectory', [cStart]: 'Week start',
  };
  for (const c of cols) set(fc, `${c}${HDR}`, HEADS[c], { kind: 'head' });
  const baseRange = `$${cBase}$${F0}:$${cBase}$${F1}`;

  for (let w = 1; w <= MAX_WEEKS; w++) {
    const r = F0 + w - 1;
    const blank = `${cStart}${r}=""`;
    set(fc, `${cStart}${r}`, `=IFERROR(IF(${(w - 1) * 7 + 1}<=${ref('hz')},${ref('last')}+${(w - 1) * 7 + 1},""),"")`, { fmt: FMT.date, color: C.muted });
    set(fc, `${cDays}${r}`, `=IF(${blank},"",MIN(7,${ref('hz')}-${(w - 1) * 7}))`, { fmt: FMT.int });
    set(fc, `${cP}${r}`, `=IF(${blank},"",TEXT(${cStart}${r},"mmm d")&" to "&TEXT(${cStart}${r}+${cDays}${r}-1,"mmm d")&IF(${cDays}${r}<7," ("&${cDays}${r}&IF(${cDays}${r}>1," days"," day")&")",""))`);
    set(fc, `${cSp}${r}`, `=IF(${blank},"",${cDays}${r}*${ref('target')})`, { fmt: FMT.money });
    for (const k of KEYS) {
      set(fc, `${modelCol[k]}${r}`, `=IF(${blank},"",IF(${availOf(k)}=1,SUMIFS(${dr(dailyCol[k])},${dr('C')},${w}),""))`, { fmt: FMT.int, color: C.muted });
    }
    for (const [sc, col] of [['cons', cFl], ['base', cBase], ['stretch', cCe]]) {
      set(fc, `${col}${r}`, `=IF(OR(${blank},${anyUse}=0),"",SUMIFS(${dr(dailyCol[sc])},${dr('C')},${w}))`, { fmt: FMT.int, bold: sc === 'base' });
    }
    // Downstream landing each week (lag applied in the daily breakdown).
    for (const [col, dk] of [[cDsC, 'dsC'], [cDsE, 'dsE'], [cDsS, 'dsS']]) {
      set(fc, `${col}${r}`, `=IF(OR(${blank},${ref('dsOn')}<>1),"",SUMIFS(${dr(dailyCol[dk])},${dr('C')},${w}))`, { fmt: FMT.int });
    }
    set(fc, `${cRev}${r}`, `=IF(OR(${cBase}${r}="",${ref('hasRev')}<>1),"",${cBase}${r}*${ref('aov')})`, { fmt: FMT.money });
    set(fc, `${cCpa}${r}`, `=IF(${cBase}${r}="","",IF(${cBase}${r}>0,${cSp}${r}/${cBase}${r},""))`, { fmt: FMT.money2 });
    set(fc, `${cRoas}${r}`, `=IF(${cRev}${r}="","",IF(${cSp}${r}>0,${cRev}${r}/${cSp}${r},""))`, { fmt: FMT.x });
    // Trajectory: a text bar scaled to this week's expected value, relative to the largest week (longest bar = 20 blocks).
    set(fc, `${cBar}${r}`, `=IF(${cBase}${r}="","",IFERROR(REPT("\u2588",ROUND(${cBase}${r}/MAX(${baseRange})*${BAR_MAX},0)),""))`, { color: C.bar });
  }

  const rng = c => `${c}${F0}:${c}${F1}`;
  set(fc, `${cP}${T}`, 'Total', { bold: true });
  set(fc, `${cDays}${T}`, `=IF(${cStart}${F0}="","",SUM(${rng(cDays)}))`, { fmt: FMT.int, bold: true });
  set(fc, `${cSp}${T}`, `=IF(${cStart}${F0}="","",SUM(${rng(cSp)}))`, { fmt: FMT.money, bold: true });
  for (const k of KEYS) set(fc, `${modelCol[k]}${T}`, `=IF(${availOf(k)}=1,SUM(${rng(modelCol[k])}),"")`, { fmt: FMT.int, color: C.muted });
  // Conservative and Stretch totals: MIN and MAX of the model totals in use. Expected total: sum of its weeks.
  set(fc, `${cFl}${T}`, `=${ref('consTot')}`, { fmt: FMT.int, bold: true });
  set(fc, `${cBase}${T}`, `=IF(${anyUse}>0,SUM(${rng(cBase)}),"")`, { fmt: FMT.int, bold: true });
  set(fc, `${cCe}${T}`, `=${ref('stretchTot')}`, { fmt: FMT.int, bold: true });
  for (const col of [cDsC, cDsE, cDsS]) set(fc, `${col}${T}`, `=IF(OR(${cStart}${F0}="",${ref('dsOn')}<>1),"",SUM(${rng(col)}))`, { fmt: FMT.int, bold: true });
  set(fc, `${cRev}${T}`, `=IF(OR(${cBase}${T}="",${ref('hasRev')}<>1),"",SUM(${rng(cRev)}))`, { fmt: FMT.money, bold: true });
  set(fc, `${cCpa}${T}`, `=IF(${cBase}${T}="","",IF(${cBase}${T}>0,${cSp}${T}/${cBase}${T},""))`, { fmt: FMT.money2, bold: true });
  set(fc, `${cRoas}${T}`, `=IF(${cRev}${T}="","",IF(${cSp}${T}>0,${cRev}${T}/${cSp}${T},""))`, { fmt: FMT.x, bold: true });
  for (const c of cols) fc.getCell(`${c}${T}`).border = { top: thin, bottom: thin };

  // Monthly breakdown: the same daily rows rolled up by calendar month. Partial first and last months show their days.
  const MTITLE = F1 + 2, MHDR = MTITLE + 1, MT = MHDR + 1, M0 = MT + 1, M1 = M0 + MAX_MONTHS - 1;
  set(fc, `A${MTITLE}`, 'Monthly breakdown', { bold: true, size: 12, color: C.title });
  for (const c of cols) set(fc, `${c}${MHDR}`, c === cStart ? 'Month start' : HEADS[c], { kind: 'head' });
  const mBaseRange = `$${cBase}$${M0}:$${cBase}$${M1}`;
  const first = `(${ref('last')}+1)`, end = `(${ref('last')}+${ref('hz')})`;
  for (let m = 1; m <= MAX_MONTHS; m++) {
    const r = M0 + m - 1;
    const blank = `${cStart}${r}=""`;
    const mStart = m === 1 ? first : `DATE(YEAR(${first}),MONTH(${first})+${m - 1},1)`;
    set(fc, `${cStart}${r}`, `=IFERROR(IF(${mStart}<=${end},${mStart},""),"")`, { fmt: FMT.date, color: C.muted });
    set(fc, `${cDays}${r}`, `=IF(${blank},"",MIN(EOMONTH(${cStart}${r},0),${end})-${cStart}${r}+1)`, { fmt: FMT.int });
    set(fc, `${cP}${r}`, `=IF(${blank},"",TEXT(${cStart}${r},"mmm yyyy")&IF(${cDays}${r}<DAY(EOMONTH(${cStart}${r},0))," ("&${cDays}${r}&IF(${cDays}${r}>1," days"," day")&")",""))`);
    set(fc, `${cSp}${r}`, `=IF(${blank},"",${cDays}${r}*${ref('target')})`, { fmt: FMT.money });
    const inMonth = col => `SUMIFS(${dr(col)},${dr('B')},">="&${cStart}${r},${dr('B')},"<="&(${cStart}${r}+${cDays}${r}-1))`;
    for (const k of KEYS) {
      set(fc, `${modelCol[k]}${r}`, `=IF(${blank},"",IF(${availOf(k)}=1,${inMonth(dailyCol[k])},""))`, { fmt: FMT.int, color: C.muted });
    }
    for (const [sc, col] of [['cons', cFl], ['base', cBase], ['stretch', cCe]]) {
      set(fc, `${col}${r}`, `=IF(OR(${blank},${anyUse}=0),"",${inMonth(dailyCol[sc])})`, { fmt: FMT.int, bold: sc === 'base' });
    }
    for (const [col, dk] of [[cDsC, 'dsC'], [cDsE, 'dsE'], [cDsS, 'dsS']]) {
      set(fc, `${col}${r}`, `=IF(OR(${blank},${ref('dsOn')}<>1),"",${inMonth(dailyCol[dk])})`, { fmt: FMT.int });
    }
    set(fc, `${cRev}${r}`, `=IF(OR(${cBase}${r}="",${ref('hasRev')}<>1),"",${cBase}${r}*${ref('aov')})`, { fmt: FMT.money });
    set(fc, `${cCpa}${r}`, `=IF(${cBase}${r}="","",IF(${cBase}${r}>0,${cSp}${r}/${cBase}${r},""))`, { fmt: FMT.money2 });
    set(fc, `${cRoas}${r}`, `=IF(${cRev}${r}="","",IF(${cSp}${r}>0,${cRev}${r}/${cSp}${r},""))`, { fmt: FMT.x });
    set(fc, `${cBar}${r}`, `=IF(${cBase}${r}="","",IFERROR(REPT("\u2588",ROUND(${cBase}${r}/MAX(${mBaseRange})*${BAR_MAX},0)),""))`, { color: C.bar });
  }
  const mrng = c => `${c}${M0}:${c}${M1}`;
  set(fc, `${cP}${MT}`, 'Total', { bold: true });
  set(fc, `${cDays}${MT}`, `=IF(${cStart}${M0}="","",SUM(${mrng(cDays)}))`, { fmt: FMT.int, bold: true });
  set(fc, `${cSp}${MT}`, `=IF(${cStart}${M0}="","",SUM(${mrng(cSp)}))`, { fmt: FMT.money, bold: true });
  for (const k of KEYS) set(fc, `${modelCol[k]}${MT}`, `=IF(${availOf(k)}=1,SUM(${mrng(modelCol[k])}),"")`, { fmt: FMT.int, color: C.muted });
  set(fc, `${cFl}${MT}`, `=IF(${anyUse}>0,SUM(${mrng(cFl)}),"")`, { fmt: FMT.int, bold: true });
  set(fc, `${cBase}${MT}`, `=IF(${anyUse}>0,SUM(${mrng(cBase)}),"")`, { fmt: FMT.int, bold: true });
  set(fc, `${cCe}${MT}`, `=IF(${anyUse}>0,SUM(${mrng(cCe)}),"")`, { fmt: FMT.int, bold: true });
  for (const col of [cDsC, cDsE, cDsS]) set(fc, `${col}${MT}`, `=IF(OR(${cStart}${M0}="",${ref('dsOn')}<>1),"",SUM(${mrng(col)}))`, { fmt: FMT.int, bold: true });
  set(fc, `${cRev}${MT}`, `=IF(OR(${cBase}${MT}="",${ref('hasRev')}<>1),"",SUM(${mrng(cRev)}))`, { fmt: FMT.money, bold: true });
  set(fc, `${cCpa}${MT}`, `=IF(${cBase}${MT}="","",IF(${cBase}${MT}>0,${cSp}${MT}/${cBase}${MT},""))`, { fmt: FMT.money2, bold: true });
  set(fc, `${cRoas}${MT}`, `=IF(${cRev}${MT}="","",IF(${cSp}${MT}>0,${cRev}${MT}/${cSp}${MT},""))`, { fmt: FMT.x, bold: true });
  for (const c of cols) fc.getCell(`${c}${MT}`).border = { top: thin, bottom: thin };

  // ---------------- Models ----------------
  // One block per model: what it assumes (the summary card's "What each method assumes" bullets, word for word,
  // with the conversion label, penalty and step live from Assumptions) and its live results.
  set(mo, 'A1', 'Models', { bold: true, size: 14, color: C.title });
  set(mo, 'A2', 'Live formulas. Edit the yellow cells on the Assumptions tab, or paste new rows into Historical_Data.', { italic: true, color: C.muted });
  const lowConv = `LOWER(${ref('convLabel')})`;
  const pctOf = k => `ROUND(${ref(k)}*100,4)&"%"`;
  const ASSUME = {
    A: ['Spend curve:', `="the relationship between daily spend and "&${lowConv}&" in your history still holds at the new budget, with each extra dollar buying a little less."`],
    B: ['Funnel:', 'your last 30 days of cost per click and conversion rate stay the same, and volume grows in a straight line with budget.'],
    C: ['Seasonality + trend:', 'your weekday pattern and overall trend continue, scaled to the budget.'],
    D: ['Pace:', `="your recent cost per conversion holds, but gets "&${pctOf('pen')}&" worse for every "&${pctOf('step')}&" budget increase. That penalty is a judgment call, and you can change it."`],
  };
  let mr = 4;
  for (const k of KEYS) {
    set(mo, `A${mr}`, MODEL_NAMES[k], { kind: 'head' }); set(mo, `B${mr}`, '', { kind: 'head' });
    mr += 1;
    set(mo, `A${mr}`, ASSUME[k][0], { bold: true });
    set(mo, `B${mr}`, ASSUME[k][1]);
    mo.getCell(`B${mr}`).alignment = { wrapText: true, vertical: 'top' };
    mo.getCell(`A${mr}`).alignment = { vertical: 'top' };
    mo.getRow(mr).height = 32;
    mr += 1;
    const tot = totOf(k);
    const sets = `MID(IF(${ref('consKey')}="${k}",", Conservative","")&IF(N(${shareOf('base', k)})>0,", Expected","")&IF(${ref('stretchKey')}="${k}",", Stretch",""),3,100)`;
    const lines = [
      ['Total conversions', `=IF(ISNUMBER(${tot}),${tot},"")`, FMT.int],
      [`=${ref('costLabel')}`, `=IF(ISNUMBER(${tot}),IF(${tot}>0,${ref('budget')}/${tot},""),"")`, FMT.money2],
      [VAL, `=IF(AND(ISNUMBER(${tot}),${ref('hasRev')}=1),${tot}*${ref('aov')},"")`, FMT.money],
      ['Status', `=IF(${availOf(k)}=1,IF(Assumptions!$B$${W[k]}=1,"In use","Turned off"),"${REASON[k]}")`, null],
      ['Scenario it sets', `=IF(${useOf(k)}<>1,"None",IF(${sets}="","None",${sets}))`, null],
    ];
    for (const [label, f, fmt] of lines) {
      set(mo, `A${mr}`, label);
      set(mo, `B${mr}`, f, { fmt, kind: 'calc' });
      mr += 1;
    }
    mr += 1;
  }
  mo.getColumn(1).width = 26;
  mo.getColumn(2).width = 100;
  [34, 13, 13, 13, 11, 10, 10, 10, 10, 10, 15, 15, 15, 12, 13, 9, 24, 14].forEach((w, k) => { fc.getColumn(k + 1).width = w; });
  fc.views = [{ state: 'frozen', ySplit: HDR }];

  // Swap @@key@@ tokens for real addresses on Assumptions or The_Math.
  const missing = new Set();
  const resolve = f => f.replace(/@@(\w+)@@/g, (_, k) => { if (!(k in A)) { missing.add(k); return k; } return `${A[k].sheet}!$B$${A[k].row}`; });
  for (const ws of wb.worksheets) {
    ws.eachRow(r => r.eachCell(cell => {
      const v = cell.value;
      if (v && typeof v === 'object' && typeof v.formula === 'string' && v.formula.includes('@@')) cell.value = { formula: resolve(v.formula) };
    }));
  }
  if (missing.size) throw new Error(`Unresolved Assumptions keys: ${[...missing].join(', ')}`);
  return wb;
}

// Browser download. Loads ExcelJS only when called, so the library never weighs on the page load.
export async function downloadForecastWorkbook(payload, filename) {
  const mod = await import('exceljs');
  const ExcelJS = mod.default || mod;
  const wb = buildForecastWorkbook(ExcelJS, payload);
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
