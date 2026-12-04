import { z } from "zod";

/** An ISO 8601 timestamp in UTC, as every response field ending in `At` is serialized. */
export const IsoDateTimeSchema = z.iso.datetime();

/**
 * Opaque cursor from a previous page's `nextCursor`. Clients must pass it back
 * unchanged; it is bound to the sort it was issued for.
 */
export const CursorSchema = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/);

export const SORT_ORDERS = ["asc", "desc"] as const;
export const SortOrderSchema = z.enum(SORT_ORDERS);
export type SortOrder = z.infer<typeof SortOrderSchema>;

/** A page-size query parameter: an integer from 1 to `max`, `fallback` when absent. */
export function pageLimitSchema(fallback: number, max: number) {
  return z.coerce.number().int().min(1).max(max).default(fallback);
}

/** One page of a cursor-paginated list. */
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    /** Pass back as `cursor` for the next page; null on the last page. */
    nextCursor: z.string().nullable(),
  });
}
