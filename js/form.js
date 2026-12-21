// The manual listing form: reading, validating, and saving it in the URL hash and localStorage.

import { normPostcode } from "./text.js";

const SUBTYPES = {
  // builtForm: the EPC built form this choice implies (null: keep the EPC's, or the neighbours')
  detached: { type: "D", label: "Detached house", builtForm: "Detached" },
  semi: { type: "S", label: "Semi-detached house", builtForm: "Semi-Detached" },
  terraced: { type: "T", label: "Terraced house", builtForm: null },
  end: { type: "T", label: "End of terrace house", builtForm: "End-Terrace" },
  town: { type: "T", label: "Town house", builtForm: null },
  bungalow_d: { type: "D", label: "Detached bungalow", builtForm: "Detached" },
  bungalow_s: { type: "S", label: "Semi-detached bungalow", builtForm: "Semi-Detached" },
  flat: { type: "F", label: "Flat" },
  maisonette: { type: "F", label: "Maisonette" },
};
const FIELDS = ["link", "price", "postcode", "house", "street", "subtype", "beds", "baths", "receptions", "area",
  "areaUnit", "tenure", "epc", "yearBuilt", "plot", "parking", "garden"];
const CHECKS = ["newBuild", "shared", "retirement", "auction", "listed", "flooded"];
const STORE = "hpt-form-v1";
const SQFT_PER_SQM = 10.7639;

const num = (s) => {
  if (s === null || s === undefined) return null;
  const v = parseFloat(String(s).replace(/[£,\s]/g, ""));
  return Number.isFinite(v) ? v : null;
};

export function readForm(form) {
  const raw = {};
  for (const f of FIELDS) raw[f] = form.elements[f].value.trim();
  for (const c of CHECKS) raw[c] = form.elements[c].checked;
  return raw;
}

export function writeForm(form, raw) {
  for (const f of FIELDS) if (raw[f] !== undefined && form.elements[f]) form.elements[f].value = raw[f];
  for (const c of CHECKS) if (raw[c] !== undefined && form.elements[c]) form.elements[c].checked = !!raw[c];
}

// Form values -> listing used by the engine and the page. Returns {listing} or {errors: {field: message}}.
export function toListing(raw) {
  const errors = {};
  const price = num(raw.price);
  if (!price || price < 10000) errors.price = "Enter the asking price in pounds.";
  const postcode = normPostcode(raw.postcode);
  if (!postcode) errors.postcode = "Enter a full postcode, e.g. OX4 1EU.";
  const beds = num(raw.beds);
  if (beds === null || beds < 0) errors.beds = "Enter the number of bedrooms.";
  const sub = SUBTYPES[raw.subtype] || SUBTYPES.semi;
  let area = num(raw.area);
  if (area !== null && area <= 0) area = null;
  const sqm = area === null ? null : raw.areaUnit === "sqm" ? area : area / SQFT_PER_SQM;
  if (sqm !== null && (sqm < 15 || sqm > 2000)) errors.area = "That floor area looks wrong – check the unit.";
  const yearBuilt = num(raw.yearBuilt);
  const thisYear = new Date().getFullYear();
  if (yearBuilt !== null && (yearBuilt < 1500 || yearBuilt > thisYear + 2)) errors.yearBuilt = `Enter a year between 1500 and ${thisYear + 2}.`;
  if (Object.keys(errors).length) return { errors };
  const house = raw.house || "";
  return {
    listing: {
      price, postcode, house, street: raw.street || "", address: [house, raw.street].filter(Boolean).join(", "),
      type: sub.type, subtypeLabel: sub.label, builtForm: sub.builtForm || null, beds: Math.round(beds), baths: num(raw.baths),
      receptions: num(raw.receptions), floorArea: sqm ? Math.round(sqm * 10) / 10 : null,
      tenure: raw.tenure || "", epcRating: raw.epc || "", yearBuilt: yearBuilt === null ? null : Math.round(yearBuilt), plot: num(raw.plot), parking: raw.parking || "",
      garden: raw.garden || "", newBuild: !!raw.newBuild, shared: !!raw.shared, retirement: !!raw.retirement,
      auction: !!raw.auction, listed: !!raw.listed, flooded: !!raw.flooded, link: safeLink(raw.link),
    },
  };
}

function safeLink(s) {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

// ---- saved state: #f=<base64url JSON> in the URL (never sent to a server) and localStorage -------------
function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// Keep only non-empty values so links stay short.
function compact(state) {
  const out = {};
  for (const [k, v] of Object.entries(state)) if (v !== "" && v !== false && v !== null && v !== undefined) out[k] = v;
  return out;
}

export function saveState(state) {
  const c = compact(state);
  const hash = "#f=" + b64urlEncode(JSON.stringify(c));
  history.replaceState(null, "", hash);
  try { localStorage.setItem(STORE, JSON.stringify(c)); } catch { /* private mode */ }
  return location.href;
}

export function loadState() {
  const m = /[#&]f=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    try { return { state: JSON.parse(b64urlDecode(m[1])), from: "link" }; } catch { /* fall through */ }
  }
  try {
    const s = localStorage.getItem(STORE);
    if (s) return { state: JSON.parse(s), from: "storage" };
  } catch { /* ignore */ }
  return null;
}

export function clearState() {
  history.replaceState(null, "", location.pathname + location.search);
  try { localStorage.removeItem(STORE); } catch { /* ignore */ }
}

export const FORM_DEFAULTS = { subtype: "semi", beds: "3", areaUnit: "sqft" };
