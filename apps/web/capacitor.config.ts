import type { CapacitorConfig } from "@capacitor/cli";

export default {
  appId: "org.dirgha.sancho",
  appName: "Sancho",
  webDir: "dist",
  android: {
    allowMixedContent: false,
  },
} satisfies CapacitorConfig;
