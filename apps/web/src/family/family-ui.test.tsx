import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FamilyView } from "./FamilyScreen";
import { ShareView } from "./ShareScreen";
import { ContributeView } from "./ContributeScreen";
import { createFetchFamilyClient, type FamilyClient } from "./client";

const MEMBER_ID = "11111111-1111-4111-8111-111111111111";
const GRANT_ID = "22222222-2222-4222-8222-222222222222";
const CONSULTANT_GRANT_ID = "33333333-3333-4333-8333-333333333333";

const member = {
  id: MEMBER_ID,
  subjectId: "synthetic-spouse",
  relation: "spouse" as const,
  displayName: "Synthetic Spouse",
};

const caregiverGrant = {
  id: GRANT_ID,
  subjectId: "synthetic-patient",
  granteeId: "synthetic-caregiver",
  scope: "caregiver" as const,
  createdAtISO: "2026-01-01T00:00:00.000Z",
};

const consultantGrant = {
  id: CONSULTANT_GRANT_ID,
  subjectId: "synthetic-patient",
  granteeId: "synthetic-consultant",
  scope: "consultant" as const,
  createdAtISO: "2026-01-01T00:00:00.000Z",
  expiresAtISO: "2026-01-08T00:00:00.000Z",
};

function noop(): void {}
function noChange(): void {}

describe("FamilyView", () => {
  it("renders members with plain relation labels, separate-record explainer and voice stub", () => {
    const markup = renderToStaticMarkup(
      <FamilyView
        members={[member]}
        voiceSummaries={{ [MEMBER_ID]: "Spoke for two minutes about care" }}
        name=""
        onNameChange={noChange}
        relation="spouse"
        onRelationChange={noChange}
        onAdd={noop}
        busy={false}
      />,
    );
    expect(markup).toContain("Synthetic Spouse");
    expect(markup).toContain("Spouse");
    expect(markup).toContain("Each person has their own private record");
    expect(markup).toContain("Spoke for two minutes about care");
  });

  it("renders the plain empty state and the pending voice-summary line", () => {
    const empty = renderToStaticMarkup(
      <FamilyView members={[]} name="" onNameChange={noChange} relation="parent" onRelationChange={noChange} onAdd={noop} busy={false} />,
    );
    expect(empty).toContain("No family members yet");
    const one = renderToStaticMarkup(
      <FamilyView members={[member]} name="" onNameChange={noChange} relation="parent" onRelationChange={noChange} onAdd={noop} busy={false} />,
    );
    expect(one).toContain("A short voice summary will appear here soon.");
  });
});

describe("ShareView", () => {
  const baseProps = {
    nowISO: "2026-01-02T00:00:00.000Z",
    granteeName: "",
    onGranteeNameChange: noChange,
    scope: "consultant" as const,
    onScopeChange: noChange,
    onCreate: noop,
    onAskRevoke: noop,
    onCancelRevoke: noop,
    onConfirmRevoke: noop,
    busy: false,
  };

  it("states the consultant 7-day limit and renders scope cards in plain words", () => {
    const markup = renderToStaticMarkup(<ShareView {...baseProps} grants={[]} whoViewed={[]} confirmingRevokeId={null} />);
    expect(markup).toContain("Sharing ends after 7 days");
    expect(markup).toContain("Family caregiver");
    expect(markup).toContain("Cannot approve or change anything");
    expect(markup).toContain("You are not sharing with anyone right now.");
  });

  it("renders active grants with Stop sharing and expired consultant as Time ended", () => {
    const markup = renderToStaticMarkup(
      <ShareView {...baseProps} grants={[caregiverGrant, consultantGrant]} whoViewed={[]} confirmingRevokeId={null} nowISO="2026-01-09T00:00:00.000Z" />,
    );
    expect(markup).toContain("synthetic-caregiver");
    expect(markup).toContain("Sharing now");
    expect(markup).toContain("synthetic-consultant");
    expect(markup).toContain("Time ended");
    expect(markup).toContain("Stop sharing");
  });

  it("revoke asks first: confirm step states the already-seen honesty line", () => {
    const armed = renderToStaticMarkup(
      <ShareView {...baseProps} grants={[caregiverGrant]} whoViewed={[]} confirmingRevokeId={GRANT_ID} />,
    );
    expect(armed).toContain("Stop sharing with this person?");
    expect(armed).toContain("They may already have seen what was on their screen");
    expect(armed).toContain("Keep sharing");
    const calm = renderToStaticMarkup(
      <ShareView {...baseProps} grants={[caregiverGrant]} whoViewed={[]} confirmingRevokeId={null} />,
    );
    expect(calm).not.toContain("Stop sharing with this person?");
  });

  it("who-viewed lists plain entries, and the empty state is plain", () => {
    const markup = renderToStaticMarkup(
      <ShareView
        {...baseProps}
        grants={[]}
        whoViewed={[{ viewerId: "synthetic-caregiver", scope: "caregiver", atISO: "2026-01-02T10:00:00.000Z" }]}
        confirmingRevokeId={null}
      />,
    );
    expect(markup).toContain("Who saw my report");
    expect(markup).toContain("synthetic-caregiver");
    expect(markup).toContain("Family caregiver");
    const empty = renderToStaticMarkup(<ShareView {...baseProps} grants={[]} whoViewed={[]} confirmingRevokeId={null} />);
    expect(empty).toContain("No one has viewed your report through sharing yet.");
  });
});

