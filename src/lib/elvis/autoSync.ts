import { create } from 'zustand';
import { desktop, type DesktopBridge } from '@/lib/desktop';
import { getDeviceId } from '@/lib/deviceId';
import { importImageBytes } from '@/lib/images';
import { currentUserName, stampNow } from '@/lib/identity';
import { emptySummary, summaryChanged, type DeltaFile, type MergeSummary } from '@/lib/delta';
import { packDelta, unpackDelta } from '@/lib/projectFiles';
import { saveRestorePoint } from '@/lib/snapshots';
import { toast } from '@/lib/toast';
import { undo } from '@/state/history';
import { useTrackerStore } from '@/state/useTrackerStore';
import {
  effectiveElvisAsset,
  effectiveImageHash,
  type Side,
  type TrackerDocument,
} from '@/state/schema';
import {
  mergeOpticPlanPackage,
  parseOpticPlanPayload,
  type OpticPlanImportSummary,
} from '@/lib/opticplanImport';
import {
  applyPreviews,
  factsOf,
  highResPreviewCandidates,
  linkRow,
  linkedAssetIds,
  planPreviews,
  previewUrlOf,
  unlinkRow,
  versionOf,
  type FetchedPreview,
} from './link';
import {
  fileNeedsUpdate,
  isOwnRelayFile,
  mergePhotos,
  mergeShared,
  photosNeedUpdate,
  photosPathFor,
  photosPayload,
  photosStateNeedsUpdate,
  relayPathFor,
  sharedPayload,
  stateNeedsUpdate,
  trackingPathProblem,
} from './sharedFile';
import {
  defaultElvisConfig,
  isConfigured,
  normalizeElvisConfig,
  type ElvisConfig,
  type ElvisFindResult,
  type ElvisHit,
  type ElvisLookupResult,
  type ElvisRequestResult,
  type ElvisTestResult,
} from './types';

const useStore = useTrackerStore;

/**
 * Elvis sync — the I/O around the rules in `sharedFile.ts` and `link.ts`.
 *
 * A cycle does two things, and only these:
 *   1. If the project is shared (`doc.elvisFile`), download the shared file
 *      and its photos companion (plus any pending relay updates in `_relay/`),
 *      merge them, and check in a new version of either only if this site has
 *      something it lacks. If this account cannot replace existing files in
 *      Elvis (e.g. a remote firewall rule blocking `/services/update`), it
 *      publishes a temporary relay file into `_relay/`, which full-access
 *      sites automatically fold into the main file and delete.
 *   2. For every shot linked to an Elvis asset, ask Elvis — by id, for just
 *      those assets — whether a new version was checked in, and fetch the
 *      new preview if so. Nothing else in Elvis is ever looked at.
 *
 * It runs on a timer (every `intervalSec`), a few seconds after any local
 * edit, and when someone clicks Sync. A cycle never overlaps another; a
 * request that arrives mid-cycle runs once more right after.
 *
 * If the network drops, nothing is lost: edits stay in the project (and in
 * crash recovery), and because each cycle compares against what Elvis
 * actually holds, everything changed in the meantime goes out on the first
 * cycle that connects.
 */

export type SyncStatus = 'unavailable' | 'not-configured' | 'idle' | 'syncing' | 'error';

interface SyncState {
  config: ElvisConfig;
  loaded: boolean;
  status: SyncStatus;
  lastSyncAt: number | null;
  lastError: ElvisRequestResult | null;
  /** Plain-language result of the last cycle. */
  lastResult: string;
  /** Linked asset ids Elvis no longer returns — deleted, or out of this account's reach. */
  missing: string[];
  /** The shared file as last seen. */
  sharedFile: {
    path: string;
    id: string;
    version: number | null;
    copies: number;
    relayCount?: number;
    usingRelay?: boolean;
  } | null;
}

export const useSyncStore = create<SyncState>(() => ({
  config: defaultElvisConfig,
  loaded: false,
  status: desktop() ? 'not-configured' : 'unavailable',
  lastSyncAt: null,
  lastError: null,
  lastResult: '',
  missing: [],
  sharedFile: null,
}));

/** Image decoding needs a DOM; tests swap this for a stand-in. */
export const io = { importImageBytes };

const EDIT_DEBOUNCE_MS = 4000;
const IMAGE_CONCURRENCY = 2;
const MAX_DOWNLOAD_CACHE = 24;
/** A new version's preview can lag its check-in; keep re-fetching it this long. */
const PREVIEW_SETTLE_MS = 10 * 60_000;
/** A file this app just created may take a moment to show up in searches. */
const INDEX_GRACE_MS = 5 * 60_000;

const restingStatus = (): SyncStatus => (!desktop() ? 'unavailable' : isConfigured(useSyncStore.getState().config) ? 'idle' : 'not-configured');

/** Does this project have anything to sync? */
const hasWork = (doc: TrackerDocument) => Boolean(doc.elvisFile.trim()) || linkedAssetIds(doc).length > 0;

/* ------------------------------------------------------------------ *
 * Configuration
 * ------------------------------------------------------------------ */

