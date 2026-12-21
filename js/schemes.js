// Government energy-efficiency schemes shown in the energy panel. Checked against GOV.UK in December 2026:
// scheme names, amounts and rules change, so re-check this list when updating the site.
export const SCHEMES_CHECKED = "December 2026";

// Each scheme: when it may apply to this home (from its EPC), and a one-line hint.
// h: { rating (A-G or null), fuel (text), heating (text), hasHeatPump, gasMains (1/0/null) }
export const SCHEMES = [
  {
    name: "Boiler Upgrade Scheme",
    url: "https://www.gov.uk/apply-boiler-upgrade-scheme",
    applies: (h) => !h.hasHeatPump,
    hint: (h) => "Grants of £7,500 towards an air or ground source heat pump (£5,000 for a biomass boiler) when "
      + "replacing gas, oil, LPG or electric heating, in England and Wales"
      + (/oil|lpg|bottled/i.test(h.fuel || "") && h.gasMains !== 1
        ? ". This home uses oil or LPG with no mains gas, so an extra £1,500 may apply until March 2027." : "."),
  },
  {
    name: "Warm Homes: Local Grant",
    url: "https://www.gov.uk/apply-warm-homes-local-grant",
    applies: (h) => !h.rating || "DEFG".includes(h.rating),
    hint: () => "Free insulation, heat pumps, solar panels or smart controls through the local council for "
      + "privately owned homes in England rated D to G, usually for household incomes of £36,000 or less.",
  },
  {
    name: "Energy Company Obligation (ECO)",
    url: "https://www.gov.uk/energy-company-obligation",
    applies: (h) => !h.rating || "DEFG".includes(h.rating),
    hint: () => "Help from energy suppliers with insulation and heating upgrades for owners of homes rated D to G "
      + "who claim certain benefits.",
  },
  {
    name: "Home Energy Advice",
    url: "https://www.gov.uk/get-home-energy-advice",
    applies: () => true,
    hint: () => "The government's free service for England and Wales: personalised recommendations, grant "
      + "eligibility checks and certified installers.",
  },
];

// GOV.UK start page of the official certificate register (search there by postcode)
export const FIND_CERTIFICATE_URL = "https://www.gov.uk/find-energy-certificate";
