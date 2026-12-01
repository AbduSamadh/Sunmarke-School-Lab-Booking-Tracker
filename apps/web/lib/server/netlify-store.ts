import { getStore } from "@netlify/blobs";
import type { SnapshotStore } from "@sunmarke/db/snapshot";

/** Site-wide Netlify Blobs store holding the demo database copy (see packages/db/src/snapshot.ts). */
export function netlifyBlobsSnapshotStore(key = "pglite.tar.gz"): SnapshotStore {
  const store = getStore({ name: "lab-booking-db", consistency: "strong" });
  return {
    async version() {
      const m = await store.getMetadata(key);
      return m?.etag ?? null;
    },
    async load() {
      const r = await store.getWithMetadata(key, { type: "blob" });
      if (r === null || !r.data || !r.etag) return null;
      return { data: r.data, version: r.etag };
    },
    async save(data) {
      const r = await store.set(key, data);
      if (r.etag) return r.etag;
      const m = await store.getMetadata(key);
      return m?.etag ?? String(Date.now());
    },
  };
}
