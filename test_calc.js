// Run with:  node test_calc.js
// Checks that the roll-forward ties to the asset register for every year.
const fs = require("fs");
const { parseCsv, rollForward, topAdditions } = require("./calc.js");

const assets = parseCsv(fs.readFileSync("data/assets.csv", "utf8"));
let failed = false;
// Check every year that has data (the scheduled update can add new years)
const years = assets.map(a => Math.floor(a.inMi / 12));
const FIRST_YEAR = Math.min(...years), LAST_YEAR = Math.max(...years);

for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
  const { total, tiesOut } = rollForward(assets, year);
  const cost = total.begCost + total.additions - total.disposals;
  console.log(
    `${year}: end cost ${total.endCost.toFixed(0)}  end A/D ${total.endAD.toFixed(0)}  ` +
    `NBV ${total.nbv.toFixed(0)}  ties out: ${tiesOut}`
  );
  if (!tiesOut || Math.abs(cost - total.endCost) > 0.01) failed = true;
}

// Every class must tie out on its own, not just the total
for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
  for (const r of rollForward(assets, year).rows) {
    if (!r.tiesOut) {
      console.log(`${year}: ${r.cls} does not tie out`);
      failed = true;
    }
  }
}

// Top 10 additions: right year, sorted largest first, max 10, matches Additions
for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
  for (const cls of ["All classes", ...new Set(assets.map(a => a.cls))]) {
    const top = topAdditions(assets, year, cls, 10);
    const pool = assets.filter(a => Math.floor(a.inMi / 12) === year && (cls === "All classes" || a.cls === cls));
    const sorted = top.every((a, i) => i === 0 || top[i - 1].cost >= a.cost);
    const expectedLen = Math.min(10, pool.length);
    const biggest = pool.length ? Math.max(...pool.map(a => a.cost)) : 0;
    if (!sorted || top.length !== expectedLen || (top.length && top[0].cost !== biggest) ||
        top.some(a => Math.floor(a.inMi / 12) !== year || (cls !== "All classes" && a.cls !== cls))) {
      console.log(`${year} ${cls}: top additions list is wrong`);
      failed = true;
    }
  }
}
// With all classes, the top-10 list can never exceed the year's total additions
for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
  const sum = topAdditions(assets, year, "All classes", 10).reduce((s, a) => s + a.cost, 0);
  if (sum > rollForward(assets, year).total.additions + 0.01) {
    console.log(`${year}: top 10 additions exceed total additions`);
    failed = true;
  }
}

// Beginning balance of year N must equal ending balance of year N-1
for (let year = FIRST_YEAR + 1; year <= LAST_YEAR; year++) {
  const prev = rollForward(assets, year - 1).total;
  const cur = rollForward(assets, year).total;
  if (Math.abs(prev.endCost - cur.begCost) > 0.01 || Math.abs(prev.endAD - cur.begAD) > 0.01) {
    console.log(`${year}: beginning balance does not match prior year ending`);
    failed = true;
  }
}

// Useful-life policy: Computer Equipment moved from 36 to 72 months, but only
// for assets placed in service in 2025 or later. Older assets (including any
// already fully depreciated) must keep 36 months.
for (const a of assets) {
  if (a.cls !== "Computer Equipment") continue;
  const expected = Math.floor(a.inMi / 12) >= 2025 ? 72 : 36;
  if (a.life !== expected) {
    console.log(`${a.id}: useful life ${a.life}, expected ${expected}`);
    failed = true;
  }
}

console.log(failed ? "FAILED" : "All checks passed");
process.exit(failed ? 1 : 0);
