#!/usr/bin/env python3
"""Licence gate for candidate GitHub dependencies.

Fetches public GitHub metadata for each repo (licence, stars, last push) and
prints a verdict per repo:

  ALLOW          permissive: Apache-2.0, MIT, BSD (any variant), ISC, MPL-2.0,
                 PostgreSQL
  EXTERNAL-ONLY  GPL/AGPL family (including LGPL): run as an external process,
                 never vendor
  REVIEW         no licence, NOASSERTION, unrecognised licence, or fetch error

Only the public GitHub API is used, with a User-Agent and no authentication.
No token is read from the environment or from disk, so none can be printed.

Usage:
  python3 scripts/licence_gate.py Project-MONAI/MONAI rdkit/rdkit opencobra/cobrapy
  python3 scripts/licence_gate.py --json candidates.json
  python3 scripts/licence_gate.py --json - --strict      # JSON from stdin

JSON input accepts a list of "owner/name" strings, a list of objects with a
"repo" key, or {"repos": [...]} containing either.

Exit status is 0 unless --strict is given and any verdict is REVIEW or
EXTERNAL-ONLY.
"""

import argparse
import json
import sys
import urllib.error
import urllib.request

API_URL = "https://api.github.com/repos/{slug}"
USER_AGENT = "sancho-licence-gate/1.0"

ALLOWED_SPDX = {"Apache-2.0", "MIT", "ISC", "MPL-2.0", "PostgreSQL"}
UNLICENSED = {"NONE", "NOASSERTION", "UNKNOWN", "?"}
VERDICTS = ("ALLOW", "EXTERNAL-ONLY", "REVIEW")


def verdict_for(spdx):
    """Map an SPDX id to ALLOW, EXTERNAL-ONLY or REVIEW."""
    if not spdx:
        return "REVIEW"
    spdx = spdx.strip()
    if spdx.upper() in UNLICENSED:
        return "REVIEW"
    if spdx in ALLOWED_SPDX or spdx == "BSD" or spdx.startswith("BSD-"):
        return "ALLOW"
    if "GPL" in spdx.upper():
        return "EXTERNAL-ONLY"
    return "REVIEW"


def _row(slug, spdx, stars="-", pushed="-"):
    return {
        "slug": slug,
        "spdx": spdx,
        "stars": stars,
        "pushed": pushed,
        "verdict": verdict_for(spdx),
    }


def fetch_repo(slug, timeout):
    """Fetch one repo from the GitHub API and return a table row."""
    request = urllib.request.Request(
        API_URL.format(slug=slug),
        headers={"User-Agent": USER_AGENT, "Accept": "application/vnd.github+json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        note = {403: "rate limited or forbidden", 404: "not found"}.get(
            exc.code, "HTTP error"
        )
        return _row(slug, "ERROR: HTTP {} ({})".format(exc.code, note))
    except (urllib.error.URLError, OSError, ValueError) as exc:
        reason = getattr(exc, "reason", exc)
        return _row(slug, "ERROR: {}".format(reason))

    licence = payload.get("license") or {}
    spdx = licence.get("spdx_id") or "none"
    return _row(
        slug,
        spdx,
        stars=payload.get("stargazers_count", "-"),
        pushed=payload.get("pushed_at") or "-",
    )


def render(rows):
    """Render rows as an aligned text table."""
    headers = ("owner/repo", "spdx_id", "stars", "pushed_at", "verdict")
    cells = [
        [row["slug"], row["spdx"], str(row["stars"]), str(row["pushed"]), row["verdict"]]
        for row in rows
    ]
    widths = [len(header) for header in headers]
    for cell_row in cells:
        for index, value in enumerate(cell_row):
            widths[index] = max(widths[index], len(value))

    def line(values):
        return " | ".join(value.ljust(widths[i]) for i, value in enumerate(values))

    lines = [line(headers), "-+-".join("-" * width for width in widths)]
    lines.extend(line(cell_row) for cell_row in cells)
    return "\n".join(lines)


def load_json_repos(path):
    """Read repo names from a JSON file (or stdin when path is '-')."""
    if path == "-":
        document = json.load(sys.stdin)
    else:
        with open(path, encoding="utf-8") as handle:
            document = json.load(handle)

    if isinstance(document, dict):
        document = document.get("repos", document.get("repositories"))
    if not isinstance(document, list):
        raise SystemExit(
            'licence_gate: JSON must be a list of repos or {"repos": [...]}'
        )

    repos = []
    for item in document:
        if isinstance(item, str):
            repos.append(item)
        elif isinstance(item, dict):
            slug = (
                item.get("repo")
                or item.get("repository")
                or item.get("name")
                or item.get("slug")
            )
            if not slug:
                raise SystemExit(
                    "licence_gate: JSON object without a repo name: {!r}".format(item)
                )
            repos.append(slug)
        else:
            raise SystemExit("licence_gate: unsupported JSON entry: {!r}".format(item))
    return repos


def normalise(slug):
    """Return 'owner/name' or None when the slug is malformed."""
    parts = slug.strip().split("/")
    if len(parts) != 2 or not all(parts):
        return None
    return "/".join(parts)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Check GitHub repo licences and print a verdict table."
    )
    parser.add_argument(
        "repos",
        nargs="*",
        metavar="OWNER/REPO",
        help="repository slugs, e.g. rdkit/rdkit",
    )
    parser.add_argument(
        "--json",
        metavar="FILE",
        help="JSON file with repo names ('-' reads stdin)",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="exit 1 if any verdict is REVIEW or EXTERNAL-ONLY",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=20.0,
        help="per-request timeout in seconds (default: 20)",
    )
    args = parser.parse_args(argv)

    slugs = list(args.repos)
    if args.json:
        slugs.extend(load_json_repos(args.json))
    if not slugs:
        parser.error("give at least one OWNER/REPO argument or --json FILE")

    rows = []
    for slug in slugs:
        clean = normalise(slug)
        if clean is None:
            rows.append(_row(slug, "ERROR: invalid slug"))
        else:
            rows.append(fetch_repo(clean, args.timeout))

    print(render(rows))
    counts = {verdict: 0 for verdict in VERDICTS}
    for row in rows:
        counts[row["verdict"]] += 1
    print(
        "\n{} repo(s): {}".format(
            len(rows), ", ".join("{} {}".format(k, v) for k, v in counts.items())
        )
    )

    if args.strict and any(row["verdict"] != "ALLOW" for row in rows):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
