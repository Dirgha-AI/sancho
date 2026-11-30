import { readFile, writeFile } from "node:fs/promises";
import { parseRegister } from "./lib/licences.mjs";
import { renderNotices } from "./lib/notices.mjs";

try {
  const output = renderNotices(parseRegister(await readFile("docs/licences.md", "utf8")));
  const target = "THIRD_PARTY_NOTICES.md";
  if (process.argv.includes("--check")) {
    let current;
    try { current = await readFile(target, "utf8"); } catch { current = null; }
    if (current !== output) {
      console.error(`${target} is missing or out of date; run npm run notices`);
      process.exitCode = 1;
    } else {
      console.log(`${target} is up to date.`);
    }
  } else {
    await writeFile(target, output, "utf8");
    console.log(`Wrote ${target}.`);
  }
} catch (error) {
  console.error(`notices: ${error.message}`);
  process.exitCode = 1;
}
