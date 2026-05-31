// field-mappings.mjs
//
// The CMS HCRIS 2552-10 worksheet/line/column → field-name reference.
//
// This is the genuinely valuable, IP-free part of the parser: a curated,
// provenance-documented map from raw HCRIS coordinates to human-readable
// financial/utilization field names. Anyone parsing the numeric long file
// faces the same wall — millions of `(worksheet, line, column, value)`
// tuples with no labels. These mappings turn that into tidy columns.
//
// ── How HCRIS coordinates work ──
//   Every numeric value in a cost report is addressed by a triple:
//     wksht_cd  — 7-char worksheet code (e.g. "S300001" = Wksht S-3 Part I)
//     line_num  — 5-char zero-padded line number  (e.g. "01400" = line 14)
//     clmn_num  — 5-char zero-padded column number (e.g. "00200" = column 2)
//   NBER's long file emits one row per populated cell. We key on the
//   "wksht_cd|clmn_num|line_num" string (column before line — matching the
//   pivot order used downstream).
//
// ── Provenance ──
//   Field mappings sourced from:
//     • CMS Form 2552-10 (Hospital and Hospital Health Care Complex Cost
//       Report) worksheet instructions, CMS Pub. 15-2.
//     • The RAND Hospital Cost Report (HCRIS) analyst guide, which
//       documents column semantics for the high-signal worksheets.
//   Column meanings on S-3 Part I were additionally triangulated against
//   known hospital filings (e.g. Mayo, Cleveland Clinic Avon, Hoag,
//   NYP/Queens) to confirm the Title XVIII / Title XIX / total-day columns.
//
//   References:
//     CMS HCRIS:  https://www.cms.gov/data-research/statistics-trends-and-reports/cost-reports
//     NBER HCRIS: https://www.nber.org/research/data/healthcare-cost-report-information-system-hcris
//     RAND guide: https://www.hospitaldatasets.org/

// Map of "wksht_cd|clmn_num|line_num" → tidy field name. Keys use NBER's
// zero-padded 5-char line/column format. This is a conservative,
// high-signal subset — each mapping is documented with its source
// worksheet / line / column so it can be independently verified against
// the CMS form instructions.
export const KEY_COMBOS = {
  // ── S-3 Part I (Hospital Statistical Data) ──
  // Line 14 (01400) = "Total Hospital". Column meanings:
  //   col 2  (00200) = Adult & Peds Beds (count)
  //   col 3  (00300) = Total Bed Days Available (= beds × days in period)
  //   col 6  (00600) = Title XVIII (Medicare) inpatient days
  //   col 7  (00700) = Title XIX (Medicaid) inpatient days
  //   col 8  (00800) = Total inpatient days (all payers)
  //   col 15 (01500) = Total Discharges (all payers)
  "S300001|00200|01400": "total_beds",
  "S300001|00300|01400": "total_bed_days_available",
  "S300001|00600|01400": "medicare_inpatient_days",
  "S300001|00700|01400": "medicaid_inpatient_days",
  "S300001|00800|01400": "total_inpatient_days",
  "S300001|01500|01400": "total_discharges",

  // ── G-2 (Patient Revenues by Component) ──
  // col 1 = Inpatient, col 2 = Outpatient, col 3 = Total.
  // Line 18 (01800) = Total gross patient charges.
  "G200000|00300|01800": "total_charges", // total gross patient charges (IP+OP)

  // ── G-3 (Statement of Revenues and Expenses) ──
  // col 1 (00100) is the dollar column.
  "G300000|00100|00300": "net_patient_revenue", // net patient revenue
  "G300000|00100|00400": "total_operating_expenses", // total operating expenses
  "G300000|00100|00500": "net_income_from_service", // net income from patient services
  "G300000|00100|02400": "bad_debt", // total bad debt
  "G300000|00100|02900": "net_income", // net income (loss) for the period

  // ── S-10 (Uncompensated & Indigent Care) ──
  // Line 20 (02000) col 3 = total cost of charity care (col 1 + col 2).
  // Line 31 (03100) col 1 = total uncompensated care cost.
  //
  // Two worksheet codes exist for S-10: NBER's web_update files use
  // `S100000`; CMS's direct HOSP10_FYNNNN_nmrc.csv files use `S100001`.
  // Both are accepted — only one will be present in a given file, so
  // there is no conflict.
  "S100000|00300|02000": "charity_care_cost",
  "S100000|00100|03100": "uncompensated_care_cost",
  "S100001|00300|02000": "charity_care_cost",
  "S100001|00100|03100": "uncompensated_care_cost",

  // ── S-3 Part II (Wages / Salaries / Contract Labor) ──
  // Line 1 (00100), col 4 (00400) = total wages + salaries + contract
  // labor for the entire hospital complex.
  "S300002|00400|00100": "total_salaries",

  // ── G (Balance Sheet) ──
  // col 1 (00100) is the dollar-value column.
  //   Line 36 (03600) = Total Assets
  //   Line 51 (05100) = Total Liabilities
  //   Line 59 (05900) = Total Fund Balance (Net Position)
  // Verified via the balance-sheet identity (assets − liabilities = fund
  // balance) on sample filings. Line 60 (Total Liab + Fund Bal) is always
  // equal to total assets and therefore redundant, so it is omitted.
  "G000000|00100|03600": "total_assets",
  "G000000|00100|05100": "total_liabilities",
  "G000000|00100|05900": "fund_balance",
};

// Ordered list of distinct financial field names produced by KEY_COMBOS.
// Used as the CSV column order for the pivoted "financials" output. The
// Set preserves first-seen insertion order, matching the worksheet
// grouping above.
export const FINANCIAL_COLS = [...new Set(Object.values(KEY_COMBOS))];

// Worksheet codes surfaced by the raw line-item ("worksheets") output
// mode. The full long file has 8M+ rows per fiscal year; this filter
// keeps only the worksheets with documented, high-signal content.
export const WORKSHEETS = new Set([
  "S300001", // S-3 Part I   — Hospital statistics
  "S300002", // S-3 Part II  — Wages, FTEs, contract labor
  "S300003", // S-3 Part III — Reclassified wages
  "G000000", // G            — Balance sheet
  "G200000", // G-2          — Patient revenues by IP/OP
  "G300000", // G-3          — Revenues & expenses statement
  "S100000", // S-10         — Uncompensated & indigent care
  "S100001", // S-10 Pt I    — Uncompensated & indigent care (alt code)
  "A000000", // A            — Cost trial balance
  "D100000", // D-1          — Inpatient operating cost computation
  "D300000", // D-3          — Inpatient ancillary cost apportionment
  "E400000", // E-4          — Direct GME
]);

// Human-readable labels for the worksheet codes (used in --list-worksheets
// and as documentation). Purely informational.
export const WORKSHEET_LABELS = {
  S300001: "S-3 Part I — Hospital statistical data",
  S300002: "S-3 Part II — Wages, salaries, contract labor",
  S300003: "S-3 Part III — Reclassified wages",
  G000000: "G — Balance sheet",
  G200000: "G-2 — Patient revenues by inpatient/outpatient",
  G300000: "G-3 — Statement of revenues and expenses",
  S100000: "S-10 — Uncompensated & indigent care",
  S100001: "S-10 Part I — Uncompensated & indigent care (alt code)",
  A000000: "A — Reclassification & adjustment of trial balance of expenses",
  D100000: "D-1 — Computation of inpatient operating cost",
  D300000: "D-3 — Inpatient ancillary service cost apportionment",
  E400000: "E-4 — Direct graduate medical education (GME)",
};
