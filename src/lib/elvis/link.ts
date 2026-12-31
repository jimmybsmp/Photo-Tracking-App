import { ensureNewerStamp } from '@/lib/identity';
import {
  getRowField,
  isNewerStamp,
  pruneUnusedAssets,
  touchRowField,
  trackPath,
  type AssetMeta,
  type FieldStamp,
  type RowFieldPath,
  type ShotRow,
  type Side,
  type TrackerDocument,
} from '@/state/schema';
import type { ElvisHit } from './types';

/**
 * Shots linked to Elvis assets — rules only, no network (`autoSync.ts` does
 * the I/O).
 *
 * The workflow this follows: a shot starts as a JPEG someone dropped in. When
 * the retoucher's first pass is in Elvis, they link the shot to that asset
 * (`linkRow`); from then on the shot's picture is the asset's preview, and
 * when a new version is checked in to Elvis the next sync fetches its preview
 * (`planPreviews` → `applyPreviews`). Only linked assets are ever looked at.
 *
 * The link itself — asset id, file name, folder — is an ordinary stamped edit,
 * so it reaches every other site through the shared file and each site then
 * fetches the preview itself. The picture never travels for a linked shot.
 */

/** An Elvis metadata value as plain text. */
export function metaText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(metaText).join(', ');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return 'value' in v ? metaText(v.value) : JSON.stringify(value);
  }
  return String(value);
}

/** When Elvis says the asset last changed, as epoch ms (1 if it doesn't say). */
export function assetModifiedAt(hit: ElvisHit): number {
  const meta = hit.metadata ?? {};
  for (const key of ['assetModified', 'assetFileModified', 'fileModified']) {
    const raw = meta[key];
    const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).value : raw;
    const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isFinite(t) && t > 1) return t;
  }
  return 1;
}

/**
 * Elvis's marker for "the file changed": the version number, plus the file's
 * modification time for servers that don't version. A metadata edit doesn't
 * change it, so retagging an asset doesn't refetch its preview.
 */
export function versionOf(hit: ElvisHit): string {
  const meta = hit.metadata ?? {};
  const version = metaText(meta.versionNumber);
  const fileTime = metaText(meta.assetFileModified ?? meta.fileModified);
  return [version, fileTime].filter(Boolean).join('@') || String(assetModifiedAt(hit));
}

export interface AssetFacts {
  assetId: string;
  name: string;
  folder: string;
}

/** The facts about an asset a shot shows: its file name and folder. */
export function factsOf(hit: ElvisHit): AssetFacts {
  const meta = hit.metadata ?? {};
  const name = metaText(meta.filename) || metaText(meta.name) || hit.name || hit.id;
  let folder = metaText(meta.folderPath);
  if (!folder) {
    const path = metaText(meta.assetPath);
    folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  }
  return { assetId: hit.id, name, folder };
}

export const previewUrlOf = (hit: ElvisHit): string | null => hit.previewUrl || hit.thumbnailUrl || null;

const WEB_ORIGINAL_EXT = /\.(jpe?g|png|webp|avif|gif)$/i;
const MAX_DIM_RE = /maxWidth_(\d+)_maxHeight_(\d+)/i;

export interface PreviewCandidate {
  url: string;
  tier: 'elvis-original' | 'elvis-highres' | 'elvis-preview';
}

/**
 * Ordered list of image URLs to try when pulling a high-resolution preview
 * from WoodWing Elvis / Assets for executive review & markup:
 *  1. Original file when it is already a browser-decodable image (JPEG/PNG/WebP/AVIF/GIF).
 *  2. Larger dynamic preview renditions (3200px, 2400px) synthesized from Elvis's
 *     `/preview/...` URL so PSD/TIFF/RAW/EPS files don't get stuck on a tiny default preview.
 *  3. Elvis's standard `previewUrl`.
 *  4. Elvis's `thumbnailUrl` as last resort.
 */
