// Run with:  node test_cip_data.js
// Checks the fake CIP data is internally consistent and matches the subledger.
const fs = require("fs");

function readCsv(path) {
  const [head, ...lines] = fs.readFileSync(path, "utf8").trim().split(/\r?\n/);
  const h = head.split(",");
  return lines.map(l => Object.fromEntries(l.split(",").map((c, i) => [h[i], c])));
}

const cip = readCsv("data/cip_projects.csv");
const assets = readCsv("data/assets.csv");
let failed = false;
const fail = msg => { console.log("FAIL: " + msg); failed = true; };

const projects = {};
for (const r of cip) (projects[r.project_id] = projects[r.project_id] || []).push(r);

for (const [id, lines] of Object.entries(projects)) {
  const inSvc = lines[0].cip_in_service_date;
  const cls = lines[0].target_class;
  const total = lines.reduce((s, r) => s + Number(r.amount), 0);
  const created = assets.filter(a => a.cip_project_id === id);

  // project-level fields must be the same on every cost line
  if (lines.some(r => r.cip_in_service_date !== inSvc || r.target_class !== cls)) fail(`${id}: inconsistent project fields`);

  if (inSvc) {
    // completed: exactly one subledger asset, same cost, class and in-service date
    if (created.length !== 1) { fail(`${id}: expected 1 subledger asset, found ${created.length}`); continue; }
    const a = created[0];
    if (Math.abs(Number(a.cost) - total) > 0.01) fail(`${id}: asset cost ${a.cost} != CIP total ${total.toFixed(2)}`);
    if (a.asset_class !== cls) fail(`${id}: asset class mismatch`);
    if (a.in_service_date !== inSvc) fail(`${id}: in-service date mismatch`);
    // no cost may land after the project is placed in service
    if (lines.some(r => r.cost_date >= inSvc)) fail(`${id}: cost dated on/after in-service date`);
  } else if (created.length !== 0) {
    // open: still in the CIP balance, so no subledger asset yet
    fail(`${id}: open project should not have a subledger asset`);
  }
  console.log(`${id}: ${inSvc ? "in service " + inSvc : "OPEN"}  cost $${total.toFixed(0)}  (${lines.length} lines)`);
}

// Every subledger asset that points at a project must point at a real one
for (const a of assets) if (a.cip_project_id && !projects[a.cip_project_id]) fail(`${a.asset_id}: unknown project ${a.cip_project_id}`);

// ---- CIP roll-forward (calc.js) ----
const { parseCsv, parseCipCsv, cipRollForward } = require("./calc.js");
const cipLines = parseCipCsv(fs.readFileSync("data/cip_projects.csv", "utf8"));
const subledger = parseCsv(fs.readFileSync("data/assets.csv", "utf8"));
const years = subledger.map(a => Math.floor(a.inMi / 12));
const FIRST_YEAR = Math.min(...years), LAST_YEAR = Math.max(...years);
const results = {};
for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
  const r = (results[year] = cipRollForward(cipLines, subledger, year));
  const t = r.total;
  // Ending = Beginning + Spend - Transfers to in service
  if (Math.abs(t.end - (t.beg + t.spend - t.transfers)) > 0.01) fail(`${year}: CIP does not foot`);
  if (!r.balanceTies) fail(`${year}: CIP ending balance != costs to date on open projects`);
  if (!r.transfersTie) fail(`${year}: CIP transfers != subledger assets created from CIP`);
  if (r.rows.some(p => p.end < -0.01)) fail(`${year}: negative CIP balance`);
  if (year > FIRST_YEAR && Math.abs(results[year - 1].total.end - t.beg) > 0.01) fail(`${year}: beginning CIP != prior ending`);
  console.log(`${year}: CIP beg ${t.beg.toFixed(0)}  spend ${t.spend.toFixed(0)}  transfers ${t.transfers.toFixed(0)}  end ${t.end.toFixed(0)}`);
}

console.log(failed ? "FAILED" : "All CIP data checks passed");
process.exit(failed ? 1 : 0);
