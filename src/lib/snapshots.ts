import { newId } from './compat';
import { propertyList } from '@/state/properties';
import { migrate, type AssetMeta, type TrackerDocument } from '@/state/schema';

/**
 * Persistent Restore Points (pre-sync & pre-bulk-action safety snapshots).
 *
 * Stored in IndexedDB with content-addressed asset deduplication (just like
 * `autosave.ts`), so saving up to 20 snapshots of a multi-hundred-shot shoot
 * adds almost no disk footprint and survives app restarts. Falls back to an
 * in-memory store when IndexedDB is unavailable (e.g. unit tests).
 */

export type RestorePointKind =
  | 'elvis-join'
  | 'elvis-sync'
  | 'delta-import'
  | 'opticplan-import'
  | 'bulk-delete'
  | 'property-delete'
  | 'before-restore'
  | 'manual';

export interface RestorePointMeta {
  id: string;
  at: number;
  label: string;
  kind: RestorePointKind;
  shotCount: number;
  propertyCount: number;
  elvisFile: string;
  eventName: string;
}

type AssetManifest = Record<string, Omit<AssetMeta, 'thumbUrl' | 'reviewUrl'>>;

interface StoredSnapshot {
  meta: RestorePointMeta;
  doc: Omit<TrackerDocument, 'assets'> & { assets: AssetManifest };
}

const DB_NAME = 'phototrack-snapshots';
const DB_VERSION = 1;
const SNAP_STORE = 'snapshots';
const ASSET_STORE = 'assets';
const MAX_SNAPSHOTS = 20;

let dbPromise: Promise<IDBDatabase> | null = null;
let knownAssetHashes: Set<string> | null = null;

/** In-memory fallback for environments without IndexedDB (e.g. Node tests). */
const memorySnapshots: Array<{ meta: RestorePointMeta; doc: TrackerDocument }> = [];

type Listener = () => void;
const listeners = new Set<Listener>();
const notify = () => listeners.forEach((l) => l());

