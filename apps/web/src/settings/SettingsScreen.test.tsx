import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsScreen } from "./SettingsScreen";

describe("SettingsScreen language list (X22)", () => {
  it("offers only languages with complete real chat copy (en/hi/hi-Latn)", () => {
    const markup = renderToStaticMarkup(<SettingsScreen />);
    // Listed: English, Hindi (native name), Hinglish.
    expect(markup).toContain("English");
    expect(markup).toContain("हिन्दी");
    expect(markup).toContain("Hinglish");
    // Not listed for chat: Tamil, Arabic, French, Spanish (native names).
    expect(markup).not.toContain("தமிழ்");
    expect(markup).not.toContain("العربية");
    expect(markup).not.toContain("Français");
    expect(markup).not.toContain("Español");
  });
});
