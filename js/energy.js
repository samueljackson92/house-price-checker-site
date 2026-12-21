// The "Energy efficiency" panel: the home's certificate in plain terms, running costs at today's prices, what
// improving it could be worth, how it compares with nearby homes, and government schemes that may help.

import { daysToDate, distKm, median } from "./engine.js";
import { FIND_CERTIFICATE_URL, SCHEMES, SCHEMES_CHECKED } from "./schemes.js";

const RATING_NUM = { A: 7, B: 6, C: 5, D: 4, E: 3, F: 2, G: 1 };
const BANDS = [["A", 92, "#008054"], ["B", 81, "#19b459"], ["C", 69, "#8dce46"], ["D", 55, "#ffd500"],
  ["E", 39, "#fcaa65"], ["F", 21, "#ef8023"], ["G", 1, "#e9153b"]];
const EFF = ["", "Very poor", "Poor", "Average", "Good", "Very good"];
const PARTS = { walls: "Walls", roof: "Roof", floor: "Floor", windows: "Windows", heating: "Main heating",
  controls: "Heating controls", hotwater: "Hot water", lighting: "Lighting" };

// the price model's own rating of four parts (EPC features); the others count only through the EPC score
const PART_FEATURE = { walls: "walls_eff", roof: "roof_eff", windows: "windows_eff", heating: "mainheat_eff" };
const GOOD = 4;
const isNum = (v) => typeof v === "number" && !Number.isNaN(v);
const gbp = (v) => (isNum(v) ? "£" + Math.round(v).toLocaleString("en-GB") : "—");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const monthYear = (days) => daysToDate(days).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const sum = (o) => Object.values(o).reduce((a, v) => a + (isNum(v) ? v : 0), 0);
// Round items[k] to whole numbers in items[out] that add up to `target` (largest remainder).
function roundTo(items, k, out, target) {
  items.forEach((p) => { p[out] = Math.floor(p[k]); });
  let left = target - items.reduce((t, p) => t + p[out], 0);
  const order = [...items].sort((a, b) => (b[k] - b[out]) - (a[k] - a[out]));
  for (let i = 0; left !== 0 && order.length; i = (i + 1) % order.length) {
    const step = left > 0 ? 1 : -1;
    order[step > 0 ? i : order.length - 1 - i][out] += step;
    left -= step;
  }
}
export const bandOf = (score) => (BANDS.find(([, lo]) => score >= lo) || BANDS[BANDS.length - 1])[0];
const signed = (v) => (v >= 0 ? "+" : "−") + gbp(Math.abs(v));
const nowrap = (s) => `<span class="nw">${s}</span>`;

// Running costs of neighbours' certificates at today's prices: homes within `km` with a certificate and a
// floor area within ±25% of `area` (any area if unknown). Used for comparisons and for homes with no certificate.
async function neighbours(engine, home, loc, area, km = 1) {
  const outs = engine.outcodesNear(loc.lat, loc.lon, km);
  const files = await Promise.all(outs.map(async (o) => [await engine.homesFile(o), await engine.energyFile(o)]));
  const out = [];
  for (const [hf, ef] of files) {
    if (!hf) continue;
    for (const h of hf.homes) {
      if (h === home || !h.epc || h.lat === null || !isNum(h.epc.epc_score)) continue;
      const d = distKm(loc.lat, loc.lon, h.lat, h.lon);
      if (d > km) continue;
      let cost = null;
      if (ef && ef.has[h.i]) {
        const c = ef.hc[h.i] + ef.wc[h.i] + ef.lc[h.i];
        if (isNum(c)) cost = c * engine.energyPriceFactor(ef.d[h.i]);
      }
      const fa = h.epc.floor_area;
      out.push({ h, d, score: h.epc.epc_score, cost, similar: !isNum(area) || (isNum(fa) && Math.abs(fa - area) <= 0.25 * area) });
    }
  }
  return out;
}

