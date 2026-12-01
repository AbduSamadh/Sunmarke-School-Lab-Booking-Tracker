import { PGlite } from "@electric-sql/pglite";
import type { Db, Tx } from "./index";
import { wrapPglite } from "./index";
import { SCHEMA_SQL } from "./schema";

/**
 * Hosting without a managed Postgres (Netlify demo, D9 still open).
 *
 * Serverless hosts run the app in short-lived instances with no lasting disk, so the
 * embedded database lives in memory and a compressed copy of it is kept in an
 * object store. Every write saves a new copy before the request returns; every
 * instance checks (at most every `checkEveryMs`) whether another instance saved a
 * newer copy and reloads it. Fine for a demo with a handful of users at once. Two
 * writes landing on two instances in the same moment can lose one of them, so a
 * real school deployment uses managed Postgres instead (D9).
 */
export interface SnapshotStore {
  /** Version tag of the saved copy, or null when nothing is saved yet. */
  version(): Promise<string | null>;
  load(): Promise<{ data: Blob; version: string } | null>;
  /** Saves and returns the new version tag. */
  save(data: Blob): Promise<string>;
}

export interface SnapshotOptions {
  /** Runs once on a brand-new database, before the first save. */
  seed?: (db: Db) => Promise<void>;
  checkEveryMs?: number;
  now?: () => number;
}

const WRITE = /^\s*(insert|update|delete|create|alter|drop|truncate|with\b[\s\S]*\b(insert|update|delete)\b)/i;
export const isWriteSql = (sql: string) => WRITE.test(sql);

export async function openSnapshotDb(store: SnapshotStore, opts: SnapshotOptions = {}): Promise<Db & { flush(): Promise<void> }> {
  const checkEvery = opts.checkEveryMs ?? 2000;
  const now = opts.now ?? Date.now;

  async function boot(data?: Blob) {
    const pg = data ? new PGlite({ loadDataDir: data }) : new PGlite();
    await pg.waitReady;
    await pg.exec(SCHEMA_SQL);
    return { pg, db: wrapPglite(pg) };
  }

  let saved = await store.load();
  let cur = await boot(saved?.data);
  let version = saved?.version ?? null;
  if (!saved) {
    const seeded = await cur.db.query("SELECT value FROM meta WHERE key = 'seeded'");
    if (seeded.length === 0 && opts.seed) await opts.seed(cur.db);
    version = await store.save(await cur.pg.dumpDataDir("gzip"));
  }
  saved = null;

  let lastCheck = now();
  let active = 0;
  let dirty = false;
  let saving: Promise<void> | null = null;

  async function refresh() {
    if (active > 0 || dirty || now() - lastCheck < checkEvery) return;
    lastCheck = now();
    const v = await store.version();
    if (!v || v === version || active > 0 || dirty) return;
    const fresh = await store.load();
    if (!fresh || active > 0 || dirty) return;
    const next = await boot(fresh.data);
    const old = cur;
    cur = next;
    version = fresh.version;
    void old.pg.close().catch(() => {});
  }

  async function flush(): Promise<void> {
    while (dirty) {
      if (saving) {
        await saving;
        continue;
      }
      dirty = false;
      saving = (async () => {
        try {
          version = await store.save(await cur.pg.dumpDataDir("gzip"));
          lastCheck = now();
        } catch (e) {
          dirty = true;
          throw e;
        } finally {
          saving = null;
        }
      })();
      await saving;
    }
  }

  async function run<T>(write: boolean, fn: (db: Db) => Promise<T>): Promise<T> {
    await refresh();
    active++;
    try {
      const r = await fn(cur.db);
      if (write) dirty = true;
      return r;
    } finally {
      active--;
    }
  }

  return {
    async query<T>(sql: string, params?: unknown[]) {
      const write = isWriteSql(sql);
      const r = await run(write, (db) => db.query<T>(sql, params));
      if (write) await flush();
      return r;
    },
    async transaction<T>(fn: (tx: Tx) => Promise<T>) {
      const r = await run(true, (db) => db.transaction(fn));
      await flush();
      return r;
    },
    flush,
  };
}
