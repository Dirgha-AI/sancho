# Google MCP servers: what exists, and what we actually need

Read from `google/mcp` (the official index, 4.7k★), the individual repos, and the GitHub API on 2026-12-01. Star counts and dates drift; the product list changes more slowly.

## Google's remote MCP servers (managed, endpoint-based)

Available GA or preview via Google-managed endpoints: AlloyDB for PostgreSQL, BigQuery, Bigtable, Cloud Resource Manager, Cloud SQL (MySQL, PostgreSQL, SQL Server), Compute Engine, Developer Knowledge API, Firestore, Google Maps Grounding Lite, Google Security Operations (Chronicle), GKE, Spanner, **Cloud Run (GA)**, Cloud Storage.

These need no deployment — you enable them and point an agent at the endpoint. For a team with $100 of credits and four days, that is the cheapest enterprise story available: the agent's tools are Google-managed services, not scripts we maintain.

## Google's open-source MCP servers (run locally or deploy)

| Server | Repo | What it does | Do we need it |
| :--- | :--- | :--- | :--- |
| **MCP Toolbox for Databases** | `googleapis/mcp-toolbox` (17.0k★) | One server for BigQuery, Cloud SQL, AlloyDB, Spanner, Firestore | Yes, if a pilot wants the briefs in a real database |
| **gcloud CLI** | `googleapis/gcloud-mcp` (959★) | Drive `gcloud` from an agent | Yes for ops during the sprint |
| **Cloud Run** | `GoogleCloudPlatform/cloud-run-mcp` (641★) | Deploy apps to Cloud Run from an agent | Yes — this is our deploy path if Agent Runtime stalls |
| **Cloud Storage** | `googleapis/gcloud-mcp` (storage-mcp) | Object storage for egress recordings | Yes, for evidence audio beyond a demo |
| **Cloud Observability** | `googleapis/gcloud-mcp` (observability-mcp) | Read logs, metrics, traces | Nice: lets an agent audit its own trace |
| **Google Cloud Security** | `google/mcp-security` (550★) | Security Command Center, Chronicle | Later, for enterprise sales |
| **GKE** | `GoogleCloudPlatform/gke-mcp` (170★) | Cluster ops | No |
| **Gemini Cloud Assist** | `GoogleCloudPlatform/gemini-cloud-assist-mcp` (72★) | GCP troubleshooting assist | No |
| **Chrome DevTools** | `ChromeDevTools/chrome-devtools-mcp` (60.0k★) | Drive Chrome: console, network, performance, a11y | **Yes — this is our browser QA and demo recorder** |
| **Google Workspace** | `gemini-cli-extensions/workspace` | Docs, Sheets, Slides, Calendar, Gmail | Only for the submission paperwork |
| **Firebase** | `gemini-cli-extensions/firebase` | Firebase project ops | No |
| **Google Analytics** | `googleanalytics/google-analytics-mcp` | GA4 reporting | No |
| **Genmedia** | `vertex-ai-creative-studio/…/mcp-genmedia` | Imagen and Veo generation | Maybe: demo b-roll, but generated footage in a clinical demo invites scepticism |
| **Reference servers** | `modelcontextprotocol/servers` (92.4k★) | The protocol's own examples | Reading material |

## Adjacent repos worth knowing

- `google/adk-go` (9.0k★) — the Go ADK, which has full Agent Runtime integration alongside Python. Not our path, but it confirms the language asymmetry that decided our stack.
- `google/esmeralda` (36★) — a blueprint for a **governed multi-agent platform on Google Cloud with ADK and A2A**. Small repo, directly relevant architecture; worth an hour's read before our crew's deployment is finalised.
- `google/agentmesh` (1.8k★) — agent-to-agent mesh. Only interesting if we ever run agents across organisations (clinic ↔ lab ↔ pharmacy).

## The three we adopt now

1. **Chrome DevTools MCP** — our own browser, plus console/network/a11y for the PWA, and a repeatable way to drive the demo UI while recording. This is the one that immediately saves hours.
2. **Cloud Run MCP** — a fallback deploy path that an agent can run without a person at a console.
3. **MCP Toolbox for Databases** — only if a pilot needs persistence beyond the case store; skip until asked.

## The enterprise argument this gives us

The rubric's 25% "Gemini Enterprise capability" is easier to satisfy when the agent's tools are Google-managed. In the demo, the four-agent crew can call a remote MCP server rather than a hand-rolled HTTP client, and that is visible in the trace as a named tool. That is a cheap, honest upgrade to the Enterprise story: fewer moving parts we own, and a jury recognises the endpoint pattern.

## Cautions

- Remote MCP servers are **endpoint-enabled per project** and bill like any other Cloud API; a demo that leaves them on through judging accrues cost against the same $100.
- Anything the agent can call is also something that can be misused: every MCP tool in the clinical path sits behind the same consent and approval gates as our own tools. Do not wire a remote server directly into the voice loop without the gate in front of it.
- The `google/mcp` index is documentation, not a package; pin versions per server repo.
