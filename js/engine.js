// Everything after the data pipeline, in the browser: locate a postcode, list its homes, build the model's input
// row and predict. Mirrors Predictor (src/hpt/model/predict.py) so the site gives the same numbers as the Python app.
// Works in the browser and in Node: pass a loader(path) -> Promise<json>.

import { Booster } from "./gbm.js";
import { looksLikeHouse, normAddress, normPostcode, outcode } from "./text.js";

const TYPES = "DSTF";
const DAY = 86400000;
const RATING_NUM = { A: 7, B: 6, C: 5, D: 4, E: 3, F: 2, G: 1 };
export const EPC_FIELDS = ["epc_rating_num", "epc_score", "epc_potential", "build_year", "built_form", "mains_gas"];
const MORTGAGE_TERM_YEARS = 25;
// Comparables: one habitable room of difference ~ 13% size difference or 375 m (same as predict.py)
const ROOM_PENALTY = 0.25;

const toDays = (iso) => Math.round(Date.parse(iso + "T00:00:00Z") / DAY);
export const daysToDate = (d) => new Date(d * DAY);
export const daysToIso = (d) => daysToDate(d).toISOString().slice(0, 10);

function addMonths(days, n) {
  const d = daysToDate(days);
  return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()) / DAY);
}

// Distance in km, same flat-earth formula as the Python code (fine at these scales).
export function distKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dlat = (lat2 - lat1) * r;
  const dlon = (lon2 - lon1) * r * Math.cos(lat1 * r);
  return 6371 * Math.sqrt(dlat * dlat + dlon * dlon);
}