export async function loadElvisConfig(): Promise<ElvisConfig> {
  const bridge = desktop();
  const config = normalizeElvisConfig(bridge ? await bridge.elvisGetConfig() : null);
  useSyncStore.setState({ config, loaded: true });
  useSyncStore.setState({ status: restingStatus() });
  restartTimer();
  return config;
}

export async function saveElvisConfig(config: ElvisConfig): Promise<void> {
  useSyncStore.setState({ config });
  await desktop()?.elvisSetConfig(config);
  if (useSyncStore.getState().status !== 'syncing') useSyncStore.setState({ status: restingStatus(), lastError: null });
  restartTimer();
}

export async function testConnection(config: ElvisConfig): Promise<ElvisTestResult> {
  const bridge = desktop();
  if (!bridge) return { ok: false, steps: [{ ok: false, label: 'Desktop app', detail: 'Elvis needs the desktop app.' }] };
  return bridge.elvisTest(config);
}

/* ------------------------------------------------------------------ *
 * The cycle
 * ------------------------------------------------------------------ */

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

function addSummary(into: MergeSummary, from: MergeSummary) {
  into.rowsAdded += from.rowsAdded;
  into.rowsUpdated += from.rowsUpdated;
  into.rowsDeleted += from.rowsDeleted;
  into.fieldsChanged += from.fieldsChanged;
  into.commentsChanged += from.commentsChanged;
  into.headerChanged = into.headerChanged || from.headerChanged;
  into.propertiesChanged += from.propertiesChanged;
  into.notificationsChanged += from.notificationsChanged;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let running: Promise<void> | null = null;
let rerun = false;

/** One full cycle, now. Safe to call any time; overlapping calls fold into one more run. */
export async function syncNow(): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = cycle().finally(() => {
    running = null;
    if (rerun) {
      rerun = false;
      void syncNow();
    }
  });
  return running;
}

async function cycle(): Promise<void> {
  const bridge = desktop();
  const { config } = useSyncStore.getState();
  const doc = useStore.getState().doc;
  if (!bridge || !isConfigured(config) || !hasWork(doc)) {
    useSyncStore.setState({ status: restingStatus(), missing: hasWork(doc) ? useSyncStore.getState().missing : [] });
    return;
  }

  useSyncStore.setState({ status: 'syncing' });
  const project = doc.elvisFile.trim();
  const summary = emptySummary();
  const notes: string[] = [];
  let problem: ElvisRequestResult | null = null;

  try {
    if (project) {
      const shared = await syncSharedFile(bridge, config, project);
      addSummary(summary, shared.summary);
      if (shared.photosAdded) notes.push(plural(shared.photosAdded, 'photo') + ' from other sites');
      if (shared.wrote) notes.push(shared.usedRelay ? 'published via relay' : 'shared file updated');
      else if (shared.relaysCleaned > 0) notes.push('relay folded into shared file');
      problem = shared.error;
    }

    const previews = await refreshPreviews(bridge, config);
    if (previews.updated) notes.unshift(`${plural(previews.updated, 'new picture')} from Elvis`);
    if (previews.missing) notes.push(`${plural(previews.missing, 'linked asset')} not found in Elvis`);
    problem = problem ?? previews.error;

    if (summary.rowsAdded) notes.unshift(plural(summary.rowsAdded, 'new shot'));
    if (summary.rowsUpdated) notes.unshift(`${plural(summary.rowsUpdated, 'shot')} updated by others`);
    if (summary.rowsDeleted) notes.push(`${plural(summary.rowsDeleted, 'shot')} removed`);
    if (summary.propertiesChanged) notes.push(`${plural(summary.propertiesChanged, 'property', 'properties')} added or changed`);

    useSyncStore.setState({
      status: problem ? 'error' : 'idle',
      lastSyncAt: problem ? useSyncStore.getState().lastSyncAt : Date.now(),
      lastError: problem,
      lastResult: problem ? problem.error ?? 'Sync failed' : notes.length ? notes.join(' · ') : 'Up to date',
    });
  } catch (error) {
    useSyncStore.setState({ status: 'error', lastError: { ok: false, error: String(error) }, lastResult: 'Sync failed' });
  }
}

/* --- the shared file ---------------------------------------------- */

/** The last download of each copy, so an unchanged version isn't fetched every minute. */
const downloaded = new Map<string, { version: string; delta: DeltaFile }>();

function cacheDownloaded(id: string, version: string, delta: DeltaFile): void {
  if (downloaded.has(id)) downloaded.delete(id);
  downloaded.set(id, { version, delta });
  while (downloaded.size > MAX_DOWNLOAD_CACHE) {
    const oldestKey = downloaded.keys().next().value;
    if (oldestKey === undefined) break;
    downloaded.delete(oldestKey);
  }
}

/** Files this app just created, by path — Elvis may take a moment to list them. */
const justCreated = new Map<string, number>();
/** Paths where this user's Elvis session is blocked from replacing existing files. */
const replaceBlockedPaths = new Set<string>();
/** Recent relay uploads from this site, kept briefly in case Elvis search lags after creation. */
const recentRelayUploads = new Map<string, { at: number; delta: DeltaFile }>();

