#!/usr/bin/env node
// parse-hcris.mjs
//
// A standalone, dependency-free parser for CMS HCRIS 2552-10 cost report
// data as published by CMS (raw) and NBER (cleaned). It reads the public
// input files, parses them via the documented 2552-10 field mappings, and
// writes tidy CSV to stdout (or an --out file).
//
// No database, no network, no environment secrets. Input files in, CSV out.
//
//   CMS:  https://www.cms.gov/data-research/statistics-trends-and-reports/cost-reports
//   NBER: https://www.nber.org/research/data/healthcare-cost-report-information-system-hcris
//
// Three modes (mirroring the structure of HCRIS itself):
//
//   directory   Parse the report directory file (NBER addr2552_10.csv or a
//               CMS *_rpt.csv-style file) into one tidy row per filing:
//               CCN, provider name, address, fiscal-year dates.
//
//   financials  Stream the numeric long file (hosp_nmrc2552_10_<YEAR>_long.csv,
//               ~300MB / millions of rows) and PIVOT the high-signal cells
//               defined in field-mappings.mjs into one wide financial row
//               per report. Requires the rpt file to map rpt_rec_num →
//               (ccn, fiscal-year). Memory stays flat: only matched cells
//               for known reports are accumulated.
//
//   worksheets  Stream the numeric long file and emit the raw line items
//               (one tidy row per cell) for the documented worksheets,
//               joined to CCN + fiscal year. Useful for rebuilding any
//               worksheet view yourself.
//
// Usage examples are in `--help`.

import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { basename } from "node:path";
import { stdout } from "node:process";
import {
  KEY_COMBOS,
  FINANCIAL_COLS,
  WORKSHEETS,
  WORKSHEET_LABELS,
} from "./field-mappings.mjs";

// ───────────────────────────── CSV helpers ─────────────────────────────

