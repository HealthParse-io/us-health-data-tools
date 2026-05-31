# @healthparse/hcris-parser

A small, **dependency-free** command-line parser for **CMS HCRIS 2552-10**
hospital cost-report data. It reads the public CMS / NBER input files and
writes **tidy CSV** to stdout (or a file). No database, no network, no
secrets — input files in, clean CSV out.

> **Hosted, searchable version:** https://hcris.io — if you just want to
> look up a hospital's financials without running anything, use the hosted
> site. This package is for people who want the raw parsing pipeline.

---

## What is HCRIS 2552-10, and why is it painful?

Every Medicare-certified hospital in the U.S. files an annual **Medicare
Cost Report** on **CMS Form 2552-10** (the "Hospital and Hospital Health
Care Complex Cost Report"). CMS collects these into the **Healthcare Cost
Report Information System (HCRIS)** and publishes the raw data; **NBER**
publishes cleaned, standardized annual extracts.

It is one of the richest public datasets on U.S. hospital finances —
beds, patient days, discharges, charges, revenues, expenses, charity care,
uncompensated care, balance sheets — and one of the most awkward to use:

- **It's not tabular.** A cost report is a stack of *worksheets* (S-3, G,
  G-2, G-3, S-10, A, D-1, …) with thousands of line items each. There is no
  "total beds" column anywhere.
- **Every value is a coordinate, not a field.** The bulk numeric file is in
  *long* format: each row is a single cell addressed by a triple —
  `(worksheet_code, line_number, column_number)` — plus a value. To get
  "total beds" you have to know it lives at worksheet `S300001`, line
  `01400`, column `00200`.
- **It's huge.** The numeric long file is roughly **300 MB and several
  million rows per fiscal year**. You can't just load it into memory.
- **The codes are undocumented in the data.** There are no labels. You need
  the Form 2552-10 instructions (CMS Pub. 15-2) and analyst references to
  know what each coordinate means.
- **Two distributions, two dialects.** CMS-direct files and NBER files
  differ in column names, date formats (`MM/DD/YYYY` vs `YYYY-MM-DD`), and
  even worksheet codes (S-10 is `S100001` in CMS files, `S100000` in some
  NBER `web_update` files).

This tool encapsulates the annoying parts: a **streaming** reader that keeps
memory flat, and a **documented field-mapping reference**
([`field-mappings.mjs`](./field-mappings.mjs)) that translates the raw
worksheet/line/column coordinates into human-readable field names. The
mappings are sourced from the **CMS Form 2552-10 worksheet instructions**
and the **RAND HCRIS analyst guide**, and the high-signal column meanings
were triangulated against known hospital filings.

---

## Where to get the data

This tool does **not** download anything. Grab the input files yourself:

- **CMS (raw, quarterly):**
  https://www.cms.gov/data-research/statistics-trends-and-reports/cost-reports
- **NBER (cleaned, annual):**
  https://www.nber.org/research/data/healthcare-cost-report-information-system-hcris

You typically need:

| File | Role |
| --- | --- |
| `addr2552_10.csv` (NBER) or a `*_rpt`-style file | report **directory**: CCN, name, address, fiscal-year dates |
| `hosp_rpt2552_10_<YEAR>.csv` | **rpt** file: maps `rpt_rec_num` → provider + fiscal year |
| `hosp_nmrc2552_10_<YEAR>_long.csv` | **numeric long** file: the raw cells |

---

## Install

Requires **Node.js ≥ 18** (uses only Node built-ins).

```bash
# Run without installing
npx @healthparse/hcris-parser --help

# Or install globally
npm install -g @healthparse/hcris-parser
parse-hcris --help

# Or clone and run directly
node parse-hcris.mjs --help
```

---

## Usage

Three modes mirror the structure of HCRIS itself. Progress is printed to
**stderr**; **stdout** is always clean CSV, so you can pipe it.

### 1. `directory` — one tidy row per filing

```bash
parse-hcris directory --rpt addr2552_10.csv --out directory.csv
```