const hitVersion = (hit: ElvisHit): string | null => {
  const v = hit.metadata?.versionNumber ?? hit.metadata?.assetFileModified ?? hit.metadata?.fileModified;
  return v === undefined || v === null || v === '' ? null : String(v);
};

const failure = (error: string, extra: Partial<ElvisRequestResult> = {}): ElvisRequestResult => ({ ok: false, stage: 'shared file', error, ...extra });

/** Every copy of the file at `path`, downloaded and unpacked. Refuses one that isn't ours. */
async function readAll(
  bridge: DesktopBridge,
  config: ElvisConfig,
  path: string,
): Promise<{ hits: ElvisHit[]; copies: DeltaFile[] } | { error: ElvisRequestResult }> {
  const found = await bridge.elvisFindFile(config, path);
  if (!found.ok || !found.hits) return { error: { ...found, ok: false, stage: 'shared file' } };
  const copies: DeltaFile[] = [];
  for (const hit of found.hits) {
    const version = hitVersion(hit);
    const cached = downloaded.get(hit.id);
    if (version && cached && cached.version === version) {
      copies.push(cached.delta);
      continue;
    }
    if (!hit.originalUrl) {
      return { error: failure('Elvis lists the shared file but offers no download for it — this account needs permission to download originals.') };
    }
    const got = await bridge.elvisDownload(config, hit.originalUrl);
    if (!got.ok || !got.bytes) return { error: { ...got, ok: false, stage: 'shared file' } };
    try {
      const delta = unpackDelta(got.bytes);
      if (version) cacheDownloaded(hit.id, version, delta);
      copies.push(delta);
    } catch {
      return { error: failure(`The file at ${path} isn't a PhotoTrack shared file, so PhotoTrack won't overwrite it. Choose another path.`) };
    }
  }
  return { hits: found.hits, copies };
}

/** Pending relay files in `<folder>/_relay/` for `path`. */
async function readRelays(
  bridge: DesktopBridge,
  config: ElvisConfig,
  path: string,
): Promise<{ hits: ElvisHit[]; copies: DeltaFile[] }> {
  if (!bridge.elvisFindRelayFiles) return { hits: [], copies: [] };
  const found = await bridge.elvisFindRelayFiles(config, path);
  if (!found.ok || !found.hits?.length) return { hits: [], copies: [] };
  const hits: ElvisHit[] = [];
  const copies: DeltaFile[] = [];
  for (const hit of found.hits) {
    const version = hitVersion(hit);
    const cached = downloaded.get(hit.id);
    if (version && cached && cached.version === version) {
      hits.push(hit);
      copies.push(cached.delta);
      continue;
    }
    if (!hit.originalUrl) continue;
    const got = await bridge.elvisDownload(config, hit.originalUrl);
    if (!got.ok || !got.bytes) continue;
    try {
      const delta = unpackDelta(got.bytes);
      if (version) cacheDownloaded(hit.id, version, delta);
      hits.push(hit);
      copies.push(delta);
    } catch {
      // Ignore any corrupt or non-PhotoTrack file in _relay.
    }
  }
  return { hits, copies };
}

/** Best-effort removal of absorbed or superseded relay files from `_relay/`. */
async function removeRelayHits(bridge: DesktopBridge, config: ElvisConfig, hits: ElvisHit[]): Promise<number> {
  if (!hits.length || !bridge.elvisRemoveFiles) return 0;
  const ids = hits.map((h) => h.id).filter(Boolean);
  if (!ids.length) return 0;
  const res = await bridge.elvisRemoveFiles(config, ids);
  if (res.ok) {
    for (const id of ids) downloaded.delete(id);
    return res.removed ?? ids.length;
  }
  return 0;
}

/** Check in `payload` at `path`: a new version of the first copy, or a new file. */
async function writeFile(bridge: DesktopBridge, config: ElvisConfig, path: string, primary: ElvisHit | undefined, payload: DeltaFile) {
  if (!primary) {
    const created = justCreated.get(path);
    // Created moments ago and not searchable yet: wait rather than make a second one.
    if (created && Date.now() - created < INDEX_GRACE_MS) return { ok: true, wrote: false };
  }
  const result = await bridge.elvisUpload(config, {
    id: primary?.id,
    assetPath: path,
    fileName: path.slice(path.lastIndexOf('/') + 1),
    bytes: packDelta(payload),
    contentType: 'application/octet-stream',
  });
  if (!result.ok) return { ok: false, wrote: false, error: { ...result, stage: 'shared file' } as ElvisRequestResult };
  if (primary) downloaded.delete(primary.id);
  else justCreated.set(path, Date.now());
  return { ok: true, wrote: true };
}

/**
 * Write `payload` to `targetPath` in-place when permitted, or fall back to
 * creating a relay file in `<folder>/_relay/` when this account is blocked
 * from replacing existing files. Also cleans up absorbed or superseded relay
 * files whenever possible.
 */
