import { getDeviceId } from './deviceId';
import { observeStampTime } from './identity';
import {
  getRowField,
  isNewerStamp,
  isRowFieldPath,
  mergeComment,
  mergeNotifications,
  mergeSlotTemplates,
  mergeStaffRoster,
  normalizeNotifications,
  normalizeProperties,
  normalizeRow,
  normalizeSlotTemplates,
  normalizeStaffRoster,
  setRowField,
  withLegacyFields,
  withRowProperties,
  type AssetMeta,
  type FieldStamp,
  type Header,
  type PropertyDef,
  type ReviewNotification,
  type ShotComment,
  type ShotRow,
  type SlotTemplate,
  type TrackerDocument,
} from '@/state/schema';
import { mergeProperties } from '@/state/properties';

/** Calibrate the local monotonic clock against all timestamps present in a document or delta. */
export function observeDocumentStamps(
  source: Pick<
    Partial<TrackerDocument & DeltaFile>,
    'headerTime' | 'rows' | 'deletedRowIds' | 'properties' | 'notifications' | 'slotTemplates'
  >,
): void {
  observeStampTime(source.headerTime?.t);
  if (source.rows) {
    for (const row of Object.values(source.rows)) {
      if (!row) continue;
      if (row.fieldTimes) {
        for (const st of Object.values(row.fieldTimes)) observeStampTime(st?.t);
      }
      if (row.comments) {
        for (const c of Object.values(row.comments)) {
          observeStampTime(c?.at);
          observeStampTime(c?.resolvedAt);
        }
      }
    }
  }
  if (source.deletedRowIds) {
    for (const st of Object.values(source.deletedRowIds)) observeStampTime(st?.t);
  }
  if (source.properties) {
    for (const p of Object.values(source.properties)) observeStampTime(p?.t?.t);
  }
  if (source.notifications) {
    for (const n of Object.values(source.notifications)) {
      observeStampTime(n?.at);
      observeStampTime(n?.acknowledgedAt);
    }
  }
  if (source.slotTemplates) {
    for (const tpl of Object.values(source.slotTemplates)) observeStampTime(tpl?.t?.t);
  }
}

/**
 * Delta export/import — and the merge rule every sync path shares.
 *
 * Every row field carries its own `{t, d, u}` stamp (see schema.ts). Merging
 * compares stamps field by field and keeps the newer, so unrelated edits to
 * one shot from two places (one site retouches, another sets the spread)
 * combine instead of one whole row overwriting the other. Comments merge by
 * union — text is never edited after posting — and a comment's resolved/open
 * state follows its own newest stamp.
 *
 * `mergeRow` is used by delta import and by Elvis pull alike: a pull is just
 * a delta whose other side is the shared Elvis record.
 *
 * Deliberate limits: two people changing the *same* field on the same shot at
 * the same moment still resolves to one winner (newest, tie-broken by
 * device), and the show header merges as one block.
 */

export const DELTA_KIND = 'phototrack-delta';

export interface DeltaFile {
  kind: typeof DELTA_KIND;
  version: 1;
  exportedAt: number;
  exportedBy: string;
  since: number;
  header: Header;
  headerTime: FieldStamp | null;
  rows: Record<string, ShotRow>;
  deletedRowIds: Record<string, FieldStamp>;
  assets: Record<string, AssetMeta>;
  /** The project's properties (added in 0.5; absent from older deltas). */
  properties?: Record<string, PropertyDef>;
  /** Shared production staff / retoucher roster. */
  staffRoster?: string[];
  /** Review notifications sent by retouchers to the Executive council. */
  notifications?: Record<string, ReviewNotification>;
  /** Custom team Pre-QC Watchlist rules. */
  watchlistCustom?: string[];
  /** Per-slot page/spread layout mockups & replaceable photo boxes. */
  slotTemplates?: Record<string, SlotTemplate>;
}

export function isDeltaFile(raw: unknown): raw is DeltaFile {
  return typeof raw === 'object' && raw !== null && (raw as Record<string, unknown>).kind === DELTA_KIND;
}

/** The newest moment anything on this row changed — fields or comments. */
export function rowChangedAt(row: ShotRow): number {
  let t = 0;
  for (const key in row.fieldTimes) t = Math.max(t, row.fieldTimes[key].t);
  for (const c of Object.values(row.comments)) t = Math.max(t, c.at, c.resolvedAt);
  return t;
}

function newestStamp(fieldTimes: Record<string, FieldStamp>): FieldStamp | null {
  let best: FieldStamp | null = null;
  for (const key in fieldTimes) if (isNewerStamp(fieldTimes[key], best)) best = fieldTimes[key];
  return best;
}