export function onRestorePointsChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!hasIndexedDb()) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SNAP_STORE)) db.createObjectStore(SNAP_STORE);
        if (!db.objectStoreNames.contains(ASSET_STORE)) db.createObjectStore(ASSET_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function getKnownHashes(db: IDBDatabase): Promise<Set<string>> {
  if (!knownAssetHashes) {
    const keys = await reqPromise(db.transaction(ASSET_STORE, 'readonly').objectStore(ASSET_STORE).getAllKeys());
    knownAssetHashes = new Set(keys.map(String));
  }
  return knownAssetHashes;
}

function buildMeta(
  doc: TrackerDocument,
  options: { label: string; kind: RestorePointKind; at?: number },
): RestorePointMeta {
  return {
    id: newId(),
    at: options.at ?? Date.now(),
    label: options.label.trim() || 'Restore point',
    kind: options.kind,
    shotCount: doc.rowIds.length,
    propertyCount: propertyList(doc.properties).length,
    elvisFile: doc.elvisFile.trim(),
    eventName: doc.header.event.trim(),
  };
}

/** Remove snapshot asset blobs no remaining restore point references. */
async function gcSnapshotAssets(db: IDBDatabase, remaining: StoredSnapshot[]): Promise<void> {
  const used = new Set<string>();
  for (const snap of remaining) {
    for (const hash in snap.doc.assets) used.add(hash);
  }
  const known = await getKnownHashes(db);
  const stale = [...known].filter((h) => !used.has(h));
  if (stale.length === 0) return;
  const tx = db.transaction(ASSET_STORE, 'readwrite');
  const store = tx.objectStore(ASSET_STORE);
  for (const h of stale) store.delete(h);
  await txDone(tx);
  for (const h of stale) known.delete(h);
}

/**
 * Capture a named Restore Point of `doc` before a sync, merge, or bulk removal.
 * Safe to call anywhere — errors never interrupt the caller's action.
 */
export async function saveRestorePoint(
  doc: TrackerDocument,
  options: { label: string; kind: RestorePointKind; at?: number },
): Promise<RestorePointMeta> {
  const meta = buildMeta(doc, options);

  if (!hasIndexedDb()) {
    memorySnapshots.unshift({ meta, doc });
    if (memorySnapshots.length > MAX_SNAPSHOTS) memorySnapshots.length = MAX_SNAPSHOTS;
    notify();
    return meta;
  }

  try {
    const db = await openDb();
    const known = await getKnownHashes(db);
    const manifest: AssetManifest = {};
    const fresh: AssetMeta[] = [];
    for (const hash in doc.assets) {
      const { thumbUrl: _t, reviewUrl: _r, ...rest } = doc.assets[hash];
      manifest[hash] = rest;
      if (!known.has(hash)) fresh.push(doc.assets[hash]);
    }
    const stored: StoredSnapshot = { meta, doc: { ...doc, assets: manifest } };
    const writeTx = db.transaction([SNAP_STORE, ASSET_STORE], 'readwrite');
    const assetStore = writeTx.objectStore(ASSET_STORE);
    for (const asset of fresh) assetStore.put(asset, asset.hash);
    writeTx.objectStore(SNAP_STORE).put(stored, meta.id);
    await txDone(writeTx);
    for (const asset of fresh) known.add(asset.hash);

    // Enforce retention cap and prune orphaned blobs
    const all = (await reqPromise(
      db.transaction(SNAP_STORE, 'readonly').objectStore(SNAP_STORE).getAll(),
    )) as StoredSnapshot[];
    if (all.length > MAX_SNAPSHOTS) {
      const sorted = [...all].sort((a, b) => b.meta.at - a.meta.at);
      const drop = sorted.slice(MAX_SNAPSHOTS);
      const keep = sorted.slice(0, MAX_SNAPSHOTS);
      const delTx = db.transaction(SNAP_STORE, 'readwrite');
      const snapStore = delTx.objectStore(SNAP_STORE);
      for (const s of drop) snapStore.delete(s.meta.id);
      await txDone(delTx);
      await gcSnapshotAssets(db, keep);
    }
    notify();
  } catch {
    // Fallback to memory so the session still has the restore point
    memorySnapshots.unshift({ meta, doc });
    if (memorySnapshots.length > MAX_SNAPSHOTS) memorySnapshots.length = MAX_SNAPSHOTS;
    notify();
  }

  return meta;
}

/** List all saved Restore Points, newest first. */
export async function listRestorePoints(): Promise<RestorePointMeta[]> {
  if (!hasIndexedDb()) {
    return memorySnapshots.map((s) => s.meta).sort((a, b) => b.at - a.at);
  }
  try {
    const db = await openDb();
    const all = (await reqPromise(
      db.transaction(SNAP_STORE, 'readonly').objectStore(SNAP_STORE).getAll(),
    )) as StoredSnapshot[];
    const merged = new Map<string, RestorePointMeta>();
    for (const s of all) if (s?.meta?.id) merged.set(s.meta.id, s.meta);
    for (const s of memorySnapshots) merged.set(s.meta.id, s.meta);
    return [...merged.values()].sort((a, b) => b.at - a.at);
  } catch {
    return memorySnapshots.map((s) => s.meta).sort((a, b) => b.at - a.at);
  }
}

/** Rehydrate a Restore Point's full `TrackerDocument` including its image assets. */
export async function loadRestorePoint(
  id: string,
): Promise<{ meta: RestorePointMeta; doc: TrackerDocument } | null> {
  const mem = memorySnapshots.find((s) => s.meta.id === id);
  if (mem) return { meta: mem.meta, doc: mem.doc };
  if (!hasIndexedDb()) return null;

  try {
    const db = await openDb();
    const stored = (await reqPromise(
      db.transaction(SNAP_STORE, 'readonly').objectStore(SNAP_STORE).get(id),
    )) as StoredSnapshot | undefined;
    if (!stored?.doc) return null;
    const assetStore = db.transaction(ASSET_STORE, 'readonly').objectStore(ASSET_STORE);
    const hashes = Object.keys(stored.doc.assets ?? {});
    const found = await Promise.all(
      hashes.map((hash) => reqPromise(assetStore.get(hash)) as Promise<AssetMeta | undefined>),
    );
    const assets: TrackerDocument['assets'] = {};
    for (const asset of found) if (asset) assets[asset.hash] = asset;
    const { doc } = migrate({ ...stored.doc, assets });
    return { meta: stored.meta, doc: { ...doc, assets } };
  } catch {
    return null;
  }
}

/** Delete a single Restore Point by id. */
export async function deleteRestorePoint(id: string): Promise<void> {
  const idx = memorySnapshots.findIndex((s) => s.meta.id === id);
  if (idx >= 0) memorySnapshots.splice(idx, 1);

  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      const tx = db.transaction(SNAP_STORE, 'readwrite');
      tx.objectStore(SNAP_STORE).delete(id);
      await txDone(tx);
      const remaining = (await reqPromise(
        db.transaction(SNAP_STORE, 'readonly').objectStore(SNAP_STORE).getAll(),
      )) as StoredSnapshot[];
      await gcSnapshotAssets(db, remaining);
    } catch {
      // ignore
    }
  }
  notify();
}

/** Clear all Restore Points (mainly for tests or explicit reset). */
export async function clearRestorePoints(): Promise<void> {
  memorySnapshots.length = 0;
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      const tx = db.transaction([SNAP_STORE, ASSET_STORE], 'readwrite');
      tx.objectStore(SNAP_STORE).clear();
      tx.objectStore(ASSET_STORE).clear();
      await txDone(tx);
      knownAssetHashes = new Set();
    } catch {
      // ignore
    }
  }
  notify();
}
