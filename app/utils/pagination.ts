/** One page of `rows`. A stale or invalid page number shows the nearest real page. */
export function pageSlice<T>(
  rows: readonly T[],
  page: number,
  size: number,
): { rows: T[]; current: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const requested = Math.floor(page) || 0;
  const current = Math.min(Math.max(0, requested), pageCount - 1);
  return { rows: rows.slice(current * size, (current + 1) * size), current, pageCount };
}
