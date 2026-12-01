import path from "node:path";
import { openDb, type Db } from "@sunmarke/db";
import { seed } from "./seed";

const g = globalThis as unknown as { __slbDb?: Promise<Db> };

/**
 * One embedded Postgres (PGlite) per server process. On Netlify (DB_STORE=netlify-blobs,
 * set at build time in next.config.mjs) the database runs in memory and a copy is kept
 * in Netlify Blobs so bookings survive between requests and instances.
 * Replace with a pg Pool adapter once real hosting is chosen (D9).
 */
export function getDb(): Promise<Db> {
  if (!g.__slbDb) g.__slbDb = init().catch((e) => {
      g.__slbDb = undefined;
      throw e;
    });
  return g.__slbDb;
}

async function init(): Promise<Db> {
  if (process.env.DB_STORE === "netlify-blobs") {
    const [{ openSnapshotDb }, { netlifyBlobsSnapshotStore }] = await Promise.all([import("@sunmarke/db/snapshot"), import("./netlify-store")]);
    // Check for a newer copy at most every 300 ms: about once per page, so a page right after a booking shows it.
    return openSnapshotDb(netlifyBlobsSnapshotStore(), { seed, checkEveryMs: 300 });
  }
  const dir = process.env.DATA_DIR === "memory" ? undefined : (process.env.DATA_DIR ?? path.join(process.cwd(), ".data", "pglite"));
  const db = await openDb(dir);
  const seeded = await db.query("SELECT value FROM meta WHERE key = 'seeded'");
  if (seeded.length === 0) await seed(db);
  return db;
}

/** Tests: use a fresh in-memory database. */
export function setDbForTests(db: Db) {
  g.__slbDb = Promise.resolve(db);
}