async function writeOrRelay(
  bridge: DesktopBridge,
  config: ElvisConfig,
  targetPath: string,
  primaryHit: ElvisHit | undefined,
  relayHits: ElvisHit[],
  needsPrimary: boolean,
  needsAny: boolean,
  getPayload: () => DeltaFile,
): Promise<{ ok: boolean; wrote: boolean; usedRelay: boolean; relaysCleaned: number; error: ElvisRequestResult | null }> {
  const blockKey = `${currentUserName() || getDeviceId()}::${targetPath}`;
  const devId = getDeviceId();

  if (!needsPrimary) {
    // The main file already holds every change in `doc` (including any relay files we just read).
    const cleaned = primaryHit && relayHits.length > 0 ? await removeRelayHits(bridge, config, relayHits) : 0;
    return { ok: true, wrote: false, usedRelay: replaceBlockedPaths.has(blockKey), relaysCleaned: cleaned, error: null };
  }

  // If this user is already known to be blocked from replacing `targetPath` and all
  // of their edits are already present in `_relay/`, don't hammer `/update` on idle ticks.
  if (primaryHit && replaceBlockedPaths.has(blockKey) && !needsAny) {
    const ownHits = relayHits.filter((h) => isOwnRelayFile(h, devId));
    const cleaned = ownHits.length > 1 ? await removeRelayHits(bridge, config, ownHits.slice(0, -1)) : 0;
    return { ok: true, wrote: false, usedRelay: true, relaysCleaned: cleaned, error: null };
  }

  const payload = getPayload();
  const direct = await writeFile(bridge, config, targetPath, primaryHit, payload);
  if (direct.ok) {
    replaceBlockedPaths.delete(blockKey);
    recentRelayUploads.delete(targetPath);
    const cleaned = primaryHit && relayHits.length > 0 ? await removeRelayHits(bridge, config, relayHits) : 0;
    return { ok: true, wrote: direct.wrote, usedRelay: false, relaysCleaned: cleaned, error: null };
  }

  // If there is no primary file yet, `/create` itself failed — report the error.
  if (!primaryHit) {
    return { ok: false, wrote: false, usedRelay: false, relaysCleaned: 0, error: direct.error ?? null };
  }

  // Replacing an existing file failed (e.g. remote firewall blocking `/services/update` with Filedata).
  replaceBlockedPaths.add(blockKey);
  if (!needsAny) {
    return { ok: true, wrote: false, usedRelay: true, relaysCleaned: 0, error: null };
  }

  const rPath = relayPathFor(targetPath, devId, Date.now());
  const relayRes = await bridge.elvisUpload(config, {
    assetPath: rPath,
    fileName: rPath.slice(rPath.lastIndexOf('/') + 1),
    bytes: packDelta(payload),
    contentType: 'application/octet-stream',
  });
  if (!relayRes.ok) {
    return { ok: false, wrote: false, usedRelay: false, relaysCleaned: 0, error: (direct.error ?? { ...relayRes, stage: 'shared file' }) as ElvisRequestResult };
  }

  recentRelayUploads.set(targetPath, { at: Date.now(), delta: payload });
  const ownPrev = relayHits.filter((h) => isOwnRelayFile(h, devId));
  const cleaned = ownPrev.length > 0 ? await removeRelayHits(bridge, config, ownPrev) : 0;
  return { ok: true, wrote: true, usedRelay: true, relaysCleaned: cleaned, error: null };
}

interface SharedOutcome {
  summary: MergeSummary;
  photosAdded: number;
  wrote: boolean;
  usedRelay: boolean;
  relaysCleaned: number;
  error: ElvisRequestResult | null;
}

