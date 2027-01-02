import { propertyList } from '@/state/properties';
import { activeSides } from '@/state/selectors';
import {
  effectiveElvisAsset,
  effectiveImageHash,
  trackOf,
  type AssetMeta,
  type FieldStamp,
  type ShotRow,
  type Side,
  type TrackerDocument,
} from '@/state/schema';

function matchesShotSearch(
  row: ShotRow,
  side: string | null,
  assets: Record<string, AssetMeta>,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const track = side ? trackOf(row, side) : null;
  const imgHash = effectiveImageHash(row, side);
  const asset = imgHash ? assets[imgHash] : undefined;
  const elvis = effectiveElvisAsset(row, side);
  const haystack = [
    row.shotNum,
    row.elvisName,
    elvis.name,
    asset?.fileName ?? '',
    track?.position ?? '',
    track?.retoucher ?? '',
    row.notes,
    track?.qcRejectNotes ?? '',
    track?.officeRejectNotes ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((tok) => haystack.includes(tok));
}

/**
 * Helpers for Bulk Clean Up:
 * - Detect distinct import / sync batches from `row.fieldTimes` so even if two
 *   `.ptdelta` projects were accidentally merged before Restore Points existed,
 *   the user can isolate and remove the accidental wave in one click.
 * - Compute property-exclusive vs shared shot counts for safe property deletion.
 */

export interface ImportBatchGroup {
  id: string;
  /** Earliest timestamp in this batch (ms). */
  startAt: number;
  /** Latest earliest-stamp in this batch (ms). */
  endAt: number;
  /** User display name (or 'Unknown' if unstamped). */
  user: string;
  /** Device id tag (shortened for display when user name is identical). */
  device: string;
  /** Ordered row IDs belonging to this batch. */
  rowIds: string[];
  /** Distinct properties these rows touch. */
  propIds: Side[];
}

const BATCH_WINDOW_MS = 10 * 60_000; // 10-minute window groups one import/sync wave cleanly

/** Earliest recorded edit stamp on a shot row (represents when & by whom it was created/added). */
export function rowOriginStamp(row: ShotRow): FieldStamp | null {
  let earliest: FieldStamp | null = null;
  for (const stamp of Object.values(row.fieldTimes)) {
    if (!stamp || !Number.isFinite(stamp.t) || stamp.t <= 1) continue;
    if (!earliest || stamp.t < earliest.t) earliest = stamp;
  }
  return earliest;
}

/**
 * Cluster shots into import / creation waves by `(device, user)` and 10-minute time proximity.
 * Sorted newest wave first so an accidental recent `.ptdelta` merge appears right at the top.
 */
export function detectImportBatches(doc: TrackerDocument): ImportBatchGroup[] {
  const props = propertyList(doc.properties);
  const items: Array<{ rowId: string; at: number; user: string; device: string; sides: Side[] }> = [];

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    const origin = rowOriginStamp(row);
    items.push({
      rowId: id,
      at: origin?.t ?? 0,
      user: origin?.u?.trim() || 'Unknown',
      device: origin?.d?.trim() || '',
      sides: activeSides(row, props),
    });
  }

  // Group by (device || user) first, then cluster by time gaps <= BATCH_WINDOW_MS
  const byActor = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${item.device || 'local'}::${item.user.toLowerCase()}`;
    const bucket = byActor.get(key);
    if (bucket) bucket.push(item);
    else byActor.set(key, [item]);
  }

  const batches: ImportBatchGroup[] = [];
  let seq = 0;

  for (const bucket of byActor.values()) {
    bucket.sort((a, b) => a.at - b.at);
    let current: ImportBatchGroup | null = null;
    let propSet = new Set<Side>();

    const flush = () => {
      if (!current) return;
      current.propIds = [...propSet];
      batches.push(current);
      current = null;
      propSet = new Set();
    };

    for (const item of bucket) {
      const sameWave =
        current &&
        ((item.at === 0 && current.endAt === 0) ||
          (item.at > 0 && current.endAt > 0 && item.at - current.endAt <= BATCH_WINDOW_MS));
      if (!sameWave) {
        flush();
        current = {
          id: `batch-${++seq}`,
          startAt: item.at,
          endAt: item.at,
          user: item.user,
          device: item.device,
          rowIds: [],
          propIds: [],
        };
      }
      current!.rowIds.push(item.rowId);
      current!.endAt = Math.max(current!.endAt, item.at);
      for (const s of item.sides) propSet.add(s);
    }
    flush();
  }

  // Newest wave first; tie-break by larger batch size
  batches.sort((a, b) => b.endAt - a.endAt || b.rowIds.length - a.rowIds.length);
  return batches;
}

export interface PropertyPhotoBreakdown {
  total: number;
  exclusiveIds: string[];
  sharedIds: string[];
  templateCount: number;
}

/** Count shots exclusively on `propId` vs shared with other visible properties, plus page templates. */
export function analyzePropertyPhotos(doc: TrackerDocument, propId: Side): PropertyPhotoBreakdown {
  const otherVisibleIds = propertyList(doc.properties)
    .map((p) => p.id)
    .filter((id) => id !== propId);

  const exclusiveIds: string[] = [];
  const sharedIds: string[] = [];

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row || !row.tracks[propId]?.on) continue;
    const onAnother = otherVisibleIds.some((oid) => Boolean(row.tracks[oid]?.on));
    if (onAnother) sharedIds.push(id);
    else exclusiveIds.push(id);
  }

  const prefix = `${propId}::`;
  let templateCount = 0;
  for (const [key, tpl] of Object.entries(doc.slotTemplates ?? {})) {
    if (key.startsWith(prefix) && tpl?.imageHash) templateCount++;
  }

  return {
    total: exclusiveIds.length + sharedIds.length,
    exclusiveIds,
    sharedIds,
    templateCount,
  };
}

export type CleanupScope =
  | { kind: 'all' }
  | { kind: 'prop-exclusive'; propId: Side }
  | { kind: 'prop-all'; propId: Side }
  | { kind: 'unassigned' }
  | { kind: 'unplaced'; propId?: Side }
  | { kind: 'batch'; batchRowIds: string[] };

/** Filter rowIds according to a Bulk Clean Up scope + optional search text. */
export function matchCleanupRows(
  doc: TrackerDocument,
  scope: CleanupScope,
  search: string,
): string[] {
  const props = propertyList(doc.properties);
  const propIds = props.map((p) => p.id);
  let candidates: string[];

  switch (scope.kind) {
    case 'all':
      candidates = [...doc.rowIds];
      break;
    case 'prop-exclusive':
      candidates = analyzePropertyPhotos(doc, scope.propId).exclusiveIds;
      break;
    case 'prop-all':
      candidates = doc.rowIds.filter((id) => Boolean(doc.rows[id]?.tracks[scope.propId]?.on));
      break;
    case 'unassigned':
      candidates = doc.rowIds.filter((id) => {
        const r = doc.rows[id];
        return r ? activeSides(r, props).length === 0 : false;
      });
      break;
    case 'unplaced':
      candidates = doc.rowIds.filter((id) => {
        const r = doc.rows[id];
        if (!r) return false;
        if (scope.propId) {
          return Boolean(r.tracks[scope.propId]?.on) && !trackOf(r, scope.propId).position.trim();
        }
        const active = activeSides(r, props);
        if (active.length === 0) return true;
        return active.every((side) => !trackOf(r, side).position.trim());
      });
      break;
    case 'batch': {
      const set = new Set(scope.batchRowIds);
      candidates = doc.rowIds.filter((id) => set.has(id));
      break;
    }
  }

  const q = search.trim();
  if (!q) return candidates;
  const searchSide =
    scope.kind === 'prop-exclusive' || scope.kind === 'prop-all'
      ? scope.propId
      : scope.kind === 'unplaced' && scope.propId
        ? scope.propId
        : null;

  return candidates.filter((id) => {
    const r = doc.rows[id];
    if (!r) return false;
    if (searchSide) return matchesShotSearch(r, searchSide, doc.assets, q);
    const sides = activeSides(r, props);
    if (sides.length === 0) return matchesShotSearch(r, propIds[0] ?? null, doc.assets, q);
    return sides.some((s) => matchesShotSearch(r, s, doc.assets, q));
  });
}
