import fc from "fast-check";
export const PBT_SETTINGS = { seed: 20261118, numRuns: 200 } as const;
export function configurePbt(): void { fc.configureGlobal(PBT_SETTINGS); }