describe("ContributeView", () => {
  it("renders three independent switches with three checked states from props", () => {
    const markup = renderToStaticMarkup(
      <ContributeView
        optIns={{ careResearch: true, screeningTest: false, familyCascadeInvite: true }}
        lastToggle={null}
        lastValue={null}
        onToggle={noop}
        busy={false}
      />,
    );
    const checked = [...markup.matchAll(/aria-checked="(true|false)"/g)].map((match) => match[1]);
    expect(checked).toEqual(["true", "false", "true"]);
  });

  it("toggling one switch in props changes only that switch (state independence)", () => {
    const render = (optIns: Parameters<typeof ContributeView>[0]["optIns"]) =>
      renderToStaticMarkup(<ContributeView optIns={optIns} lastToggle={null} lastValue={null} onToggle={noop} busy={false} />);
    const checkedOf = (markup: string) => [...markup.matchAll(/aria-checked="(true|false)"/g)].map((match) => match[1]);
    const base = { careResearch: false, screeningTest: false, familyCascadeInvite: false };
    expect(checkedOf(render(base))).toEqual(["false", "false", "false"]);
    expect(checkedOf(render({ ...base, screeningTest: true }))).toEqual(["false", "true", "false"]);
    expect(checkedOf(render({ ...base, careResearch: true }))).toEqual(["true", "false", "false"]);
  });

  it("shows the immediate turned-off confirmation and the marked never-do commitments", () => {
    const markup = renderToStaticMarkup(
      <ContributeView
        optIns={{ careResearch: false, screeningTest: false, familyCascadeInvite: false }}
        lastToggle="careResearch"
        lastValue={false}
        onToggle={noop}
        busy={false}
      />,
    );
    expect(markup).toContain("Turned off. Nothing new will be shared for this choice.");
    expect(markup).toContain("waiting for owner approval");
    expect(markup).toContain("We never sell identifiable data");
    expect(markup).toContain("We never share your data with an insurer or your employer.");
  });
});