function ratingBar(cur, pot) {
  const row = ([b, lo, col], i) => {
    const hi = i ? BANDS[i - 1][1] - 1 : 100;
    const marks = [cur && bandOf(cur.score) === b ? `<span class="mk cur">${cur.score} ${b} now</span>` : "",
      pot && bandOf(pot.score) === b ? `<span class="mk pot">${pot.score} ${b} potential</span>` : ""].join("");
    return `<div class="band"><span class="bar" style="width:${30 + i * 9}%;background:${col}">${b} <small>${lo}–${hi}</small></span>${marks}</div>`;
  };
  return `<div class="epc-bar" role="img" aria-label="EPC rating ${cur ? cur.score + " (" + bandOf(cur.score) + ")" : "unknown"}`
    + `${pot ? ", potential " + pot.score + " (" + bandOf(pot.score) + ")" : ""}">${BANDS.map(row).join("")}</div>`;
}

// Running costs (heating + hot water + lighting) of home `i`'s latest certificate in an energy file, now and at
// its potential rating, at today's fuel prices; null if it has no certificate.
export function certCosts(engine, f, i) {
  if (!f || !f.has[i]) return null;
  const k = engine.energyPriceFactor(f.d[i]);
  const now = f.hc[i] + f.wc[i] + f.lc[i];
  const pot = f.hcp[i] + f.wcp[i] + f.lcp[i];
  return { now: isNum(now) ? now * k : null, pot: isNum(pot) ? pot * k : null };
}

// Each comparable's latest certificate: rating and running costs (c.epcNow, c.cost, c.costPot).
export async function attachComparableEnergy(engine, comps) {
  await Promise.all(comps.map(async (c) => {
    const h = c.home;
    c.epcNow = h && h.epc && isNum(h.epc.epc_score) ? { rating: h.epc.epc_rating || bandOf(h.epc.epc_score), score: h.epc.epc_score } : null;
    const cc = h ? certCosts(engine, await engine.energyFile(h.out), h.i) : null;
    c.cost = cc ? cc.now : null;
    c.costPot = cc ? cc.pot : null;
  }));
  return comps;
}

export const ratingColour = (r) => (BANDS.find((b) => b[0] === r) || [null, null, "#9c9c9c"])[2];