Output columns: `ccn, provider_name, street, city, state, zip, fy_begin,
fy_end, fy_end_year, fy_end_month, control_type, provider_category,
source_file_name`.

### 2. `financials` — pivot the numeric long file into wide rows

Streams the (large) numeric long file and pivots the high-signal cells
defined in [`field-mappings.mjs`](./field-mappings.mjs) into one wide
financial row per report.

```bash
parse-hcris financials \
  --rpt  hosp_rpt2552_10_2021.csv \
  --nmrc hosp_nmrc2552_10_2021_long.csv \
  --year 2021 \
  --out  financials_2021.csv
```

Output columns: `ccn, fy_end, fy_end_year` followed by `total_beds`,
`total_bed_days_available`, `medicare_inpatient_days`,
`medicaid_inpatient_days`, `total_inpatient_days`, `total_discharges`,
`total_charges`, `net_patient_revenue`, `total_operating_expenses`,
`net_income_from_service`, `bad_debt`, `net_income`, `charity_care_cost`,
`uncompensated_care_cost`, `total_salaries`, `total_assets`,
`total_liabilities`, `fund_balance`. Cells with no value are left blank.

### 3. `worksheets` — raw line items for the documented worksheets

Emits one tidy row per cell for the documented worksheets, joined to CCN +
fiscal year. Useful if you want to build your own worksheet views.

```bash
parse-hcris worksheets \
  --rpt  hosp_rpt2552_10_2021.csv \
  --nmrc hosp_nmrc2552_10_2021_long.csv > worksheets.csv
```

Output columns: `ccn, fy_end_year, wksht_cd, line_num, clmn_num,
item_value, source_file_name`.

### Options

| Option | Modes | Meaning |
| --- | --- | --- |
| `--rpt <file>` | all | directory / rpt file |
| `--nmrc <file>` | financials, worksheets | numeric long file |
| `--year <YYYY>` | financials, worksheets | keep only this fiscal-year-end year |
| `--out <file>` | all | write CSV here (default: stdout) |
| `--list-worksheets` | — | print the documented worksheet codes and exit |
| `-h, --help` | — | usage |

---

## Try it on the sample

A tiny **synthetic** sample (4 fabricated hospitals, not real data) lives in
[`sample/`](./sample) so you can see the input/output shape immediately:

```bash
node parse-hcris.mjs directory  --rpt sample/addr2552_10.sample.csv
node parse-hcris.mjs financials --rpt sample/hosp_rpt2552_10.sample.csv \
                                --nmrc sample/hosp_nmrc2552_10_long.sample.csv
node parse-hcris.mjs worksheets --rpt sample/hosp_rpt2552_10.sample.csv \
                                --nmrc sample/hosp_nmrc2552_10_long.sample.csv
```

The expected outputs are checked in as `sample/expected-*.csv`. For example,
`financials` produces:

```csv
ccn,fy_end,fy_end_year,total_beds,total_bed_days_available,medicare_inpatient_days,...
010001,2021-12-31,2021,250,91250,18000,9000,62000,12500,480000000,310000000,...
```

---

## Memory & performance

The numeric long file is read **line-by-line via a streaming reader**. In
`financials` mode only the matched cells for known reports are accumulated
(a sparse map keyed by `rpt_rec_num`), so memory stays flat regardless of
file size. In `worksheets` mode rows are written out as they're read, so
memory is essentially constant.

---

## Notes & caveats

- **Field-mapping coverage is deliberately conservative.** The mappings
  target the highest-signal, well-understood fields. Some fields (detailed
  payer-mix charges/costs, FTEs, GME resident counts, etc.) live on
  worksheets with sub-categorization that deserves its own review and are
  intentionally left out of the pivot — use `worksheets` mode to extract
  them raw.
- **No data-quality scrubbing.** HCRIS contains genuine garbage values
  (mis-keyed filings, implausible ratios). This parser reports the data
  faithfully; sanity-checking is left to you.
- Column-name and worksheet-code aliasing across CMS/NBER vintages is
  handled where known; if your file uses a column name we don't recognize,
  open an issue.

---

## License

MIT © Healthparse. See [LICENSE](../LICENSE).
