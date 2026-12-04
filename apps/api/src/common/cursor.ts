import { BadRequestException } from "@nestjs/common";
import type { SortOrder } from "@codepilot/contracts";

/** The type of each sort key a cursor carries, checked when it comes back. */
export type CursorKeyKind = "date" | "string" | "int";
export type CursorKey = Date | string | number;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Opaque keyset cursor: the sort it was issued for, the last item's sort keys,
 * and its id (the unique tie-breaker). Encoded as base64url JSON, so it is
 * URL-safe; clients must treat it as opaque.
 */
export function encodeCursor(sort: string, order: SortOrder, keys: CursorKey[], id: string): string {
  const values = keys.map((k) => (k instanceof Date ? k.toISOString() : k));
  return Buffer.from(JSON.stringify([sort, order, values, id])).toString("base64url");
}

/**
 * Decodes a cursor and checks it belongs to this sort and order and carries
 * keys of the expected kinds. Anything else, including a cursor from another
 * sort, is a 400: following it would silently skip or repeat items.
 */
export function decodeCursor(raw: string, sort: string, order: SortOrder, kinds: CursorKeyKind[]): { keys: CursorKey[]; id: string } {
  const invalid = () => new BadRequestException("Invalid cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || parsed.length !== 4) throw invalid();
  const [cursorSort, cursorOrder, values, id] = parsed as unknown[];
  if (cursorSort !== sort || cursorOrder !== order) throw new BadRequestException("Cursor does not match the requested sort and order");
  if (typeof id !== "string" || !UUID.test(id) || !Array.isArray(values) || values.length !== kinds.length) throw invalid();
  const keys = kinds.map((kind, i) => {
    const value: unknown = values[i];
    if (kind === "int" && Number.isSafeInteger(value)) return value as number;
    if (kind === "string" && typeof value === "string" && value.length <= 200) return value;
    if (kind === "date" && typeof value === "string") {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return date;
    }
    throw invalid();
  });
  return { keys, id };
}

/**
 * The keyset condition "after this item" for an ordering over `keys` (the
 * last of which must be unique, normally the id), all in one direction:
 * (k1 > v1) OR (k1 = v1 AND k2 > v2) OR ... with < for descending order.
 */
export function keysetAfter<W>(keys: Array<{ where: (filter: Record<string, unknown>) => W; value: CursorKey }>, order: SortOrder): W {
  const op = order === "desc" ? "lt" : "gt";
  return {
    OR: keys.map((key, i) => ({
      AND: [...keys.slice(0, i).map((prev) => prev.where({ equals: prev.value })), key.where({ [op]: key.value })],
    })),
  } as W;
}

/** Splits `rows` (fetched with take: limit + 1) into a page and the cursor of its last item. */
export function toPage<R, T>(rows: R[], limit: number, cursorOf: (row: R) => string, map: (rows: R[]) => T[]): { items: T[]; nextCursor: string | null } {
  const more = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  return { items: map(pageRows), nextCursor: more ? cursorOf(pageRows[pageRows.length - 1]!) : null };
}
