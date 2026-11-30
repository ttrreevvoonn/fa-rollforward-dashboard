// forecast-ui.js - the "Forecast depreciation" tab.
// Pure math lives in forecast.js (and is tested there); this file only draws.

const ForecastUI = (() => {
  const F = {
    ALL: "All classes",
  };
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = n => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const money2 = n => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const compact = n => (Math.abs(n) >= 10000
    ? "$" + (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + "M" : (n / 1e3).toFixed(0) + "K")
    : "$" + Math.round(n).toLocaleString("en-US"));

  const TYPE_LABEL = { cost_pct: "Cost change (%)", delay_months: "In-service delay (months)", life_months: "Useful life (months)" };
  const TYPE_UNIT = { cost_pct: "% (10 = +10%)", delay_months: "months (negative = earlier)", life_months: "months" };

  let st = null; // all state for the tab

  function init(assets, cipLines, savedScenarios) {
    const root = $("tab-forecast");
    const asOfMi = asOfMonth(cipLines, assets);
    const projects = openProjects(cipLines);
    const classes = [...new Set([...assets.map(a => a.cls), ...cipLines.map(l => l.cls)])].sort();
    st = {
      assets, cipLines, projects, classes,
      ctx: { asOfMi, classLife: classLifes(assets) },
      repoScenarios: savedScenarios.map(s => JSON.parse(JSON.stringify(s))),
      localScenarios: [],
      current: blank(),
      horizon: 60,
      view: "", // "" = whole portfolio, otherwise a project id
      existingCache: {},
    };
    if (!cipLines.length || !Number.isFinite(asOfMi)) {
      root.innerHTML = `<div class="card"><h2>Forecast depreciation</h2><div class="legend">Load a CIP file (data/cip_projects.csv) to use the forecast.</div></div>`;
      return;
    }
    if (!projects.length) {
      root.innerHTML = `<div class="card"><h2>Forecast depreciation</h2><div class="legend">There are no open CIP projects to forecast: every project has been placed in service.</div></div>`;
      return;
    }
    build(root);
    renderScenarioSelect("");
    renderViewSelect();
    renderAdjustments();
    renderProjects();
    recalc();
  }

  const blank = () => ({ name: "", description: "", adjustments: [], projectOverrides: {} });
  const allScenarios = () => {
    const local = st.localScenarios.map(s => s.name);
    return [...st.repoScenarios.filter(s => !local.includes(s.name)), ...st.localScenarios];
  };

  // ---- page skeleton (built once) ----------------------------------------
  function build(root) {
    root.innerHTML = `
      <div class="legend fc-intro">Model depreciation expense for open CIP projects once they are placed in service.
        Straight-line, full-month convention (depreciation starts the month placed in service). All data is fake.
        Use <b>View</b> to look at the whole portfolio or one CIP project; scenario levers apply to every project either way.</div>
      <div class="bar" id="fc-bar">
        <label>Scenario: <select id="fc-scenario"></select></label>
        <label>View: <select id="fc-view"></select></label>
        <label>Horizon: <select id="fc-horizon">
          <option value="12">1 year</option><option value="36">3 years</option>
          <option value="60" selected>5 years</option><option value="120">10 years</option></select></label>
        <span class="fc-asof" id="fc-asof"></span>
        <span class="fc-spacer"></span>
        <button class="btn" id="fc-reset" type="button">Reset to base case</button>
        <button class="btn primary" id="fc-save" type="button">Save scenario...</button>
      </div>

      <div class="card">
        <h2>Scenario levers</h2>
        <div class="fc-fields">
          <label>Scenario name <input id="fc-name" type="text" maxlength="60" placeholder="e.g. Leasehold +10% cost"></label>
          <label>Description <input id="fc-desc" type="text" maxlength="160" placeholder="What does this scenario assume?"></label>
        </div>
        <table id="fc-adj"></table>
        <button class="btn" id="fc-add-adj" type="button">+ Add adjustment</button>
        <div class="legend" style="margin-top:8px">Adjustments apply to every open project in the chosen class (or all classes).
          Cost changes compound; a class useful life beats an "All classes" life.</div>
      </div>

      <div class="card">
        <h2>Open CIP project assumptions</h2>
        <div class="legend">Edit a project's forecast final cost or in-service month to override the default. Defaults: final cost =
          cost to date; in service = 6 months after the last cost month. The right-hand columns show the result after the scenario levers.</div>
        <table id="fc-proj"></table>
      </div>

      <div class="tiles" id="fc-tiles"></div>

      <div class="card">
        <h2 id="fc-chart-title">Monthly depreciation expense</h2>
        <div class="legend" id="fc-legend"></div>
        <div class="fc-wrap"><div class="fc-chart" id="fc-chart"></div><div class="fc-tip" id="fc-tip" hidden></div></div>
      </div>

      <div class="card">
        <h2 id="fc-annual-title">Annual depreciation expense</h2>
        <table id="fc-annual"></table>
      </div>

      <div class="card">
        <h2 id="fc-sched-title">Depreciation schedule by project</h2>
        <button class="btn" id="fc-csv-sched" type="button">Download schedule (CSV)</button>
        <table id="fc-sched" style="margin-top:10px"></table>
      </div>

      <div class="card">
        <details><summary>Monthly schedule (table view)</summary>
          <button class="btn" id="fc-csv-month" type="button" style="margin:10px 0">Download monthly schedule (CSV)</button>
          <table id="fc-monthly"></table>
        </details>
      </div>

      <div class="card" id="fc-save-card" hidden>
        <h2>Save this scenario</h2>
        <div id="fc-save-msg" class="legend"></div>
        <textarea id="fc-json" readonly rows="10"></textarea>
        <div class="fc-actions">
          <button class="btn" id="fc-copy" type="button">Copy JSON</button>
          <button class="btn" id="fc-download" type="button">Download scenarios.json</button>
          <a id="fc-gh" target="_blank" rel="noopener" hidden>Open data/scenarios.json on GitHub</a>
        </div>
        <ol class="legend" style="margin:10px 0 0 18px;padding:0">
          <li>This page can't write to the repository itself, so a saved scenario is kept in this browser tab until you share it.</li>
          <li>To share it with everyone: copy the JSON above, open <b>data/scenarios.json</b> on GitHub, paste over the file, and commit (a pull request is best).</li>
          <li>Once it is committed and the page republishes, the scenario shows up in everyone's Scenario list.</li>
        </ol>
      </div>`;

    $("fc-scenario").onchange = e => selectScenario(e.target.value);
    $("fc-horizon").onchange = e => { st.horizon = Number(e.target.value); recalc(); };
    $("fc-view").onchange = e => { st.view = e.target.value; renderProjects(); recalc(); };
    $("fc-reset").onclick = () => { renderScenarioSelect(""); selectScenario(""); };
    $("fc-name").oninput = e => { st.current.name = e.target.value; };
    $("fc-desc").oninput = e => { st.current.description = e.target.value; };
    $("fc-add-adj").onclick = () => {
      st.current.adjustments.push({ type: "cost_pct", scope: F.ALL, value: 10 });
      renderAdjustments(); recalc();
    };
    $("fc-save").onclick = saveScenario;
    $("fc-csv-sched").onclick = () => download("cip-depreciation-schedule.csv", currentOutputs().scheduleCsvText);
    $("fc-csv-month").onclick = () => download("cip-monthly-depreciation.csv", currentOutputs().monthlyCsvText);
    $("fc-copy").onclick = () => {
      const t = $("fc-json").value;
      try { navigator.clipboard.writeText(t).then(() => flash($("fc-copy"), "Copied!"), () => selectText()); } catch (e) { selectText(); }
    };
    $("fc-download").onclick = () => download("scenarios.json", $("fc-json").value, "application/json");
    const m = location.hostname.match(/^([^.]+)\.github\.io$/);
    const repo = location.pathname.split("/")[1];
    if (m && repo) {
      const a = $("fc-gh");
      a.href = `https://github.com/${m[1]}/${repo}/edit/main/data/scenarios.json`;
      a.hidden = false;
    }
  }

  function flash(btn, text) { const old = btn.textContent; btn.textContent = text; setTimeout(() => (btn.textContent = old), 1500); }
  function selectText() { const t = $("fc-json"); t.focus(); t.select(); }
  function download(name, text, type = "text/csv") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---- view picker: whole portfolio or one CIP project ----------------------
  function renderViewSelect() {
    $("fc-view").innerHTML = `<option value="">All open projects (portfolio)</option>` +
      st.projects.map(p => `<option value="${esc(p.pid)}">${esc(p.pid)} - ${esc(p.name)}</option>`).join("");
    $("fc-view").value = st.view;
  }
  const viewProject = () => st.projects.find(p => p.pid === st.view) || null;
  const projColor = i => `var(--series-${i + 1})`;

  // The things the chart and tables break the expense into: one series per
  // project in the portfolio view, or just the chosen project. Color follows
  // the project (its position in the open-project list), never its rank.
  function seriesFor() {
    const projs = st.projects, vp = viewProject();
    if (vp) {
      const i = projs.indexOf(vp);
      return [{ key: vp.pid, label: `${vp.pid} - ${vp.name}`, short: vp.pid, color: projColor(i), get: m => m.byPid[vp.pid] || 0 }];
    }
    const fold = projs.length > 8; // never invent a 9th color: fold the tail into "Other"
    const shown = fold ? projs.slice(0, 7) : projs;
    const list = shown.map((p, i) => ({ key: p.pid, label: `${p.pid} - ${p.name} (${p.cls})`, short: p.pid, color: projColor(i), get: m => m.byPid[p.pid] || 0 }));
    if (fold) {
      const rest = projs.slice(7).map(p => p.pid);
      list.push({ key: "Other", label: "Other projects", short: "Other", color: "#9aa1ab", get: m => rest.reduce((s, id) => s + (m.byPid[id] || 0), 0) });
    }
    return list;
  }

  // ---- scenario picker / editor ------------------------------------------
  function renderScenarioSelect(selected) {
    const repoNames = st.repoScenarios.map(s => s.name);
    $("fc-scenario").innerHTML = `<option value="">Base case (no changes)</option>` +
      allScenarios().map(s => {
        const local = st.localScenarios.some(l => l.name === s.name);
        const inRepo = repoNames.includes(s.name);
        return `<option value="${esc(s.name)}">${esc(s.name)}${local && !inRepo ? " (not in repo yet)" : local ? " (edited, not in repo yet)" : ""}</option>`;
      }).join("");
    $("fc-scenario").value = selected;
  }

  function selectScenario(name) {
    const found = allScenarios().find(s => s.name === name);
    st.current = found ? JSON.parse(JSON.stringify(found)) : blank();
    st.current.adjustments = st.current.adjustments || [];
    st.current.projectOverrides = st.current.projectOverrides || {};
    $("fc-name").value = st.current.name || "";
    $("fc-desc").value = st.current.description || "";
    $("fc-save-card").hidden = true;
    renderAdjustments(); renderProjects(); recalc();
  }

  function renderAdjustments() {
    const adjs = st.current.adjustments;
    const scopes = [F.ALL, ...st.classes];
    $("fc-adj").innerHTML = adjs.length
      ? `<tr><th style="text-align:left">Lever</th><th style="text-align:left">Applies to</th><th style="text-align:left">Value</th><th></th></tr>` +
        adjs.map((a, i) => `<tr data-i="${i}">
          <td style="text-align:left"><select class="adj-type">${Object.entries(TYPE_LABEL).map(([k, l]) => `<option value="${k}"${a.type === k ? " selected" : ""}>${l}</option>`).join("")}</select></td>
          <td style="text-align:left"><select class="adj-scope">${scopes.map(c => `<option${a.scope === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></td>
          <td style="text-align:left"><input class="adj-value" type="number" step="any" value="${esc(a.value)}"> <span class="adj-unit">${TYPE_UNIT[a.type]}</span></td>
          <td><button class="btn" type="button" data-remove="${i}">Remove</button></td></tr>`).join("")
      : `<tr><td style="text-align:left;color:var(--muted)">No adjustments: this is the base case. Add one to model a change.</td></tr>`;
    $("fc-adj").querySelectorAll("tr[data-i]").forEach(tr => {
      const i = Number(tr.dataset.i);
      tr.querySelector(".adj-type").onchange = e => {
        st.current.adjustments[i].type = e.target.value;
        tr.querySelector(".adj-unit").textContent = TYPE_UNIT[e.target.value];
        recalc();
      };
      tr.querySelector(".adj-scope").onchange = e => { st.current.adjustments[i].scope = e.target.value; recalc(); };
      tr.querySelector(".adj-value").oninput = e => {
        const v = e.target.value === "" ? NaN : Number(e.target.value);
        st.current.adjustments[i].value = v;
        recalc();
      };
      tr.querySelector("[data-remove]").onclick = () => { st.current.adjustments.splice(i, 1); renderAdjustments(); recalc(); };
    });
  }

  const defaultMonthMi = p => Math.max(p.lastCostMi + DEFAULT_LEAD_MONTHS, st.ctx.asOfMi + 1);

  function renderProjects() {
    $("fc-proj").innerHTML =
      `<tr><th style="text-align:left">Project</th><th style="text-align:left">Target class</th><th>Cost to date</th>
        <th>Forecast final cost</th><th>In-service month</th>
        <th>Scenario cost</th><th>Life (months)</th><th>Scenario in service</th><th>Monthly depreciation</th></tr>` +
      st.projects.filter(p => !st.view || p.pid === st.view).map(p => {
        const o = st.current.projectOverrides[p.pid] || {};
        const cost = o.finalCost != null ? o.finalCost : p.costToDate;
        const month = o.inServiceMonth || monthLabel(defaultMonthMi(p));
        return `<tr data-pid="${esc(p.pid)}">
          <td style="text-align:left">${esc(p.pid)} - ${esc(p.name)}</td><td style="text-align:left">${esc(p.cls)}</td>
          <td>${money(p.costToDate)}</td>
          <td><input class="ov-cost" type="number" min="0" step="1000" value="${esc(cost)}"></td>
          <td><input class="ov-month" type="month" value="${esc(month)}" min="${monthLabel(st.ctx.asOfMi + 1)}"></td>
          <td class="eff-cost"></td><td class="eff-life"></td><td class="eff-month"></td><td class="eff-monthly"></td></tr>`;
      }).join("");
    $("fc-proj").querySelectorAll("tr[data-pid]").forEach(tr => {
      const p = st.projects.find(x => x.pid === tr.dataset.pid);
      const set = () => {
        const costTxt = tr.querySelector(".ov-cost").value, monthTxt = tr.querySelector(".ov-month").value;
        const o = {};
        if (costTxt !== "" && Number(costTxt) !== p.costToDate && Number(costTxt) >= 0) o.finalCost = Number(costTxt);
        if (/^\d{4}-\d{2}$/.test(monthTxt) && monthTxt !== monthLabel(defaultMonthMi(p))) o.inServiceMonth = monthTxt;
        if (Object.keys(o).length) st.current.projectOverrides[p.pid] = o; else delete st.current.projectOverrides[p.pid];
        recalc();
      };
      tr.querySelector(".ov-cost").oninput = set;
      tr.querySelector(".ov-month").onchange = set;
      tr.querySelector(".ov-month").oninput = set;
    });
  }

  // The scenario as it will be saved: only valid, non-empty parts
  function scenarioObject() {
    const adjustments = st.current.adjustments.filter(a => Number.isFinite(a.value));
    return {
      name: (st.current.name || "").trim(),
      description: (st.current.description || "").trim(),
      adjustments,
      projectOverrides: st.current.projectOverrides,
    };
  }

  // ---- calculate + draw -----------------------------------------------------
  let last = null;
  const currentOutputs = () => last;

  function recalc() {
    const H = st.horizon, asOf = st.ctx.asOfMi;
    const sc = scenarioObject();
    const vp = viewProject();
    // Scenario levers always apply to the whole scenario; the view only chooses what is shown.
    const allModels = buildModels(sc, st.projects, st.ctx);
    const models = filterModels(allModels, st.view);
    const baseModels = filterModels(buildModels(null, st.projects, st.ctx), st.view);
    const months = forecastMonths(models, asOf, H);
    const baseMonths = forecastMonths(baseModels, asOf, H);
    // Existing assets / total company only make sense for the whole portfolio
    if (!st.existingCache[H]) st.existingCache[H] = existingMonthly(st.assets, asOf, H);
    const existing = vp ? null : st.existingCache[H];
    const sum = summarize(models, months, existing);
    const baseSum = summarize(baseModels, baseMonths, existing);
    const annual = annualFromMonths(months), baseAnnual = annualFromMonths(baseMonths);
    const sched = projectSchedule(models, months, asOf);
    const years = annual.map(y => y.year);

    const series = seriesFor().filter(s => months.some(m => s.get(m) > 0) || baseMonths.some(m => s.get(m) > 0));
    const scope = vp ? `${vp.pid} - ${vp.name}` : "all open CIP projects";
    const out = { sc, models, months, baseMonths, existing, sum, baseSum, annual, baseAnnual, sched, years, series, scope, single: !!vp };
    out.scheduleCsvText = scheduleCsv(sched, years);
    out.monthlyCsvText = monthlyCsv(months, baseMonths, existing, series);
    last = out;

    $("fc-asof").textContent = `Data through ${monthLabel(asOf)} - forecast starts ${monthLabel(asOf + 1)}`;
    $("fc-chart-title").textContent = `Monthly depreciation expense - ${scope}`;
    $("fc-annual-title").textContent = `Annual depreciation expense - ${scope}`;
    $("fc-sched-title").textContent = vp ? "Depreciation schedule - " + scope : "Depreciation schedule by project";
    drawEffective(allModels);
    drawTiles(sum, baseSum, !vp);
    drawChart(out);
    drawAnnual(out);
    drawSchedule(out);
    drawMonthly(out);
  }

  function drawEffective(models) {
    $("fc-proj").querySelectorAll("tr[data-pid]").forEach(tr => {
      const m = models.find(x => x.pid === tr.dataset.pid);
      if (!m) return;
      tr.querySelector(".eff-cost").textContent = money(m.finalCost);
      tr.querySelector(".eff-life").textContent = m.life;
      tr.querySelector(".eff-month").textContent = monthLabel(m.inServiceMi);
      tr.querySelector(".eff-monthly").textContent = money(m.monthly);
    });
  }

  function delta(v, b, unit) {
    const d = v - b;
    if (Math.abs(d) < 0.005) return "No change vs base case";
    const pct = b ? ` (${d > 0 ? "+" : ""}${(d / b * 100).toFixed(1)}%)` : "";
    const amt = unit === "months" ? `${d > 0 ? "+" : "-"}${Math.abs(d).toFixed(1)} months` : `${d > 0 ? "+" : "-"}${money(Math.abs(d))}`;
    return `${d > 0 ? "▲" : "▼"} ${amt}${pct} vs base case`;
  }

  function drawTiles(s, b, showCompany) {
    const t = (label, v, bv, fmtFn, sub, unit) => `<div class="tile"><div class="label">${label}</div>
      <div class="value">${fmtFn(v)}</div><div class="delta">${sub ? esc(sub) + " &middot; " : ""}${delta(v, bv, unit)}</div></div>`;
    $("fc-tiles").innerHTML = [
      t("CIP depreciation, next 12 months", s.next12, b.next12, money),
      t("Peak monthly expense", s.peakMonthly, b.peakMonthly, money, s.peakMonth ? "first at " + s.peakMonth : ""),
      t("Annual run-rate at peak", s.annualRunRate, b.annualRunRate, money),
      t("Total depreciable cost", s.depreciableCost, b.depreciableCost, money),
      t("Accumulated depreciation at horizon end", s.accumAtEnd, b.accumAtEnd, money, (s.pctDepreciated * 100).toFixed(1) + "% of cost"),
      t("Net book value at horizon end", s.nbvAtEnd, b.nbvAtEnd, money),
      t("Weighted average useful life", s.weightedLife, b.weightedLife, v => v.toFixed(0) + " mo", (s.weightedLife / 12).toFixed(1) + " years", "months"),
      ...(showCompany ? [t("Company depreciation, next 12 months", s.companyNext12, b.companyNext12, money, "includes existing assets")] : []),
    ].join("");
  }

  // ---- chart ---------------------------------------------------------------

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  function roundedTop(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h));
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  function drawChart(out) {
    const { months, baseMonths, series } = out;
    $("fc-legend").innerHTML = series.map(s => `<span class="fc-key"><span class="sw" style="background:${s.color}"></span>${esc(s.label)}</span>`).join("") +
      `<span class="fc-key"><span class="ln"></span>Base case total</span>`;
    const W = 960, H = 320, L = 62, R = 14, T = 12, B = 34;
    const pw = W - L - R, ph = H - T - B, n = months.length;
    const maxV = niceMax(Math.max(1, ...months.map(m => m.total), ...baseMonths.map(m => m.total)));
    const y = v => T + ph - (v / maxV) * ph;
    const slot = pw / n, bw = Math.max(2, Math.min(24, slot - 2));
    let g = "";
    for (let i = 0; i <= 4; i++) {
      const v = maxV * i / 4, yy = y(v);
      g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="tick" x="${L - 8}" y="${yy + 4}" text-anchor="end">${compact(v)}</text>`;
    }
    g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}"/>`;
    let bars = "", xt = "";
    months.forEach((m, i) => {
      const cx = L + slot * i + slot / 2, x = cx - bw / 2;
      let acc = 0;
      const segs = series.filter(s => s.get(m) > 0);
      segs.forEach((s, k) => {
        const v = s.get(m), h0 = (v / maxV) * ph;
        const top = y(acc + v), h = Math.max(0, h0 - 2); // 2px surface gap between segments
        const isTop = k === segs.length - 1;
        if (h > 0.5) {
          bars += isTop && bw >= 6
            ? `<path d="${roundedTop(x, top, bw, h, 4)}" fill="${s.color}"/>`
            : `<rect x="${x}" y="${top}" width="${bw}" height="${h}" fill="${s.color}"/>`;
        }
        acc += v;
      });
      const showLabel = n <= 24 ? i % 3 === 0 : (m.mi % 12 === 0);
      if (showLabel) xt += `<text class="tick" x="${cx}" y="${H - 12}" text-anchor="middle">${n <= 24 ? m.label : m.year}</text>`;
    });
    // base case drawn as a step line: each month is flat across its own slot
    const step = baseMonths.map((m, i) => (i === 0 ? `M${L},${y(m.total)}` : `V${y(m.total)}`) + `H${L + slot * (i + 1)}`).join("");
    const hits = months.map((m, i) => `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}" fill="transparent"/>`).join("");
    $("fc-chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly CIP depreciation expense by project, with the base case total as a line">
      ${g}${bars}<path class="baseline-total" d="${step}" fill="none"/><line id="fc-cross" class="cross" y1="${T}" y2="${T + ph}" x1="0" x2="0" visibility="hidden"/>${xt}${hits}</svg>`;

    const tip = $("fc-tip"), wrap = $("fc-chart").parentElement, cross = $("fc-cross");
    const show = (i, ev) => {
      const m = months[i], b = baseMonths[i];
      const cx = L + slot * i + slot / 2;
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      tip.replaceChildren();
      const head = document.createElement("div"); head.className = "tip-head"; head.textContent = m.label; tip.appendChild(head);
      const row = (key, label, value, strong) => {
        const r = document.createElement("div"); r.className = "tip-row";
        const k = document.createElement("span"); k.className = key ? "tip-key" : "tip-nokey"; if (key) k.style.background = key;
        const v = document.createElement("span"); v.className = strong ? "tip-val strong" : "tip-val"; v.textContent = value;
        const l = document.createElement("span"); l.className = "tip-label"; l.textContent = label;
        r.append(k, v, l); tip.appendChild(r);
      };
      series.filter(s => s.get(m) > 0).forEach(s => row(s.color, s.label, money2(s.get(m))));
      row(null, "Scenario total", money2(m.total), true);
      row(null, "Base case total", money2(b.total));
      const d = m.total - b.total;
      row(null, "Variance vs base", (d >= 0 ? "+" : "-") + money2(Math.abs(d)));
      tip.hidden = false;
      const rect = wrap.getBoundingClientRect();
      let left = ev.clientX - rect.left + 14;
      if (left + tip.offsetWidth > rect.width) left = ev.clientX - rect.left - tip.offsetWidth - 14;
      tip.style.left = Math.max(0, left) + "px";
      tip.style.top = Math.max(0, Math.min(ev.clientY - rect.top - 10, rect.height - tip.offsetHeight)) + "px";
    };
    $("fc-chart").querySelectorAll(".hit").forEach(h => {
      h.onpointermove = ev => show(Number(h.dataset.i), ev);
    });
    $("fc-chart").querySelector("svg").onpointerleave = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  }

  // ---- tables --------------------------------------------------------------
  function drawAnnual(out) {
    const { annual, baseAnnual, existing, months, series, single } = out;
    // existing assets by year (portfolio view only)
    const exByYear = {};
    if (existing) months.forEach((m, i) => { exByYear[m.year] = (exByYear[m.year] || 0) + existing[i]; });
    const tot = { ser: {}, s: 0, b: 0, e: 0 };
    const rows = annual.map((y, i) => {
      const base = baseAnnual[i].total, ex = exByYear[y.year] || 0;
      series.forEach(s => (tot.ser[s.key] = (tot.ser[s.key] || 0) + s.get(y)));
      tot.s += y.total; tot.b += base; tot.e += ex;
      return `<tr><td>${y.year}</td><td>${y.months}</td>${series.map(s => `<td>${money(s.get(y))}</td>`).join("")}
        <td><b>${money(y.total)}</b></td><td>${money(base)}</td><td>${varCell(y.total - base)}</td>
        ${existing ? `<td>${money(ex)}</td><td>${money(y.total + ex)}</td>` : ""}</tr>`;
    });
    const head = series.map(s => `<th>${esc(s.short)}</th>`).join("");
    $("fc-annual").innerHTML = `<tr><th>Year</th><th>Months</th>${head}
      <th>CIP total</th><th>Base case</th><th>Variance</th>${existing ? "<th>Existing assets</th><th>Total company</th>" : ""}</tr>` + rows.join("") +
      `<tr class="total"><td>Total</td><td></td>${series.map(s => `<td>${money(tot.ser[s.key] || 0)}</td>`).join("")}
        <td>${money(tot.s)}</td><td>${money(tot.b)}</td><td>${varCell(tot.s - tot.b)}</td>${existing ? `<td>${money(tot.e)}</td><td>${money(tot.s + tot.e)}</td>` : ""}</tr>`;
  }
  const varCell = d => Math.abs(d) < 0.5 ? "-" : (d > 0 ? "+" : "-") + money(Math.abs(d));

  function drawSchedule(out) {
    const { sched, years } = out;
    const totals = {}; let tc = 0, tm = 0, ta = 0, tn = 0;
    const rows = sched.map(r => {
      years.forEach(y => (totals[y] = (totals[y] || 0) + (r.perYear[y] || 0)));
      tc += r.finalCost; tm += r.monthly; ta += r.accumAtEnd; tn += r.nbvAtEnd;
      return `<tr><td>${esc(r.pid)} - ${esc(r.name)}</td><td style="text-align:left">${esc(r.cls)}</td><td>${money(r.finalCost)}</td><td>${r.life}</td>
        <td>${r.inService}</td><td>${money(r.monthly)}</td>${years.map(y => `<td>${money(r.perYear[y] || 0)}</td>`).join("")}
        <td>${money(r.accumAtEnd)}</td><td>${money(r.nbvAtEnd)}</td><td>${r.lastDepMonth}</td></tr>`;
    });
    $("fc-sched").innerHTML = `<tr><th>Project</th><th style="text-align:left">Class</th><th>Forecast cost</th><th>Life (mo)</th><th>In service</th><th>Monthly</th>
      ${years.map(y => `<th>${y}</th>`).join("")}<th>Accum. at horizon end</th><th>NBV at horizon end</th><th>Last depreciation month</th></tr>` + rows.join("") +
      (sched.length > 1 ? `<tr class="total"><td>Total</td><td></td><td>${money(tc)}</td><td></td><td></td><td>${money(tm)}</td>${years.map(y => `<td>${money(totals[y] || 0)}</td>`).join("")}
        <td>${money(ta)}</td><td>${money(tn)}</td><td></td></tr>` : "");
  }

  function drawMonthly(out) {
    const { months, baseMonths, existing, series } = out;
    let cum = 0;
    $("fc-monthly").innerHTML = `<tr><th>Month</th>${series.map(s => `<th>${esc(s.short)}</th>`).join("")}<th>CIP total</th><th>Base case</th><th>Variance</th>
      ${existing ? "<th>Existing assets</th><th>Total company</th>" : ""}<th>Cumulative CIP</th></tr>` +
      months.map((m, i) => { cum += m.total;
        return `<tr><td>${m.label}</td>${series.map(s => `<td>${money(s.get(m))}</td>`).join("")}<td><b>${money(m.total)}</b></td>
          <td>${money(baseMonths[i].total)}</td><td>${varCell(m.total - baseMonths[i].total)}</td>
          ${existing ? `<td>${money(existing[i])}</td><td>${money(m.total + existing[i])}</td>` : ""}<td>${money(cum)}</td></tr>`; }).join("");
  }

  // ---- saving ---------------------------------------------------------------
  function saveScenario() {
    const sc = scenarioObject();
    const errs = validateScenario(sc, st.classes);
    const msg = $("fc-save-msg");
    $("fc-save-card").hidden = false;
    if (errs.length) {
      msg.textContent = "Fix this before saving: " + errs.join("; ");
      msg.className = "legend bad-text";
      $("fc-json").value = "";
      return;
    }
    // keep a clean copy (no empty overrides) in this browser tab
    const clean = JSON.parse(JSON.stringify(sc));
    if (!clean.description) delete clean.description;
    st.localScenarios = st.localScenarios.filter(s => s.name !== clean.name);
    st.localScenarios.push(clean);
    renderScenarioSelect(clean.name);
    msg.className = "legend";
    msg.textContent = `"${clean.name}" is saved in this browser tab. The JSON below is the full scenarios file including it.`;
    $("fc-json").value = scenariosToJson(allScenarios());
  }

  return { init };
})();
