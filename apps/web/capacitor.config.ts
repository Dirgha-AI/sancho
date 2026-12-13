import type { CapacitorConfig } from "@capacitor/cli";

// Optional remote-shell builds (demo APKs): set CAP_SERVER_URL to load the
// deployed web app inside the WebView instead of bundled assets, e.g.
// CAP_SERVER_URL=https://sancho.dirgha.ai. Unset (default/F-Droid builds)
// keeps fully local assets.
const serverUrl = process.env.CAP_SERVER_URL;

export default {
  appId: "org.dirgha.sancho",
  appName: "Sancho",
  webDir: "dist",
  ...(serverUrl
    ? {
        server: {
          url: serverUrl,
          cleartext: serverUrl.startsWith("http://"),
        },
      }
    : {}),
  android: {
    allowMixedContent: false,
  },
} satisfies CapacitorConfig;
