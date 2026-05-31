# US Health Data Tools

Open-source command-line tools for parsing the awkward, high-value public
datasets that describe the U.S. healthcare system — Medicare cost reports,
price transparency files, and friends. Maintained by **Healthparse**.

These are the same parsing pipelines that power our hosted, searchable
products — extracted, cleaned up, and released so you can run them yourself.
No databases, no API keys, no proprietary glue: **public input files in,
tidy CSV out.**

## Tools

| Tool | What it does | Hosted version |
| --- | --- | --- |
| [`hcris/`](./hcris) — `@healthparse/hcris-parser` | Parse CMS HCRIS **2552-10** hospital cost reports (CMS / NBER) into tidy CSV: facility directory, pivoted financials, and raw worksheet line items. | [hcris.io](https://hcris.io) |

More tools will be added over time.

## Design principles

- **Dependency-free where possible.** Tools use Node.js built-ins so they
  run anywhere with no install friction.
- **Streaming-first.** These datasets are large (hundreds of MB, millions
  of rows). Tools read line-by-line and keep memory flat.
- **Documented provenance.** The field mappings — the genuinely valuable
  part — cite the official form instructions and analyst references so you
  can verify them yourself.
- **No secrets, no network, no DB.** Every tool reads public input files
  and writes CSV. That's it.

## Hosted versions

If you'd rather search and explore the data than run a parser, the hosted
products built on these pipelines are linked in the table above.

## Contributing

Issues and PRs welcome — especially additional field mappings, support for
more dataset vintages, and new datasets. Each tool lives in its own
directory with its own README and (synthetic) sample data.

## License

MIT © Healthparse. See [LICENSE](./LICENSE).
