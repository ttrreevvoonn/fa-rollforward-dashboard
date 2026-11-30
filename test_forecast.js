// Run with:  node test_forecast.js
// Checks the CIP depreciation forecast engine and the saved scenarios file.
const fs = require("fs");
const F = require("./forecast.js");
const { parseCsv, parseCipCsv } = require("./calc.js");

let failed = false;
const fail = msg => { console.log("FAIL: " + msg); failed = true; };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;
const check = (cond, msg) => { if (!cond) fail(msg); };

// ---- Small hand-made fixture -------------------------------------------
// asOf = Dec 2026 (index 2026*12+11); the forecast starts Jan 2027.
const asOfMi = 2026 * 12 + 11;
const lines = [
  { pid: "P1", name: "Build A", cls: "Leasehold Improvements", costMi: 2026 * 12 + 9, amount: 100000, inSvcMi: null },
  { pid: "P1", name: "Build A", cls: "Leasehold Improvements", costMi: 2026 * 12 + 10, amount: 20000, inSvcMi: null },
  { pid: "P2", name: "App B", cls: "Capitalized Software", costMi: 2026 * 12 + 11, amount: 36000, inSvcMi: null },
  { pid: "P3", name: "Done C", cls: "Production Equipment", costMi: 2026 * 12 + 1, amount: 50000, inSvcMi: 2026 * 12 + 2 }, // placed in service: not forecast
];
const projects = F.openProjects(lines);
const ctx = { asOfMi, classLife: { "Leasehold Improvements": 120, "Capitalized Software": 36, "Production Equipment": 60 } };

check(projects.length === 2 && projects.every(p => p.pid !== "P3"), "only open projects are forecast");
check(near(projects[0].costToDate, 120000) && projects[0].lastCostMi === 2026 * 12 + 10, "cost to date / last cost month");

// Base case: final cost = cost to date; in service = last cost month + 6 (never in the past)
const base = F.buildModels(null, projects, ctx);
check(base[0].inServiceMi === 2026 * 12 + 10 + 6, "P1 default in-service is last cost + 6 months");
check(base[1].inServiceMi === 2026 * 12 + 11 + 6, "P2 default in-service is last cost + 6 months");
check(near(base[0].monthly, 120000 / 120) && near(base[1].monthly, 36000 / 36), "monthly = cost / life");

// Full-month convention: depreciation starts the month placed in service
const months = F.forecastMonths(base, asOfMi, 400);
const startP1 = months.findIndex(m => m.byPid.P1);
check(months[startP1].mi === base[0].inServiceMi, "depreciation starts in the in-service month");
check(!months[startP1 - 1].byPid.P1, "no depreciation before the in-service month");
// Total over the full life equals the cost (nothing lost or double counted)
const lifeSum = id => months.reduce((s, m) => s + (m.byPid[id] || 0), 0);
check(near(lifeSum("P1"), 120000) && near(lifeSum("P2"), 36000), "lifetime depreciation = cost");
check(months.filter(m => m.byPid.P1).length === 120, "P1 depreciates for exactly its useful life");

// Cost % : all classes vs one class
const plus10All = F.buildModels({ adjustments: [{ type: "cost_pct", scope: "All classes", value: 10 }] }, projects, ctx);
check(near(plus10All[0].monthly, base[0].monthly * 1.1) && near(plus10All[1].monthly, base[1].monthly * 1.1), "+10% on all classes scales every project");
const plus10Lh = F.buildModels({ adjustments: [{ type: "cost_pct", scope: "Leasehold Improvements", value: 10 }] }, projects, ctx);
check(near(plus10Lh[0].monthly, base[0].monthly * 1.1) && near(plus10Lh[1].monthly, base[1].monthly), "+10% on one class leaves other classes alone");
const stacked = F.buildModels({ adjustments: [
  { type: "cost_pct", scope: "All classes", value: 10 }, { type: "cost_pct", scope: "Leasehold Improvements", value: 10 }] }, projects, ctx);
check(near(stacked[0].finalCost, 120000 * 1.1 * 1.1), "cost adjustments compound");

// In-service delay, and acceleration can't reach into the past
const delayed = F.buildModels({ adjustments: [{ type: "delay_months", scope: "Capitalized Software", value: 3 }] }, projects, ctx);
check(delayed[1].inServiceMi === base[1].inServiceMi + 3 && delayed[0].inServiceMi === base[0].inServiceMi, "delay applies to its class only");
const early = F.buildModels({ adjustments: [{ type: "delay_months", scope: "All classes", value: -100 }] }, projects, ctx);
check(early.every(m => m.inServiceMi === asOfMi + 1), "accelerating is clamped to the first forecast month");

// Useful life override: class beats All classes; cost still fully depreciates
const life = F.buildModels({ adjustments: [
  { type: "life_months", scope: "All classes", value: 60 }, { type: "life_months", scope: "Capitalized Software", value: 24 }] }, projects, ctx);
