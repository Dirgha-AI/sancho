export interface RedFlagFixture { id: string; languageTag: string; kind: "positive" | "negative" | "ambiguous"; expectedAction: string; }
export interface OcrFixture { id: string; candidates: readonly { read: string; truth: string }[]; }
export function coverageProblems(fixtures: readonly RedFlagFixture[], demoTags: readonly string[]): string[] {
  const problems: string[] = [];
  for (const kind of ["positive", "negative", "ambiguous"] as const) if (fixtures.filter((x) => x.kind === kind).length < 10) problems.push(`${kind} needs 10 fixtures`);
  for (const tag of demoTags) for (const kind of ["positive", "negative", "ambiguous"] as const) if (fixtures.filter((x) => x.languageTag === tag && x.kind === kind).length < 2) problems.push(`${tag} ${kind} needs 2 fixtures`);
  return problems;
}
export function ocrProblems(fixtures: readonly OcrFixture[]): string[] {
  const problems = fixtures.length < 5 ? ["needs 5 OCR fixtures"] : [];
  if (fixtures.some((fixture) => !fixture.candidates.some((candidate) => candidate.read !== candidate.truth))) problems.push("each OCR fixture needs a misread");
  return problems;
}