async function syncSharedFile(bridge: DesktopBridge, config: ElvisConfig, path: string): Promise<SharedOutcome> {
  const outcome: SharedOutcome = { summary: emptySummary(), photosAdded: 0, wrote: false, usedRelay: false, relaysCleaned: 0, error: null };
  const problem = trackingPathProblem(path);
  if (problem) return { ...outcome, error: failure(problem) };
  // If someone opens another project mid-cycle, nothing from this one lands in it.
  const stillThisProject = () => useStore.getState().doc.elvisFile.trim() === path;

  const data = await readAll(bridge, config, path);
  if ('error' in data) return { ...outcome, error: data.error };
  const relayData = await readRelays(bridge, config, path);

  const photosPath = photosPathFor(path);
  const photos = await readAll(bridge, config, photosPath);
  if ('error' in photos) return { ...outcome, error: photos.error };
  const relayPhotos = await readRelays(bridge, config, photosPath);
  if (!stillThisProject()) return outcome;

  const allDataCopies = [...data.copies, ...relayData.copies];
  const allPhotoCopies = [...photos.copies, ...relayPhotos.copies];

  // Merge data AND photos into the live document in ONE atomic step so a single ⌘Z undoes both.
  const preMergeDoc = useStore.getState().doc;
  let mergedDoc = preMergeDoc;
  let changedRemote = false;

  if (allDataCopies.length) {
    const merged = mergeShared(mergedDoc, allDataCopies);
    if (summaryChanged(merged.summary)) {
      mergedDoc = merged.doc;
      changedRemote = true;
    }
    outcome.summary = merged.summary;
  }
  if (allPhotoCopies.length) {
    const merged = mergePhotos(mergedDoc, allPhotoCopies);
    if (merged.added) {
      mergedDoc = merged.doc;
      changedRemote = true;
    }
    outcome.photosAdded = merged.added;
  }

  if (changedRemote) {
    const bigShift = outcome.summary.rowsAdded >= 5 || outcome.summary.rowsDeleted >= 5;
    if (preMergeDoc.rowIds.length > 0 && bigShift) {
      const fileName = path.split('/').pop() || path;
      const parts: string[] = [];
      if (outcome.summary.rowsAdded) parts.push(`+${outcome.summary.rowsAdded}`);
      if (outcome.summary.rowsDeleted) parts.push(`-${outcome.summary.rowsDeleted}`);
      await saveRestorePoint(preMergeDoc, {
        label: `Before Elvis sync ${fileName} (${parts.join(', ')} shots)`,
        kind: 'elvis-sync',
      });
    }
    applyRemote(mergedDoc);
    if (preMergeDoc.rowIds.length > 0 && outcome.summary.rowsAdded >= 10) {
      toast(
        `Elvis sync merged ${outcome.summary.rowsAdded} new shots`,
        'info',
        10000,
        { label: 'Undo', onClick: () => undo() },
      );
    }
  }

  if (!stillThisProject()) return outcome;
  const doc = useStore.getState().doc;

  const recentData = recentRelayUploads.get(path);
  const effectiveDataCopies =
    recentData && Date.now() - recentData.at < INDEX_GRACE_MS ? [...allDataCopies, recentData.delta] : allDataCopies;
  const mainPayload = sharedPayload(doc);
  const mainResult = await writeOrRelay(
    bridge,
    config,
    path,
    data.hits[0],
    relayData.hits,
    fileNeedsUpdate(doc, data.copies[0] ?? null, mainPayload),
    stateNeedsUpdate(doc, effectiveDataCopies, mainPayload),
    () => mainPayload,
  );
  if (!mainResult.ok) return { ...outcome, error: mainResult.error };
  outcome.wrote = mainResult.wrote;
  outcome.usedRelay = mainResult.usedRelay;
  outcome.relaysCleaned += mainResult.relaysCleaned;

  const recentPhotos = recentRelayUploads.get(photosPath);
  const effectivePhotoCopies =
    recentPhotos && Date.now() - recentPhotos.at < INDEX_GRACE_MS ? [...allPhotoCopies, recentPhotos.delta] : allPhotoCopies;
  const photosResult = await writeOrRelay(
    bridge,
    config,
    photosPath,
    photos.hits[0],
    relayPhotos.hits,
    photosNeedUpdate(doc, photos.copies[0] ?? null),
    photosStateNeedsUpdate(doc, effectivePhotoCopies),
    () => photosPayload(doc),
  );
  if (!photosResult.ok) return { ...outcome, error: photosResult.error };
  outcome.wrote = outcome.wrote || photosResult.wrote;
  outcome.usedRelay = outcome.usedRelay || photosResult.usedRelay;
  outcome.relaysCleaned += photosResult.relaysCleaned;

  const primary = data.hits[0];
  const remainingRelays = Math.max(0, relayData.hits.length - mainResult.relaysCleaned + (mainResult.usedRelay && mainResult.wrote ? 1 : 0));
  useSyncStore.setState({
    sharedFile: primary
      ? {
          path,
          id: primary.id,
          version: Number(primary.metadata?.versionNumber) || null,
          copies: data.hits.length,
          relayCount: remainingRelays,
          usingRelay: outcome.usedRelay,
        }
      : null,
  });

  return outcome;
}

/* --- previews of linked shots -------------------------------------- */

/** A version whose preview came back unchanged: retried until it settles. */
const settling = new Map<string, { version: string; since: number }>();

async function refreshPreviews(
  bridge: DesktopBridge,
  config: ElvisConfig,
): Promise<{ updated: number; missing: number; error: ElvisRequestResult | null }> {
  const ids = linkedAssetIds(useTrackerStore.getState().doc);
  if (ids.length === 0) {
    useSyncStore.setState({ missing: [] });
    return { updated: 0, missing: 0, error: null };
  }
  const found = await bridge.elvisAssetsById(config, ids);
  if (!found.ok || !found.hits) return { updated: 0, missing: 0, error: { ...found, ok: false } };
  const hits = found.hits;
  useSyncStore.setState({ missing: found.missing ?? [] });

  const plan = planPreviews(useTrackerStore.getState().doc, hits);
  const fetched: FetchedPreview[] = [];
  await pool(plan, IMAGE_CONCURRENCY, async (item) => {
    const image = await bridge.elvisFetchImage(config, item.url);
    if (!image.ok || !image.bytes) return;
    let asset;
    try {
      asset = await io.importImageBytes(image.bytes, image.mime || 'image/jpeg', item.name);
    } catch {
      return; // an undecodable preview: try again next cycle
    }
    // Elvis can still be rendering the new version's preview: if the bytes
    // haven't changed yet, hold off recording the version for a while.
    const held = useTrackerStore.getState().doc.elvisPreviews[item.assetId];
    if (held && held.hash === asset.hash) {
      const s = settling.get(item.assetId);
      if (!s || s.version !== item.version) settling.set(item.assetId, { version: item.version, since: Date.now() });
      if (Date.now() - (settling.get(item.assetId)?.since ?? 0) < PREVIEW_SETTLE_MS) return;
    }
    settling.delete(item.assetId);
    fetched.push({ assetId: item.assetId, version: item.version, asset });
  });

  const doc = useTrackerStore.getState().doc;
  const next = applyPreviews(doc, hits, fetched);
  if (next !== doc) applyRemote(next);
  const changed = fetched.filter((f) => doc.elvisPreviews[f.assetId]?.hash !== f.asset.hash).length;
  return { updated: changed, missing: found.missing?.length ?? 0, error: null };
}

