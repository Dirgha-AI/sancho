export function blockingViolations(violations: readonly { id: string; impact?: string | null }[]): string[] {
  return violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id);
}
export const MIN_TARGET_CSS_PX = 56;
export function touchTargetProblem(box: { width: number; height: number }, srOnly = false): string | null {
  if (srOnly) return null;
  return box.width < MIN_TARGET_CSS_PX || box.height < MIN_TARGET_CSS_PX ? `${box.width}x${box.height}` : null;
}
