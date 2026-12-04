import { BadRequestException } from "@nestjs/common";
import { decodeCursor, encodeCursor, keysetAfter } from "./cursor";

const ID = "3f0b1d1e-9a43-4c1e-8f7d-0c5c2b8a9e11";
const AT = new Date("2026-12-01T10:00:00.000Z");

describe("keyset cursors", () => {
  it("round-trip sort keys of each kind and stay URL-safe", () => {
    const cursor = encodeCursor("fullName", "asc", ["acme", "app"], ID);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor, "fullName", "asc", ["string", "string"])).toEqual({ keys: ["acme", "app"], id: ID });
    expect(decodeCursor(encodeCursor("createdAt", "desc", [AT], ID), "createdAt", "desc", ["date"])).toEqual({ keys: [AT], id: ID });
    expect(decodeCursor(encodeCursor("number", "asc", [42], ID), "number", "asc", ["int"])).toEqual({ keys: [42], id: ID });
  });

  it("refuses a cursor issued for another sort or order", () => {
    const cursor = encodeCursor("createdAt", "desc", [AT], ID);
    expect(() => decodeCursor(cursor, "updatedAt", "desc", ["date"])).toThrow(BadRequestException);
    expect(() => decodeCursor(cursor, "createdAt", "asc", ["date"])).toThrow(/does not match/);
  });

  it("refuses malformed cursors", () => {
    const bad = [
      "bm90LWEtY3Vyc29y", // "not-a-cursor"
      Buffer.from(JSON.stringify(["createdAt", "desc", ["yesterday"], ID])).toString("base64url"),
      Buffer.from(JSON.stringify(["createdAt", "desc", [AT.toISOString()], "42"])).toString("base64url"),
      Buffer.from(JSON.stringify(["createdAt", "desc", [], ID])).toString("base64url"),
      Buffer.from(JSON.stringify({ sort: "createdAt" })).toString("base64url"),
    ];
    for (const cursor of bad) expect(() => decodeCursor(cursor, "createdAt", "desc", ["date"])).toThrow("Invalid cursor");
    expect(() => decodeCursor(encodeCursor("number", "asc", ["1"], ID), "number", "asc", ["int"])).toThrow("Invalid cursor");
  });
});

describe("keysetAfter", () => {
  it("builds (a > x) OR (a = x AND id > y) for ascending order", () => {
    expect(
      keysetAfter<Record<string, unknown>>(
        [
          { where: (f) => ({ owner: f }), value: "acme" },
          { where: (f) => ({ id: f }), value: ID },
        ],
        "asc",
      ),
    ).toEqual({ OR: [{ AND: [{ owner: { gt: "acme" } }] }, { AND: [{ owner: { equals: "acme" } }, { id: { gt: ID } }] }] });
  });

  it("uses < for descending order", () => {
    expect(keysetAfter<Record<string, unknown>>([{ where: (f) => ({ createdAt: f }), value: AT }], "desc")).toEqual({ OR: [{ AND: [{ createdAt: { lt: AT } }] }] });
  });
});
