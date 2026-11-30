// forecast.js - depreciation forecast for open CIP projects (what-if scenarios).
//
// Model (simple on purpose, same conventions as calc.js):
//  - Each OPEN CIP project is assumed to be placed in service in some future
//    month, at some final cost, and then depreciates straight-line over the
//    useful life of its target class, full-month convention (starts the month
//    placed in service).
//  - Defaults per project: final cost = cost to date; in service = 6 months
//    after the last cost month (never in the past); life = the target class's
//    current useful life.
//  - A scenario changes those assumptions:
//      adjustments:      [{ type, scope, value }]
//         type "cost_pct"      value = % change to final cost  (10 = +10%)
//         type "delay_months"  value = months later (negative = earlier)
//         type "life_months"   value = useful life in months (class beats "All classes")
//         scope "All classes" or one asset class name
//      projectOverrides: { "CIP-010": { finalCost, inServiceMonth: "YYYY-MM" } }
//  - "Base case" = the defaults with no adjustments or overrides.

const _fc = typeof module !== "undefined" ? require("./calc.js") : { monthIndex, accum };

const ALL_CLASSES = "All classes";
const DEFAULT_LEAD_MONTHS = 6;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ADJ_TYPES = ["cost_pct", "delay_months", "life_months"];

function monthLabel(mi) {
  return `${Math.floor(mi / 12)}-${String((mi % 12) + 1).padStart(2, "0")}`;
}
function monthFromLabel(s) {
  return _fc.monthIndex(s + "-01");
}

// Useful life currently used for each class (from its most recently placed asset)
function classLifes(assets) {
  const best = {};
  for (const a of assets) {
    if (!best[a.cls] || a.inMi >= best[a.cls].inMi) best[a.cls] = a;
  }
  const out = {};
  for (const [cls, a] of Object.entries(best)) out[cls] = a.life;
  return out;
}

// Open CIP projects (not placed in service) with their cost to date
function openProjects(cipLines) {
  const by = {};
  for (const l of cipLines) {
    const p = (by[l.pid] = by[l.pid] || {
      pid: l.pid, name: l.name, cls: l.cls, inSvcMi: l.inSvcMi, costToDate: 0, lastCostMi: -Infinity,
    });
    p.costToDate += l.amount;
    p.lastCostMi = Math.max(p.lastCostMi, l.costMi);
  }
  return Object.values(by)
    .filter(p => p.inSvcMi === null)
    .map(p => ({ ...p, costToDate: Math.round(p.costToDate * 100) / 100 }))
    .sort((a, b) => a.pid.localeCompare(b.pid));
}

// The last month that has data. The forecast starts the month after.
function asOfMonth(cipLines, assets) {
  let m = -Infinity;
  for (const l of cipLines) {
    m = Math.max(m, l.costMi);
    if (l.inSvcMi !== null) m = Math.max(m, l.inSvcMi);
  }
  for (const a of assets) m = Math.max(m, a.inMi);
  return m;
}

const applies = (adj, cls) => adj.scope === ALL_CLASSES || adj.scope === cls;

// Turn a scenario into one assumption row per open project
function buildModels(scenario, projects, ctx) {
  const s = scenario || {};
  const adjs = s.adjustments || [];
  const ov = s.projectOverrides || {};
  const minMi = ctx.asOfMi + 1; // an open project can't be placed in service in the past

  return projects.map(p => {
    const o = ov[p.pid] || {};
    let cost = o.finalCost != null ? Number(o.finalCost) : p.costToDate;
    let inSvc = o.inServiceMonth
      ? monthFromLabel(o.inServiceMonth)
      : p.lastCostMi + DEFAULT_LEAD_MONTHS;
    inSvc = Math.max(inSvc, minMi);
    let life = ctx.classLife[p.cls] || 60;

    let mult = 1, delay = 0, lifeAll = null, lifeCls = null;
    for (const a of adjs) {
      if (!applies(a, p.cls)) continue;
      if (a.type === "cost_pct") mult *= 1 + Number(a.value) / 100;
      else if (a.type === "delay_months") delay += Number(a.value);
      else if (a.type === "life_months") {
        if (a.scope === ALL_CLASSES) lifeAll = Number(a.value);
        else lifeCls = Number(a.value);
      }
    }
    if (lifeCls !== null) life = lifeCls;
    else if (lifeAll !== null) life = lifeAll;
    life = Math.max(1, Math.round(life));
    inSvc = Math.max(inSvc + Math.round(delay), minMi);
    cost = cost * mult;

    return {
      pid: p.pid, name: p.name, cls: p.cls, costToDate: p.costToDate,
      finalCost: cost, inServiceMi: inSvc, life, monthly: cost / life,
    };
  });
}

