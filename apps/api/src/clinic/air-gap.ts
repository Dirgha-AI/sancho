import * as net from "node:net";

/**
 * Application-layer outbound network guard for air-gapped clinic mode.
 *
 * The box still serves patients over the LAN, so loopback and private-range
 * addresses stay reachable. Everything else is refused before a DNS lookup or
 * a socket is created, which means an accidental provider call fails fast and
 * says why instead of waiting for a timeout.
 */
export class AirGapError extends Error {
  readonly code = "air_gap_blocked";
  readonly target: string;

  constructor(target: string) {
    super(`outbound network is disabled in air-gapped clinic mode: ${target}`);
    this.name = "AirGapError";
    this.target = target;
  }
}

const LOOPBACK_NAMES = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"]);
const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^0\./,
  /^169\.254\./,
  /^172\.(?:1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
];

function withoutBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function privateV6(host: string): boolean {
  const value = host.toLowerCase();
  if (value === "::1" || value === "0:0:0:0:0:0:0:1" || value === "::") return true;
  if (value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd")) return true;
  // An IPv4-mapped loopback or private address, e.g. ::ffff:127.0.0.1.
  const mapped = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : undefined;
  return mapped !== undefined && net.isIPv4(mapped) && PRIVATE_V4.some((pattern) => pattern.test(mapped));
}

/** True only for names and addresses that cannot leave the box or its LAN. */
export function isLocalOnlyHost(rawHost: string): boolean {
  const host = withoutBrackets(rawHost.trim().toLowerCase().replace(/\.$/, ""));
  if (host.length === 0) return false;
  if (LOOPBACK_NAMES.has(host) || host.endsWith(".localhost")) return true;
  if (net.isIPv4(host)) return PRIVATE_V4.some((pattern) => pattern.test(host));
  if (net.isIPv6(host)) return privateV6(host);
  return false;
}

export function outboundBlocked(rawHost: string): boolean {
  return !isLocalOnlyHost(rawHost);
}

interface ConnectTarget {
  readonly path?: string;
  readonly host?: string;
}

/** Normalises the overloaded net.Socket#connect arguments to the one field that matters. */
function connectTarget(args: readonly unknown[]): ConnectTarget | undefined {
  const first = args[0];
  if (typeof first === "string") return { path: first };
  if (typeof first === "number") {
    const second = args[1];
    if (typeof second === "string") return { host: second };
    if (typeof second === "object" && second !== null) {
      const host = (second as { host?: unknown }).host;
      return { host: typeof host === "string" ? host : "localhost" };
    }
    return { host: "localhost" };
  }
  if (typeof first === "object" && first !== null) {
    const options = first as { path?: unknown; host?: unknown };
    if (typeof options.path === "string") return { path: options.path };
    return { host: typeof options.host === "string" ? options.host : "localhost" };
  }
  return undefined;
}

function requestHost(input: RequestInfo | URL): string | undefined {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname;
  } catch {
    return undefined;
  }
}

interface Installed {
  readonly socketConnect: (...args: unknown[]) => unknown;
  readonly fetch: typeof globalThis.fetch;
  uninstall(): void;
}

let installed: Installed | undefined;

/**
 * Installs the guard once per process. The returned function restores both
 * patched functions, so tests can install and remove it around one assertion.
 */
export function installAirGap(): () => void {
  if (installed !== undefined) {
    const current = installed;
    return () => {
      if (installed === current) {
        current.uninstall();
        installed = undefined;
      }
    };
  }

  const prototype = net.Socket.prototype as unknown as {
    connect: (...args: unknown[]) => net.Socket;
  };
  const originalConnect = prototype.connect;
  prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
    const target = connectTarget(args);
    if (target?.host !== undefined && outboundBlocked(target.host)) {
      throw new AirGapError(target.host);
    }
    return originalConnect.apply(this, args);
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const host = requestHost(input);
    if (host !== undefined && outboundBlocked(host)) {
      return Promise.reject(new AirGapError(host));
    }
    return originalFetch(input, init);
  };

  installed = {
    socketConnect: originalConnect,
    fetch: originalFetch,
    uninstall() {
      prototype.connect = originalConnect;
      globalThis.fetch = originalFetch;
    },
  };

  const current = installed;
  return () => {
    if (installed === current) {
      current.uninstall();
      installed = undefined;
    }
  };
}