/* ------------------------------------------------------------------ *
 * Actions the UI calls
 * ------------------------------------------------------------------ */

/** Find the asset to link a shot to: a pasted id or link, or a file name. */
export async function lookupAsset(text: string): Promise<ElvisLookupResult> {
  const bridge = desktop();
  if (!bridge) return { ok: false, error: 'Elvis needs the desktop app.' };
  return bridge.elvisLookup(useSyncStore.getState().config, text);
}

/** A small picture of a candidate asset, as a URL an <img> can show. */
export async function assetThumbUrl(hit: ElvisHit): Promise<string | null> {
  const bridge = desktop();
  const url = hit.thumbnailUrl || hit.previewUrl;
  if (!bridge || !url) return null;
  const image = await bridge.elvisFetchImage(useSyncStore.getState().config, url);
  if (!image.ok || !image.bytes) return null;
  return URL.createObjectURL(new Blob([image.bytes.slice().buffer as ArrayBuffer], { type: image.mime || 'image/jpeg' }));
}

/**
 * Link a shot (or a specific property track when `side` is given) to an Elvis asset.
 * The picture becomes the asset's preview at once; the link reaches other sites via the shared file.
 */
export async function linkShot(
  rowId: string,
  hit: ElvisHit,
  side?: Side | null,
): Promise<{ ok: boolean; warning?: string }> {
  const bridge = desktop();
  if (!bridge) return { ok: false, warning: 'Elvis needs the desktop app.' };
  let preview: { asset: Awaited<ReturnType<typeof importImageBytes>>; version: string } | undefined;
  let warning: string | undefined;
  const url = previewUrlOf(hit);
  if (url) {
    const image = await bridge.elvisFetchImage(useSyncStore.getState().config, url);
    if (image.ok && image.bytes) {
      try {
        preview = { asset: await io.importImageBytes(image.bytes, image.mime || 'image/jpeg', factsOf(hit).name), version: versionOf(hit) };
      } catch {
        warning = 'Linked, but its preview couldn’t be read — the picture will update on a later sync.';
      }
    } else warning = 'Linked, but its preview couldn’t be downloaded yet — the picture will update on a later sync.';
  } else warning = 'Linked. Elvis has no preview for this asset yet; the picture will update once it does.';

  const store = useTrackerStore.getState();
  if (!store.doc.rows[rowId]) return { ok: false, warning: 'That shot no longer exists.' };
  store.applyMergedDoc(linkRow(store.doc, rowId, factsOf(hit), stampNow(), preview, side));
  return { ok: true, warning };
}

/** Unlink a shot (or a specific property track when `side` is given) from Elvis. Its picture stays. */
export function unlinkShot(rowId: string, side?: Side | null) {
  const store = useTrackerStore.getState();
  store.applyMergedDoc(unlinkRow(store.doc, rowId, stampNow(), side));
}

export interface HighResPreviewResult {
  ok: boolean;
  url?: string;
  revokeOnClose?: boolean;
  source?: 'elvis-original' | 'elvis-highres' | 'elvis-preview' | 'local' | 'local-thumb';
  version?: string;
  fileName?: string;
  width?: number;
  height?: number;
  error?: string;
}

/** Probe a blob URL to confirm it decodes as a real image and measure its pixel dimensions. */
function probeImageDimensions(url: string): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Pull the highest-resolution preview available for a shot (or its property-specific
 * retouched asset when `side` is passed) from Elvis on demand.
 * Read-only: never writes to any photo asset in Elvis.
 */
