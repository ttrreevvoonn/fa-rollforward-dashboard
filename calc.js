// calc.js - the accounting logic, kept separate from the page so it can be
// reviewed and tested on its own.
//
// Conventions (simple on purpose, change them in a branch to practice!):
//  - Straight-line depreciation, full-month convention:
//    depreciation starts in the month the asset is placed in service
//    and includes the month of disposal.
//  - Assets stay on the books at cost after being fully depreciated
//    until they are disposed.

function monthIndex(isoDate) {
  // "2024-03-01" -> a single number so months are easy to compare
  const [y, m] = isoDate.split("-").map(Number);
  return y * 12 + (m - 1);
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const cells = line.split(",");
    const row = {};
    headers.forEach((h, i) => (row[h] = (cells[i] || "").trim()));
    return {
      id: row.asset_id,
      description: row.description,
      cls: row.asset_class,
      cost: Number(row.cost),
      inMi: monthIndex(row.in_service_date),
      life: Number(row.useful_life_months),
      cipId: row.cip_project_id || null, // set when the asset was created from a CIP project
      dispMi: row.disposal_date ? monthIndex(row.disposal_date) : null,
    };
  });
}

// Accumulated depreciation on an asset as of a month (stops at disposal)
function accum(a, asOfMi) {
  const end = a.dispMi !== null ? Math.min(asOfMi, a.dispMi) : asOfMi;
  const months = Math.max(0, Math.min(a.life, end - a.inMi + 1));
  return (a.cost / a.life) * months;
}

// Is the asset on the books at the end of a given month?
function onBooks(a, asOfMi) {
  return a.inMi <= asOfMi && (a.dispMi === null || a.dispMi > asOfMi);
}

function rollForward(assets, year) {
  const begMi = (year - 1) * 12 + 11; // Dec of prior year
  const endMi = year * 12 + 11;       // Dec of this year
  const inYear = mi => mi >= year * 12 && mi <= endMi;

  const byClass = {};
  const get = cls =>
    (byClass[cls] = byClass[cls] || {
      cls, begCost: 0, additions: 0, disposals: 0, endCost: 0,
      begAD: 0, depExp: 0, dispAD: 0, endAD: 0, nbv: 0,
      checkCost: 0, checkAD: 0,
    });

  for (const a of assets) {
    const r = get(a.cls);

    // ---- Cost roll-forward ----
    if (onBooks(a, begMi)) r.begCost += a.cost;
    if (inYear(a.inMi)) r.additions += a.cost;
    if (a.dispMi !== null && inYear(a.dispMi)) r.disposals += a.cost;

    // ---- Accumulated depreciation roll-forward ----
    if (onBooks(a, begMi)) r.begAD += accum(a, begMi);
    const dispBeforeYear = a.dispMi !== null && a.dispMi < year * 12;
    if (!dispBeforeYear) r.depExp += accum(a, endMi) - accum(a, begMi);
    if (a.dispMi !== null && inYear(a.dispMi)) r.dispAD += accum(a, a.dispMi);

    // ---- Independent check: balance computed straight from the register ----
    if (onBooks(a, endMi)) {
      r.checkCost += a.cost;
      r.checkAD += accum(a, endMi);
    }
  }

  const rows = Object.values(byClass).sort((x, y) => x.cls.localeCompare(y.cls));
  for (const r of rows) {
    r.endCost = r.begCost + r.additions - r.disposals;
    r.endAD = r.begAD + r.depExp - r.dispAD;
    r.nbv = r.endCost - r.endAD;
    // Per-class tie-out against the balance built straight from the register
    r.tiesOut =
      Math.abs(r.endCost - r.checkCost) < 0.01 &&
      Math.abs(r.endAD - r.checkAD) < 0.01;
  }

  const total = rows.reduce((t, r) => {
    for (const k of Object.keys(r)) if (k !== "cls" && k !== "tiesOut") t[k] = (t[k] || 0) + r[k];
    return t;
  }, { cls: "Total" });

  // Tie-out: the roll-forward must equal the balance built from the register
  const tiesOut =
    Math.abs(total.endCost - total.checkCost) < 0.01 &&
    Math.abs(total.endAD - total.checkAD) < 0.01;

  return { rows, total, tiesOut };
}

