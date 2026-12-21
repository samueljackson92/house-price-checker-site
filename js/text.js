// Ports of src/hpt/text.py and the address-guessing rules in src/hpt/model/predict.py.

const PC_RE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/;

export function normPostcode(pc) {
  if (typeof pc !== "string") return "";
  const s = pc.toUpperCase().replace(/\s+/g, "");
  const m = PC_RE.exec(s);
  return m ? `${m[1]} ${m[2]}` : "";
}

export const outcode = (pc) => (pc ? pc.split(" ")[0] : "");

const ABBREV = {
  FLAT: "FLAT", APARTMENT: "FLAT", APT: "FLAT", ST: "STREET", RD: "ROAD", AVE: "AVENUE", CL: "CLOSE", CT: "COURT",
  DR: "DRIVE", GDNS: "GARDENS", LN: "LANE", PL: "PLACE", SQ: "SQUARE", TER: "TERRACE", TERR: "TERRACE",
  CRES: "CRESCENT",
};

export function normAddress(...parts) {
  let s = parts.filter((p) => typeof p === "string" && p).join(" ").toUpperCase();
  s = s.replace(/&/g, " AND ");
  s = s.replace(/[^A-Z0-9 ]/g, " ");
  // "12 A" -> "12A" (but not "12 A ROAD")
  s = s.replace(/\b(\d+)\s+([A-Z])\b(?!\s*(?:ROAD|STREET))/g, "$1$2");
  return s.split(/\s+/).filter(Boolean).map((t) => ABBREV[t] || t).join(" ");
}

const HOUSE_WORDS = new Set(["HOUSE", "COTTAGE", "FARM", "FARMHOUSE", "BARN", "LODGE", "FLAT", "APARTMENT", "VILLA",
  "MILL", "HALL", "MANOR", "RECTORY", "VICARAGE", "GRANGE", "BUNGALOW", "COACH", "STABLES", "OAST", "CHAPEL",
  "SCHOOLHOUSE", "PLOT", "UNIT", "PENTHOUSE", "MAISONETTE"]);

// Does the first part of an address name a specific home ("12 High St", "Ashbrook House"),
// rather than just a street or area ("Yarnells Hill", "Ladygrove")?
export function looksLikeHouse(segment) {
  const toks = segment.split(" ").filter(Boolean);
  return toks.length > 0 && (toks.some((t) => /\d/.test(t)) || toks.some((t) => HOUSE_WORDS.has(t)));
}

// Sort addresses with numbers in numeric order ("2 X" before "10 X").
export const addressSortKey = (a) => a.replace(/\d+/g, (m) => m.padStart(5, "0"));

export const titleCase = (s) => (s || "").toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