export async function fetchHighResElvisPreview(rowId: string, side?: Side | null): Promise<HighResPreviewResult> {
  const store = useTrackerStore.getState();
  const row = store.doc.rows[rowId];
  if (!row) return { ok: false, error: 'Shot not found.' };

  const bridge = desktop();
  const { config } = useSyncStore.getState();
  const elvis = effectiveElvisAsset(row, side);
  const imgHash = effectiveImageHash(row, side);

  if (elvis.assetId && bridge && isConfigured(config)) {
    const found = await bridge.elvisAssetsById(config, [elvis.assetId]);
    if (found.ok && found.hits?.[0]) {
      const hit = found.hits[0];
      const facts = factsOf(hit);
      const candidates = highResPreviewCandidates(hit);

      for (const candidate of candidates) {
        const image = await bridge.elvisFetchImage(config, candidate.url);
        if (!image.ok || !image.bytes || image.bytes.byteLength === 0) continue;

        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const blobUrl = URL.createObjectURL(
            new Blob([image.bytes.slice().buffer as ArrayBuffer], { type: image.mime || 'image/jpeg' }),
          );
          const dims = await probeImageDimensions(blobUrl);
          if (dims === null && typeof Image !== 'undefined') {
            // Candidate wasn't browser-decodable — revoke and try the next candidate
            URL.revokeObjectURL(blobUrl);
            continue;
          }

          const ver = versionOf(hit);
          // Also keep the stored preview up to date if Elvis has a newer version or higher resolution
          try {
            const curDoc = useTrackerStore.getState().doc;
            const held = curDoc.elvisPreviews[hit.id];
            const curAsset = imgHash ? curDoc.assets[imgHash] : undefined;
            const isHigherRes =
              dims != null &&
              curAsset != null &&
              Math.max(dims.width, dims.height) > Math.max(curAsset.width || 0, curAsset.height || 0);
            if (!held || held.version !== ver || !curAsset?.reviewUrl || isHigherRes) {
              const asset = await io.importImageBytes(image.bytes, image.mime || 'image/jpeg', facts.name);
              const latestDoc = useTrackerStore.getState().doc;
              const nextDoc = applyPreviews(latestDoc, [hit], [{ assetId: hit.id, version: ver, asset }]);
              if (nextDoc !== latestDoc) applyRemote(nextDoc);
            }
          } catch {
            // Ignore background thumbnail resize errors; the raw high-res blob is still returned below
          }

          return {
            ok: true,
            url: blobUrl,
            revokeOnClose: true,
            source: candidate.tier,
            version: ver,
            fileName: facts.name,
            width: dims?.width,
            height: dims?.height,
          };
        }
      }
      return { ok: false, error: 'Elvis returned no decodable preview image for this asset.' };
    }
    if (!found.ok) {
      return { ok: false, error: found.error || 'Could not reach Elvis to pull high-res preview.' };
    }
  }

  const localAsset = imgHash ? store.doc.assets[imgHash] : undefined;
  if (localAsset?.reviewUrl) {
    return {
      ok: true,
      url: localAsset.reviewUrl,
      revokeOnClose: false,
      source: 'local',
      fileName: localAsset.fileName || elvis.name || row.shotNum,
      width: localAsset.width,
      height: localAsset.height,
    };
  }
  if (localAsset?.thumbUrl) {
    return {
      ok: true,
      url: localAsset.thumbUrl,
      revokeOnClose: false,
      source: 'local-thumb',
      fileName: localAsset.fileName || elvis.name || row.shotNum,
    };
  }
  return {
    ok: false,
    error: elvis.assetId
      ? 'Connect to Elvis in the Desktop app to pull the high-res preview.'
      : 'No photo attached to this shot yet.',
  };
}

/** The shared files already in a folder — for joining a project someone else started. */
export async function listSharedFiles(folder: string): Promise<ElvisFindResult> {
  const bridge = desktop();
  if (!bridge) return { ok: false, error: 'Elvis needs the desktop app.' };
  return bridge.elvisListFiles(useSyncStore.getState().config, folder);
}

/** Find OpticPlan layout exports (`phototrack-manifest.json`, `*.phototrack.json`, `opticplan-live.json`) in Elvis. */
export async function listOpticPlanElvisFiles(folder: string): Promise<ElvisFindResult> {
  const bridge = desktop();
  if (!bridge) return { ok: false, error: 'Elvis needs the desktop app.' };
  if (!bridge.elvisListOpticPlanFiles) {
    return { ok: false, error: 'This desktop build does not support OpticPlan lookup yet.' };
  }
  return bridge.elvisListOpticPlanFiles(useSyncStore.getState().config, folder);
}

/** Download an OpticPlan export file from Elvis and merge its Press Release & Magazine layouts into this shoot. */
export async function importOpticPlanFromElvis(
  hit: ElvisHit,
): Promise<{ ok: boolean; summary?: OpticPlanImportSummary; error?: string }> {
  const bridge = desktop();
  if (!bridge) return { ok: false, error: 'Elvis needs the desktop app.' };
  const url = hit.originalUrl;
  if (!url) return { ok: false, error: 'Elvis did not provide a download URL for that file.' };
  const downloadedFile = await bridge.elvisDownload(useSyncStore.getState().config, url);
  if (!downloadedFile.ok || !downloadedFile.bytes) {
    return { ok: false, error: downloadedFile.error || 'Could not download the OpticPlan file from Elvis.' };
  }
  try {
    const text = new TextDecoder().decode(downloadedFile.bytes);
    const pkg = parseOpticPlanPayload(text);
    const store = useTrackerStore.getState();
    const localDoc = store.doc;
    const { doc, summary } = await mergeOpticPlanPackage(localDoc, pkg);
    if (localDoc.rowIds.length > 0 && (summary.rowsAdded > 0 || summary.rowsUpdated > 0)) {
      await saveRestorePoint(localDoc, {
        label: `Before Elvis OpticPlan import (+${summary.rowsAdded} shots)`,
        kind: 'opticplan-import',
      });
    }
    store.applyMergedDoc(doc);
    return { ok: true, summary };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not import that OpticPlan file.' };
  }
}