/** Everything changed since `since` (epoch ms) — pass 0 for the whole project. */
export function buildDelta(doc: TrackerDocument, since: number): DeltaFile {
  const rows: Record<string, ShotRow> = {};
  const assetHashes = new Set<string>();

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row || rowChangedAt(row) <= since) continue;
    rows[id] = withLegacyFields(row);
    if (row.imageHash) assetHashes.add(row.imageHash);
    for (const side in row.tracks) {
      const t = row.tracks[side];
      if (t?.imageHash) assetHashes.add(t.imageHash);
      if (t?.qcRejectRefHash) assetHashes.add(t.qcRejectRefHash);
    }
  }

  const slotTemplates: Record<string, SlotTemplate> = {};
  for (const [key, tpl] of Object.entries(doc.slotTemplates ?? {})) {
    if (!tpl) continue;
    if (since > 0 && (tpl.t?.t ?? 0) <= since) continue;
    slotTemplates[key] = tpl;
    if (tpl.imageHash) assetHashes.add(tpl.imageHash);
  }

  const deletedRowIds: Record<string, FieldStamp> = {};
  for (const id in doc.deletedRowIds) {
    if (doc.deletedRowIds[id].t > since) deletedRowIds[id] = doc.deletedRowIds[id];
  }

  const assets: Record<string, AssetMeta> = {};
  for (const hash of assetHashes) if (doc.assets[hash]) assets[hash] = doc.assets[hash];

  const notifications: Record<string, ReviewNotification> = {};
  for (const [id, n] of Object.entries(doc.notifications ?? {})) {
    if (!rows[n.rowId] && !doc.rows[n.rowId]) continue;
    if (Math.max(n.at, n.acknowledgedAt) > since) {
      notifications[id] = n;
    }
  }

  return {
    kind: DELTA_KIND,
    version: 1,
    exportedAt: Date.now(),
    exportedBy: getDeviceId(),
    since,
    header: doc.header,
    headerTime: doc.headerTime,
    rows,
    deletedRowIds,
    assets,
    properties: doc.properties,
    staffRoster: doc.staffRoster,
    notifications,
    watchlistCustom: doc.watchlistCustom,
    slotTemplates,
  };
}

export interface RowMergeResult {
  row: ShotRow;
  fieldsChanged: number;
  commentsChanged: number;
}

/**
 * Merge another copy of a shot into ours. Returns the same `local` object
 * when nothing changed, so callers can skip a store update entirely. The
 * row's own id is kept — the incoming copy may know it under another id.
 */
export function mergeRow(local: ShotRow, incoming: ShotRow): RowMergeResult {
  let row = local;
  let fieldsChanged = 0;
  for (const [path, stamp] of Object.entries(incoming.fieldTimes)) {
    if (!isRowFieldPath(path) || !stamp || !isNewerStamp(stamp, local.fieldTimes[path])) continue;
    row = setRowField(row, path, getRowField(incoming, path));
    row = { ...row, fieldTimes: { ...row.fieldTimes, [path]: stamp } };
    fieldsChanged++;
  }

  let comments: Record<string, ShotComment> | null = null;
  let commentsChanged = 0;
  for (const [id, theirs] of Object.entries(incoming.comments)) {
    const ours = local.comments[id];
    const merged = ours ? mergeComment(ours, theirs) : theirs;
    if (merged === ours) continue;
    comments = comments ?? { ...local.comments };
    comments[id] = merged;
    commentsChanged++;
  }
  if (comments) row = { ...row, comments };

  return { row, fieldsChanged, commentsChanged };
}

export interface MergeSummary {
  rowsAdded: number;
  rowsUpdated: number;
  rowsDeleted: number;
  fieldsChanged: number;
  commentsChanged: number;
  headerChanged: boolean;
  /** Property definitions added or changed. */
  propertiesChanged: number;
  /** Review notifications added or acknowledged. */
  notificationsChanged: number;
  /** Per-slot page layout templates added or changed. */
  slotTemplatesChanged: number;
}

export const emptySummary = (): MergeSummary => ({
  rowsAdded: 0,
  rowsUpdated: 0,
  rowsDeleted: 0,
  fieldsChanged: 0,
  commentsChanged: 0,
  headerChanged: false,
  propertiesChanged: 0,
  notificationsChanged: 0,
  slotTemplatesChanged: 0,
});

export const summaryChanged = (s: MergeSummary) =>
  s.rowsAdded + s.rowsUpdated + s.rowsDeleted + s.propertiesChanged + s.notificationsChanged + s.slotTemplatesChanged > 0 ||
  s.headerChanged;