describe("patient-words ban list (rendered markup + new catalog text)", () => {
  it("no %, grant/scope/token jargon in rendered English markup", () => {
    const rendered = [
      renderToStaticMarkup(
        <FamilyView members={[member]} name="" onNameChange={noChange} relation="spouse" onRelationChange={noChange} onAdd={noop} busy={false} />,
      ),
      renderToStaticMarkup(
        <ShareView
          grants={[caregiverGrant]}
          whoViewed={[{ viewerId: "synthetic-caregiver", scope: "caregiver", atISO: "2026-01-02T10:00:00.000Z" }]}
          nowISO="2026-01-02T00:00:00.000Z"
          granteeName=""
          onGranteeNameChange={noChange}
          scope="caregiver"
          onScopeChange={noChange}
          onCreate={noop}
          confirmingRevokeId={GRANT_ID}
          onAskRevoke={noop}
          onCancelRevoke={noop}
          onConfirmRevoke={noop}
          busy={false}
        />,
      ),
      renderToStaticMarkup(
        <ContributeView optIns={{ careResearch: true, screeningTest: false, familyCascadeInvite: false }} lastToggle="screeningTest" lastValue={false} onToggle={noop} busy={false} />,
      ),
    ].join("\n");
    expect(rendered).not.toContain("%");
    expect(rendered).not.toMatch(/\bgrant\b/i);
    expect(rendered).not.toMatch(/\bscope\b/i);
    expect(rendered).not.toMatch(/\btoken\b/i);
  });

  it("new English catalog entries contain no % or jargon words", () => {
    // Family strings split out of the main catalogs (size fix): scan the
    // family-local module (registered into CATALOGS on screen import).
    const raw = readFileSync(fileURLToPath(new URL("./strings/en.json", import.meta.url)), "utf8");
    const catalog = JSON.parse(raw) as Record<string, { text: string }>;
    const mine = Object.entries(catalog).filter(([key]) =>
      key.startsWith("family.") || key.startsWith("share.") || key.startsWith("contribute."),
    );
    expect(mine.length).toBeGreaterThan(40);
    for (const [key, entry] of mine) {
      expect(entry.text, key).not.toContain("%");
      expect(entry.text, key).not.toMatch(/\bgrant\b/i);
      expect(entry.text, key).not.toMatch(/\bscope\b/i);
    }
  });
});

describe("fetch client seam", () => {
  it("maps 404 vault to null and parses grants through core schemas", async () => {
    const notFound = vi.fn(async () => new Response("{}", { status: 404 }));
    const client404 = createFetchFamilyClient(notFound as unknown as typeof fetch);
    await expect(client404.getVault()).resolves.toBeNull();

    const ok = vi.fn(async () =>
      new Response(JSON.stringify({ grants: [caregiverGrant] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const client = createFetchFamilyClient(ok as unknown as typeof fetch);
    const grants = await client.listGrants();
    expect(grants[0]).toMatchObject({ id: GRANT_ID, scope: "caregiver" });
  });

  it("treats a missing vault (legacy 404 and current 200 null) as empty, silently", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(noChange);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(noChange);
    try {
      const legacy404 = vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 }));
      await expect(createFetchFamilyClient(legacy404 as unknown as typeof fetch).getVault()).resolves.toBeNull();

      const current200Null = vi.fn(async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } }));
      await expect(createFetchFamilyClient(current200Null as unknown as typeof fetch).getVault()).resolves.toBeNull();
    } finally {
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("parses a 200 vault and still surfaces non-404 failures as errors", async () => {
    const vaultBody = { id: MEMBER_ID, ownerSubjectId: "synthetic-patient", members: [] };
    const ok = vi.fn(async () => new Response(JSON.stringify(vaultBody), { status: 200, headers: { "content-type": "application/json" } }));
    await expect(createFetchFamilyClient(ok as unknown as typeof fetch).getVault()).resolves.toEqual(vaultBody);

    const failing = vi.fn(async () => new Response("{}", { status: 500 }));
    await expect(createFetchFamilyClient(failing as unknown as typeof fetch).getVault()).rejects.toThrow("GET /v1/family -> 500");
  });

  it("fixture-shaped client satisfies the FamilyClient interface at type level", () => {
    const fixture: FamilyClient = {
      getVault: async () => null,
      addMember: async () => { throw new Error("unused"); },
      listGrants: async () => [],
      createGrant: async () => { throw new Error("unused"); },
      revokeGrant: async () => { throw new Error("unused"); },
      listWhoViewed: async () => [],
      getOptIns: async () => ({ careResearch: false, screeningTest: false, familyCascadeInvite: false }),
      setOptIn: async () => { throw new Error("unused"); },
      getProjection: async () => null,
      revokeAllGrants: async () => ({ revokedCount: 0, revokedIds: [], failedIds: [] }),
    };
    expect(typeof fixture.getVault).toBe("function");
  });
});