check(life[0].life === 60 && life[1].life === 24, "class life override beats All classes");
const lifeMonths = F.forecastMonths(life, asOfMi, 400);
check(near(lifeMonths.reduce((s, m) => s + (m.byPid.P1 || 0), 0), 120000), "cost fully depreciates over the overridden life");

// Project overrides
const ov = F.buildModels({ projectOverrides: { P1: { finalCost: 150000, inServiceMonth: "2027-09" } } }, projects, ctx);
check(near(ov[0].finalCost, 150000) && ov[0].inServiceMi === 2027 * 12 + 8, "project overrides: final cost and in-service month");
const past = F.buildModels({ projectOverrides: { P1: { inServiceMonth: "2020-01" } } }, projects, ctx);
check(past[0].inServiceMi === asOfMi + 1, "an in-service month in the past is clamped to the first forecast month");

// The forecast runs until every project is fully depreciated
const H = F.forecastHorizon([base], asOfMi);
const m60 = F.forecastMonths(base, asOfMi, H);
const lastP1 = base[0].inServiceMi + 120 - 1;
check(asOfMi + H === lastP1, "horizon ends in the last month any project is depreciating");
check(m60[m60.length - 1].total > 0 && F.forecastMonths(base, asOfMi, H + 1)[H].total === 0, "depreciation stops right after the horizon");
check(F.forecastHorizon([base, F.buildModels({ adjustments: [{ type: "delay_months", scope: "All classes", value: 12 }] }, projects, ctx)], asOfMi) === H + 12,
  "horizon covers the latest-ending of scenario and base case");
const s = F.summarize(base, m60, null);
check(near(s.depreciableCost, 156000), "depreciable cost");
check(near(s.lifetimeTotal, s.depreciableCost), "everything is depreciated by the end of the forecast");
check(s.fullyDepreciatedBy === F.monthLabel(lastP1), "fully depreciated by the last depreciation month");
check(near(s.peakMonthly, 1000 + 1000), "peak monthly = sum of both projects' monthly depreciation");
check(near(s.annualRunRate, s.peakMonthly * 12), "annual run-rate = peak monthly x 12");
check(near(s.weightedLife, (120000 * 120 + 36000 * 36) / 156000, 0.001), "cost-weighted average life");
const annual = F.annualFromMonths(m60);
check(near(annual.reduce((t, y) => t + y.total, 0), s.lifetimeTotal), "annual totals add up to the lifetime total");
check(annual[0].year === 2027 && annual[0].months === 12, "first forecast year is 2027 with 12 months");
const sched = F.projectSchedule(base, m60);
check(near(sched.reduce((t, r) => t + (r.perYear[2027] || 0), 0), annual[0].total), "per-project annual expense ties to the annual table");
check(sched.every(r => near(Object.values(r.perYear).reduce((a, b) => a + b, 0), r.finalCost)), "each project's yearly expense adds up to its cost");
// Year-end balances: accumulated + remaining = cost, and nothing remains once fully depreciated
const bal = F.yearEndBalances(base, annual.map(y => y.year));
check(bal.every(r => near(r.accum + r.remaining, s.depreciableCost)), "accumulated + remaining = total cost every year-end");
check(near(bal[bal.length - 1].remaining, 0) && near(bal[0].accum, annual[0].total), "nothing remains at the end; first year accumulated = first year expense");
check(bal.every((r, i) => i === 0 || r.accum >= bal[i - 1].accum), "accumulated depreciation never goes down");

// Per-project view: a single project's numbers are a slice of the portfolio, and the slices add up
const p1Models = F.filterModels(base, "P1"), p2Models = F.filterModels(base, "P2");
check(p1Models.length === 1 && p1Models[0].pid === "P1" && F.filterModels(base, "").length === base.length, "filterModels picks one project or all");
const p1Months = F.forecastMonths(p1Models, asOfMi, H), p2Months = F.forecastMonths(p2Models, asOfMi, H);
check(m60.every((m, i) => near(m.total, p1Months[i].total + p2Months[i].total)), "project views add up to the portfolio, month by month");
const p1Sum = F.summarize(p1Models, p1Months, null), p2Sum = F.summarize(p2Models, p2Months, null);
check(near(p1Sum.next12 + p2Sum.next12, s.next12) && near(p1Sum.depreciableCost + p2Sum.depreciableCost, s.depreciableCost), "project metrics add up to the portfolio");
check(near(p1Sum.peakMonthly, 1000) && near(p1Sum.depreciableCost, 120000), "single-project metrics");
check(near(annual[0].byPid.P1 + annual[0].byPid.P2, annual[0].total), "annual by-project columns add up to the annual total");
check(near(F.annualFromMonths(p1Months)[0].total, annual[0].byPid.P1), "a project's own annual total matches its column in the portfolio view");
// A scenario lever hits a project in single-project view exactly as in the portfolio
const lhModels = F.filterModels(F.buildModels({ adjustments: [{ type: "cost_pct", scope: "Leasehold Improvements", value: 10 }] }, projects, ctx), "P1");
check(near(lhModels[0].finalCost, 132000), "scenario levers apply the same in single-project view");
const csv = F.monthlyCsv(F.forecastMonths(p1Models, asOfMi, 2), F.forecastMonths(p1Models, asOfMi, 2), null,
  [{ label: "P1 - Build A", get: m => m.byPid.P1 || 0 }]).split("\n");
