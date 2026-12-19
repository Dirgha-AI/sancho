#!/usr/bin/env node
/**
 * Air-gapped deployment check (SA14).
 *
 * Static, offline validation of the sovereign deployment surface:
 *  - every container image is pinned to an explicit tag (never `latest`)
 *    and matches the documented allowlist;
 *  - the sovereign compose file publishes loopback ports only, attaches
 *    services to declared local bridge networks, and never uses host
 *    networking or privileged containers;
 *  - the air-gap compose override disables image pulls for every service;
 *  - no analytics/telemetry SDK or endpoint appears in shipped source,
 *    the web entry HTML, the compose files or the sovereign env example;
 *  - the sovereign env example keeps every provider credential blank
 *    (offline by default) and contains no telemetry configuration;
 *  - every URL in an active compose line points at localhost or a
 *    service declared in the same file.
 *
 * Reads this repository's files only; never touches the network and
 * never starts a container. Exit 1 on any finding.
 *
 * Usage: node scripts/ops/airgap-check.mjs [--json] [--write <file>]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SOVEREIGN_COMPOSE = "docker-compose.sovereign.yml";
export const AIRGAP_COMPOSE = "deploy/airgap/docker-compose.airgap.yml";
export const SOVEREIGN_ENV = ".env.sovereign.example";

/** Images this repository is allowed to reference, pinned by tag. */
export const PINNED_IMAGES = Object.freeze([
  "node:24-bookworm-slim",
  "postgres:16-alpine",
  "python:3.11-slim",
  "python:3.12-slim",
]);

/** Source trees scanned for analytics/telemetry markers (app code only). */
export const TELEMETRY_SCAN_DIRS = Object.freeze([
  "apps/api/src",
  "apps/web/src",
  "packages/core/src",
  "packages/governance/src",
  "packages/cloud-adapters/src",
]);

/**
 * Vendor/SDK markers that only appear when an analytics or telemetry SDK
 * is actually wired in. Plain words like "telemetry" or "analytics" are
 * deliberately absent: the privacy-safe operational logger uses them.
 */
export const TELEMETRY_MARKERS = Object.freeze([
  "posthog",
  "mixpanel",
  "segment.io",
  "segment.com",
  "sentry.io",
  "sentry.init",
  "google-analytics",
  "googletagmanager",
  "gtag(",
  "plausible.io",
  "matomo",
  "datadog",
  "newrelic",
  "new-relic",
  "hotjar",
  "fullstory",
  "clarity.ms",
  "bugsnag",
  "rollbar",
  "heap.io",
  "umami",
  "opentelemetry",
  "firebase-analytics",
  "clevertap",
  "moengage",
  "braze",
  "@amplitude/",
  "amplitude-js",
  "amplitude.com",
]);

const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\/__tests__\/|\/tests?\/)/;

/** Removes a YAML comment while respecting single/double quotes. */
export function stripYamlComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