/** Merge a delta into a local document. Never mutates either input. */
export function mergeDelta(local: TrackerDocument, delta: DeltaFile): { doc: TrackerDocument; summary: MergeSummary } {
  observeDocumentStamps(delta);
  const rows: Record<string, ShotRow> = { ...local.rows };
  let rowIds = [...local.rowIds];
  const assets: Record<string, AssetMeta> = { ...local.assets };
  const deletedRowIds: Record<string, FieldStamp> = { ...local.deletedRowIds };
  const summary = emptySummary();

  for (const hash in delta.assets) if (!assets[hash]) assets[hash] = delta.assets[hash];

  // The same Elvis asset can sit under different row ids at two sites (one
  // pulled it before row ids were derived from asset ids, or linked a
  // dropped photo by hand) — match those up instead of duplicating the shot.
  const byAsset = new Map<string, string>();
  for (const id of rowIds) {
    const a = rows[id]?.elvisAssetId;
    if (a) byAsset.set(a, id);
  }

  for (const [incomingId, raw] of Object.entries(delta.rows)) {
    const incoming = normalizeRow(raw, incomingId);
    const localId = rows[incomingId] ? incomingId : (incoming.elvisAssetId && byAsset.get(incoming.elvisAssetId)) || null;

    if (!localId) {
      // New to us — unless we deleted it after the other side's last edit.
      const tombstone = deletedRowIds[incomingId];
      const newest = newestStamp(incoming.fieldTimes);
      if (tombstone && newest && tombstone.t >= newest.t) continue;
      rows[incomingId] = incoming;
      rowIds.push(incomingId);
      if (incoming.elvisAssetId) byAsset.set(incoming.elvisAssetId, incomingId);
      summary.rowsAdded++;
      continue;
    }

    const result = mergeRow(rows[localId], incoming);
    if (result.row !== rows[localId]) {
      rows[localId] = result.row;
      summary.rowsUpdated++;
      summary.fieldsChanged += result.fieldsChanged;
      summary.commentsChanged += result.commentsChanged;
    }
  }

  for (const id in delta.deletedRowIds) {
    const incomingTombstone = delta.deletedRowIds[id];
    const existingTombstone = deletedRowIds[id];
    if (existingTombstone && existingTombstone.t >= incomingTombstone.t) continue;

    const survivor = rows[id];
    const survivorNewest = survivor ? rowChangedAt(survivor) : 0;
    deletedRowIds[id] = incomingTombstone;
    // Edited here after they deleted it: keep it — an edit is stronger
    // evidence of intent than a delete made elsewhere without seeing it.
    if (survivor && survivorNewest <= incomingTombstone.t) {
      delete rows[id];
      rowIds = rowIds.filter((rid) => rid !== id);
      summary.rowsDeleted++;
    }
  }

  let header = local.header;
  let headerTime = local.headerTime;
  if (delta.headerTime && isNewerStamp(delta.headerTime, local.headerTime)) {
    header = delta.header;
    headerTime = delta.headerTime;
    summary.headerChanged = true;
  }

  const merged = mergeProperties(local.properties, delta.properties ? normalizeProperties(delta.properties) : undefined);
  summary.propertiesChanged = merged.changed;
  const properties = withRowProperties(merged.properties, rows);

  const mergedStaff = mergeStaffRoster(local.staffRoster ?? [], delta.staffRoster ? normalizeStaffRoster(delta.staffRoster) : undefined);
  const mergedWatchlist = mergeStaffRoster(
    local.watchlistCustom ?? [],
    delta.watchlistCustom ? normalizeStaffRoster(delta.watchlistCustom) : undefined,
  );
  const mergedNotifs = mergeNotifications(
    local.notifications ?? {},
    delta.notifications ? normalizeNotifications(delta.notifications) : undefined,
  );
  // Prune notifications for deleted rows
  const notifications: Record<string, ReviewNotification> = {};
  for (const [id, n] of Object.entries(mergedNotifs.notifications)) {
    if (rows[n.rowId]) notifications[id] = n;
  }
  summary.notificationsChanged = mergedNotifs.changed;

  const mergedTemplates = mergeSlotTemplates(
    local.slotTemplates,
    delta.slotTemplates ? normalizeSlotTemplates(delta.slotTemplates) : undefined,
  );
  summary.slotTemplatesChanged = mergedTemplates.changed;

  return {
    doc: {
      ...local,
      header,
      headerTime,
      rows,
      rowIds,
      assets,
      deletedRowIds,
      properties,
      staffRoster: mergedStaff.roster,
      notifications,
      watchlistCustom: mergedWatchlist.roster,
      slotTemplates: mergedTemplates.slotTemplates,
    },
    summary,
  };
}