/**
 * Peek at an existing shared `.ptdelta` file in Elvis before joining/sharing,
 * so the UI can warn loudly when two different shoots are about to be merged.
 */
export async function inspectSharedFile(
  path: string,
): Promise<{ exists: boolean; rowCount: number; eventName: string; newRowCount: number } | null> {
  const bridge = desktop();
  const { config } = useSyncStore.getState();
  if (!bridge || !isConfigured(config)) return null;
  const trimmed = path.trim();
  if (trackingPathProblem(trimmed)) return null;
  const data = await readAll(bridge, config, trimmed);
  if ('error' in data || data.copies.length === 0) {
    return { exists: false, rowCount: 0, eventName: '', newRowCount: 0 };
  }
  const localDoc = useStore.getState().doc;
  const combined = mergeShared(localDoc, data.copies);
  const remoteRows = new Set<string>();
  let eventName = '';
  for (const c of data.copies) {
    for (const id of Object.keys(c.rows)) remoteRows.add(id);
    if (!eventName && c.header?.event?.trim()) eventName = c.header.event.trim();
  }
  return {
    exists: true,
    rowCount: remoteRows.size,
    eventName,
    newRowCount: combined.summary.rowsAdded,
  };
}

/**
 * Share this project through the file at `path` — or join the project
 * already there: if the file exists, everything in it merges into this one.
 * Always captures a Restore Point first when local shots are present so an
 * accidental cross-project sync can be undone in one click.
 */
export async function shareProject(path: string): Promise<void> {
  const trimmed = path.trim();
  const localDoc = useTrackerStore.getState().doc;
  if (localDoc.rowIds.length > 0 && localDoc.elvisFile.trim() !== trimmed) {
    const fileName = trimmed.split('/').pop() || trimmed;
    await saveRestorePoint(localDoc, {
      label: `Before connecting to ${fileName}`,
      kind: 'elvis-join',
    });
  }
  useTrackerStore.getState().setElvisFile(trimmed);
  await syncNow();
}

export function stopSharing() {
  useTrackerStore.getState().setElvisFile('');
  useSyncStore.setState({ sharedFile: null, lastError: null, status: restingStatus() });
}

/* ------------------------------------------------------------------ *
 * Triggers
 * ------------------------------------------------------------------ */

let applyingRemote = false;

/**
 * Apply merged changes as an ordinary edit — undoable, autosaved, marks the
 * project unsaved — without that change itself scheduling another sync.
 */
function applyRemote(doc: TrackerDocument) {
  applyingRemote = true;
  try {
    useTrackerStore.getState().applyMergedDoc(doc);
  } finally {
    applyingRemote = false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let editTimer: ReturnType<typeof setTimeout> | null = null;

function restartTimer() {
  if (timer) clearInterval(timer);
  timer = null;
  const { config } = useSyncStore.getState();
  if (!desktop() || !config.enabled || !isConfigured(config)) return;
  timer = setInterval(() => void syncNow(), config.intervalSec * 1000);
}

/** Start background sync for the app's lifetime. Returns a stop function. */
export function startAutoSync(): () => void {
  const bridge = desktop();
  if (!bridge) return () => undefined;

  const unsubscribe = useTrackerStore.subscribe((state, prev) => {
    if (applyingRemote || state.revision === prev.revision || state.doc === prev.doc) return;
    // Another project opened: forget what was shown for the last one.
    if (state.doc.elvisFile !== prev.doc.elvisFile && useSyncStore.getState().status !== 'syncing') {
      downloaded.clear();
      recentRelayUploads.clear();
      useSyncStore.setState({ sharedFile: null, missing: [], lastError: null, status: restingStatus() });
    }
    const { config } = useSyncStore.getState();
    if (!config.enabled || !hasWork(state.doc)) return;
    if (editTimer) clearTimeout(editTimer);
    editTimer = setTimeout(() => void syncNow(), EDIT_DEBOUNCE_MS);
  });

  const offConfig = bridge.onElvisConfigChanged?.((raw) => {
    const config = normalizeElvisConfig(raw);
    useSyncStore.setState({ config, loaded: true });
    if (useSyncStore.getState().status !== 'syncing') {
      useSyncStore.setState({ status: restingStatus(), lastError: null });
    }
    restartTimer();
  });

  const joinPath =
    typeof window !== 'undefined' && window.location?.search
      ? new URLSearchParams(window.location.search).get('joinElvis')?.trim() || ''
      : '';

  void loadElvisConfig().then((config) => {
    if (joinPath && isConfigured(config)) {
      void shareProject(joinPath);
    } else if (config.enabled && hasWork(useTrackerStore.getState().doc)) {
      void syncNow();
    }
  });

  return () => {
    unsubscribe();
    offConfig?.();
    if (timer) clearInterval(timer);
    if (editTimer) clearTimeout(editTimer);
  };
}
