export function leaksCaseContent(url: string, markers: readonly string[]): boolean {
  const parsed = new URL(url, "http://localhost");
  return parsed.search.length > 0 || markers.some((marker) => marker.length > 0 && parsed.href.includes(marker));
}