// ---------------------------------------------------------------------------
// CIP (construction in progress)
//
// Costs sit in the CIP balance with NO depreciation. When a project is placed
// in service its total cost transfers out of CIP and a subledger asset is
// created in the target class (assets with a cipId).
//   Ending CIP = Beginning CIP + Spend - Transfers to in service
// ---------------------------------------------------------------------------
function parseCipCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const cells = line.split(",");
    const row = {};
    headers.forEach((h, i) => (row[h] = (cells[i] || "").trim()));
    return {
      pid: row.project_id,
      name: row.project_name,
      cls: row.target_class,
      costMi: monthIndex(row.cost_date),
      type: row.cost_type,
      amount: Number(row.amount),
      inSvcMi: row.cip_in_service_date ? monthIndex(row.cip_in_service_date) : null,
    };
  });
}

function cipRollForward(cipLines, assets, year) {
  const begMi = (year - 1) * 12 + 11; // Dec of prior year
  const endMi = year * 12 + 11;       // Dec of this year
  const inYear = mi => mi >= year * 12 && mi <= endMi;

  const byProject = {};
  for (const l of cipLines) {
    const p = (byProject[l.pid] = byProject[l.pid] || {
      pid: l.pid, name: l.name, cls: l.cls, inSvcMi: l.inSvcMi, lines: [],
    });
    p.lines.push(l);
  }

  const spentThrough = (p, mi) =>
    p.lines.reduce((s, l) => s + (l.costMi <= mi ? l.amount : 0), 0);

  const rows = [];
  let checkEnd = 0; // independent check: costs to date on projects still open
  for (const p of Object.values(byProject)) {
    const totalCost = spentThrough(p, Infinity);
    const transferredBy = mi => (p.inSvcMi !== null && p.inSvcMi <= mi ? totalCost : 0);

    const beg = spentThrough(p, begMi) - transferredBy(begMi);
    const spend = spentThrough(p, endMi) - spentThrough(p, begMi);
    const transfers = p.inSvcMi !== null && inYear(p.inSvcMi) ? totalCost : 0;
    const end = beg + spend - transfers;

    if (!(p.inSvcMi !== null && p.inSvcMi <= endMi)) checkEnd += spentThrough(p, endMi);

    if (beg === 0 && spend === 0 && transfers === 0 && end === 0) continue; // nothing this year
    rows.push({
      pid: p.pid, name: p.name, cls: p.cls, inSvcMi: p.inSvcMi,
      status: p.inSvcMi !== null && p.inSvcMi <= endMi ? "In service" : "Open",
      beg, spend, transfers, end,
    });
  }
  rows.sort((a, b) => a.pid.localeCompare(b.pid));

  const total = rows.reduce((t, r) => {
    t.beg += r.beg; t.spend += r.spend; t.transfers += r.transfers; t.end += r.end;
    return t;
  }, { pid: "", name: "Total CIP", cls: "", status: "", beg: 0, spend: 0, transfers: 0, end: 0 });

  // Subledger assets created from CIP in this year (must equal transfers out)
  const subledgerIn = assets
    .filter(a => a.cipId && Math.floor(a.inMi / 12) === year)
    .reduce((s, a) => s + a.cost, 0);

  const balanceTies = Math.abs(total.end - checkEnd) < 0.01;
  const transfersTie = Math.abs(total.transfers - subledgerIn) < 0.01;
  return { rows, total, checkEnd, subledgerIn, balanceTies, transfersTie, tiesOut: balanceTies && transfersTie };
}

// The largest additions (by cost) placed in service during a fiscal year.
// cls = "All classes" (or omitted) means every class. Ties sort by asset id.
function topAdditions(assets, year, cls, limit = 10) {
  return assets
    .filter(a => Math.floor(a.inMi / 12) === year)
    .filter(a => !cls || cls === "All classes" || a.cls === cls)
    .sort((x, y) => y.cost - x.cost || x.id.localeCompare(y.id))
    .slice(0, limit);
}

if (typeof module !== "undefined") {
  module.exports = { parseCsv, rollForward, topAdditions, parseCipCsv, cipRollForward, monthIndex, accum };
}