export function median(vals) {
  const v = vals.slice().sort((a, b) => a - b);
  const n = v.length;
  if (!n) return NaN;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

// pandas Series.mode().iloc[0]: most frequent value, ties broken by the smallest value.
function mode(vals) {
  const counts = new Map();
  for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
  let best = null;
  let bestN = -1;
  for (const [v, n] of counts) {
    if (n > bestN || (n === bestN && v < best)) { best = v; bestN = n; }
  }
  return best;
}

export function monthlyPayment(principal, ratePct, years = MORTGAGE_TERM_YEARS) {
  const r = ratePct / 100 / 12;
  const n = years * 12;
  return r > 0 ? (principal * r) / (1 - (1 + r) ** -n) : principal / n;
}

export function expectedRooms(beds, ptype) {
  if (!beds) return null;
  return beds + (["D", "S"].includes(ptype) && beds >= 3 ? 2 : 1);
}

// Inverse of expectedRooms: bedrooms implied by an EPC habitable-room count (Land Registry has no bedroom count)
// The built form the listing states wins over the EPC's or the neighbours'. A plain "terraced" listing keeps a
// terrace form from the EPC (end or mid), and becomes Mid-Terrace if the EPC says otherwise.
const TERRACE_FORMS = new Set(["Mid-Terrace", "End-Terrace", "Enclosed Mid-Terrace", "Enclosed End-Terrace"]);
export function listingBuiltForm(L, ptype, current) {
  if (L.builtForm) return L.builtForm;
  if (ptype === "T" && current && !TERRACE_FORMS.has(current)) return "Mid-Terrace";
  if (ptype === "D" && current && current !== "Detached") return "Detached";
  if (ptype === "S" && current && current !== "Semi-Detached") return "Semi-Detached";
  return current ?? null;
}

// A stated year built on the scale the model learnt from: EPCs give an age band (stored as its midpoint) for
// homes built before 2012, and the year after that (Python: build_year_from_year).
const AGE_BANDS = [[1900, 1880], [1930, 1914.5], [1950, 1939.5], [1967, 1958], [1976, 1971], [1983, 1979],
  [1991, 1986.5], [1996, 1993], [2003, 1999], [2007, 2004.5], [2012, 2009]];
export function buildYearFromYear(y) {
  for (const [before, mid] of AGE_BANDS) if (y < before) return mid;
  return y;
}

export function expectedBeds(rooms, ptype) {
  if (typeof rooms !== "number" || Number.isNaN(rooms) || !rooms) return null;
  return Math.max(0, rooms - (["D", "S"].includes(ptype) && rooms >= 5 ? 2 : 1));
}

const isNum = (v) => typeof v === "number" && !Number.isNaN(v);

// Most common street among homes (ties: alphabetical), as Predictor.home_street
export function mainStreet(homes) {
  const counts = new Map();
  for (const h of homes) if (h.street) counts.set(h.street, (counts.get(h.street) || 0) + 1);
  let best = "";
  let bestN = 0;
  for (const [st, n] of counts) if (n > bestN || (n === bestN && st < best)) { best = st; bestN = n; }
  return best;
}

export class Engine {
  static async create(load) {
    const [meta, index, point, q10, q90] = await Promise.all(
      ["meta.json", "index.json", "model_point.json", "model_q10.json", "model_q90.json"].map((p) => load(p)));
    return new Engine(load, meta, index, new Booster(point), new Booster(q10), new Booster(q90));
  }

  constructor(load, meta, index, point, q10, q90) {
    this.load = load;
    this.meta = meta;
    this.index = index;
    this.point = point;
    this.q10 = q10;
    this.q90 = q90;
    this.F = meta.features;
    this.fi = Object.fromEntries(this.F.map((f, i) => [f, i]));
    this.asOf = toDays(meta.as_of);
    this.today = toDays(meta.predict_date);
    this.pcCache = new Map();
    this.homeCache = new Map();
    const h = meta.hpi;
    const s = new Date(h.start + "T00:00:00Z");
    this.hpiStart = s.getUTCFullYear() * 12 + s.getUTCMonth();
    const l = new Date(h.latest + "T00:00:00Z");
    this.hpiLatest = l.getUTCFullYear() * 12 + l.getUTCMonth();
  }

  // ---- data files ------------------------------------------------------------------------------------
  async postcodeFile(out) {
    if (!this.index[out]) return {};
    if (!this.pcCache.has(out)) this.pcCache.set(out, this.load(`pc/${out}.json`).catch(() => ({})));
    return this.pcCache.get(out);
  }

  async homesFile(out) {
    if (!this.index[out] || !this.index[out].n_homes) return null;
    if (!this.homeCache.has(out)) {
      this.homeCache.set(out, this.load(`homes/${out}.json`).then((doc) => this.unpackHomes(out, doc)).catch(() => null));
    }
    return this.homeCache.get(out);
  }

  unpackHomes(out, doc) {
    const bf = this.meta.categorical.built_form;
    const pcs = doc.pcs.map(([pc, lat, lon]) => ({ pc, lat, lon }));
    const H = doc.homes;
    const homes = H.pc.map((pi, i) => ({
      i, out, postcode: pcs[pi].pc, lat: pcs[pi].lat, lon: pcs[pi].lon, saon: H.saon[i], paon: H.paon[i],
      street: H.street[i], lad: H.lad[i], address: normAddress(H.saon[i], H.paon[i], H.street[i]), sales: [],
    }));
    const S = doc.sales;
    const certAt = (E, j) => {
      const ep = {
        floor_area: E.fa[j], habitable_rooms: E.hr[j], epc_rating_num: E.rn[j], epc_score: E.sc[j],
        epc_potential: E.po[j], build_year: E.by[j], built_form: E.bf[j] >= 0 ? bf[E.bf[j]] : null,
        built_form_raw: E.bf[j], mains_gas: E.mg[j], floor_level: E.fl[j], epc_rating: E.r[j] === "-" ? null : E.r[j],
      };
      for (const c of this.meta.epc_x || []) ep[c] = E.x && E.x[c] ? E.x[c][j] : null;
      return ep;
    };
    const sales = S.h.map((hi, j) => {
      const home = homes[hi];
      const ep = certAt(doc.epc, j);
      const s = {
        home, date: S.d[j], price: S.p[j], type: S.t[j], nb: S.nb[j], lh: S.lh[j], lat: home.lat, lon: home.lon,
        postcode: home.postcode, lad: home.lad, epc: ep, hasEpc: ep.epc_rating_num !== null || ep.floor_area !== null,
      };
      home.sales.push(s);
      return s;
    });
    const HE = doc.hepc;
    for (const home of homes) {
      home.sales.sort((a, b) => a.date - b.date);
      home.last = home.sales.length ? home.sales[home.sales.length - 1] : null;
      home.epcOnly = !home.sales.length;
      // the home's latest certificate; older files: the certificate matched to its most recent sale with one
      if (HE && HE.has[home.i]) {
        home.epc = certAt(HE, home.i);
        home.epcDate = HE.d[home.i];
      } else {
        const withEpc = home.sales.filter((s) => s.hasEpc);
        home.epc = withEpc.length ? withEpc[withEpc.length - 1].epc : null;
        home.epcDate = null;
      }
    }
    return { homes, sales, streets: doc.streets || {} };
  }

  // Outcodes whose postcodes come within `km` of a point.
  outcodesNear(lat, lon, km) {
    const outs = [];
    for (const [out, v] of Object.entries(this.index)) {
      if (!v.bbox) continue;
      const [la0, lo0, la1, lo1] = v.bbox;
      const cl = Math.min(Math.max(lat, la0), la1);
      const co = Math.min(Math.max(lon, lo0), lo1);
      if (distKm(lat, lon, cl, co) <= km + 0.2) outs.push(out);
    }
    return outs;
  }

  async salesNear(lat, lon, km) {
    const files = await Promise.all(this.outcodesNear(lat, lon, km).map((o) => this.homesFile(o)));
    const out = [];
    for (const f of files) {
      if (!f) continue;
      for (const s of f.sales) if (s.lat !== null) out.push(s);
    }
    return out;
  }

  // ---- locating -------------------------------------------------------------------------------------
  async locate(postcodeText) {
    const pc = normPostcode(postcodeText);
    if (!pc) return { error: "invalid" };
    const file = await this.postcodeFile(outcode(pc));
    let rec = file[pc];
    let via = null;
    if (!rec) {
      // not in our data (new or outside the region): ask postcodes.io where it is, then use the nearest postcode
      const geo = await this.geocode(pc);
      if (!geo) return { error: this.index[outcode(pc)] ? "unknown" : "outside", postcode: pc };
      const near = await this.nearestPostcode(geo.lat, geo.lon, 0.5);
      if (!near) return { error: "outside", postcode: pc };
      rec = near.rec;
      via = { postcode: near.pc, dist: near.d };
    }
    const lad = this.meta.lads[rec.lad];
    return {
      postcode: via ? via.postcode : pc, entered: pc, via, lat: rec.ll[0], lon: rec.ll[1], ladIdx: rec.lad, lad,
      district: this.meta.district_names[rec.lad], lsoa: rec.lsoa, imd: rec.imd, terminated: !!rec.t,
      f: rec.f.map((v) => (v === null ? NaN : v)), k: rec.k.map((v) => (v === null ? NaN : v)),
      kt: (rec.kt || []).map((a) => a.map((v) => (v === null ? NaN : v))),
      pcf: Object.fromEntries(this.meta.pc_features.map((name, i) => [name, rec.f[i] === null ? NaN : rec.f[i]])),
      // energy efficiency of homes within 500 m: [median EPC score, share C or better, median £/yr, median £/m²/yr, n]
      en: rec.en ? rec.en.map((v) => (v === null ? NaN : v)) : null,
    };
  }

  async geocode(pc) {
    if (typeof fetch === "undefined") return null;
    try {
      const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`);
      if (!r.ok) {
        const t = await fetch(`https://api.postcodes.io/terminated_postcodes/${encodeURIComponent(pc)}`);
        if (!t.ok) return null;
        const j = await t.json();
        return j.result && j.result.latitude ? { lat: j.result.latitude, lon: j.result.longitude } : null;
      }
      const j = await r.json();
      return j.result && j.result.latitude ? { lat: j.result.latitude, lon: j.result.longitude } : null;
    } catch {
      return null;
    }
  }

  async nearestPostcode(lat, lon, maxKm) {
    let best = null;
    for (const out of this.outcodesNear(lat, lon, maxKm)) {
      const file = await this.postcodeFile(out);
      for (const [pc, rec] of Object.entries(file)) {
        const d = distKm(lat, lon, rec.ll[0], rec.ll[1]);
        if (d <= maxKm && (!best || d < best.d)) best = { pc, rec, d };
      }
    }
    return best;
  }

  // Land Registry homes in a postcode, sorted by address.
  async homesIn(postcode) {
    const f = await this.homesFile(outcode(postcode));
    return f ? f.homes.filter((h) => h.postcode === postcode) : [];
  }

  // Which home the listing is (index into homes) or null. Same rules as Predictor.guess_option.
  guessHome(homes, house, floorArea) {
    if (!homes.length) return null;
    let cand = homes.map((h, i) => i);
    const first = normAddress((house || "").split(",")[0]);
    if (looksLikeHouse(first)) {
      const toks = first.split(" ");
      const hits = cand.filter((i) => {
        const set = new Set(homes[i].address.split(" "));
        return toks.every((t) => set.has(t));
      });
      if (!hits.length) return null;
      if (hits.length === 1) return hits[0];
      cand = hits;
    }
    if (floorArea) {
      const rel = cand.filter((i) => homes[i].epc && isNum(homes[i].epc.floor_area))
        .map((i) => [Math.abs(homes[i].epc.floor_area - floorArea) / floorArea, i])
        .sort((a, b) => a[0] - b[0]);
      if (rel.length && rel[0][0] <= 0.05 && (rel.length === 1 || rel[1][0] > 0.1)) return rel[0][1];
    }
    return null;
  }

  // ---- imputation -----------------------------------------------------------------------------------
  async imputeFloorArea(lat, lon, ptype, beds, newBuild) {
    const since = addMonths(this.asOf, -96);
    const sales = (await this.salesNear(lat, lon, 5.0)).filter(
      (s) => s.type === ptype && isNum(s.epc.floor_area) && s.date >= since);
    const d = sales.map((s) => distKm(lat, lon, s.lat, s.lon));
    const rooms = expectedRooms(beds, ptype);
    for (const [radius, tol, nbOnly] of [[1.0, 0, true], [2.0, 0, false], [3.0, 1, false], [5.0, 1, false]]) {
      if (nbOnly && !newBuild) continue;
      const pick = sales.filter((s, i) => d[i] <= radius
        && (rooms === null || (isNum(s.epc.habitable_rooms) && Math.abs(s.epc.habitable_rooms - rooms) <= tol))
        && (!nbOnly || s.nb === 1));
      if (pick.length >= 8) {
        const desc = `median of ${pick.length} ${nbOnly ? "new-build " : ""}sales within ${radius} km`
          + (rooms ? ` with ${rooms}${tol ? "±1" : ""} habitable rooms` : "");
        return { value: median(pick.map((s) => s.epc.floor_area)), desc };
      }
    }
    return null;
  }

  async imputeEpc(lat, lon, postcode, ptype, newBuild) {
    if (newBuild) {
      const yr = daysToDate(this.asOf).getUTCFullYear();
      return {
        vals: { epc_rating_num: 6, epc_score: 84, epc_potential: 86, build_year: yr, mains_gas: 1,
          built_form: { D: "Detached", S: "Semi-Detached", T: "Mid-Terrace" }[ptype] || null },
        desc: "typical new-build values (EPC B, built this year)",
      };
    }
    const near = (await this.salesNear(lat, lon, 0.5)).filter((s) => s.type === ptype && isNum(s.epc.build_year));
    const samePc = near.filter((s) => s.postcode === postcode);
    let pool;
    let how;
    if (samePc.length >= 3) {
      pool = samePc;
      how = `${samePc.length} sales of the same type in ${postcode}`;
    } else {
      pool = near.filter((s) => distKm(lat, lon, s.lat, s.lon) <= 0.5);
      how = `${pool.length} sales of the same type within 500 m`;
    }
    if (pool.length < 3) return { vals: {}, desc: "" };
    const vals = {};
    const valid = new Set(this.meta.categorical.built_form);
    for (const f of EPC_FIELDS) {
      const v = pool.map((s) => s.epc[f]).filter((x) => x !== null && x !== undefined && !(typeof x === "number" && Number.isNaN(x)));
      if (f === "built_form") {
        const b = v.filter((x) => valid.has(x));
        if (b.length) vals[f] = mode(b);
      } else if (v.length) {
        vals[f] = median(v);
      }
    }
    return { vals, desc: "typical values from " + how };
  }

  // ---- price index ----------------------------------------------------------------------------------
  hpiValue(ladIdx, ptype, days) {
    const d = daysToDate(days);
    let m = d.getUTCFullYear() * 12 + d.getUTCMonth();
    m = Math.min(m, this.hpiLatest) - this.hpiStart;
    const series = this.meta.hpi.index[`${ladIdx}${ptype}`];
    let v = series ? series[m] : null;
    if (v === null || v === undefined) {
      const all = this.meta.hpi.index[`${ladIdx}ALL`];
      v = all ? all[m] : null;
    }
    return v === null || v === undefined ? NaN : v;
  }

  hpiFactor(ladIdx, ptype, fromDays, toDays_) {
    return this.hpiValue(ladIdx, ptype, toDays_) / this.hpiValue(ladIdx, ptype, fromDays);
  }

  // log price of a past sale moved to the reference month (Context._prep_sales log_adj_price)
  refPrice(home, sale) {
    return Math.log(sale.price * this.hpiFactor(home.lad, sale.type, sale.date, toDays(this.meta.ref_month)));
  }

  // ---- building the input row (Predictor.build_row) ------------------------------------------------
  // listing: {type, beds, floorArea (m²), tenure, newBuild, epcRating, house}
  async buildRow(L, loc, home) {
    const notes = { imputedFloorArea: null, imputedEpc: null };
    const ptype = L.type || (home && home.last ? home.last.type : null) || "S";
    const e = home && home.epc ? home.epc : null;
    let habitable = e ? e.habitable_rooms : null;
    if (!isNum(habitable)) habitable = expectedRooms(L.beds, ptype);
    const homeFa = e && isNum(e.floor_area) ? e.floor_area : null;
    if (!L.floorArea && homeFa === null) {
      const fa = await this.imputeFloorArea(loc.lat, loc.lon, L.type || "S", L.beds, L.newBuild);
      if (fa) notes.imputedFloorArea = fa;
    }
    const row = {
      property_type: ptype,
      new_build: L.newBuild ? 1 : 0,
      leasehold: L.tenure ? Number(L.tenure.includes("LEASE") && !L.tenure.includes("SHARE")) : Number(ptype === "F"),
      floor_area: L.floorArea || homeFa,
      habitable_rooms: habitable,
    };
    if (notes.imputedFloorArea && !row.floor_area) row.floor_area = notes.imputedFloorArea.value;
    if (e) {
      for (const c of [...EPC_FIELDS, "floor_level", ...(this.meta.epc_x || [])]) row[c] = e[c];
      if (!L.floorArea && homeFa !== null) row.floor_area = homeFa;
    } else {
      const { vals, desc } = await this.imputeEpc(loc.lat, loc.lon, loc.postcode, ptype, L.newBuild);
      for (const [k, v] of Object.entries(vals)) if (!(k in row)) row[k] = v;
      notes.imputedEpc = desc || null;
      if (L.epcRating) row.epc_rating_num = RATING_NUM[L.epcRating] ?? null;
    }
    row.built_form = listingBuiltForm(L, ptype, row.built_form);
    if (isNum(L.yearBuilt)) row.build_year = buildYearFromYear(L.yearBuilt);
    if (home) {
      const prior = home.sales.filter((s) => s.date < this.today);
      if (prior.length) {
        const last = prior[prior.length - 1];
        const f = this.hpiFactor(loc.ladIdx, ptype, last.date, this.today);
        row.log_prev_price_adj = Math.log(last.price * f);
        row.years_since_prev = (this.today - last.date) / 365.25;
        // earlier sales in the reference month's prices (as the training target)
        row.prev_price_ref = this.refPrice(home, last);
        row.n_prior_sales = prior.length;
        row.prev_new_build = last.nb;
        if (prior.length >= 2) {
          const p2 = prior[prior.length - 2];
          row.prev2_price_ref = this.refPrice(home, p2);
          row.years_since_prev2 = (this.today - p2.date) / 365.25;
        }
      }
    }
    // street-level prior means: the chosen home's street, else the postcode's most common street
    const hf = await this.homesFile(outcode(loc.postcode));
    // homes known only from their EPC have no Land Registry street: use the postcode's (Predictor.home_street)
    const street = home && !home.epcOnly ? home.street
      : (hf ? mainStreet(hf.homes.filter((h) => h.postcode === loc.postcode && !h.epcOnly)) : "");
    const key = street && street.trim() ? `${street.toUpperCase().trim()}|${loc.ladIdx}` : null;
    const sv = key && hf ? hf.streets[key] : null;
    return { row, notes, x: this.vector(row, loc, sv), street: street || null, sv };
  }

  // Model input vector in feature order; categoricals as category index, missing as NaN.
  vector(row, loc, streetVals = null) {
    const x = new Float64Array(this.F.length).fill(NaN);
    const cat = this.meta.categorical;
    const set = (f, v) => { if (f in this.fi) x[this.fi[f]] = v === null || v === undefined ? NaN : Number(v); };
    for (const [f, v] of Object.entries(row)) {
      if (f in cat) {
        const i = cat[f].indexOf(v);
        set(f, i >= 0 ? i : NaN);
      } else {
        set(f, v);
      }
    }
    set("lat", loc.lat);
    set("lon", loc.lon);
    this.meta.pc_features.forEach((f, i) => set(f, loc.f[i]));
    set("district", cat.district.indexOf(loc.district));
    const ti = TYPES.indexOf(row.property_type);
    set("local_price_knn_type", loc.k[ti]);
    (this.meta.type_features || []).forEach((f, i) => set(f, loc.kt[ti] ? loc.kt[ti][i] : NaN));
    // street features: missing street -> no earlier sales (mean NaN, count 0), as PriorMeans.query
    const sf = this.meta.street_features || [];
    sf.forEach((f, i) => set(f, streetVals ? streetVals[i] : (f.endsWith("_n") ? 0 : NaN)));
    if ("street_type_price" in this.fi) {
      set("street_type_price", streetVals ? streetVals[sf.length + 2 * ti] : NaN);
      set("street_type_price_n", streetVals ? streetVals[sf.length + 2 * ti + 1] : 0);
    }
    // derived features (Context.features)
    const num = (f) => { const v = row[f]; return v === null || v === undefined || v === "" ? NaN : Number(v); };
    const fa = num("floor_area");
    set("heat_cost_m2", num("heating_cost") / fa);
    set("area_growth", Math.log(num("area_max") / fa));
    set("area_shrink", Math.log(fa / num("area_min")));
    set("prev_price_per_m2", num("prev_price_ref") - Math.log(fa));
    set("prev_vs_local", num("prev_price_ref") - loc.k[ti]);
    for (const [f, v] of Object.entries(this.meta.time_features)) set(f, v);
    return x;
  }

  // Price with some inputs changed (e.g. the EPC rating improved): same row, location and street values.
  scenario(row, loc, sv, changes) {
    const r = { ...row, ...changes };
    return this.predict(this.vector(r, loc, sv), loc, r.property_type, { explain: false });
  }

  // ---- energy (site-only: the energy panel; not model inputs) ---------------------------------------
  async energyFile(out) {
    if (!this.index[out] || !this.index[out].n_homes) return null;
    if (!this.energyCache) this.energyCache = new Map();
    if (!this.energyCache.has(out)) this.energyCache.set(out, this.load(`energy/${out}.json`).catch(() => null));
    return this.energyCache.get(out);
  }

  // Energy-panel fields of a home's latest certificate, or null.
  async energyOf(home) {
    if (!home || !home.epc) return null;
    const f = await this.energyFile(home.out);
    const i = home.i;
    if (!f || !f.has[i]) return null;
    const txt = (k) => (k >= 0 ? f.texts[k] : null);
    const parts = {};
    for (const [k, v] of Object.entries(f.parts)) parts[k] = { eff: v.e[i], text: txt(v.t[i]), gain: v.g ? v.g[i] : null };
    const g = (k) => f[k][i];
    return {
      date: f.d[i], potentialRating: f.pr[i] === "-" ? null : f.pr[i],
      cost: { heating: g("hc"), hotWater: g("wc"), lighting: g("lc") },
      costPot: { heating: g("hcp"), hotWater: g("wcp"), lighting: g("lcp") },
      co2: g("co2"), co2Pot: g("co2p"), parts, gainAll: f.ga ? f.ga[i] : null, second: txt(f.second[i]), fuel: txt(f.fuel[i]),
    };
  }

  // Factor moving a running cost from the fuel prices of `days` (the certificate's date) to the latest month
  // (ONS CPI 04.5 electricity, gas and other fuels). 1 if unknown.
  energyPriceFactor(days) {
    const e = this.meta.energy_price_index;
    if (!e || !isNum(days)) return 1;
    const [y0, m0] = e.start.split("-").map(Number);
    const d = daysToDate(days);
    const k = Math.min(Math.max((d.getUTCFullYear() - y0) * 12 + d.getUTCMonth() - (m0 - 1), 0), e.v.length - 1);
    const f = e.v[e.v.length - 1] / e.v[k];
    return Number.isFinite(f) && f > 0 ? f : 1;
  }

  // ---- prediction (Predictor.predict) --------------------------------------------------------------
  predict(x, loc, ptype, { explain = true } = {}) {
    const s = this.meta.interval_scale;
    const p = this.point.predict(x);
    let lo = this.q10.predict(x);
    let hi = this.q90.predict(x);
    lo = p + s * (Math.min(lo, p) - p);
    hi = p + s * (Math.max(hi, p) - p);
    const nowF = this.hpiFactor(loc.ladIdx, ptype, toDays(this.meta.ref_month), this.asOf);
    const gbp = (v) => Math.exp(v) * nowF;
    const out = { p10: gbp(lo), p50: gbp(p), p90: gbp(hi), nowF, logP: p };
    if (!explain) return out;

    const phi = this.point.contrib(x);
    const groupOf = {};
    for (const [g, fs] of Object.entries(this.meta.groups)) for (const f of fs) groupOf[f] = g;
    const contributions = this.F.map((f, i) => ({
      feature: f, label: this.meta.labels[f] || f, description: (this.meta.descriptions || {})[f] || "", group: groupOf[f], value: x[i], logEffect: phi[i],
      pctEffect: (Math.exp(phi[i]) - 1) * 100,
    })).sort((a, b) => Math.abs(b.logEffect) - Math.abs(a.logEffect));
    const g = {};
    for (const c of contributions) g[c.group] = (g[c.group] || 0) + c.logEffect;
    const groups = Object.entries(g).map(([group, le]) => ({
      group, logEffect: le, pctEffect: (Math.exp(le) - 1) * 100, gbpEffect: (Math.exp(p) - Math.exp(p - le)) * nowF,
    })).sort((a, b) => Math.abs(b.logEffect) - Math.abs(a.logEffect));
    // Each feature's share of its group's £ effect (in proportion to its log effect), so the parts add up to the group
    const groupBy = Object.fromEntries(groups.map((x) => [x.group, x]));
    for (const c of contributions) {
      const gr = groupBy[c.group];
      c.gbpEffect = Math.abs(gr.logEffect) > 1e-9 ? (c.logEffect / gr.logEffect) * gr.gbpEffect : Math.exp(p) * c.logEffect * nowF;
    }
    return { ...out, contributions, groups, baseline: gbp(phi[this.F.length]), rates: this.rateSensitivity(x, nowF) };
  }

  // Re-predict with mortgage rates and Bank Rate moved by `shift` percentage points (Predictor.rate_sensitivity).
  rateSensitivity(x, nowF, shifts = [-1.5, -1.0, -0.5, 0.0, 0.5, 1.0, 1.5]) {
    const i = this.fi;
    const baseAff = x[i.affordability];
    const baseRate = x[i.rate_2y];
    return shifts.map((s) => {
      const xs = Float64Array.from(x);
      for (const c of ["bank_rate", "rate_2y", "rate_5y", "rate_2y_chg_6m", "rate_2y_chg_12m"]) xs[i[c]] += s;
      if (isNum(baseAff) && isNum(baseRate)) {
        xs[i.affordability] = (baseAff * monthlyPayment(1, baseRate + s)) / monthlyPayment(1, baseRate);
      }
      return { shift: s, p50: Math.exp(this.point.predict(xs)) * nowF };
    });
  }

  // ---- comparables (Predictor.comparables) ---------------------------------------------------------
  async comparables(row, loc, { k = 10, radiusKm = 1.5, months = 24 } = {}) {
    const since = addMonths(this.asOf, -months);
    const fa = isNum(row.floor_area) && row.floor_area ? row.floor_area : null;
    const c = (await this.salesNear(loc.lat, loc.lon, radiusKm))
      .filter((s) => s.type === row.property_type && s.date >= since)
      .map((s) => ({ s, dist: distKm(loc.lat, loc.lon, s.lat, s.lon) }))
      .filter((o) => o.dist <= radiusKm);
    const rooms = isNum(row.habitable_rooms) && row.habitable_rooms ? row.habitable_rooms : null;
    for (const o of c) {
      const sfa = o.s.epc.floor_area;
      const pen = fa ? (isNum(sfa) && sfa > 0 ? Math.abs(Math.log(sfa / fa)) : 0.3) : 0;
      const sr = o.s.epc.habitable_rooms;
      const roomPen = rooms ? (isNum(sr) ? Math.min(Math.abs(sr - rooms) * ROOM_PENALTY, 4 * ROOM_PENALTY) : ROOM_PENALTY) : 0;
      o.sim = o.dist / radiusKm + (this.asOf - o.s.date) / 30.4 / months + pen * 2 + roomPen;
    }
    return c.sort((a, b) => a.sim - b.sim).slice(0, k).map(({ s, dist, sim }) => {
      const today = s.price * this.hpiFactor(s.lad, s.type, s.date, this.asOf);
      return {
        date: s.date, address: s.home.address, home: s.home, postcode: s.postcode, price: s.price, priceToday: today, dist,
        floorArea: s.epc.floor_area, rooms: s.epc.habitable_rooms, epcRating: s.epc.epc_rating, newBuild: s.nb,
        lat: s.lat, lon: s.lon, perM2: isNum(s.epc.floor_area) ? today / s.epc.floor_area : null, similarity: sim,
      };
    }).sort((a, b) => a.dist - b.dist);
  }
}
