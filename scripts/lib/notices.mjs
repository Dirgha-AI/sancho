/** @typedef {{ name: string; version: string; licence: string; purpose: string }} LicenceRow */

export function renderNotices(rows) {
  const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const lines = [
    "# Third-party notices",
    "",
    "Generated from [`docs/licences.md`](docs/licences.md). This file is deterministic; run `npm run notices` to regenerate it.",
    "",
    "| Name | Version | Licence | Purpose |",
    "|---|---|---|---|",
  ];
  for (const row of sorted) {
    lines.push(`| ${row.name} | ${row.version} | ${row.licence} | ${row.purpose} |`);
  }
  return `${lines.join("\n")}\n`;
}