export function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed.at(-1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function parseInlineList(rest) {
  const trimmed = rest.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
  return trimmed
    .slice(1, -1)
    .split(",")
    .map((entry) => unquote(entry))
    .filter((entry) => entry !== "");
}

function newService(name) {
  return {
    name,
    image: null,
    build: false,
    pullPolicy: null,
    networkMode: null,
    privileged: false,
    ports: [],
    networks: [],
    profiles: [],
    extraHosts: [],
    dns: [],
    environment: {},
  };
}

/**
 * Indentation-based parser for the compose subset this repository uses
 * (services, their image/ports/networks/environment/pull_policy, and the
 * top-level networks/volumes tables). No YAML dependency.
 */
export function parseCompose(text) {
  const result = { services: {}, networks: {}, volumes: {} };
  let section = null;
  let service = null;
  let sub = null;
  let network = null;
  for (const raw of text.split(/\r?\n/)) {
    const withoutComment = stripYamlComment(raw);
    if (withoutComment.trim() === "") continue;
    const indent = withoutComment.length - withoutComment.trimStart().length;
    const content = withoutComment.trim();
    if (indent === 0) {
      const match = /^([A-Za-z0-9_-]+):\s*$/.exec(content);
      section = match ? match[1] : null;
      service = null;
      sub = null;
      network = null;
      continue;
    }
    if (section === "services") {
      if (indent === 2) {
        const match = /^([A-Za-z0-9_-]+):\s*$/.exec(content);
        if (match) {
          service = newService(match[1]);
          result.services[match[1]] = service;
          sub = null;
        }
        continue;
      }
      if (service === null) continue;
      if (indent === 4) {
        const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(content);
        if (!match) continue;
        const key = match[1];
        const rest = match[2];
        sub = key;
        if (key === "image") service.image = unquote(rest);
        else if (key === "build") service.build = true;
        else if (key === "pull_policy") service.pullPolicy = unquote(rest);
        else if (key === "network_mode") service.networkMode = unquote(rest);
        else if (key === "privileged") service.privileged = unquote(rest) === "true";
        else if (key === "ports") service.ports.push(...parseInlineList(rest));
        else if (key === "networks") service.networks.push(...parseInlineList(rest));
        else if (key === "profiles") service.profiles.push(...parseInlineList(rest));
        else if (key === "dns") service.dns.push(...parseInlineList(rest));
        continue;
      }
      if (content.startsWith("- ")) {
        const value = unquote(content.slice(2));
        if (sub === "ports") service.ports.push(value);
        else if (sub === "networks") service.networks.push(value);
        else if (sub === "profiles") service.profiles.push(value);
        else if (sub === "extra_hosts") service.extraHosts.push(value);
        else if (sub === "dns") service.dns.push(value);
        else if (sub === "environment") {
          const equals = value.indexOf("=");
          if (equals > 0) service.environment[value.slice(0, equals)] = value.slice(equals + 1);
        }
        continue;
      }
      if (sub === "environment") {
        const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(content);
        if (match) service.environment[match[1]] = unquote(match[2]);
      }
      continue;
    }
    if (section === "networks" || section === "volumes") {
      const table = section === "networks" ? result.networks : result.volumes;
      if (indent === 2) {
        const match = /^([A-Za-z0-9_-]+):\s*$/.exec(content);
        if (match) {
          network = { name: match[1], external: false, driver: null };
          table[match[1]] = network;
        }
        continue;
      }
      if (network !== null && indent >= 4) {
        const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(content);
        if (!match) continue;
        if (match[1] === "external") network.external = unquote(match[2]) === "true";
        if (match[1] === "driver") network.driver = unquote(match[2]);
      }
    }
  }
  return result;
}

/**
 * Telemetry markers present in one text blob, case-insensitive and
 * token-bounded: "scrollbar" never matches "rollbar" and "catalogTag("
 * never matches "gtag(".
 */
export function findTelemetryMarkers(text) {
  const lower = text.toLowerCase();
  const boundary = (char) => char === "" || /[^a-z0-9_-]/.test(char);
  return TELEMETRY_MARKERS.filter((marker) => {
    for (let at = lower.indexOf(marker); at !== -1; at = lower.indexOf(marker, at + 1)) {
      const before = at === 0 ? "" : lower[at - 1];
      const after = lower[at + marker.length] ?? "";
      const tail = /[a-z0-9]$/.test(marker) ? boundary(after) : true;
      if (boundary(before) && tail) return true;
    }
    return false;
  });
}

/** Findings for a list of { path, text } files. */
export function evaluateTelemetry(files) {
  const findings = [];
  for (const file of files) {
    for (const marker of findTelemetryMarkers(file.text)) {
      findings.push({ rule: "telemetry-marker", path: file.path, detail: marker });
    }
  }
  return findings;
}

/** Absolute or scheme-relative resources loaded by an HTML entry point. */
export function findExternalResources(html) {
  const resources = [];
  for (const match of html.matchAll(/(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
    resources.push(match[1]);
  }
  return resources;
}

/** Active (non-comment, non-blank) KEY=value lines of an env file. */
export function activeEnvLines(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(trimmed);
    if (match) lines.push({ line: index + 1, key: match[1], value: match[2].trim() });
  });
  return lines;
}

const SECRETISH_ENV = /(?:API_KEY|API_TOKEN|_SECRET|_PASSWORD|PRIVATE_KEY|TRUSTED_KEYS|JWKS_JSON)$/;
const TELEMETRY_KEY = /(?:TELEMETRY|ANALYTICS|SENTRY|POSTHOG|SEGMENT|MIXPANEL|AMPLITUDE|GTAG|DATADOG|NEW_RELIC)/;

/** Offline-default checks for .env.sovereign.example. */
export function evaluateSovereignEnv(text) {
  const findings = [];
  for (const { line, key, value } of activeEnvLines(text)) {
    if (TELEMETRY_KEY.test(key)) {
      findings.push({ rule: "sovereign-env-telemetry", path: SOVEREIGN_ENV, line, detail: key });
    }
    if (SECRETISH_ENV.test(key) && value !== "") {
      findings.push({ rule: "sovereign-env-secret-default", path: SOVEREIGN_ENV, line, detail: key });
    }
    if (key === "WHISPER_API_URL" && value !== "") {
      findings.push({ rule: "sovereign-env-egress-default", path: SOVEREIGN_ENV, line, detail: key });
    }
    if (key === "DEMO_MODE" && value !== "false") {
      findings.push({ rule: "sovereign-env-demo", path: SOVEREIGN_ENV, line, detail: key });
    }
    if (/(?:URL|ORIGIN)$/.test(key) && /^https?:\/\//.test(value)) {
      findings.push({ rule: "sovereign-env-external-url", path: SOVEREIGN_ENV, line, detail: key });
    }
  }
  return findings;
}

/** No non-blank defaults for credential passthroughs in the compose env. */
export function evaluateComposeSecrets(compose) {
  const findings = [];
  for (const service of Object.values(compose.services)) {
    for (const [key, raw] of Object.entries(service.environment)) {
      for (const match of raw.matchAll(/\$\{([A-Za-z0-9_]+)(:?-)([^}]*)\}/g)) {
        const [, name, , fallback] = match;
        if (SECRETISH_ENV.test(name) && fallback !== "") {
          findings.push({
            rule: "compose-secret-default",
            path: `${SOVEREIGN_COMPOSE}#${service.name}`,
            detail: `${key} -> ${name} has a non-blank default`,
          });
        }
      }
      if (key === "PROVIDER_MODE" && /mock/i.test(raw)) {
        findings.push({ rule: "compose-mock-default", path: `${SOVEREIGN_COMPOSE}#${service.name}`, detail: key });
      }
      if (key === "DEMO_MODE" && raw !== "false") {
        findings.push({ rule: "compose-demo-mode", path: `${SOVEREIGN_COMPOSE}#${service.name}`, detail: raw });
      }
    }
  }
  return findings;
}