// Returns {monthly, typical, savingMonthly, yearly, yearlyPot} for the mortgage and comparables (null if unknown).
export async function renderEnergy(el, { engine, home, row, L, loc, sv, pr }) {
  const en = await engine.energyOf(home);
  const cert = home && home.epc && isNum(home.epc.epc_score) ? home.epc : null;
  const area = row.floor_area;
  const near = await neighbours(engine, home, loc, area);
  const nearScores = near.map((n) => n.score);
  const pcScores = near.filter((n) => n.h.postcode === loc.postcode).map((n) => n.score);
  let nearCosts = near.filter((n) => n.similar && isNum(n.cost)).map((n) => n.cost);
  const sizeMatched = nearCosts.length >= 5;
  if (!sizeMatched) nearCosts = near.filter((n) => isNum(n.cost)).map((n) => n.cost);
  let html = "";
  let result = null;

  if (cert && en) {
    const f = engine.energyPriceFactor(en.date);
    const now = sum(en.cost) * f;
    const pot = sum(en.costPot) * f;
    const potScore = cert.epc_potential;
    html += `<div class="energy-top"><div>${ratingBar({ score: cert.epc_score }, isNum(potScore) ? { score: potScore } : null)}`
      + `<p class="hint">Certificate lodged ${monthYear(en.date)}${home.epcOnly ? " (this home has no recorded sale)" : ""}.</p></div>`
      + "<div class=\"energy-kpis\">"
      + `<div class="kpi"><span class="label">Running costs now</span><span class="v">${gbp(now)}<small>/yr</small></span>`
      + `<span class="sub" title="${esc(`${gbp(sum(en.cost))}/yr at the fuel prices used for the ${daysToDate(en.date).getUTCFullYear()} certificate`)}">heating, hot water and lighting at today's prices</span></div>`
      + `<div class="kpi"><span class="label">At its potential rating</span><span class="v">${gbp(pot)}<small>/yr</small></span>`
      + `<span class="sub">${now > pot ? `saving about ${gbp(now - pot)} a year` : "already close to its potential"}</span></div>`
      + (isNum(en.co2) ? `<div class="kpi"><span class="label">CO₂</span><span class="v">${en.co2.toFixed(1)}<small> t/yr</small></span>`
        + `<span class="sub">${isNum(en.co2Pot) ? `${en.co2Pot.toFixed(1)} t/yr at potential` : ""}</span></div>` : "")
      + "</div></div>";

    // parts of the home, weakest first
    const parts = Object.entries(PARTS).map(([k, label]) => ({ key: k, label, ...(en.parts[k] || {}) })).filter((p) => p.text || isNum(p.eff));
    parts.sort((a, b) => (isNum(a.eff) ? a.eff : 9) - (isNum(b.eff) ? b.eff : 9));
    const isWeak = (p) => isNum(p.eff) && p.eff <= 2;
    const weak = parts.filter(isWeak);
    // Parts below Good brought up to Good. The price model isn't additive, so the combined effect of improving all of
    // them is split between them with Shapley values (each part's average contribution over every order of doing
    // the work); the parts then add up to the combined row. Scores: each part's estimated gain, scaled so they sum to
    // the estimated gain of improving them all together.
    const asNow = engine.scenario(row, loc, sv, {}).p50;
    const players = parts.filter((p) => isNum(p.gain) && isNum(p.eff) && p.eff < GOOD);
    let combo = null;
    if (players.length) {
      const sumG = players.reduce((t, p) => t + p.gain, 0);
      const k = isNum(en.gainAll) && sumG > 0 ? en.gainAll / sumG : 1;
      players.forEach((p) => { p.share = p.gain * k; });
      const n = players.length;
      const v = new Float64Array(1 << n);
      for (let m = 0; m < 1 << n; m++) {
        if (!m) { v[m] = asNow; continue; }
        let score = cert.epc_score;
        const ch = {};
        players.forEach((p, j) => {
          if (!(m & (1 << j))) return;
          score += p.share;
          if (PART_FEATURE[p.key] && row[PART_FEATURE[p.key]] !== undefined) ch[PART_FEATURE[p.key]] = GOOD;
        });
        score = Math.round(score);
        v[m] = engine.scenario(row, loc, sv, { ...ch, epc_score: score, epc_rating_num: RATING_NUM[bandOf(score)] }).p50;
      }
      const fact = [1];
      for (let i = 1; i <= n; i++) fact[i] = fact[i - 1] * i;
      const bits = (m) => { let c = 0; for (; m; m &= m - 1) c++; return c; };
      players.forEach((p, j) => {
        let phi = 0;
        for (let m = 0; m < 1 << n; m++) {
          if (m & (1 << j)) continue;
          const sz = bits(m);
          phi += fact[sz] * fact[n - sz - 1] / fact[n] * (v[m | (1 << j)] - v[m]);
        }
        p.price = phi;
      });
      const full = (1 << n) - 1;
      const total = v[full] - asNow;
      const gainTotal = Math.round(players.reduce((t, p) => t + p.share, 0));
      // whole numbers that still add up to the (rounded) totals shown
      roundTo(players, "share", "pts", gainTotal);
      roundTo(players, "price", "priceR", Math.round(total));
      combo = { p50: v[full], price: Math.round(total), gain: gainTotal, score: cert.epc_score + gainTotal, n };
    }
    const anyGain = !!combo;
    const priceTd = (d) => `<td class="num ${d >= 0 ? "pos" : "neg"}">${signed(d)}<span class="sub">${(d / asNow * 100).toFixed(1)}%</span></td>`;
    const gainCell = (p) => {
      if (isNum(p.priceR)) {
        return `<td class="num">${p.pts >= 1 ? "+" + p.pts : '<span class="dsk">under 1</span><span class="mob">&lt;1</span>'}</td>${priceTd(p.priceR)}`;
      }
      const why = !isNum(p.eff) ? "—" : '<span class="dsk">already good</span><span class="mob">good</span>';
      return `<td class="num muted">${why}</td><td class="num muted">—</td>`;
    };
    const comboBand = combo ? bandOf(combo.score) : null;
    const comboRow = combo ? `<tr class="total"><td>All ${combo.n > 1 ? `${combo.n} parts` : "of it"}<span class="sub">brought up to Good</span></td>`
      + `<td class="desc">These parts brought up to Good together</td><td></td>`
      + `<td class="num">+${combo.gain}<span class="sub">to ${combo.score} <span class="chip r" style="background:${ratingColour(comboBand)}">${comboBand}</span></span></td>${priceTd(combo.price)}</tr>` : "";
    html += `<h4>Parts of the home${weak.length ? ` <span class="weak-n">${weak.length} weak point${weak.length > 1 ? "s" : ""}</span>` : ""}</h4>`
      + '<div class="table-wrap"><table class="parts"><thead><tr><th>Part</th><th>What the certificate found</th><th>Efficiency</th>'
      + (anyGain ? '<th class="num">EPC<span class="dsk"> points</span></th><th class="num">Price<span class="dsk"> effect</span></th>' : "") + "</tr></thead><tbody>"
      + parts.map((p) => `<tr${isWeak(p) ? ' class="weak"' : ""}><td>${p.label}<span class="sub">${esc(p.text || "")}</span></td><td class="desc">${esc(p.text || "—")}</td>`
        + `<td>${isNum(p.eff) ? `<span class="chip e${p.eff}">${EFF[p.eff]}</span>` : "—"}</td>${anyGain ? gainCell(p) : ""}</tr>`).join("")
      + comboRow + "</tbody></table></div>"
      + (anyGain ? "<p class=\"hint\">If every part rated below Good were brought up to Good, the bottom row shows our estimate of the EPC "
        + "score and the model's price with it; each part's share of that is shown above it, so the parts add up to the total. "
        + "Scores come from how they vary with each part across Oxfordshire's certificates (the certificate itself doesn't break its "
        + "potential down by part). Because the model isn't additive, a part's share is its average effect over every order of doing "
        + "the work. Price effects are patterns in past sales, not a promise, and don't include the cost of the work.</p>" : "")
      + (en.second ? `<p class="hint">Secondary heating: ${esc(en.second)}.</p>` : "");

    // value of improving: the model's price with a better rating
    const scen = [];
    const potLetter = en.potentialRating || (isNum(potScore) ? bandOf(potScore) : null);
    if (potLetter && isNum(potScore) && potScore > cert.epc_score) {
      const p = engine.scenario(row, loc, sv, { epc_rating_num: RATING_NUM[potLetter], epc_score: potScore,
        heating_cost: isNum(en.costPot.heating) ? en.costPot.heating : row.heating_cost });
      scen.push({ name: `Potential rating (${potScore} ${potLetter})`, p50: p.p50, saving: now - pot, pot: true });
    }
    if (combo) scen.unshift({ name: `Parts below Good brought up to Good (${combo.score} ${comboBand})`, p50: pr.p50 + combo.price, saving: null, d: combo.price });
    if (cert.epc_rating_num < 5 && potLetter !== "C") {
      const p = engine.scenario(row, loc, sv, { epc_rating_num: 5, epc_score: Math.max(69, cert.epc_score) });
      scen.push({ name: "Rating C (69)", p50: p.p50, saving: null });
    }
    const potScen = scen.find((x) => x.pot);
    if (scen.length) {
      html += "<h4>What improving it could be worth</h4>"
        + '<div class="table-wrap"><table class="scen"><thead><tr><th>If the home were rated</th><th class="num">Estimate</th>'
        + '<th class="num">Change</th><th class="num opt">Bills saved</th><th class="num opt">10-year value</th></tr></thead><tbody>'
        + `<tr><td>As now (${cert.epc_score} ${bandOf(cert.epc_score)})</td><td class="num">${gbp(pr.p50)}</td><td class="num">—</td><td class="num opt">—</td><td class="num opt">—</td></tr>`
        + scen.map((s) => {
          const d = isNum(s.d) ? s.d : s.p50 - pr.p50;
          const ten = d + (isNum(s.saving) ? 10 * s.saving : 0);
          return `<tr><td>${s.name}</td><td class="num">${gbp(s.p50)}</td><td class="num ${d >= 0 ? "pos" : "neg"}">${signed(d)}<span class="opt"> (${(d / pr.p50 * 100).toFixed(1)}%)</span></td>`
            + `<td class="num opt">${isNum(s.saving) && s.saving > 0 ? gbp(s.saving) + "/yr" : "—"}</td><td class="num opt">${isNum(s.saving) ? signed(ten) : "—"}</td></tr>`;
        }).join("")
        + "</tbody></table></div>"
        + (potScen && isNum(potScen.saving) && potScen.saving > 0
          ? `<p class="mob-only">At its potential rating, bills fall by about ${gbp(potScen.saving)}/yr; with the price change that's about ${nowrap(signed(potScen.p50 - pr.p50 + 10 * potScen.saving))} over 10 years.</p>` : "")
        + "<p class=\"hint\">Similar homes with a better rating sell for about this much more, according to the model. That's a pattern in past "
        + "sales, not a promise that the work adds this value. The 10-year value is the price change plus ten years of lower bills; "
        + "it doesn't include the cost of the work. The certificate's recommendations and an installer's quote show what's involved."
        + (combo && potScen ? " The first row matches the total in the parts table. It also tells the model the walls, roof, windows or heating are "
          + "now Good, which the model values beyond the score itself; the other rows change only the rating. The potential rating "
          + "is the assessor's own figure: it can include other measures (such as solar panels or upgrades to Very good) or leave "
          + "out parts they didn't recommend, so a higher potential score can still show a smaller price change." : "")
        + "</p>";
    }
    result = { monthly: now / 12, typical: false, savingMonthly: now > pot ? (now - pot) / 12 : 0, yearly: now, yearlyPot: pot };
  } else {
    const typ = nearCosts.length >= 5 ? median(nearCosts) : null;
    const rating = L.epcRating || null;
    html += "<div class=\"energy-none\">"
      + `<p><strong>No energy certificate found for this home.</strong> Every home that has been sold or let since 2008 should have one. `
      + `Search the official register by postcode (${esc(loc.postcode)}) on <a href="${FIND_CERTIFICATE_URL}" target="_blank" rel="noopener">GOV.UK: Find an energy certificate</a>, `
      + "then enter its rating, floor area and year built above, or choose the home from the list above if it's there.</p>"
      + (rating ? `<p>The listing's rating: <span class="chip r" style="background:${BANDS.find((b) => b[0] === rating)[2]}">${rating}</span></p>` : "")
      + (typ ? `<p>${sizeMatched ? "Similar-sized homes" : "Homes"} within 1 km typically cost about <strong>${gbp(typ)}/yr</strong> to heat and light at today's prices `
        + `(median of ${nearCosts.length}).</p>` : "")
      + "</div>";
    if (typ) result = { monthly: typ / 12, typical: true, savingMonthly: 0, yearly: typ, yearlyPot: null };
  }

  // comparison with nearby homes
  if (nearScores.length >= 5) {
    const me = cert ? cert.epc_score : null;
    const pcMed = pcScores.length >= 3 ? median(pcScores) : null;
    const nMed = median(nearScores);
    const better = isNum(me) ? Math.round(nearScores.filter((s) => s < me).length / nearScores.length * 100) : null;
    html += "<h4>Compared with nearby homes</h4><p>"
      + (isNum(me) ? `This home scores <strong>${me} (${bandOf(me)})</strong>${better !== null ? `, better than ${better}% of the ${nearScores.length.toLocaleString("en-GB")} certified homes within 1 km` : ""}. ` : "")
      + (pcMed !== null ? `Middle score in ${esc(loc.postcode)}: ${Math.round(pcMed)} (${bandOf(pcMed)}). ` : "")
      + `Within 1 km: ${Math.round(nMed)} (${bandOf(nMed)}).</p>`;
  }

  // schemes
  const heating = en ? (en.parts.heating && en.parts.heating.text) || "" : "";
  const info = { rating: cert ? bandOf(cert.epc_score) : (L.epcRating || null), fuel: en ? en.fuel : "", heating,
    hasHeatPump: /heat pump/i.test(heating), gasMains: cert ? cert.mains_gas : null };
  const sch = SCHEMES.filter((s) => s.applies(info));
  html += "<h4>Help with improvements</h4><div class=\"schemes\">"
    + sch.map((s) => `<a class="scheme" href="${s.url}" target="_blank" rel="noopener"><strong>${esc(s.name)}</strong><span>${esc(s.hint(info))}</span></a>`).join("")
    + `</div><p class="hint">Government schemes that may apply, based on ${cert ? "the certificate" : "what's known about the home"}; eligibility depends on you and your household as well as the home. Checked ${SCHEMES_CHECKED} — always confirm on GOV.UK.</p>`;

  el.innerHTML = html;
  return result;
}
