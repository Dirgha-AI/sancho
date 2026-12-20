import { describe, expect, it } from "vitest";
import { isShellReady, resolveOfflineRequest } from "./offline-shell";

const shell = {
  shell: "index.html",
  cached: new Set(["index.html", "assets/index-abc12345.js", "/icons/icon-192.png"]),
};

describe("resolveOfflineRequest", () => {
  it("serves a precached asset from the cache", () => {
    expect(resolveOfflineRequest("/assets/index-abc12345.js", shell, "asset")).toEqual({
      source: "cache",
      path: "/assets/index-abc12345.js",
    });
  });

  it("falls back to the shell for a deep-link navigation", () => {
    expect(resolveOfflineRequest("/clinician/cases/123?tab=notes", shell)).toEqual({
      source: "shell",
      path: "index.html",
    });
  });

  it("never answers API traffic with the shell", () => {
    expect(resolveOfflineRequest("/v1/cases", shell)).toEqual({ source: "network-only", path: "/v1/cases" });
    expect(resolveOfflineRequest("/v1/chat", shell, "asset")).toEqual({ source: "network-only", path: "/v1/chat" });
  });

  it("does not give a missing asset the HTML shell", () => {
    expect(resolveOfflineRequest("/assets/missing-deadbeef.js", shell, "asset")).toEqual({
      source: "network-only",
      path: "/assets/missing-deadbeef.js",
    });
  });

  it("reports an incomplete cache instead of pretending the shell exists", () => {
    const cold = { shell: "index.html", cached: new Set<string>() };
    expect(isShellReady(cold)).toBe(false);
    expect(resolveOfflineRequest("/cases", cold)).toEqual({ source: "network-only", path: "/cases" });
  });

  it("honours a custom denylist", () => {
    expect(resolveOfflineRequest("/private/x", { ...shell, denylist: [/^\/private\//] })).toEqual({
      source: "network-only",
      path: "/private/x",
    });
  });
});