/** http(s) URLs in active compose lines, with their host. */
export function findComposeUrls(text) {
  const hits = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = stripYamlComment(raw);
    for (const match of line.matchAll(/https?:\/\/([A-Za-z0-9._-]+)/g)) {
      hits.push({ host: match[1], line: raw.trim() });
    }
  }
  return hits;
}

/** Dockerfile base images (`FROM ...`), ignoring stage aliases. */
export function findDockerfileImages(text) {
  const images = [];
  const stages = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(raw);
    if (!match) continue;
    const [, image, alias] = match;
    if (alias !== undefined) stages.add(alias.toLowerCase());
    if (!stages.has(image.toLowerCase()) && !image.startsWith("$")) images.push(image);
  }
  return images;
}

function isPinnedImage(image) {
  const tag = image.includes("@") ? image.split("@").at(-1) : image.split(":").at(-1);
  return image.includes("@sha256:") || (image.includes(":") && tag !== "latest" && tag !== "");
}

function collectTextFiles(root, relativeDir) {
  const files = [];
  const absolute = path.join(root, relativeDir);
  let entries;
  try {
    entries = readdirSync(absolute, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const rel = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      files.push(...collectTextFiles(root, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

/**
 * The full air-gap evaluation over supplied texts (pure; no filesystem).
 * @param {{composeText: string, airgapComposeText?: string, envText: string, dockerfileTexts?: string[], sourceFiles?: Array<{path: string, text: string}>, htmlText?: string}} input
 */
export function checkAirgap(input) {
  const findings = [];
  const compose = parseCompose(input.composeText);
  const airgap = input.airgapComposeText === undefined ? null : parseCompose(input.airgapComposeText);
  const images = [];

  for (const service of Object.values(compose.services)) {
    if (service.build) continue;
    if (service.image === null) {
      findings.push({ rule: "image-missing", path: SOVEREIGN_COMPOSE, detail: service.name });
      continue;
    }
    images.push(service.image);
    if (!isPinnedImage(service.image)) {
      findings.push({ rule: "image-unpinned", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${service.image}` });
    }
    if (!PINNED_IMAGES.includes(service.image)) {
      findings.push({ rule: "image-not-allowlisted", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${service.image}` });
    }
  }

  for (const dockerfileText of input.dockerfileTexts ?? []) {
    for (const image of findDockerfileImages(dockerfileText)) {
      images.push(image);
      if (!isPinnedImage(image)) findings.push({ rule: "image-unpinned", path: "Dockerfile", detail: image });
      if (!PINNED_IMAGES.includes(image)) findings.push({ rule: "image-not-allowlisted", path: "Dockerfile", detail: image });
    }
  }

  const declaredNetworks = new Set(Object.keys(compose.networks));
  for (const service of Object.values(compose.services)) {
    if (service.networkMode !== null) {
      findings.push({ rule: "network-mode", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${service.networkMode}` });
    }
    if (service.privileged) {
      findings.push({ rule: "privileged", path: SOVEREIGN_COMPOSE, detail: service.name });
    }
    if (service.extraHosts.length > 0) {
      findings.push({ rule: "extra-hosts", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${service.extraHosts.join(",")}` });
    }
    for (const port of service.ports) {
      if (!port.startsWith("127.0.0.1:")) {
        findings.push({ rule: "port-not-loopback", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${port}` });
      }
    }
    for (const network of service.networks) {
      if (!declaredNetworks.has(network)) {
        findings.push({ rule: "network-undeclared", path: SOVEREIGN_COMPOSE, detail: `${service.name}: ${network}` });
      }
    }
  }
  for (const network of Object.values(compose.networks)) {
    if (network.external) {
      findings.push({ rule: "network-external", path: SOVEREIGN_COMPOSE, detail: network.name });
    }
  }

  const allowedHosts = new Set(["localhost", "127.0.0.1", ...Object.keys(compose.services)]);
  for (const hit of findComposeUrls(input.composeText)) {
    if (!allowedHosts.has(hit.host)) {
      findings.push({ rule: "compose-external-url", path: SOVEREIGN_COMPOSE, detail: `${hit.host} (${hit.line})` });
    }
  }

  if (airgap !== null) {
    for (const name of Object.keys(compose.services)) {
      const override = airgap.services[name];
      if (override === undefined || override.pullPolicy !== "never") {
        findings.push({ rule: "airgap-pull-policy", path: AIRGAP_COMPOSE, detail: name });
      }
    }
  } else {
    findings.push({ rule: "airgap-override-missing", path: AIRGAP_COMPOSE, detail: "file not supplied" });
  }

  findings.push(...evaluateTelemetry(input.sourceFiles ?? []));
  findings.push(...evaluateSovereignEnv(input.envText));
  findings.push(...evaluateComposeSecrets(compose));

  if (input.htmlText !== undefined) {
    for (const resource of findExternalResources(input.htmlText)) {
      findings.push({ rule: "html-external-resource", path: "apps/web/index.html", detail: resource });
    }
  }

  const summary = {
    services: Object.keys(compose.services).sort(),
    networks: [...declaredNetworks].sort(),
    images: [...new Set(images)].sort(),
    telemetryMarkers: TELEMETRY_MARKERS.length,
  };
  return { findings, summary };
}

/** Reads the repository and evaluates it; no network, no containers. */
export function checkRepository(root) {
  const read = (rel) => readFileSync(path.join(root, rel), "utf8");
  const sourceFiles = [];
  for (const dir of TELEMETRY_SCAN_DIRS) {
    for (const rel of collectTextFiles(root, dir)) {
      if (TEST_FILE.test(rel)) continue;
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|css|html)$/.test(rel)) continue;
      sourceFiles.push({ path: rel, text: read(rel) });
    }
  }
  const dockerfileTexts = ["Dockerfile", "services/dirgha-crew/Dockerfile"]
    .filter((rel) => statSync(path.join(root, rel), { throwIfNoEntry: false })?.isFile())
    .map(read);
  return checkAirgap({
    composeText: read(SOVEREIGN_COMPOSE),
    airgapComposeText: read(AIRGAP_COMPOSE),
    envText: read(SOVEREIGN_ENV),
    dockerfileTexts,
    sourceFiles,
    htmlText: read("apps/web/index.html"),
  });
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  let json = false;
  let writePath = null;
  let usageError = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") json = true;
    else if (args[index] === "--write") {
      writePath = args[index + 1];
      index += 1;
      if (writePath === undefined) usageError = true;
    } else if (args[index] !== "--help" && args[index] !== "-h") {
      usageError = true;
    }
  }
  const usage = "usage: node scripts/ops/airgap-check.mjs [--json] [--write <file>]";
  if (usageError) {
    console.error(usage);
    process.exitCode = 2;
  } else if (!args.includes("--help") && !args.includes("-h")) {
    const root = path.resolve(import.meta.dirname, "..", "..");
    const report = checkRepository(root);
    const output = { ok: report.findings.length === 0, ...report };
    const rendered = JSON.stringify(output, null, 2);
    if (writePath !== null) {
      writeFileSync(writePath, `${rendered}\n`);
      console.log(`airgap-check: wrote ${writePath}`);
    }
    if (json) {
      console.log(rendered);
    } else if (report.findings.length > 0) {
      for (const finding of report.findings) {
        console.error(`${finding.path} [${finding.rule}] ${finding.detail}`);
      }
      console.error(`airgap-check: ${report.findings.length} finding(s)`);
    } else {
      console.log(
        `airgap-check: ${report.summary.services.length} services, ` +
          `${report.summary.images.length} pinned images, no telemetry markers, no external network config — ok`,
      );
    }
    if (report.findings.length > 0) process.exitCode = 1;
  }
}
