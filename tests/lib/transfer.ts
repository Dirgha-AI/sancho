export const INITIAL_ROUTE_LIMIT_BYTES = 200 * 1024;
export function transferProblem(files: readonly { file: string; gzip: number }[]): string | null {
  const total = files.reduce((sum, item) => sum + item.gzip, 0);
  return total > INITIAL_ROUTE_LIMIT_BYTES ? `initial route transfer ${total} bytes exceeds ${INITIAL_ROUTE_LIMIT_BYTES}` : null;
}