// RFC-4180-ish CSV line parser: handles quoted fields and doubled quotes.
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') {
        inQ = false;
      } else {
        cur += c;
      }
    } else if (c === '"') {
      inQ = true;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

// Quote a single CSV cell only when required (comma, quote, newline).
function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (s.includes('"') || s.includes(",") || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function csvRow(values) {
  return values.map(csvCell).join(",");
}

// ──────────────────────────── value parsing ────────────────────────────

function parseNumOrNull(s) {
  if (s === undefined || s === null) return null;
  const t = String(s).trim();
  if (t === "" || t.toUpperCase() === "NA" || t === "." || t === "-") return null;
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function parseIntOrNull(s) {
  const n = parseNumOrNull(s);
  return n === null ? null : Math.trunc(n);
}

// Normalise a fiscal-year date to ISO (YYYY-MM-DD). Accepts NBER's
// YYYY-MM-DD and CMS-direct MM/DD/YYYY.
function parseDateOrNull(s) {
  if (s === undefined || s === null) return null;
  const t = String(s).trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

function fyEndYear(isoDate) {
  if (!isoDate) return null;
  const m = isoDate.match(/^(\d{4})/);
  return m ? Number(m[1]) : null;
}

function fyEndMonth(isoDate) {
  if (!isoDate) return null;
  const m = isoDate.match(/^\d{4}-(\d{2})/);
  return m ? Number(m[1]) : null;
}

// ─────────────────────── directory column aliases ──────────────────────

// HCRIS / NBER column naming varies between vintages and between the CMS
// and NBER distributions. Accept multiple aliases per output field.
const DIRECTORY_COLS = {
  ccn: ["prvdr_num", "ccn", "provider_number"],
  provider_name: ["prvdr_name", "provider_name", "name", "hosp_name"],
  street: ["street_addr", "street", "address1"],
  city: ["city"],
  state: ["state_code", "state"],
  zip: ["zip_code", "zip"],
  fy_begin: ["fy_bgn_dt", "fy_begin", "fiscal_year_begin", "fyb"],
  fy_end: ["fy_end_dt", "fy_end", "fiscal_year_end", "fye"],
  control_type: ["ctrl_type", "control_type", "type_of_control"],
  provider_category: ["prvdr_ctgry", "hospital_type", "type_of_facility"],
};

const DIRECTORY_OUTPUT_COLS = [
  "ccn",
  "provider_name",
  "street",
  "city",
  "state",
  "zip",
  "fy_begin",
  "fy_end",
  "fy_end_year",
  "fy_end_month",
  "control_type",
  "provider_category",
  "source_file_name",
];

function buildHeaderIndex(headerCols, spec) {
  const lc = headerCols.map((h) => h.trim().toLowerCase());
  const out = {};
  for (const [field, aliases] of Object.entries(spec)) {
    for (const alias of aliases) {
      const idx = lc.indexOf(alias.toLowerCase());
      if (idx !== -1) {
        out[field] = idx;
        break;
      }
    }
  }
  return out;
}

// ───────────────────────────── output sink ─────────────────────────────

function openOutput(outPath) {
  if (!outPath) {
    return {
      write: (s) => stdout.write(s),
      close: async () => {},
    };
  }
  const ws = createWriteStream(outPath, { encoding: "utf8" });
  return {
    write: (s) => ws.write(s),
    close: () =>
      new Promise((resolve, reject) => {
        ws.end((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// Progress / status goes to stderr so stdout stays clean CSV.
function log(...args) {
  process.stderr.write(args.join(" ") + "\n");
}

// ─────────────────────────────── modes ─────────────────────────────────

// directory: parse the report directory file into tidy CSV rows.
async function runDirectory({ rptCsv, out }) {
  const sink = openOutput(out);
  const sourceName = basename(rptCsv);
  const rl = createInterface({
    input: createReadStream(rptCsv, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  let headerIdx = null;
  let emitted = 0;
  let skippedNoCcn = 0;
  let skippedNoFy = 0;

  sink.write(csvRow(DIRECTORY_OUTPUT_COLS) + "\n");

  for await (const line of rl) {
    if (!line.trim()) continue;
    if (!headerIdx) {
      const header = parseCsvLine(line);
      headerIdx = buildHeaderIndex(header, DIRECTORY_COLS);
      const missing = ["ccn", "fy_end"].filter((k) => headerIdx[k] === undefined);
      if (missing.length > 0) {
        log(`Error: missing required column(s) in directory header: ${missing.join(", ")}`);
        log(`Available columns: ${header.slice(0, 30).join(", ")} ...`);
        process.exitCode = 1;
        await sink.close();
        return;
      }
      continue;
    }
    const fields = parseCsvLine(line);
    const ccn = (fields[headerIdx.ccn] ?? "").trim();
    if (!ccn) {
      skippedNoCcn++;
      continue;
    }
    const fyEnd = parseDateOrNull(fields[headerIdx.fy_end]);
    if (!fyEnd) {
      skippedNoFy++;
      continue;
    }
    const getStr = (k) =>
      headerIdx[k] === undefined ? null : (fields[headerIdx[k]] ?? "").trim() || null;

    const row = {
      ccn,
      provider_name: getStr("provider_name") ?? "Unknown",
      street: getStr("street"),
      city: getStr("city"),
      state: getStr("state"),
      zip: getStr("zip"),
      fy_begin: parseDateOrNull(fields[headerIdx.fy_begin]),
      fy_end: fyEnd,
      fy_end_year: fyEndYear(fyEnd),
      fy_end_month: fyEndMonth(fyEnd),
      control_type: getStr("control_type"),
      provider_category: getStr("provider_category"),
      source_file_name: sourceName,
    };
    sink.write(csvRow(DIRECTORY_OUTPUT_COLS.map((c) => row[c])) + "\n");
    emitted++;
  }

  await sink.close();
  log(`Done. Wrote ${emitted} directory rows.`);
  if (skippedNoCcn) log(`  skipped (no CCN): ${skippedNoCcn}`);
  if (skippedNoFy) log(`  skipped (no fiscal-year end): ${skippedNoFy}`);
}

// Build a Map<rpt_rec_num, { ccn, fyEndYear, fyEnd }> from the rpt file.
// This is the join key between the directory and the numeric long file.
async function loadRptIndex(rptCsv) {
  log(`-> Reading rpt file ${rptCsv}`);
  const rl = createInterface({
    input: createReadStream(rptCsv, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  const idx = new Map();
  let headerLookup = null;
  let rows = 0;
  for await (const raw of rl) {
    if (!raw) continue;
    const fields = parseCsvLine(raw);
    if (!headerLookup) {
      const headerCols = fields.map((h) => h.trim().toLowerCase());
      headerLookup = {
        rpt_rec_num: headerCols.indexOf("rpt_rec_num"),
        prvdr_num: headerCols.indexOf("prvdr_num"),
        fy_end_dt: headerCols.indexOf("fy_end_dt"),
      };
      if (
        headerLookup.rpt_rec_num < 0 ||
        headerLookup.prvdr_num < 0 ||
        headerLookup.fy_end_dt < 0
      ) {
        throw new Error(
          `rpt file missing required columns (rpt_rec_num, prvdr_num, fy_end_dt). Got: ${headerCols.join(",")}`
        );
      }
      continue;
    }
    rows++;
    const rptRecNum = fields[headerLookup.rpt_rec_num]?.trim();
    const ccn = fields[headerLookup.prvdr_num]?.trim();
    const fyEnd = parseDateOrNull(fields[headerLookup.fy_end_dt]?.trim());
    if (!rptRecNum || !ccn || !fyEnd) continue;
    const year = fyEndYear(fyEnd);
    if (!year || year < 1990 || year > 2035) continue;
    idx.set(rptRecNum, { ccn, fyEndYear: year, fyEnd });
  }
  log(`   ${idx.size} reports indexed from ${rows} rows`);
  return idx;
}

// financials: stream the numeric long file, pivot KEY_COMBOS cells into a
// sparse per-report map, then emit one wide CSV row per report. Optionally
// filter to a single fiscal year with --year.
async function runFinancials({ rptCsv, nmrcCsv, year, out }) {
  const rptIndex = await loadRptIndex(rptCsv);

  log(`-> Streaming numeric long file ${nmrcCsv}`);
  const rl = createInterface({
    input: createReadStream(nmrcCsv, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  // Map<rpt_rec_num, { [field]: value }> — sparse; only matched cells.
  const financials = new Map();
  let headerSeen = false;
  let scanned = 0;
  let matched = 0;

  for await (const raw of rl) {
    if (!raw) continue;
    if (!headerSeen) {
      headerSeen = true;
      continue;
    }
    scanned++;
    // Hot path: manual field slicing. The long file has no quoted fields
    // (per NBER's spec), so indexOf-based splitting is both safe and fast.
    const c1 = raw.indexOf(",");
    const c2 = raw.indexOf(",", c1 + 1);
    const c3 = raw.indexOf(",", c2 + 1);
    const c4 = raw.indexOf(",", c3 + 1);
    if (c4 < 0) continue;
    const rptRecNum = raw.slice(0, c1);
    const wksht = raw.slice(c1 + 1, c2);
    const lineNum = raw.slice(c2 + 1, c3);
    const colNum = raw.slice(c3 + 1, c4);
    const field = KEY_COMBOS[`${wksht}|${colNum}|${lineNum}`];
    if (!field) continue;
    const meta = rptIndex.get(rptRecNum);
    if (!meta) continue;
    if (year && meta.fyEndYear !== year) continue;
    const val = parseNumOrNull(raw.slice(c4 + 1));
    if (val === null) continue;
    let bucket = financials.get(rptRecNum);
    if (!bucket) {
      bucket = {};
      financials.set(rptRecNum, bucket);
    }
    bucket[field] = val;
    matched++;
    if (scanned % 1_000_000 === 0) {
      log(`   scanned ${scanned} rows, matched ${matched}, reports ${financials.size}`);
    }
  }
  log(`   scanned ${scanned} rows, matched ${matched}, reports ${financials.size}`);

  const sink = openOutput(out);
  const header = ["ccn", "fy_end", "fy_end_year", ...FINANCIAL_COLS];
  sink.write(csvRow(header) + "\n");

  let emitted = 0;
  for (const [rptRecNum, bucket] of financials.entries()) {
    const meta = rptIndex.get(rptRecNum);
    if (!meta) continue;
    const row = [meta.ccn, meta.fyEnd, meta.fyEndYear, ...FINANCIAL_COLS.map((c) => bucket[c] ?? null)];
    sink.write(csvRow(row) + "\n");
    emitted++;
  }
  await sink.close();
  log(`Done. Wrote ${emitted} pivoted financial rows.`);
}

// worksheets: stream the numeric long file and emit the raw line items for
// the documented worksheets, one tidy row per cell, joined to CCN + FY.
async function runWorksheets({ rptCsv, nmrcCsv, year, out }) {
  const rptIndex = await loadRptIndex(rptCsv);
  const sourceName = basename(nmrcCsv);

  log(`-> Streaming numeric long file ${nmrcCsv}`);
  const rl = createInterface({
    input: createReadStream(nmrcCsv, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  const sink = openOutput(out);
  sink.write(
    csvRow(["ccn", "fy_end_year", "wksht_cd", "line_num", "clmn_num", "item_value", "source_file_name"]) + "\n"
  );

  let headerSeen = false;
  let scanned = 0;
  let kept = 0;

  for await (const raw of rl) {
    if (!raw) continue;
    if (!headerSeen) {
      headerSeen = true;
      continue;
    }
    scanned++;
    const c1 = raw.indexOf(",");
    const c2 = raw.indexOf(",", c1 + 1);
    if (c2 < 0) continue;
    const wksht = raw.slice(c1 + 1, c2);
    if (!WORKSHEETS.has(wksht)) continue;
    const c3 = raw.indexOf(",", c2 + 1);
    const c4 = raw.indexOf(",", c3 + 1);
    if (c4 < 0) continue;
    const rptRecNum = raw.slice(0, c1);
    const meta = rptIndex.get(rptRecNum);
    if (!meta) continue;
    if (year && meta.fyEndYear !== year) continue;
    const value = parseNumOrNull(raw.slice(c4 + 1));
    if (value === null) continue;
    const lineNum = raw.slice(c2 + 1, c3);
    const colNum = raw.slice(c3 + 1, c4);
    sink.write(
      csvRow([meta.ccn, meta.fyEndYear, wksht, lineNum, colNum, value, sourceName]) + "\n"
    );
    kept++;
    if (scanned % 1_000_000 === 0) {
      log(`   scanned ${scanned} rows, kept ${kept}`);
    }
  }
  await sink.close();
  log(`Done. Wrote ${kept} worksheet line items (scanned ${scanned} rows).`);
}

// ────────────────────────────── CLI glue ───────────────────────────────

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--list-worksheets") args.listWorksheets = true;
    else if (a === "--rpt") args.rpt = argv[++i];
    else if (a === "--nmrc") args.nmrc = argv[++i];
    else if (a === "--out" || a === "-o") args.out = argv[++i];
    else if (a === "--year") args.year = Number(argv[++i]);
    else if (a.startsWith("--rpt=")) args.rpt = a.slice(6);
    else if (a.startsWith("--nmrc=")) args.nmrc = a.slice(7);
    else if (a.startsWith("--out=")) args.out = a.slice(6);
    else if (a.startsWith("--year=")) args.year = Number(a.slice(7));
    else args._.push(a);
  }
  return args;
}

const HELP = `parse-hcris — CMS HCRIS 2552-10 cost-report parser (CSV in, tidy CSV out)

USAGE
  parse-hcris <mode> [options]

MODES
  directory    Parse the report directory file into one tidy row per filing
               (CCN, name, address, fiscal-year dates).
                 --rpt <file>   directory / rpt file (NBER addr2552_10.csv
                                or a CMS *_rpt.csv-style file)   [required]

  financials   Pivot the numeric long file's high-signal cells (per
               field-mappings.mjs) into one wide financial row per report.
                 --rpt <file>   rpt file (rpt_rec_num,prvdr_num,fy_end_dt) [required]
                 --nmrc <file>  numeric long file
                                (hosp_nmrc2552_10_<YEAR>_long.csv)         [required]

  worksheets   Emit raw line items (one row per cell) for the documented
               worksheets, joined to CCN + fiscal year.
                 --rpt <file>   rpt file                                   [required]
                 --nmrc <file>  numeric long file                          [required]

COMMON OPTIONS
  --year <YYYY>   keep only this fiscal-year-end year (financials/worksheets)
  --out <file>    write CSV here (default: stdout). Progress goes to stderr.
  --list-worksheets   print the documented worksheet codes and exit
  -h, --help          show this help

EXAMPLES
  parse-hcris directory  --rpt addr2552_10.csv --out directory.csv
  parse-hcris financials --rpt hosp_rpt2552_10_2021.csv \\
                         --nmrc hosp_nmrc2552_10_2021_long.csv \\
                         --year 2021 --out financials_2021.csv
  parse-hcris worksheets --rpt hosp_rpt2552_10_2021.csv \\
                         --nmrc hosp_nmrc2552_10_2021_long.csv > worksheets.csv

Data sources:
  CMS:  https://www.cms.gov/data-research/statistics-trends-and-reports/cost-reports
  NBER: https://www.nber.org/research/data/healthcare-cost-report-information-system-hcris

Hosted, searchable version: https://hcris.io
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.listWorksheets) {
    for (const [code, label] of Object.entries(WORKSHEET_LABELS)) {
      process.stdout.write(`${code}  ${label}\n`);
    }
    return;
  }

  const mode = args._[0];
  if (args.help || !mode) {
    process.stdout.write(HELP);
    if (!mode && !args.help) process.exitCode = 1;
    return;
  }

  if (mode === "directory") {
    if (!args.rpt) {
      log("Error: directory mode requires --rpt <file>");
      process.exitCode = 1;
      return;
    }
    await runDirectory({ rptCsv: args.rpt, out: args.out });
  } else if (mode === "financials") {
    if (!args.rpt || !args.nmrc) {
      log("Error: financials mode requires --rpt <file> and --nmrc <file>");
      process.exitCode = 1;
      return;
    }
    await runFinancials({ rptCsv: args.rpt, nmrcCsv: args.nmrc, year: args.year, out: args.out });
  } else if (mode === "worksheets") {
    if (!args.rpt || !args.nmrc) {
      log("Error: worksheets mode requires --rpt <file> and --nmrc <file>");
      process.exitCode = 1;
      return;
    }
    await runWorksheets({ rptCsv: args.rpt, nmrcCsv: args.nmrc, year: args.year, out: args.out });
  } else {
    log(`Error: unknown mode "${mode}". Run --help for usage.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(String(err && err.stack ? err.stack : err) + "\n");
  process.exit(1);
});
