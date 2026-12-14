import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import demoReceipt from "./demo-receipt.json";
import { ReceiptVerifier } from "./ReceiptVerifier";

const text = (key: string): string => key;
const demoPublicKey = (demoReceipt as { readonly publicKey: string }).publicKey;

describe("ReceiptVerifier trust label (X15)", () => {
  it("demo build visibly labels embedded-key TOFU on the patient page", () => {
    const markup = renderToStaticMarkup(<ReceiptVerifier text={text} languageTag="en" demoMode={true} />);
    expect(markup).toContain('data-testid="receipt-trust-label"');
    expect(markup).toContain("Demo check: this proof carries its own key");
    expect(markup).toContain("It does not prove the clinic issued it.");
  });

  it("Hindi demo render labels TOFU in Hindi", () => {
    const markup = renderToStaticMarkup(<ReceiptVerifier text={text} languageTag="hi" demoMode={true} />);
    expect(markup).toContain("डेमो जाँच");
  });

  it("live build without a pin says proofs cannot be accepted yet", () => {
    const markup = renderToStaticMarkup(
      <ReceiptVerifier text={text} languageTag="en" demoMode={false} pinnedPublicKey="" />,
    );
    expect(markup).toContain("has not pinned a proof-checking key");
    expect(markup).not.toContain("Demo check:");
  });

  it("pinned build says the clinic pinned the checking key", () => {
    const markup = renderToStaticMarkup(
      <ReceiptVerifier text={text} languageTag="en" demoMode={false} pinnedPublicKey={demoPublicKey} />,
    );
    expect(markup).toContain("Your clinic pinned the key used for this check.");
    expect(markup).not.toContain("Demo check:");
  });
});
