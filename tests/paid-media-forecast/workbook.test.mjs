// Workbook structure (Layer 4): tab order, the daily rows at the bottom of The_Math, and the Models tab text.
// Values are checked separately with a full LibreOffice recalculation (see the Layer 4 report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJSmod from 'exceljs';
import { buildForecastWorkbook } from '../../src/components/tools/paidMediaForecastXlsx.js';
import { dailySeries } from '../../src/components/tools/paidMediaForecastMath.js';
import { loadSample, DEFAULT_SETTINGS } from './helpers.mjs';

const ExcelJS = ExcelJSmod.default || ExcelJSmod;
const sample = loadSample();
const build = (o = {}) => buildForecastWorkbook(ExcelJS, {
  kind: 'current', title: 'Test', series: dailySeries(sample.rows, 'LinkedIn'), excluded: [], convLabel: 'Conversions', costLabel: 'CPA',
  budget: 46986, horizon: 30, costLever: 'cpc', costChange: 0, cvrChange: 0, dsLag: 0, dsName: '', dsPct: null,
  settings: DEFAULT_SETTINGS, baseChoice: 'A', useFitB: true, customElasticity: 1, weight14: 50, penalty: 5, step: 20, valueType: 'pipeline', ...o,
});
const formulasOf = wb => { const out = []; wb.eachSheet(ws => ws.eachRow(r => r.eachCell(c => { if (c.value && typeof c.value === 'object' && typeof c.value.formula === 'string') out.push([ws.name, c.address, c.value.formula]); }))); return out; };
const lastRow = ws => { let last = 0; ws.eachRow((r, n) => { if (r.values.some(v => v !== undefined && v !== null && v !== '')) last = n; }); return last; };

test('tabs, exactly: Forecast, Models, Assumptions, Historical_Data, The_Math (no Daily tab)', () => {
  for (const wb of [build(), build({ kind: 'template', series: [], budget: null })]) {
    assert.deepEqual(wb.worksheets.map(w => w.name), ['Forecast', 'Models', 'Assumptions', 'Historical_Data', 'The_Math']);
  }
});

test('no formula anywhere references a sheet called Daily', () => {
  const hits = formulasOf(build()).filter(([, , f]) => /(^|[^A-Za-z_])'?Daily'?!/.test(f));
  assert.deepEqual(hits, []);
});

test('The_Math ends with "Daily breakdown (helper)": heading, then the day rows through day 365', () => {
  const ms = build().getWorksheet('The_Math');
  let head = 0;
  ms.eachRow((r, n) => { if (r.getCell(1).value === 'Daily breakdown (helper)') head = n; });
  assert.ok(head > 0, 'heading present');
  const firstDay = head + 4;
  assert.equal(ms.getCell(`A${firstDay}`).value, 1);
  assert.equal(ms.getCell(`A${firstDay + 364}`).value, 365);
  assert.equal(lastRow(ms), firstDay + 364, 'nothing after the daily rows');
  // Every Model and Scenario section sits above the heading.
  ms.eachRow((r, n) => { if (n > head && n < firstDay - 1) assert.ok(typeof r.getCell(1).value !== 'string' || /^Day by day/.test(r.getCell(1).value)); });
});

test('Forecast: Weekly breakdown, then Monthly breakdown with 13 month rows', () => {
  const fc = build().getWorksheet('Forecast');
  const titles = [];
  fc.eachRow((r, n) => { const v = r.getCell(1).value; if (v === 'Weekly breakdown' || v === 'Monthly breakdown') titles.push([v, n]); });
  assert.deepEqual(titles.map(t => t[0]), ['Weekly breakdown', 'Monthly breakdown']);
  const m = titles[1][1];
  assert.equal(fc.getCell(`R${m + 1}`).value, 'Month start');
  assert.equal(fc.getCell(`A${m + 2}`).value, 'Total');
  assert.equal(lastRow(fc), m + 2 + 13);
});

test('Models tab: one block per model, description word for word from the summary card accordion', () => {
  const jsx = readFileSync(fileURLToPath(new URL('../../src/components/tools/PaidMediaForecast.jsx', import.meta.url)), 'utf8');
  const bullets = {
    'Spend curve:': 'the relationship between daily spend and {convLower} in your history still holds at the new budget, with each extra dollar buying a little less.',
    'Funnel:': 'your last 30 days of cost per click and conversion rate stay the same, and volume grows in a straight line with budget.',
    'Seasonality + trend:': 'your weekday pattern and overall trend continue, scaled to the budget.',
    'Pace:': 'your recent cost per conversion holds, but gets {penalty}% worse for every {step}% budget increase. That penalty is a judgment call, and you can change it.',
  };
  for (const [label, text] of Object.entries(bullets)) assert.ok(jsx.includes(`<li><b>${label}</b> ${text}</li>`), `accordion has: ${label}`);
  const mo = build().getWorksheet('Models');
  const blocks = [];
  mo.eachRow((r, n) => { if (Object.keys(bullets).includes(r.getCell(1).value)) blocks.push([r.getCell(1).value, mo.getCell(`B${n}`).value, n]); });
  assert.deepEqual(blocks.map(b => b[0]), Object.keys(bullets));
  // Static sentences are the exact text; the live ones are the accordion text with its {placeholders} as formulas.
  assert.equal(blocks[1][1], bullets['Funnel:']);
  assert.equal(blocks[2][1], bullets['Seasonality + trend:']);
  const liveText = f => f.replace(/^"|"$/g, '').replace(/"&LOWER\([^)]*\)&"/, '{convLower}').replace(/"&ROUND\([^)]*!\$B\$(\d+)\*100,4\)&"%"&"/g, (_, row) => `{r${row}}%`);
  const pen = build().getWorksheet('Assumptions');
  let penRow = 0, stepRow = 0;
  pen.eachRow((r, n) => { if (r.getCell(1).value === 'Optional, Model D: cost penalty per budget step') penRow = n; if (r.getCell(1).value === 'Optional, Model D: budget step size') stepRow = n; });
  assert.equal(liveText(blocks[0][1].formula), bullets['Spend curve:']);
  assert.equal(liveText(blocks[3][1].formula).replace(`{r${penRow}}`, '{penalty}').replace(`{r${stepRow}}`, '{step}'), bullets['Pace:']);
  // Each block lists the live results.
  for (const [, , n] of blocks) {
    assert.deepEqual([1, 2, 3, 4, 5].map(i => mo.getCell(`A${n + i}`).value?.formula ? 'cost label' : mo.getCell(`A${n + i}`).value),
      ['Total conversions', 'cost label', 'Pipeline value', 'Status', 'Scenario it sets']);
  }
});

test('Assumptions: Total planned spend is the exported budget (target mode passes the Expected solved budget)', () => {
  const as = build({ budget: 65334 }).getWorksheet('Assumptions');
  assert.equal(as.getCell('A3').value, 'Total planned spend');
  assert.equal(as.getCell('B3').value, 65334);
});
