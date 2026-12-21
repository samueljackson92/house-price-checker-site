// Page controller: load the model, read the form, predict and render the results.

import { Engine, daysToDate, expectedBeds, median, monthlyPayment } from "./engine.js";
import { FORM_DEFAULTS, clearState, loadState, readForm, saveState, toListing, writeForm } from "./form.js";
import { attachComparableEnergy, bandOf, ratingColour, renderEnergy } from "./energy.js";
import { titleCase } from "./text.js";

const C = { blue: "#257de0", blueLight: "#b6d5f8", blueDark: "#1757ac", orange: "#f47230", red: "#ec4647",
  grey: "#9c9c9c", green: "#00b894", up: "#1a9e6a" };
const TYPE_NAMES = { D: "Detached", S: "Semi-detached", T: "Terraced", F: "Flat / maisonette" };
const DATA = "data/";
const $ = (id) => document.getElementById(id);

const gbp = (v) => (v === null || v === undefined || Number.isNaN(v) ? "—" : "£" + Math.round(v).toLocaleString("en-GB"));
// EPC age bands are stored as their midpoints (see buildYearFromYear in engine.js)
const BUILD_BANDS = { 1880: "before 1900", 1914.5: "1900–1929", 1939.5: "1930–1949", 1958: "1950–1966", 1971: "1967–1975",
  1979: "1976–1982", 1986.5: "1983–1990", 1993: "1991–1995", 1999: "1996–2002", 2004.5: "2003–2006", 2009: "2007–2011" };
const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] || "");
const isNum = (v) => typeof v === "number" && !Number.isNaN(v);
const monthYear = (days) => daysToDate(days).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let engine = null;
let series = null;
let ctxStats = null;             // Oxfordshire-wide averages and percentiles for the local-context panel
let current = null;              // last result, for the mortgage panel
let homeChoice = "auto";         // "auto" | "none" | normalised address of the chosen home
let map = null;

// ---- start-up -------------------------------------------------------------------------------------------
async function init() {
  const form = $("listing");
  const saved = loadState();
  writeForm(form, { ...FORM_DEFAULTS, ...(saved ? saved.state : {}) });
  if (saved && saved.state.home) homeChoice = saved.state.home;
  form.addEventListener("submit", (e) => { e.preventDefault(); homeChoice = "auto"; run(); });
  for (const name of ["postcode", "house"]) form.elements[name].addEventListener("change", () => { homeChoice = "auto"; });
  $("clear").addEventListener("click", () => {
    form.reset();
    writeForm(form, FORM_DEFAULTS);
    clearState();
    homeChoice = "auto";
    $("results").hidden = true;
    $("copy").hidden = true;
    setStatus("");
  });
  $("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(location.href); setStatus("Link copied."); } catch { setStatus(location.href); }
  });
  $("home").addEventListener("change", (e) => { homeChoice = e.target.value; run(); });
  for (const id of ["rate", "deposit", "term"]) $(id).addEventListener("input", renderMortgage);
  document.querySelectorAll(".yr").forEach((el) => { el.textContent = new Date().getFullYear(); });

  try {
    engine = await Engine.create(async (p) => {
      const r = await fetch(DATA + p);
      if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
      return r.json();
    });
  } catch (e) {
    setStatus(`Couldn't load the model data (${e.message}).`, true);
    $("go").textContent = "Unavailable";
    return;
  }
  renderModelInfo();
  $("go").disabled = false;
  $("go").textContent = "Check the price";
  if (saved && saved.from === "link") run();
}

const salesFrom = () => (engine && engine.meta.sales_from ? engine.meta.sales_from.slice(0, 4) : "1995");

function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

function showFieldErrors(form, errors) {
  for (const el of form.querySelectorAll("[aria-invalid]")) el.removeAttribute("aria-invalid");
  const box = $("formError");
  if (!errors) { box.hidden = true; return; }
  for (const f of Object.keys(errors)) form.elements[f]?.setAttribute("aria-invalid", "true");
  box.textContent = Object.values(errors).join(" ");
  box.hidden = false;
}

