import { describe, expect, it } from "vitest";
import { isWriteSql, openSnapshotDb, type SnapshotStore } from "../src/snapshot";

function memoryStore() {
  let data: Blob | null = null;
  let n = 0;
  const s: SnapshotStore & { saves: number } = {
    saves: 0,
    async version() {
      return data ? String(n) : null;
    },
    async load() {
      return data ? { data, version: String(n) } : null;
    },
    async save(d) {
      data = d;
      s.saves++;
      return String(++n);
    },
  };
  return s;
}

describe("snapshot-backed database", () => {
  it("tells writes from reads", () => {
    expect(isWriteSql("INSERT INTO x VALUES (1)")).toBe(true);
    expect(isWriteSql("  update x set a=1")).toBe(true);
    expect(isWriteSql("WITH a AS (SELECT 1) DELETE FROM x")).toBe(true);
    expect(isWriteSql("SELECT * FROM staff")).toBe(false);
    expect(isWriteSql("WITH a AS (SELECT 1) SELECT * FROM a")).toBe(false);
  });

  it("seeds once, saves after writes, and a second instance sees them", async () => {
    const store = memoryStore();
    let seeds = 0;
    const seed = async (db: { query: (s: string, p?: unknown[]) => Promise<unknown[]> }) => {
      seeds++;
      await db.query("INSERT INTO meta (key, value) VALUES ('seeded', '1')");
    };
    let clock = 0;
    const a = await openSnapshotDb(store, { seed, now: () => clock });
    expect(seeds).toBe(1);
    expect(store.saves).toBe(1);

    const b = await openSnapshotDb(store, { seed, now: () => clock });
    expect(seeds).toBe(1);

    await a.query("SELECT 1");
    expect(store.saves).toBe(1);
    await a.query("INSERT INTO meta (key, value) VALUES ('hello', 'a')");
    expect(store.saves).toBe(2);

    // b reloads once its check interval has passed
    clock += 5000;
    expect(await b.query("SELECT value FROM meta WHERE key = 'hello'")).toEqual([{ value: "a" }]);

    await b.transaction(async (tx) => {
      await tx.query("INSERT INTO meta (key, value) VALUES ('from-b', 'b')");
    });
    clock += 5000;
    expect(await a.query("SELECT value FROM meta WHERE key = 'from-b'")).toEqual([{ value: "b" }]);
  }, 60_000);
});
