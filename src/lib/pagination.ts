// Shared pagination for list endpoints (F8).
// Contract: ?page=1&limit=20 — page is 1-based, limit is clamped to
// [1, maxLimit]. Invalid/missing values fall back to the defaults instead
// of erroring, so old clients without query params keep working.

export interface Pagination {
  page: number;
  limit: number;
  skip: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export function parsePagination(
  query: Record<string, unknown> | undefined,
  defaultLimit = 20,
  maxLimit = 100,
): Pagination {
  const rawPage = Number(query?.page);
  const rawLimit = Number(query?.limit);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1
      ? Math.min(rawLimit, maxLimit)
      : Math.min(defaultLimit, maxLimit);
  return { page, limit, skip: (page - 1) * limit };
}

export function paginationMeta(p: Pagination, total: number): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / p.limit));
  return {
    page: p.page,
    limit: p.limit,
    total,
    totalPages,
    hasNext: p.page < totalPages,
    hasPrev: p.page > 1,
  };
}

/** Slice an in-memory list into one page + meta. */
export function paginate<T>(items: T[], p: Pagination): { items: T[]; pagination: PaginationMeta } {
  return {
    items: items.slice(p.skip, p.skip + p.limit),
    pagination: paginationMeta(p, items.length),
  };
}