export function highResPreviewCandidates(hit: ElvisHit): PreviewCandidate[] {
  const out: PreviewCandidate[] = [];
  const seen = new Set<string>();
  const add = (url: string | undefined | null, tier: PreviewCandidate['tier']) => {
    const trimmed = typeof url === 'string' ? url.trim() : '';
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push({ url: trimmed, tier });
  };

  const facts = factsOf(hit);
  if (hit.originalUrl && WEB_ORIGINAL_EXT.test(facts.name)) {
    add(hit.originalUrl, 'elvis-original');
  }

  const preview = hit.previewUrl?.trim();
  if (preview) {
    const dimMatch = MAX_DIM_RE.exec(preview);
    if (dimMatch) {
      const curMax = Math.max(Number(dimMatch[1]) || 0, Number(dimMatch[2]) || 0);
      for (const size of [3200, 2400]) {
        if (size > curMax) {
          add(preview.replace(MAX_DIM_RE, `maxWidth_${size}_maxHeight_${size}`), 'elvis-highres');
        }
      }
    } else if (/\/preview\//i.test(preview)) {
      // Standard Elvis / Assets dynamic preview path: /preview/<id>/previews/maxWidth_<N>_maxHeight_<N>.jpg
      const m = /^(https?:\/\/[^/]+)?(\/.*?\/preview\/[^/?#]+)/i.exec(preview)
        ?? /^(https?:\/\/[^/]+)?(\/preview\/[^/?#]+)/i.exec(preview);
      if (m) {
        const prefix = `${m[1] ?? ''}${m[2]}`;
        for (const size of [3200, 2400]) {
          add(`${prefix}/previews/maxWidth_${size}_maxHeight_${size}.jpg`, 'elvis-highres');
        }
      }
    }
    add(preview, 'elvis-preview');
  }

  if (hit.thumbnailUrl) {
    add(hit.thumbnailUrl, 'elvis-preview');
  }

  return out;
}

/** Every linked asset id in the project (both shared row links and per-property overrides), once each. */
export function linkedAssetIds(doc: TrackerDocument): string[] {
  const ids = new Set<string>();
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    if (row.elvisAssetId) ids.add(row.elvisAssetId);
    for (const side in row.tracks) {
      const aid = row.tracks[side]?.elvisAssetId;
      if (aid) ids.add(aid);
    }
  }
  return [...ids];
}

/** Rows linked to one asset (either shared or via any property track override). */
export function rowsLinkedTo(doc: TrackerDocument, assetId: string): string[] {
  return doc.rowIds.filter((id) => {
    const row = doc.rows[id];
    if (!row) return false;
    if (row.elvisAssetId === assetId) return true;
    for (const side in row.tracks) {
      if (row.tracks[side]?.elvisAssetId === assetId) return true;
    }
    return false;
  });
}

/** The row already linked to this asset, other than `exceptRowId` — linking it twice is almost always a mistake. */
export function alreadyLinked(doc: TrackerDocument, assetId: string, exceptRowId: string): ShotRow | null {
  const other = rowsLinkedTo(doc, assetId).find((id) => id !== exceptRowId);
  return other ? doc.rows[other] : null;
}

function touchAll(row: ShotRow, values: Array<[RowFieldPath, string | null]>, stamp: FieldStamp): ShotRow {
  let next = row;
  for (const [path, value] of values) {
    next = touchRowField(next, path, value, ensureNewerStamp(stamp, next.fieldTimes[path]));
  }
  return next;
}

/**
 * Link a shot (or a specific property track on that shot when `side` is passed) to an Elvis asset.
 * With a preview already fetched, the shot/property picture becomes that preview at once.
 */
export function linkRow(
  doc: TrackerDocument,
  rowId: string,
  facts: AssetFacts,
  stamp: FieldStamp,
  preview?: { asset: AssetMeta; version: string },
  side?: Side | null,
): TrackerDocument {
  const row = doc.rows[rowId];
  if (!row) return doc;
  const assetIdPath: RowFieldPath = side ? trackPath(side, 'elvisAssetId') : 'elvisAssetId';
  const namePath: RowFieldPath = side ? trackPath(side, 'elvisName') : 'elvisName';
  const folderPath: RowFieldPath = side ? trackPath(side, 'elvisPath') : 'elvisPath';
  const imagePath: RowFieldPath = side ? trackPath(side, 'imageHash') : 'imageHash';

  let next = touchAll(
    row,
    [
      [assetIdPath, facts.assetId],
      [namePath, facts.name],
      [folderPath, facts.folder],
    ],
    stamp,
  );
  let assets = doc.assets;
  let elvisPreviews = doc.elvisPreviews;
  if (preview) {
    next = touchRowField(next, imagePath, preview.asset.hash, ensureNewerStamp(stamp, next.fieldTimes[imagePath]));
    if (!assets[preview.asset.hash]) assets = { ...assets, [preview.asset.hash]: preview.asset };
    elvisPreviews = { ...elvisPreviews, [facts.assetId]: { version: preview.version, hash: preview.asset.hash } };
  }
  return pruneUnusedAssets({ ...doc, rows: { ...doc.rows, [rowId]: next }, assets, elvisPreviews });
}

/** Unlink a shot (or a specific property track when `side` is passed) from Elvis. Its current picture stays. */
export function unlinkRow(
  doc: TrackerDocument,
  rowId: string,
  stamp: FieldStamp,
  side?: Side | null,
): TrackerDocument {
  const row = doc.rows[rowId];
  if (!row) return doc;
  const assetId = side ? row.tracks[side]?.elvisAssetId : row.elvisAssetId;
  if (!assetId) return doc;
  const assetIdPath: RowFieldPath = side ? trackPath(side, 'elvisAssetId') : 'elvisAssetId';
  const namePath: RowFieldPath = side ? trackPath(side, 'elvisName') : 'elvisName';
  const folderPath: RowFieldPath = side ? trackPath(side, 'elvisPath') : 'elvisPath';

  const next = touchAll(
    row,
    [
      [assetIdPath, ''],
      [namePath, ''],
      [folderPath, ''],
    ],
    stamp,
  );
  const rows = { ...doc.rows, [rowId]: next };
  const nextDoc = { ...doc, rows };
  let elvisPreviews = doc.elvisPreviews;
  if (rowsLinkedTo(nextDoc, assetId).length === 0) {
    elvisPreviews = { ...elvisPreviews };
    delete elvisPreviews[assetId];
  }
  return { ...nextDoc, elvisPreviews };
}

export interface PreviewFetch {
  assetId: string;
  url: string;
  version: string;
  name: string;
}

interface LinkedTarget {
  rowId: string;
  side: Side | null;
}

/** Map each linked assetId to every (rowId, side | null) target linked to it in a single pass. */
function buildAssetRowMap(doc: TrackerDocument): Map<string, LinkedTarget[]> {
  const map = new Map<string, LinkedTarget[]>();
  const add = (assetId: string, target: LinkedTarget) => {
    let list = map.get(assetId);
    if (!list) {
      list = [];
      map.set(assetId, list);
    }
    list.push(target);
  };
  for (let i = 0; i < doc.rowIds.length; i++) {
    const id = doc.rowIds[i];
    const row = doc.rows[id];
    if (!row) continue;
    if (row.elvisAssetId) add(row.elvisAssetId, { rowId: id, side: null });
    for (const side in row.tracks) {
      const aid = row.tracks[side]?.elvisAssetId;
      if (aid) add(aid, { rowId: id, side });
    }
  }
  return map;
}

/**
 * Which linked assets need their preview fetched: those this copy has never
 * fetched, and those whose version in Elvis differs from the one it holds.
 */
export function planPreviews(doc: TrackerDocument, hits: ElvisHit[]): PreviewFetch[] {
  const byAsset = buildAssetRowMap(doc);
  const out: PreviewFetch[] = [];
  for (const hit of hits) {
    if (!byAsset.has(hit.id)) continue;
    const version = versionOf(hit);
    const held = doc.elvisPreviews[hit.id];
    const url = previewUrlOf(hit);
    if (!url || (held && held.version === version)) continue;
    out.push({ assetId: hit.id, url, version, name: factsOf(hit).name });
  }
  return out;
}

export interface FetchedPreview {
  assetId: string;
  version: string;
  asset: AssetMeta;
}

/** The stamp for what Elvis itself reports: when the asset changed there, by "Elvis". */
const elvisStamp = (hit: ElvisHit): FieldStamp => ({ t: assetModifiedAt(hit), d: 'elvis', u: 'Elvis' });

/**
 * Put fetched previews on their shots (both shared links and per-property overrides),
 * and keep each linked asset's file name and folder current if renamed or moved in Elvis.
 */
export function applyPreviews(doc: TrackerDocument, hits: ElvisHit[], fetched: FetchedPreview[]): TrackerDocument {
  const byAsset = buildAssetRowMap(doc);
  let rows: Record<string, ShotRow> | null = null;
  let assets = doc.assets;
  let elvisPreviews = doc.elvisPreviews;
  const write = (id: string, row: ShotRow) => {
    rows = rows ?? { ...doc.rows };
    rows[id] = row;
  };
  const current = (id: string) => (rows ?? doc.rows)[id];

  for (const hit of hits) {
    const targets = byAsset.get(hit.id);
    if (!targets) continue;
    const facts = factsOf(hit);
    const stamp = elvisStamp(hit);
    for (const { rowId: id, side } of targets) {
      let row = current(id);
      const namePath: RowFieldPath = side ? trackPath(side, 'elvisName') : 'elvisName';
      const folderPath: RowFieldPath = side ? trackPath(side, 'elvisPath') : 'elvisPath';
      for (const [path, value] of [
        [namePath, facts.name],
        [folderPath, facts.folder],
      ] as Array<[RowFieldPath, string]>) {
        if (getRowField(row, path) !== value && isNewerStamp(stamp, row.fieldTimes[path])) {
          row = touchRowField(row, path, value, stamp);
        }
      }
      if (row !== current(id)) write(id, row);
    }
  }

  for (const preview of fetched) {
    const targets = byAsset.get(preview.assetId);
    if (!targets) continue;
    const stamp: FieldStamp = { t: Date.now(), d: 'elvis', u: 'Elvis' };
    for (const { rowId: id, side } of targets) {
      const row = current(id);
      const imgPath: RowFieldPath = side ? trackPath(side, 'imageHash') : 'imageHash';
      if (getRowField(row, imgPath) !== preview.asset.hash) {
        write(id, touchRowField(row, imgPath, preview.asset.hash, stamp));
      }
    }
    if (!assets[preview.asset.hash]) assets = { ...assets, [preview.asset.hash]: preview.asset };
    elvisPreviews = { ...elvisPreviews, [preview.assetId]: { version: preview.version, hash: preview.asset.hash } };
  }

  if (!rows && assets === doc.assets && elvisPreviews === doc.elvisPreviews) return doc;
  return pruneUnusedAssets({ ...doc, rows: rows ?? doc.rows, assets, elvisPreviews });
}