// The last month any of these models is still depreciating
const lastDepMi = m => m.inServiceMi + m.life - 1;

// How many months to forecast so that every project is shown until it is fully
// depreciated (pass both the scenario and the base case so they share one axis)
const MAX_FORECAST_MONTHS = 600;
function forecastHorizon(modelLists, asOfMi) {
  let end = asOfMi + 1;
  for (const list of modelLists) for (const m of list) end = Math.max(end, lastDepMi(m));
  return Math.min(MAX_FORECAST_MONTHS, end - asOfMi);
}

// One project's model, or all of them when pid is empty
function filterModels(models, pid) {
  return pid ? models.filter(m => m.pid === pid) : models;
}

// Month-by-month CIP depreciation expense for `horizon` months after asOfMi
function forecastMonths(models, asOfMi, horizon) {
  const months = [];
  for (let k = 0; k < horizon; k++) {
    const mi = asOfMi + 1 + k;
    const byClass = {}, byPid = {};
    let total = 0;
    for (const m of models) {
      if (mi >= m.inServiceMi && mi < m.inServiceMi + m.life) {
        byClass[m.cls] = (byClass[m.cls] || 0) + m.monthly;
        byPid[m.pid] = m.monthly;
        total += m.monthly;
      }
    }
    months.push({ mi, label: monthLabel(mi), year: Math.floor(mi / 12), byClass, byPid, total });
  }
  return months;
}

// Monthly depreciation on assets already in service (scheduled run-off)
function existingMonthly(assets, asOfMi, horizon) {
  const out = [];
  for (let k = 0; k < horizon; k++) {
    const mi = asOfMi + 1 + k;
    out.push(assets.reduce((s, a) => s + (_fc.accum(a, mi) - _fc.accum(a, mi - 1)), 0));
  }
  return out;
}

// Calendar-year totals by class
function annualFromMonths(months) {
  const by = {};
  for (const m of months) {
    const y = (by[m.year] = by[m.year] || { year: m.year, months: 0, byClass: {}, byPid: {}, total: 0 });
    y.months += 1;
    y.total += m.total;
    for (const [c, v] of Object.entries(m.byClass)) y.byClass[c] = (y.byClass[c] || 0) + v;
    for (const [p, v] of Object.entries(m.byPid)) y.byPid[p] = (y.byPid[p] || 0) + v;
  }
  return Object.values(by).sort((a, b) => a.year - b.year);
}

// Per-project depreciation schedule
function projectSchedule(models, months) {
  return models.map(m => {
    const perYear = {};
    for (const mo of months) {
      if (mo.byPid[m.pid]) perYear[mo.year] = (perYear[mo.year] || 0) + mo.byPid[m.pid];
    }
    return {
      ...m,
      perYear,
      inService: monthLabel(m.inServiceMi),
      lastDepMonth: monthLabel(lastDepMi(m)),
    };
  });
}

// Balances at each December: depreciation taken so far, and what is still to
// be depreciated (forecast cost less accumulated; projects not yet in service
// count at their forecast cost).
function yearEndBalances(models, years) {
  return years.map(year => {
    const mi = year * 12 + 11;
    let accum = 0, cost = 0;
    for (const m of models) {
      accum += m.monthly * Math.max(0, Math.min(m.life, mi - m.inServiceMi + 1));
      cost += m.finalCost;
    }
    return { year, accum, remaining: cost - accum };
  });
}

// Headline metrics for planning
function summarize(models, months, existing) {
  const sum = arr => arr.reduce((s, v) => s + v, 0);
  const totals = months.map(m => m.total);
  const next12 = sum(totals.slice(0, 12));
  let peak = { amount: 0, mi: null };
  months.forEach(m => { if (m.total > peak.amount) peak = { amount: m.total, mi: m.mi }; });
  const depreciableCost = sum(models.map(m => m.finalCost));
  const exNext12 = existing ? sum(existing.slice(0, 12)) : 0;
  const lastMi = models.length ? Math.max(...models.map(lastDepMi)) : null;
  return {
    depreciableCost,
    next12,
    lifetimeTotal: sum(totals),
    peakMonthly: peak.amount,
    peakMonth: peak.mi === null ? null : monthLabel(peak.mi),
    annualRunRate: peak.amount * 12,
    weightedLife: depreciableCost ? sum(models.map(m => m.finalCost * m.life)) / depreciableCost : 0,
    firstInService: models.length ? monthLabel(Math.min(...models.map(m => m.inServiceMi))) : null,
    lastInService: models.length ? monthLabel(Math.max(...models.map(m => m.inServiceMi))) : null,
    fullyDepreciatedMi: lastMi,
    fullyDepreciatedBy: lastMi === null ? null : monthLabel(lastMi),
    existingNext12: exNext12,
    companyNext12: next12 + exNext12,
  };
}

