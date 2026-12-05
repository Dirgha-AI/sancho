import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { AirGapError, installAirGap, isLocalOnlyHost } from "../src/clinic/air-gap.js";
import { clinicFixture } from "./helpers/clinic.js";
import { makeSyntheticCase } from "./helpers/synthetic-case.js";

const uninstallers: Array<() => void> = [];

afterEach(() => {
  while (uninstallers.length > 0) uninstallers.pop()?.();
});

describe("air-gapped clinic mode", () => {
  it("classifies loopback and private LAN addresses as local, and public names as blocked", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "10.2.3.4", "192.168.1.9", "172.20.0.4"]) {
      expect(isLocalOnlyHost(host), host).toBe(true);
    }
    for (const host of ["example.com", "8.8.8.8", "1.1.1.1", "2001:4860:4860::8888", "api.openrouter.ai"]) {
      expect(isLocalOnlyHost(host), host).toBe(false);
    }
  });

  it("refuses an external request and an external socket, while the local flow still works", async () => {
    uninstallers.push(installAirGap());

    await expect(fetch("https://example.com/v1/models")).rejects.toThrow(/air-gapped/);
    expect(() => new net.Socket().connect({ port: 443, host: "example.com" })).toThrow(AirGapError);

    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("local-ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/`);
      expect(await response.text()).toBe("local-ok");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("says air-gapped on the health endpoint and keeps the in-process case flow working", async () => {
    const fixture = clinicFixture({ airGapped: true });
    try {
      const health = await (await fixture.app.request("/v1/health")).json();
      expect(health.clinic).toMatchObject({
        box: true,
        airGapped: true,
        network: "air-gapped",
        store: "sqlite",
        databaseIntegrity: "ok",
      });
      expect(typeof health.clinic.freeBytes).toBe("number");

      const created = await fixture.app.request("/v1/cases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeSyntheticCase()),
      });
      expect(created.status).toBe(201);
    } finally {
      fixture.close();
    }
  });
});