check(csv[0] === "month,P1 - Build A,CIP depreciation (scenario),CIP depreciation (base),Variance vs base" && csv.length === 4, "single-project CSV has no company columns");

// Existing assets' scheduled run-off
const asset = { cost: 12000, life: 12, inMi: 2026 * 12 + 6, dispMi: null };
const ex = F.existingMonthly([asset], asOfMi, 12);
check(near(ex.slice(0, 6).reduce((a, b) => a + b, 0), 6000) && ex[6] === 0, "existing asset depreciation runs off at the end of its life");

// Validation
const classes = ["Leasehold Improvements", "Capitalized Software"];
check(F.validateScenario({ name: "ok", adjustments: [{ type: "cost_pct", scope: "All classes", value: 5 }] }, classes).length === 0, "a valid scenario passes");
check(F.validateScenario({ name: "", adjustments: [] }, classes).length > 0, "name required");
check(F.validateScenario({ name: "x", adjustments: [{ type: "bogus", scope: "All classes", value: 1 }] }, classes).length > 0, "unknown type rejected");
check(F.validateScenario({ name: "x", adjustments: [{ type: "cost_pct", scope: "Nope", value: 1 }] }, classes).length > 0, "unknown class rejected");
check(F.validateScenario({ name: "x", adjustments: [{ type: "life_months", scope: "All classes", value: 0 }] }, classes).length > 0, "life below 1 rejected");
check(F.validateScenario({ name: "x", projectOverrides: { P1: { inServiceMonth: "2027-13" } } }, classes).length > 0, "bad month rejected");
const roundTrip = F.parseScenariosJson(F.scenariosToJson([{ name: "a", adjustments: [] }]));
check(roundTrip.length === 1 && roundTrip[0].name === "a", "scenarios JSON round-trips");

// ---- The real data and the saved scenarios -------------------------------
const assets = parseCsv(fs.readFileSync("data/assets.csv", "utf8"));
const cip = parseCipCsv(fs.readFileSync("data/cip_projects.csv", "utf8"));
const realCtx = { asOfMi: F.asOfMonth(cip, assets), classLife: F.classLifes(assets) };
const open = F.openProjects(cip);
check(open.length > 0, "the data has open CIP projects to forecast");
const allClasses = [...new Set([...assets.map(a => a.cls), ...cip.map(l => l.cls)])];
const realBase = F.buildModels(null, open, realCtx);
const realBaseMonths = F.forecastMonths(realBase, realCtx.asOfMi, 400);
for (const p of realBase) {
  const total = realBaseMonths.reduce((t, m) => t + (m.byPid[p.pid] || 0), 0);
  check(near(total, p.finalCost), `${p.pid}: lifetime depreciation = forecast cost`);
}

const saved = F.parseScenariosJson(fs.readFileSync("data/scenarios.json", "utf8"));
const names = new Set();
for (const sc of saved) {
  const errs = F.validateScenario(sc, allClasses);
  if (errs.length) fail(`scenarios.json "${sc.name}": ${errs.join("; ")}`);
  if (names.has(sc.name)) fail(`scenarios.json: duplicate name "${sc.name}"`);
  names.add(sc.name);
  const models = F.buildModels(sc, open, realCtx);
  const months = F.forecastMonths(models, realCtx.asOfMi, F.forecastHorizon([models, realBase], realCtx.asOfMi));
  if (!months.every(m => Number.isFinite(m.total))) fail(`scenario "${sc.name}" produced a non-finite value`);
}
const allPlus = saved.find(sc => sc.name === "All classes +10% cost");
if (allPlus) {
  const plusModels = F.buildModels(allPlus, open, realCtx);
  const RH = F.forecastHorizon([plusModels, realBase], realCtx.asOfMi);
  const a = F.summarize(plusModels, F.forecastMonths(plusModels, realCtx.asOfMi, RH), null);
  const b = F.summarize(realBase, F.forecastMonths(realBase, realCtx.asOfMi, RH), null);
  check(near(a.depreciableCost, b.depreciableCost * 1.1, 0.05), "saved +10% scenario raises total cost by exactly 10%");
}

console.log(`${open.length} open projects, ${saved.length} saved scenarios, forecast starts ${F.monthLabel(realCtx.asOfMi + 1)}`);
console.log(failed ? "FAILED" : "All forecast checks passed");
process.exit(failed ? 1 : 0);
