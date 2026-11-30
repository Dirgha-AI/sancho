import { resolve } from "node:path";
import { auditPwaDist } from "./lib/pwa-audit.mjs";

try {
  const result = auditPwaDist(resolve("apps/web/dist"));
  console.log(`PWA audit passed: ${result.icons} manifest icons and service worker output found`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