// ---- Scenarios: validation and JSON --------------------------------------
function validateScenario(s, classes) {
  const errs = [];
  if (!s || typeof s !== "object") return ["scenario must be an object"];
  if (typeof s.name !== "string" || !s.name.trim()) errs.push("name is required");
  const adjs = s.adjustments === undefined ? [] : s.adjustments;
  if (!Array.isArray(adjs)) errs.push("adjustments must be a list");
  else adjs.forEach((a, i) => {
    const w = `adjustment ${i + 1}`;
    if (!ADJ_TYPES.includes(a.type)) errs.push(`${w}: unknown type "${a.type}"`);
    if (a.scope !== ALL_CLASSES && !classes.includes(a.scope)) errs.push(`${w}: unknown scope "${a.scope}"`);
    if (typeof a.value !== "number" || !Number.isFinite(a.value)) errs.push(`${w}: value must be a number`);
    else if (a.type === "life_months" && a.value < 1) errs.push(`${w}: useful life must be at least 1 month`);
    else if (a.type === "cost_pct" && a.value <= -100) errs.push(`${w}: cost change must be above -100%`);
  });
  const ov = s.projectOverrides === undefined ? {} : s.projectOverrides;
  if (typeof ov !== "object" || ov === null || Array.isArray(ov)) errs.push("projectOverrides must be an object");
  else for (const [pid, o] of Object.entries(ov)) {
    if (o.finalCost !== undefined && (typeof o.finalCost !== "number" || !(o.finalCost >= 0))) errs.push(`${pid}: finalCost must be a number >= 0`);
    if (o.inServiceMonth !== undefined && !MONTH_RE.test(o.inServiceMonth)) errs.push(`${pid}: inServiceMonth must look like 2027-03`);
  }
  return errs;
}

function parseScenariosJson(text) {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.scenarios)) throw new Error('expected {"scenarios": [...]}');
  return data.scenarios;
}

function scenariosToJson(list) {
  return JSON.stringify({ scenarios: list }, null, 2) + "\n";
}

// ---- CSV exports ----------------------------------------------------------
const csvCell = v => {
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const money2 = n => (Math.round(n * 100) / 100).toFixed(2);

// series = [{ label, get(monthOrYearRow) -> number }]; existing may be null (single-project view)
function monthlyCsv(months, baseMonths, existing, series) {
  const head = ["month", ...series.map(s => s.label), "CIP depreciation (scenario)", "CIP depreciation (base)", "Variance vs base",
    ...(existing ? ["Existing assets", "Total company"] : [])];
  const rows = months.map((m, i) => [
    m.label,
    ...series.map(s => money2(s.get(m))),
    money2(m.total), money2(baseMonths[i].total), money2(m.total - baseMonths[i].total),
    ...(existing ? [money2(existing[i]), money2(m.total + existing[i])] : []),
  ]);
  return [head, ...rows].map(r => r.map(csvCell).join(",")).join("\n") + "\n";
}

function scheduleCsv(rows, years) {
  const head = ["project_id", "project_name", "asset_class", "cost_to_date", "forecast_cost", "useful_life_months",
    "in_service", "monthly_depreciation", ...years.map(y => `expense_${y}`), "last_depreciation_month"];
  const out = rows.map(r => [
    r.pid, r.name, r.cls, money2(r.costToDate), money2(r.finalCost), r.life, r.inService, money2(r.monthly),
    ...years.map(y => money2(r.perYear[y] || 0)), r.lastDepMonth,
  ]);
  return [head, ...out].map(r => r.map(csvCell).join(",")).join("\n") + "\n";
}

if (typeof module !== "undefined") {
  module.exports = {
    ALL_CLASSES, DEFAULT_LEAD_MONTHS, monthLabel, monthFromLabel, classLifes, openProjects, asOfMonth,
    buildModels, filterModels, lastDepMi, forecastHorizon, forecastMonths, existingMonthly, annualFromMonths, projectSchedule, yearEndBalances, summarize,
    validateScenario, parseScenariosJson, scenariosToJson, monthlyCsv, scheduleCsv,
  };
}