// ---- main flow --------------------------------------------------------------------------------------------
async function run() {
  if (!engine) return;
  const form = $("listing");
  const raw = readForm(form);
  const { listing: L, errors } = toListing(raw);
  showFieldErrors(form, errors);
  if (errors) return;
  setStatus("Working it out…");
  $("go").disabled = true;
  try {
    const loc = await engine.locate(L.postcode);
    if (loc.error) {
      const msg = {
        invalid: "That doesn't look like a full postcode.",
        unknown: `${L.postcode} isn't in our data and couldn't be found on postcodes.io. Check it, or try a neighbour's postcode.`,
        outside: `${L.postcode} is outside the area this model covers (${engine.meta.region}: Cherwell, Oxford, `
          + "South Oxfordshire, Vale of White Horse and West Oxfordshire).",
      }[loc.error];
      setStatus(msg, true);
      $("results").hidden = true;
      return;
    }
    const homes = await engine.homesIn(loc.postcode);
    let idx = null;
    let guessed = false;
    if (homeChoice === "auto") {
      idx = engine.guessHome(homes, L.house, L.floorArea);
      guessed = idx !== null;
    } else if (homeChoice !== "none") {
      idx = homes.findIndex((h) => h.address === homeChoice);
      if (idx < 0) idx = null;
    }
    const home = idx === null ? null : homes[idx];
    renderPicker(homes, idx, loc, guessed);

    const { row, x, notes, sv } = await engine.buildRow(L, loc, home);
    const pr = engine.predict(x, loc, row.property_type);
    const comps = await attachComparableEnergy(engine, await engine.comparables(row, loc));
    if (!ctxStats) ctxStats = await fetch(DATA + "context.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    current = { L, loc, home, row, x, sv, notes, pr, comps, energy: null };
    saveState({ ...raw, home: homeChoice === "auto" ? "" : homeChoice });
    $("copy").hidden = false;
    $("results").hidden = false;
    render();
    setStatus("");
  } catch (e) {
    console.error(e);
    setStatus(`Something went wrong: ${e.message}`, true);
  } finally {
    $("go").disabled = false;
  }
}

// ---- rendering --------------------------------------------------------------------------------------------
function renderPicker(homes, idx, loc, guessed) {
  const sel = $("home");
  $("pickCard").hidden = false;
  if (!homes.length) {
    sel.innerHTML = '<option value="none">No homes recorded in this postcode</option>';
    sel.disabled = true;
    $("pickHint").textContent = `No Land Registry sales or energy certificates found in ${loc.postcode}, so only the listing's details are used.`;
    return;
  }
  sel.disabled = false;
  const opts = ['<option value="none">Not sure / none of these</option>'];
  homes.forEach((h, i) => {
    const bits = [titleCase(h.address)];
    if (h.epc && isNum(h.epc.floor_area)) bits.push(`${Math.round(h.epc.floor_area)} m²`);
    if (h.epc && h.epc.epc_rating) bits.push(`EPC ${h.epc.epc_rating}`);
    if (h.last) bits.push(`sold ${gbp(h.last.price)} in ${daysToDate(h.last.date).getUTCFullYear()}`);
    else bits.push("no recorded sale");
    opts.push(`<option value="${esc(h.address)}"${i === idx ? " selected" : ""}>${esc(bits.join(" · "))}</option>`);
  });
  sel.innerHTML = opts.join("");
  if (idx === null) sel.value = "none";
  const nSold = homes.filter((h) => !h.epcOnly).length;
  $("pickHint").textContent = `Sets floor area, EPC and previous sales. ${homes.length} home${homes.length > 1 ? "s" : ""} in ${loc.postcode}: `
    + `${nSold} sold since ${salesFrom()}, ${homes.length - nSold} known only from an energy certificate`
    + (guessed ? "; best match pre-selected." : ".");
}

function render() {
  const { L, loc, pr, notes, row, comps } = current;
  // flags
  const flags = [];
  if (L.shared) flags.push("<strong>Shared ownership</strong>: the advertised price is usually for a share; the model predicts the full value.");
  if (L.auction) flags.push("<strong>Auction</strong>: guide prices are often set low to attract bidders.");
  if (L.retirement) flags.push("<strong>Retirement property</strong>: these sell at a discount and are rare in the training data.");
  if (loc.via) flags.push(`${esc(loc.entered)} isn't in the Land Registry data yet, so the nearest known postcode, `
    + `<strong>${esc(loc.via.postcode)}</strong> (${Math.round(loc.via.dist * 1000)} m away), is used for location.`);
  $("flags").innerHTML = flags.map((f) => `<div class="flag">${f}</div>`).join("");

  // headline
  $("title").textContent = (L.address ? titleCase(L.address) + ", " : "") + loc.entered;
  $("linkOut").innerHTML = `${esc(L.subtypeLabel)} · ${L.beds} bed${L.baths ? ` · ${L.baths} bath` : ""}`
    + (L.link ? ` · <a href="${esc(L.link)}" target="_blank" rel="noopener noreferrer">View listing</a>` : "");
  $("mP50").textContent = gbp(pr.p50);
  $("mRange").textContent = `${gbp(pr.p10)} – ${gbp(pr.p90)}`;
  const gap = (L.price / pr.p50 - 1) * 100;
  $("mAsk").textContent = gbp(L.price);
  const g = $("mGap");
  g.textContent = `${Math.abs(gap).toFixed(1)}% ${gap > 0 ? "above" : "below"} predicted`;
  g.className = "delta " + (gap > 0 ? "up" : "down");
  const inside = pr.p10 <= L.price && L.price <= pr.p90;
  const v = $("verdict");
  v.innerHTML = `The asking price is <strong>${Math.abs(gap).toFixed(0)}% ${gap > 0 ? "above" : "below"}</strong> the model's estimate`
    + (inside ? " but within its 80% range." : ", outside its 80% range.");
  v.className = "verdict " + (gap <= 0 ? "good" : inside ? "warn" : "bad");

  const n = [];
  const warn = (title, body) => ({ warn: true, title, body });
  if (notes.imputedFloorArea) {
    n.push(warn("No floor area for this home", `Not in the listing or a matching EPC, so it's estimated at <strong>${Math.round(notes.imputedFloorArea.value)} m²</strong> `
      + `(${esc(notes.imputedFloorArea.desc)}). Floor area is the model's most important input: enter the real figure if the floorplan shows it.`));
  } else if (!isNum(row.floor_area)) {
    n.push(warn("No floor area for this home", "None is known and there are too few similar sales nearby to estimate one. Enter it from the floorplan for a better estimate."));
  }
  if (notes.imputedEpc) {
    const guessed = [!isNum(L.yearBuilt) && "build era", !L.epcRating && "energy rating", !L.builtForm && "built form"].filter(Boolean);
    const missing = [!isNum(L.yearBuilt) && "year built", !L.epcRating && "EPC rating"].filter(Boolean);
    const from = esc(notes.imputedEpc.replace(/^typical values from /, ""));
    n.push(warn("No EPC for this home", (guessed.length ? `Its ${andList(guessed)} ${guessed.length > 1 ? "are" : "is"} guessed from ${from}. ` : "")
      + (L.floorArea ? `Floor area uses the ${Math.round(L.floorArea)} m² you entered. ` : "")
      + "Pick the home above if you know which it is"
      + (missing.length ? `, or enter the ${andList(missing)} from the listing.` : ".")));
  }
  if (engine.meta.hpi.projected_months) {
    n.push(`Prices are in ${monthYear(engine.asOf)} money. The latest published house price index is for `
      + `${monthYear(Math.round(Date.parse(engine.meta.hpi.last_published) / 86400000))}; the last `
      + `${engine.meta.hpi.projected_months} month(s) are projected from the recent trend.`);
  }
  $("notes").innerHTML = n.map((t) => (t.warn
    ? `<div class="note warn" role="alert"><span class="icon" aria-hidden="true">⚠</span><div><strong>${t.title}.</strong> ${t.body}</div></div>`
    : `<div class="note">${t}</div>`)).join("");

  renderStrip(pr, L.price, comps);
  renderDrivers(pr);
  renderFeatureTable(pr);
  renderNotInModel(L);
  renderPrevSales();
  renderComps(comps, loc);
  renderContext(loc);
  const r5 = engine.meta.time_features.rate_5y;
  if (!$("rate").value) $("rate").value = isNum(r5) ? r5.toFixed(2) : "4.50";
  renderMortgage();
  renderRates(pr);
  renderHistory();
  const cur = current;
  renderEnergy($("energy"), { engine, home: cur.home, row: cur.row, L, loc, sv: cur.sv, pr })
    .then((e) => { if (current === cur) { cur.energy = e; renderMortgage(); renderComps(cur.comps, loc, false); } })
    .catch((e) => { console.error(e); $("energy").textContent = "Energy details unavailable."; });
}

function embed(id, spec) {
  if (!window.vegaEmbed) { $(id).textContent = "Charts unavailable (library failed to load)."; return; }
  const full = {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json", width: "container", autosize: { type: "fit", contains: "padding" },
    config: { view: { stroke: null }, axis: { labelFontSize: 11, titleFontSize: 11, titleColor: "#5d6573", labelColor: "#5d6573", gridColor: "#eef0f3" },
      legend: { labelFontSize: 11 }, font: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" },
    ...spec,
  };
  window.vegaEmbed("#" + id, full, { actions: false, renderer: "svg" }).catch((e) => { $(id).textContent = `Chart error: ${e.message}`; });
}

const moneyAxis = { format: "~s", labelExpr: "'£' + datum.label" };
const CAT_DOMAIN = ["Predicted", "Asking", "Comparable (today's £)"];
const CAT_RANGE = [C.blueDark, C.orange, C.grey];

function renderStrip(pr, asking, comps) {
  const layers = [
    { data: { values: [{ lo: pr.p10, hi: pr.p90 }] }, mark: { type: "bar", height: 26, color: C.blueLight, cornerRadius: 4 },
      encoding: { x: { field: "lo", type: "quantitative", title: null, scale: { zero: false, nice: true }, axis: moneyAxis },
        x2: { field: "hi" }, tooltip: [{ field: "lo", title: "10th pct", format: ",.0f" }, { field: "hi", title: "90th pct", format: ",.0f" }] } },
  ];
  if (comps.length) {
    layers.push({ data: { values: comps.map((c) => ({ v: c.priceToday, c: CAT_DOMAIN[2], a: titleCase(c.address), sold: c.price, d: monthYear(c.date) })) },
      mark: { type: "tick", thickness: 2, size: 16, opacity: 0.8 },
      encoding: { x: { field: "v", type: "quantitative" }, color: { field: "c", scale: { domain: CAT_DOMAIN, range: CAT_RANGE }, legend: null },
        tooltip: [{ field: "a", title: "Comparable" }, { field: "v", title: "Today's £", format: ",.0f" }, { field: "sold", title: "Sold for", format: ",.0f" }, { field: "d", title: "Sold" }] } });
  }
  layers.push({ data: { values: [{ v: pr.p50, c: "Predicted" }, { v: asking, c: "Asking" }] },
    mark: { type: "point", filled: true, size: 220, shape: "diamond", stroke: "white", strokeWidth: 2 },
    encoding: { x: { field: "v", type: "quantitative" }, color: { field: "c", scale: { domain: CAT_DOMAIN, range: CAT_RANGE }, legend: { title: null, orient: "top" } },
      tooltip: [{ field: "c", title: " " }, { field: "v", title: "£", format: ",.0f" }] } });
  embed("strip", { height: 70, layer: layers });
}

// Stacked bars: each group's bar is split into its features, green shades raising the estimate and red shades
// lowering it (darker = bigger). Small features are merged per group and direction; the dark diamond is the net effect.
function renderDrivers(pr) {
  const order = [...pr.groups].sort((a, b) => b.gbpEffect - a.gbpEffect).map((g) => g.group);
  const maxAbs = Math.max(...pr.contributions.map((c) => Math.abs(c.gbpEffect)), 1);
  const minShow = Math.max(250, 0.02 * maxAbs);
  const segs = [];
  const other = {};
  for (const c of pr.contributions) {
    if (!c.gbpEffect) continue;
    if (Math.abs(c.gbpEffect) >= minShow) {
      segs.push({ group: c.group, label: c.label, value: fmtValue(c.feature, c.value), gbp: c.gbpEffect, pct: c.pctEffect });
    } else {
      const k = `${c.group}|${c.gbpEffect > 0 ? "+" : "-"}`;
      other[k] = other[k] || { group: c.group, gbp: 0, n: 0 };
      other[k].gbp += c.gbpEffect;
      other[k].n += 1;
    }
  }
  for (const o of Object.values(other)) {
    segs.push({ group: o.group, label: `${o.n} smaller feature${o.n > 1 ? "s" : ""}`, value: "", gbp: o.gbp, pct: null });
  }
  for (const sg of segs) sg.abs = Math.abs(sg.gbp);
  const top = Math.max(...segs.map((sg) => sg.abs), 2);
  const net = pr.groups.map((g) => ({ group: g.group, gbp: g.gbpEffect, pct: g.pctEffect }));
  const y = { field: "group", type: "nominal", title: null, sort: order, axis: { labelLimit: 220 } };
  embed("drivers", {
    height: 34 * order.length + 10,
    layer: [
      { data: { values: segs }, mark: { type: "bar", height: 20, stroke: "white", strokeWidth: 1 },
        encoding: {
          y,
          x: { field: "gbp", type: "quantitative", stack: "zero", title: "Effect vs an average sale (£)", axis: { format: "~s" } },
          order: { field: "abs", sort: "descending" },
          color: { field: "gbp", type: "quantitative", legend: null,
            scale: { domain: [-top, -1, 1, top], range: ["#a3201f", "#f6b9b6", "#b9e3cb", "#0f6b42"], clamp: true } },
          tooltip: [{ field: "label", title: "Feature" }, { field: "value", title: "Value" },
            { field: "gbp", title: "£", format: "+,.0f" }, { field: "pct", title: "%", format: "+.1f" }] } },
      { data: { values: [{ x: 0 }] }, mark: { type: "rule", color: "#9aa1ab" }, encoding: { x: { field: "x", type: "quantitative" } } },
      { data: { values: net }, mark: { type: "point", shape: "diamond", filled: true, size: 90, color: "#1f2733", stroke: "white", strokeWidth: 1.5 },
        encoding: { y, x: { field: "gbp", type: "quantitative" },
          tooltip: [{ field: "group", title: "Group" }, { field: "gbp", title: "Net £", format: "+,.0f" }, { field: "pct", title: "Net %", format: "+.1f" }] } },
    ],
  });
  $("baseline").innerHTML = `Starting point: the average training sale, ${gbp(pr.baseline)} in today's money. Each bar splits `
    + 'a group into its features: <span class="good">green</span> parts raise the estimate and <span class="bad">red</span> parts '
    + "lower it, darker for bigger effects. The ◆ marks the group's net effect. Hover or tap a part for the feature "
    + "(SHAP values from the model).";
}

const LOG_PRICE = new Set(["log_prev_price_adj", "local_price_knn", "local_price_knn_type", "prev_price_ref", "prev2_price_ref",
  "pc_price", "pc_type_price", "street_price", "street_type_price", "sector_price", "knn5_type", "knn_type_wd"]);
const LOG_M2 = new Set(["local_price_per_m2_knn", "pc_m2", "street_m2", "sector_m2", "knn_type_m2", "prev_price_per_m2"]);
const LOG_RATIO = new Set(["prev_vs_local", "area_growth", "area_shrink"]);
const CODES = {
  epc_ptype: ["House", "Bungalow", "Flat", "Maisonette", "Park home"],
  wall_type: ["other", "Cavity", "Solid brick", "Timber frame", "System built", "Stone", "Cob"],
  main_fuel_code: ["other", "Mains gas", "Electricity", "Oil", "LPG", "Community scheme"],
  epc_reason: ["other", "Marketed sale", "Rental (private)", "Rental (social)", "New dwelling", "Right to buy"],
  epc_tenure: ["unknown", "Owner-occupied", "Rented (private)", "Rented (social)"],
  glazing: ["unknown", "Single", "Secondary", "Double (pre-2002)", "Double (2002+)", "Triple"],
  walls_eff: [, "Very poor", "Poor", "Average", "Good", "Very good"],
  roof_eff: [, "Very poor", "Poor", "Average", "Good", "Very good"],
  windows_eff: [, "Very poor", "Poor", "Average", "Good", "Very good"],
  mainheat_eff: [, "Very poor", "Poor", "Average", "Good", "Very good"],
};

function fmtValue(f, v) {
  const cat = engine.meta.categorical;
  if (!isNum(v)) return "unknown";
  if (f in cat) return cat[f][v] ?? "unknown";
  if (LOG_PRICE.has(f)) return gbp(Math.exp(v));
  if (LOG_M2.has(f)) return `${gbp(Math.exp(v))}/m²`;
  if (LOG_RATIO.has(f)) return `${v >= 0 ? "+" : ""}${Math.round((Math.exp(v) - 1) * 100)}%`;
  if (f in CODES) return CODES[f][v] ?? String(v);
  if (["lat", "lon", "rot_a", "rot_b"].includes(f)) return v.toFixed(4);
  if (f === "build_year") return BUILD_BANDS[v] || `c. ${Math.round(v)}`;
  if (f === "sale_t") {  // years since 2000
    const y = Math.floor(v);
    return new Date(Date.UTC(2000 + y, Math.min(11, Math.round((v - y) * 12)), 1))
      .toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
  }
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

// Effects are coloured by direction: green raises the estimate, red lowers it.
function renderFeatureTable(pr) {
  const rows = pr.contributions.map((c) => {
    const p = Math.round(c.pctEffect * 10) / 10;
    const cls = p > 0 ? "pos" : p < 0 ? "neg" : "zero";
    return `<tr><td class="feat">${esc(c.label)}<span class="grp">${esc(c.group)}</span>`
      + `<span class="sub">${esc(c.description)}</span></td>`
      + `<td>${esc(fmtValue(c.feature, c.value))}</td>`
      + `<td class="num effect ${cls}">${p > 0 ? "+" : p < 0 ? "−" : "±"}${Math.abs(p).toFixed(1)}%</td>`
      + `<td class="desc">${esc(c.description)}</td></tr>`;
  });
  $("featTable").innerHTML = '<table class="features"><thead><tr><th>Feature</th><th>Value</th><th class="num">Effect</th>'
    + `<th class="desc">Description</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    + '<p class="hint"><span class="good">Green</span> effects raise the estimate and <span class="bad">red</span> ones lower it, '
    + "compared with an average sale.</p>";
}

function renderNotInModel(L) {
  const parking = { none: "none", "on-street": "on-street / permit", allocated: "allocated space", driveway: "driveway", garage: "garage", "garage+driveway": "garage and driveway" };
  const garden = { none: "none", private: "private garden", communal: "communal garden", large: "large garden" };
  const items = [
    `<strong>Bathrooms:</strong> ${L.baths ?? "not entered"}`,
    `<strong>Receptions:</strong> ${L.receptions ?? "not entered"}`,
    `<strong>Parking:</strong> ${parking[L.parking] || "not mentioned"}`,
    `<strong>Garden:</strong> ${garden[L.garden] || "not mentioned"}`,
  ];
  if (L.plot) items.push(`<strong>Plot:</strong> ${L.plot} acres`);
  if (L.listed) items.push("<strong>Listed building</strong> (per the listing)");
  if (L.flooded) items.push("⚠️ <strong>Flooded in the last five years</strong> (per the listing)");
  items.push(`<strong>Bedrooms:</strong> ${L.beds} (used only through the EPC's habitable-room count)`);
  items.push("<strong>Condition, views, layout:</strong> not in any public data");
  $("notModel").innerHTML = items.map((i) => `<li>${i}</li>`).join("");
}

function renderPrevSales() {
  const { home, loc, row } = current;
  const el = $("prevSales");
  if (!home || !home.sales.length) { el.innerHTML = ""; return; }
  const rows = [...home.sales].reverse().map((s) => {
    const f = engine.hpiFactor(loc.ladIdx, row.property_type, s.date, engine.asOf);
    return `<tr><td>${monthYear(s.date)}${s.nb ? '<span class="tag">new build</span>' : ""}</td>`
      + `<td class="num">${gbp(s.price)}</td><td class="num">${gbp(s.price * f)}</td></tr>`;
  });
  el.innerHTML = "<h4>Previous sales of this home</h4>"
    + '<table class="comps prev"><thead><tr><th>Sold</th><th class="num">Price</th><th class="num">Today</th></tr></thead>'
    + `<tbody>${rows.join("")}</tbody></table>`
    + '<p class="hint">“Today” moves each sale price with the house price index for the district and property type. '
    + "It doesn't allow for changes to the home since, such as an extension or refurbishment.</p>";
}

function renderComps(comps, loc, withMap = true) {
  const el = $("comps");
  if (!comps.length) {
    el.innerHTML = "<p>No sales of the same type within 1.5 km in the last two years.</p>";
  } else {
    el.innerHTML = '<p class="hint scroll-hint">Scroll the table sideways for size, bedrooms, £/m², EPC and running costs →</p>'
      + compsTable(comps) + `<p class="hint">The 10 most similar sales of the same type within 1.5 km in the last two years, `
      + "weighing distance, how recent, floor area and number of rooms (habitable rooms: bedrooms + living rooms, from the EPC). "
      + "“Today” moves each sale price with the house price index for its district and type. Each comparable's small figures show the "
      + "difference from this listing: its price today vs the asking price, and its size, bedrooms and £/m² vs this home. "
      + '<span class="good">Green</span> means this listing compares well (comparables worth more, smaller, or dearer to run), '
      + '<span class="bad">red</span> that it compares badly. Bedrooms for past sales are estimated from the EPC\'s habitable rooms. '
      + "EPC and running costs (heating, hot water and lighting per year, at today's fuel prices) come from each home's latest "
      + "energy certificate; “potential” is the certificate's estimate if its recommended improvements were made.</p>";
  }
  if (!withMap) return;
  if (!window.L) { $("map").textContent = "Map unavailable."; return; }
  if (!map) {
    map = window.L.map("map", { scrollWheelZoom: false });
    window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
  }
  if (map._hptLayer) map.removeLayer(map._hptLayer);
  const layer = window.L.layerGroup();
  const pts = [[loc.lat, loc.lon]];
  for (const c of comps) {
    window.L.circleMarker([c.lat, c.lon], { radius: 7, color: "#fff", weight: 2, fillColor: C.blue, fillOpacity: 0.9 })
      .bindTooltip(`${esc(titleCase(c.address))}<br>${gbp(c.priceToday)} today`).addTo(layer);
    pts.push([c.lat, c.lon]);
  }
  window.L.circleMarker([loc.lat, loc.lon], { radius: 9, color: "#fff", weight: 2, fillColor: C.orange, fillOpacity: 1 })
    .bindTooltip("This listing (postcode centre)").addTo(layer);
  layer.addTo(map);
  map._hptLayer = layer;
  map.invalidateSize();
  if (pts.length > 1) map.fitBounds(pts, { padding: [24, 24], maxZoom: 16 });
  else map.setView(pts[0], 15);
}

// Comparables table with this listing as the first row and each sale's difference from it.
// Differences are coloured from this listing's point of view: green where it compares well (comparables
// worth more than the asking price, or smaller), red where it compares badly.
function compsTable(comps) {
  const { L, row, notes, pr } = current;
  const ptype = row.property_type;
  const area = isNum(row.floor_area) ? row.floor_area : null;
  const beds = L.beds || expectedBeds(row.habitable_rooms, ptype);
  const bedsEstimated = !L.beds;
  const askM2 = area ? L.price / area : null;
  const est = '<span class="tag">est.</span>';
  const signed = (v, digits = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(digits)}`;
  // good = 1 when a positive difference favours this listing, -1 when it counts against it
  const delta = (v, text, good) => {
    const r = Math.round(v * 10) / 10;
    const cls = r === 0 ? "" : (r > 0) === (good > 0) ? " pos" : " neg";
    return `<span class="d${cls}">${text}</span>`;
  };
  const pctD = (a, b, what) => {
    if (!(isNum(a) && isNum(b) && b)) return "";
    const p = Math.round((a / b - 1) * 100);
    return delta(p, `${signed(p)}% ${what}`, 1);
  };
  const num = (v, unit = "") => (isNum(v) ? Math.round(v).toLocaleString("en-GB") + unit : "—");
  const compBeds = (c) => expectedBeds(c.rooms, ptype);
  // energy: this listing's certificate (or the rating entered) and running costs from the energy panel
  const { home } = current;
  const en = current.energy;
  const selfRating = home && home.epc && isNum(home.epc.epc_score) ? (home.epc.epc_rating || bandOf(home.epc.epc_score)) : (L.epcRating || null);
  const chip = (r) => (r ? `<span class="chip r" style="background:${ratingColour(r)}">${r}</span>` : "—");
  // a comparable that costs more to run counts in this listing's favour
  const costD = (v) => {
    if (!(isNum(v) && en && isNum(en.yearly))) return "";
    const d = v - en.yearly;
    return delta(d, `${d >= 0 ? "+" : "−"}${gbp(Math.abs(d))}`, 1);
  };

  const head = '<thead><tr><th>Address</th><th>Sold</th><th class="num">Price</th><th class="num">Today</th>'
    + '<th class="num">Distance</th><th class="num">Area</th>'
    + '<th class="num" title="Land Registry does not record bedrooms: for past sales they are estimated from the EPC\'s habitable-room count">Bedrooms</th>'
    + '<th class="num">£/m² today</th><th>EPC</th><th class="num">Running costs /yr</th><th class="num">At potential /yr</th></tr></thead>';
  const self = '<tr class="this">'
    + `<td>This listing${L.address ? `: ${esc(titleCase(L.address))}` : ""}</td><td>For sale</td>`
    + `<td class="num">${gbp(L.price)}<span class="d">asking</span></td>`
    + `<td class="num">${gbp(pr.p50)}<span class="d">predicted</span></td><td class="num">—</td>`
    + `<td class="num">${num(area, " m²")}${area && notes.imputedFloorArea ? est : ""}</td>`
    + `<td class="num">${beds ?? "—"}${isNum(beds) && bedsEstimated ? est : ""}</td>`
    + `<td class="num">${askM2 ? gbp(askM2) : "—"}<span class="d">asking</span></td>`
    + `<td>${chip(selfRating)}${selfRating && !home?.epc ? est : ""}</td>`
    + `<td class="num">${en && isNum(en.yearly) ? gbp(en.yearly) : "—"}${en && en.typical ? est : ""}</td>`
    + `<td class="num">${en && isNum(en.yearlyPot) ? gbp(en.yearlyPot) : "—"}</td></tr>`;
  const body = comps.map((c) => {
    const m2 = isNum(c.floorArea) && c.floorArea ? c.priceToday / c.floorArea : null;
    const b = compBeds(c);
    const dArea = isNum(c.floorArea) && area ? delta(c.floorArea - area, `${signed(c.floorArea - area)} m²`, -1) : "";
    const dBeds = isNum(b) && isNum(beds) ? delta(b - beds, signed(b - beds), -1) : "";
    return `<tr><td>${esc(titleCase(c.address))}</td><td>${monthYear(c.date)}</td><td class="num">${gbp(c.price)}</td>`
      + `<td class="num">${gbp(c.priceToday)}${pctD(c.priceToday, L.price, "vs asking")}</td>`
      + `<td class="num">${c.dist.toFixed(2)} km</td>`
      + `<td class="num">${num(c.floorArea, " m²")}${dArea}</td>`
      + `<td class="num">${isNum(b) ? b : "—"}${dBeds}</td>`
      + `<td class="num">${m2 ? gbp(m2) : "—"}${pctD(m2, askM2, "vs asking")}</td>`
      + `<td>${chip(c.epcNow ? c.epcNow.rating : c.epcRating)}</td>`
      + `<td class="num">${gbp(c.cost)}${costD(c.cost)}</td><td class="num">${gbp(c.costPot)}</td></tr>`;
  });
  // median of the comparables, for a one-line summary against this listing
  const med = (f) => { const v = comps.map(f).filter(isNum); return v.length ? median(v) : null; };
  const mToday = med((c) => c.priceToday);
  const mArea = med((c) => c.floorArea);
  const mBeds = med(compBeds);
  const mM2 = med((c) => (isNum(c.floorArea) && c.floorArea ? c.priceToday / c.floorArea : NaN));
  const mScore = med((c) => (c.epcNow ? c.epcNow.score : NaN));
  const mCost = med((c) => (isNum(c.cost) ? c.cost : NaN));
  const mCostPot = med((c) => (isNum(c.costPot) ? c.costPot : NaN));
  const summary = '<tr class="summary"><td>Median of these sales</td><td></td><td></td>'
    + `<td class="num">${gbp(mToday)}${pctD(mToday, L.price, "vs asking")}</td><td></td>`
    + `<td class="num">${num(mArea, " m²")}${isNum(mArea) && area ? delta(mArea - area, `${signed(mArea - area)} m²`, -1) : ""}</td>`
    + `<td class="num">${isNum(mBeds) ? mBeds : "—"}${isNum(mBeds) && isNum(beds) ? delta(mBeds - beds, signed(mBeds - beds, Number.isInteger(mBeds) ? 0 : 1), -1) : ""}</td>`
    + `<td class="num">${mM2 ? gbp(mM2) : "—"}${pctD(mM2, askM2, "vs asking")}</td>`
    + `<td>${isNum(mScore) ? chip(bandOf(mScore)) : "—"}</td>`
    + `<td class="num">${gbp(mCost)}${costD(mCost)}</td><td class="num">${gbp(mCostPot)}</td></tr>`;
  return `<table class="comps">${head}<tbody>${self}${body.join("")}${summary}</tbody></table>`;
}

function kpi(label, value, sub = "", compare = "") {
  return `<div class="kpi"><span class="label">${label}</span><span class="value">${value}</span>`
    + `${sub ? `<span class="sub">${sub}</span>` : ""}${compare}</div>`;
}

// Where a value sits among Oxfordshire homes: percentile from the exported quantiles (ties count half).
function percentile(q, v) {
  let lt = 0;
  let eq = 0;
  for (const x of q) { if (x < v) lt++; else if (x === v) eq++; }
  return Math.round(((lt + eq / 2) / q.length) * 100);
}

// Comparison with the Oxfordshire average. better: "high" | "low" | null (neither is better).
function vsRegion(stat, v, better, fmt) {
  const s = ctxStats && ctxStats.stats[stat];
  if (!s || !isNum(v)) return "";
  const p = percentile(s.q, v);
  const band = p < 20 ? "Well below average" : p < 40 ? "Below average" : p <= 60 ? "About average"
    : p <= 80 ? "Above average" : "Well above average";
  let tone = "neutral";
  if (better && (p < 40 || p > 60)) tone = (p > 60) === (better === "high") ? "good" : "bad";
  const typical = s.q[Math.floor(s.q.length / 2)];
  const rank = p < 50 ? `lower than ${100 - p}% of homes` : `higher than ${p}% of homes`;
  return `<span class="cmp"><span class="cmp-avg">Oxfordshire average ${fmt(s.mean)} · typical ${fmt(typical)}</span>`
    + `<span class="cmp-bar" title="Higher than ${p}% of Oxfordshire homes"><span class="cmp-mid"></span>`
    + `<span class="cmp-dot ${tone}" style="left:${Math.min(Math.max(p, 2), 98)}%"></span></span>`
    + `<span class="cmp-text ${tone}">${band}: ${rank}</span></span>`;
}

const pct = (v) => (isNum(v) ? `${Math.round(v * 100)}%` : "—");

function renderContext(loc) {
  const x = loc.pcf;
  const sh = ctxStats ? ctxStats.shares : {};
  const fz = isNum(x.flood_zone) ? Math.round(x.flood_zone) : 0;
  const flood = { 0: "✅ Flood Zone 1 (low)", 1: "✅ Flood Zone 1 (low)", 2: "⚠️ Flood Zone 2 (medium)", 3: "🛑 Flood Zone 3 (high)" }[fz] || `zone ${fz}`;
  const designations = [["Conservation area", x.in_conservation_area, sh.in_conservation_area],
    ["Green belt", x.in_green_belt, sh.in_green_belt], ["National Landscape (AONB)", x.in_aonb, sh.in_aonb],
    ["Article 4 area", x.in_article4, sh.in_article4]];
  const tags = designations.filter(([, v]) => v).map(([t]) => t);
  const fmt1 = (v) => (isNum(v) ? v.toFixed(1) : "—");
  const fmt0 = (v) => (isNum(v) ? Math.round(v).toLocaleString("en-GB") : "—");
  const km = (v) => `${fmt1(v)} km`;
  const crimeMonth = engine.meta.crime_last_month ? monthYear(Math.round(Date.parse(engine.meta.crime_last_month) / 86400000)) : "";
  let html = `<p><strong>Flood risk:</strong> ${flood} <span class="hint">(planning flood zones at the postcode centre; check the exact address on gov.uk)</span>`
    + (ctxStats ? `<br><span class="hint">Across Oxfordshire, ${pct(sh.flood_zone_2plus)} of homes are in Flood Zone 2 or 3 and ${pct(sh.flood_zone_3)} in Zone 3.</span>` : "") + "</p>"
    + `<p><strong>Designations:</strong> ${tags.length ? tags.join(", ") : "none found"}`
    + (ctxStats ? `<br><span class="hint">Share of Oxfordshire homes in each: ${designations.map(([t, , s]) => `${t.toLowerCase()} ${pct(s)}`).join(", ")}.</span>` : "")
    + '</p><div class="kpis">'
    + kpi("Primary schools (Ofsted, 1–4)", fmt1(x.primary_quality), isNum(x.dist_good_primary_km) ? `Nearest good+ primary ${km(x.dist_good_primary_km)}` : "",
      vsRegion("primary_quality", x.primary_quality, "high", fmt1))
    + kpi("Secondary schools (Ofsted, 1–4)", fmt1(x.secondary_quality), isNum(x.dist_good_secondary_km) ? `Nearest good+ secondary ${km(x.dist_good_secondary_km)}` : "",
      vsRegion("secondary_quality", x.secondary_quality, "high", fmt1))
    + kpi("Deprivation decile", isNum(loc.imd) ? `${loc.imd} / 10` : "—", "10 = least deprived in England (IMD 2025)",
      vsRegion("imd_decile", loc.imd, "high", fmt1))
    + kpi("Neighbourhood crime", fmt0(x.crime_rate_lsoa_12m), "per 1,000 residents, last 12 months",
      vsRegion("crime_rate_lsoa_12m", x.crime_rate_lsoa_12m, "low", fmt0))
    + "</div>";
  if (isNum(x.crimes_500m_12m)) {
    html += '<div class="kpis">'
      + kpi("Crimes within 500 m", fmt0(x.crimes_500m_12m), "last 12 months", vsRegion("crimes_500m_12m", x.crimes_500m_12m, "low", fmt0))
      + kpi("Burglaries", fmt0(x.burglary_500m_12m), "", vsRegion("burglary_500m_12m", x.burglary_500m_12m, "low", fmt0))
      + kpi("Violent & sexual offences", fmt0(x.violent_500m_12m), "", vsRegion("violent_500m_12m", x.violent_500m_12m, "low", fmt0))
      + kpi("Anti-social behaviour", fmt0(x.asb_500m_12m), "", vsRegion("asb_500m_12m", x.asb_500m_12m, "low", fmt0)) + "</div>"
      + `<p class="hint">police.uk street-level crime; locations are anonymised to nearby points. Latest month: ${crimeMonth}.</p>`;
  }
  html += '<div class="kpis">'
    + kpi("New-build sales within 1 km", fmt0(x.new_builds_1km_3y), "last 3 years", vsRegion("new_builds_1km_3y", x.new_builds_1km_3y, null, fmt0))
    + kpi("Planned homes on brownfield sites", fmt0(x.brownfield_dwellings_2km || 0), "within 2 km",
      vsRegion("brownfield_dwellings_2km", x.brownfield_dwellings_2km || 0, null, fmt0))
    + kpi("Nearest station", km(x.dist_station_km), "", vsRegion("dist_station_km", x.dist_station_km, "low", km))
    + kpi("Distance to Oxford centre", km(x.dist_centre_km), "", vsRegion("dist_centre_km", x.dist_centre_km, null, km)) + "</div>";
  const en = loc.en;
  if (en && isNum(en[0])) {
    const score = (v) => (isNum(v) ? `${Math.round(v)} (${bandOf(v)})` : "—");
    const money = (v) => (isNum(v) ? gbp(v) : "—");
    const money2 = (v) => (isNum(v) ? `£${v.toFixed(2)}` : "—");
    html += `<h4>Energy efficiency nearby</h4><div class="kpis">`
      + kpi("Typical EPC score", score(en[0]), `middle of ${fmt0(en[4])} certified homes within 500 m`, vsRegion("epc_score_500m", en[0], "high", score))
      + kpi("Rated C or better", pct(en[1]), "share of those homes", vsRegion("epc_c_share_500m", en[1], "high", pct))
      + kpi("Typical running costs", isNum(en[2]) ? `${money(en[2])}/yr` : "—", "heating, hot water and lighting", vsRegion("energy_cost_500m", en[2], "low", money))
      + kpi("Running costs per m²", isNum(en[3]) ? `${money2(en[3])}/yr` : "—", "allows for size", vsRegion("energy_cost_m2_500m", en[3], "low", money2))
      + "</div><p class=\"hint\">From each home's latest energy certificate, with running costs at today's fuel prices. "
      + "Running costs depend on size as well as efficiency; the per-m² figure allows for that.</p>";
  }
  if (ctxStats) {
    html += `<p class="hint">Comparisons are with all Oxfordshire homes sold since ${salesFrom()} (each postcode weighted by its number of homes); “typical” is the middle home. `
      + "The tick marks the middle of Oxfordshire. Green means better than most, red worse than most; grey bars are neither good nor bad in themselves.</p>";
  }
  $("context").innerHTML = html;
}

function renderMortgage() {
  if (!current) return;
  const { pr, L } = current;
  const rate = parseFloat($("rate").value) || 0;
  const dep = Math.min(Math.max(parseFloat($("deposit").value) || 0, 0), 100);
  const term = Math.min(Math.max(parseFloat($("term").value) || 25, 1), 50);
  const en = current.energy;
  const rows = [["At asking price", L.price], ["At predicted price", pr.p50]].map(([label, price]) => {
    const pay = monthlyPayment(price * (1 - dep / 100), rate, term);
    return `<tr><td>${label}</td><td class="num">${gbp(price)}</td><td class="num">${gbp(price * dep / 100)}</td><td class="num">${gbp(pay)}</td>`
      + (en ? `<td class="num">${gbp(en.monthly)}</td><td class="num"><strong>${gbp(pay + en.monthly)}</strong></td>` : "") + "</tr>";
  });
  const diff = monthlyPayment(Math.abs(L.price - pr.p50) * (1 - dep / 100), rate, term);
  $("mortgage").innerHTML = `<table><thead><tr><th></th><th class="num">Price</th><th class="num">Deposit</th><th class="num">Mortgage /month</th>`
    + (en ? `<th class="num">Energy /month${en.typical ? "*" : ""}</th><th class="num">Total /month</th>` : "")
    + `</tr></thead><tbody>${rows.join("")}</tbody></table>`
    + `<p class="hint">The gap between asking and predicted is worth ${gbp(diff)}/month over ${term} years at ${rate.toFixed(2)}%. `
    + "Default rate: latest Bank of England 5-year fixed (75% LTV) quoted rate."
    + (en ? (en.typical ? " *Energy: typical for similar-sized homes nearby, as this home has no certificate."
      : " Energy: heating, hot water and lighting from the home's certificate, at today's prices.")
      + (en.savingMonthly > 0 ? ` Reaching its potential rating would save about ${gbp(en.savingMonthly)}/month.` : "") : "")
    + "</p>";
}

function renderRates(pr) {
  embed("rates", {
    height: 220, data: { values: pr.rates },
    mark: { type: "line", color: C.blue, strokeWidth: 2, point: { color: C.blue, size: 70 } },
    encoding: {
      x: { field: "shift", type: "quantitative", title: "Change in mortgage rates and Bank Rate (percentage points)" },
      y: { field: "p50", type: "quantitative", title: "Predicted price", scale: { zero: false }, axis: { format: "~s" } },
      tooltip: [{ field: "shift", title: "Shift (pp)", format: "+.1f" }, { field: "p50", title: "£", format: ",.0f" }],
    },
  });
}

async function renderHistory() {
  const { loc, row, home } = current;
  if (!series) {
    try { series = await (await fetch(DATA + "series.json")).json(); } catch { return; }
  }
  // From 2012, or earlier if this home sold before then, so its sales sit on the line; both charts share the range.
  const sales = home ? home.sales.map((x) => ({ date: daysToDate(x.date).toISOString().slice(0, 10), price: x.price })) : [];
  const first = sales.reduce((a, x) => (x.date < a ? x.date : a), "2012-01-01");
  const start = `${Math.max(1995, Number(first.slice(0, 4)) - 1)}-01`;
  const s = (series.hpi[`${loc.ladIdx}${row.property_type}`] || series.hpi[`${loc.ladIdx}ALL`] || []).filter(([m]) => m >= start);
  const end = s.length ? s[s.length - 1][0] + "-01" : null;
  const xDomain = { scale: { domain: [start + "-01", end] } };
  const vals = s.map(([m, p, proj]) => ({ month: m + "-01", price: p, status: proj ? "Projected" : "Published" }));
  // join published and projected lines
  const firstProj = vals.findIndex((v) => v.status === "Projected");
  if (firstProj > 0) vals.splice(firstProj, 0, { ...vals[firstProj - 1], status: "Projected" });
  const layers = [{
    data: { values: vals }, mark: { type: "line", strokeWidth: 2 },
    encoding: {
      x: { field: "month", type: "temporal", title: null, ...xDomain },
      y: { field: "price", type: "quantitative", title: null, axis: { format: "~s", labelExpr: "'£' + datum.label" }, scale: { zero: false } },
      color: { field: "status", scale: { domain: ["Published", "Projected"], range: [C.blue, C.orange] }, legend: { title: null, orient: "top" } },
      tooltip: [{ field: "month", type: "temporal", format: "%b %Y" }, { field: "price", title: "Average £", format: ",.0f" }],
    },
  }];
  if (sales.length) {
    layers.push({ data: { values: sales },
      mark: { type: "point", filled: true, size: 90, color: C.blueDark, shape: "diamond" },
      encoding: { x: { field: "date", type: "temporal" }, y: { field: "price", type: "quantitative" },
        tooltip: [{ field: "date", type: "temporal", title: "This home sold", format: "%b %Y" }, { field: "price", title: "£", format: ",.0f" }] } });
  }
  const what = `Average ${TYPE_NAMES[row.property_type].toLowerCase()} price, ${titleCase(loc.district)}`;
  $("hpiCaption").textContent = sales.length ? `${what}. ◆ marks this home's past sales.` : `${what}.`;
  embed("hpiChart", { height: 220, layer: layers });
  const names = ["Bank Rate", "2-yr fixed", "5-yr fixed"];
  const rv = [];
  for (const [m, br, r2, r5] of series.rates.filter(([m]) => m >= start)) [br, r2, r5].forEach((v, i) => { if (v !== null) rv.push({ month: m + "-01", series: names[i], value: v }); });
  embed("rateChart", {
    height: 180, data: { values: rv }, mark: { type: "line", strokeWidth: 2 },
    encoding: {
      x: { field: "month", type: "temporal", title: null }, y: { field: "value", type: "quantitative", title: "Rate (%)" },
      color: { field: "series", scale: { domain: ["2-yr fixed", "5-yr fixed", "Bank Rate"], range: [C.blue, C.orange, C.green] }, legend: { title: null, orient: "top" } },
      tooltip: [{ field: "month", type: "temporal", format: "%b %Y" }, { field: "series" }, { field: "value", format: ".2f" }],
    },
  });
}

function renderModelInfo() {
  const m = engine.meta;
  const h = m.report?.holdout;
  $("region").textContent = m.region;
  $("modelInfo").innerHTML = `<p>Trained on <strong>${m.trained_on.n.toLocaleString("en-GB")}</strong> ${esc(m.region)} sales `
    + `(${m.trained_on.from.slice(0, 7)} to ${m.trained_on.to.slice(0, 7)}). On the most recent 12 months of sales, which it didn't see in training, `
    + (h ? `the median error was <strong>${h.median_abs_pct_error.toFixed(1)}%</strong>, <strong>${h.within_10pct.toFixed(0)}%</strong> were within 10% `
      + `and <strong>${h.within_20pct.toFixed(0)}%</strong> within 20%. The 80% range contained the real price ${h.interval_80_coverage.toFixed(0)}% of the time.` : "")
    + `</p><p>Prices are in ${monthYear(engine.asOf)} money. Data last updated ${esc(m.exported)}.</p>`;
  $("dataDates").textContent = `Model data exported ${m.exported}; house price index published to ${m.hpi.last_published.slice(0, 7)}.`;
}

init();
