import { ensureNewerStamp, stampNow } from '@/lib/identity';
import {
  getRowField,
  rowFieldPaths,
  type FieldTimes,
  type PropertyDef,
  type ReviewNotification,
  type RowFieldPath,
  type ShotComment,
  type ShotRow,
  type SlotTemplate,
  type TrackerDocument,
} from './schema';
import { useUiStore } from './ui';
import { useTrackerStore } from './useTrackerStore';

/**
 * Undo/redo for the tracker document.
 *
 * Rather than threading a history call through every mutating action, this
 * watches the store: every action already bumps `revision` when it changes
 * the document, so the previous document can be captured from the
 * subscription's `prevState`. A new action gets undo support for free.
 *
 * Snapshots are cheap despite holding image data — every mutation builds its
 * result by spreading, so a row (or the whole `assets` map) that did not
 * change is the same object in both snapshots, and the stack shares nearly
 * all of its structure.
 */

const LIMIT = 40;
const FULL_ASSET_RETENTION = 8;
const COALESCE_MS = 1500;

let past: TrackerDocument[] = [];
let future: TrackerDocument[] = [];
/** Set while an undo or redo is applying, so it is not recorded as a new edit. */
let travelling = false;

type Listener = () => void;
const listeners = new Set<Listener>();
const notify = () => listeners.forEach((l) => l());

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Give fresh monotonic stamps to every field, row resurrection/deletion,
 * header, property, slotTemplate, comment resolution, and notification
 * changed between `fromDoc` and `toDoc`. Without this, restoring a historical
 * snapshot via ⌘Z would carry timestamps older than what was already synced to
 * Elvis, causing the next Elvis sync tick to overwrite the undo!
 */
export function restampForSync(fromDoc: TrackerDocument, toDoc: TrackerDocument): TrackerDocument {
  const baseStamp = stampNow();

  // 1. Header
  let headerTime = toDoc.headerTime;
  if (!sameValue(fromDoc.header, toDoc.header)) {
    headerTime = ensureNewerStamp(baseStamp, fromDoc.headerTime, toDoc.headerTime);
  }

  // 2. Rows & tombstones
  let rowsChanged = false;
  const rows: Record<string, ShotRow> = { ...toDoc.rows };
  const deletedRowIds = { ...fromDoc.deletedRowIds, ...toDoc.deletedRowIds };
  let tombstonesChanged = Object.keys(deletedRowIds).length !== Object.keys(toDoc.deletedRowIds).length;

  // Rows that existed in `fromDoc` and were removed by undo/redo (e.g. undoing addRow) need fresh tombstones
  for (const id of Object.keys(fromDoc.rows)) {
    if (!rows[id]) {
      const fromRow = fromDoc.rows[id];
      const prevStamps = fromRow ? Object.values(fromRow.fieldTimes) : [];
      deletedRowIds[id] = ensureNewerStamp(baseStamp, deletedRowIds[id], ...prevStamps);
      tombstonesChanged = true;
    }
  }

  for (const [id, toRow] of Object.entries(toDoc.rows)) {
    const fromRow = fromDoc.rows[id];
    const wasTombstone = fromDoc.deletedRowIds[id] ?? toDoc.deletedRowIds[id];
    if (deletedRowIds[id]) {
      delete deletedRowIds[id];
      tombstonesChanged = true;
    }

    if (!fromRow) {
      // Resurrected row (e.g. undoing deleteRows): ensure its newest field stamp strictly beats the tombstone!
      const nextTimes: FieldTimes = { ...toRow.fieldTimes };
      const bump = ensureNewerStamp(baseStamp, wasTombstone, ...Object.values(nextTimes));
      const anchorKey: RowFieldPath = (Object.keys(nextTimes)[0] as RowFieldPath | undefined) ?? 'shotNum';
      nextTimes[anchorKey] = bump;
      rows[id] = { ...toRow, fieldTimes: nextTimes };
      rowsChanged = true;
      continue;
    }

    if (fromRow === toRow) continue;

    let fieldTimes: FieldTimes | null = null;
    const allPaths = new Set<RowFieldPath>([...rowFieldPaths(fromRow), ...rowFieldPaths(toRow)]);
    for (const path of allPaths) {
      if (!sameValue(getRowField(fromRow, path), getRowField(toRow, path))) {
        fieldTimes = fieldTimes ?? { ...toRow.fieldTimes };
        fieldTimes[path] = ensureNewerStamp(baseStamp, fromRow.fieldTimes[path], toRow.fieldTimes[path]);
      }
    }

    let comments: Record<string, ShotComment> | null = null;
    for (const [cid, toC] of Object.entries(toRow.comments)) {
      const fromC = fromRow.comments[cid];
      if (fromC && fromC.resolved !== toC.resolved) {
        const resStamp = ensureNewerStamp(
          baseStamp,
          { t: fromC.resolvedAt, d: fromC.resolvedDevice },
          { t: toC.resolvedAt, d: toC.resolvedDevice },
        );
        comments = comments ?? { ...toRow.comments };
        comments[cid] = { ...toC, resolvedAt: resStamp.t, resolvedDevice: resStamp.d };
      }
    }

    if (fieldTimes || comments) {
      rows[id] = {
        ...toRow,
        ...(fieldTimes ? { fieldTimes } : {}),
        ...(comments ? { comments } : {}),
      };
      rowsChanged = true;
    }
  }

  // 3. Properties
  let properties: Record<string, PropertyDef> | null = null;
  const allPropIds = new Set([...Object.keys(fromDoc.properties), ...Object.keys(toDoc.properties)]);
  for (const pid of allPropIds) {
    const fp = fromDoc.properties[pid];
    const tp = toDoc.properties[pid];
    if (!tp) continue;
    if (
      !fp ||
      fp.name !== tp.name ||
      fp.short !== tp.short ||
      fp.color !== tp.color ||
      fp.positionLabel !== tp.positionLabel ||
      fp.order !== tp.order ||
      fp.archived !== tp.archived
    ) {
      properties = properties ?? { ...toDoc.properties };
      properties[pid] = { ...tp, t: ensureNewerStamp(baseStamp, fp?.t, tp.t) };
    }
  }

  // 4. Slot Page Layout Templates (including tombstoning templates removed by undo)
  let slotTemplates: Record<string, SlotTemplate> | null = null;
  const fromTpls = fromDoc.slotTemplates ?? {};
  const toTpls = toDoc.slotTemplates ?? {};
  const allTplKeys = new Set([...Object.keys(fromTpls), ...Object.keys(toTpls)]);
  for (const key of allTplKeys) {
    const ft = fromTpls[key];
    const tt = toTpls[key];
    if (!tt) {
      if (ft && ft.imageHash) {
        slotTemplates = slotTemplates ?? { ...toTpls };
        slotTemplates[key] = {
          imageHash: '',
          box: null,
          layerMode: 'background',
          t: ensureNewerStamp(baseStamp, ft.t),
        };
      }
      continue;
    }
    if (!ft || ft.imageHash !== tt.imageHash || ft.layerMode !== tt.layerMode || !sameValue(ft.box, tt.box)) {
      slotTemplates = slotTemplates ?? { ...toTpls };
      slotTemplates[key] = { ...tt, t: ensureNewerStamp(baseStamp, ft?.t, tt.t) };
    }
  }

  // 5. Notifications
  let notifications: Record<string, ReviewNotification> | null = null;
  const fromNotifs = fromDoc.notifications ?? {};
  const toNotifs = toDoc.notifications ?? {};
  for (const [nid, tn] of Object.entries(toNotifs)) {
    const fn = fromNotifs[nid];
    if (fn && fn.acknowledged !== tn.acknowledged) {
      const nStamp = ensureNewerStamp(
        baseStamp,
        { t: Math.max(fn.at, fn.acknowledgedAt), d: fn.acknowledgedDevice || fn.senderDevice },
        { t: Math.max(tn.at, tn.acknowledgedAt), d: tn.acknowledgedDevice || tn.senderDevice },
      );
      notifications = notifications ?? { ...toNotifs };
      notifications[nid] = tn.acknowledged
        ? { ...tn, acknowledgedAt: nStamp.t, acknowledgedDevice: nStamp.d }
        : { ...tn, at: nStamp.t, senderDevice: nStamp.d };
    }
  }

  if (
    headerTime === toDoc.headerTime &&
    !rowsChanged &&
    !tombstonesChanged &&
    !properties &&
    !slotTemplates &&
    !notifications
  ) {
    return toDoc;
  }

  return {
    ...toDoc,
    headerTime,
    ...(rowsChanged ? { rows } : {}),
    ...(tombstonesChanged ? { deletedRowIds } : {}),
    ...(properties ? { properties } : {}),
    ...(slotTemplates ? { slotTemplates } : {}),
    ...(notifications ? { notifications } : {}),
  };
}

/**
 * Strip heavy 1600px `reviewUrl` strings from assets in older undo snapshots
 * when those assets are no longer present in the live document (for example,
 * superseded Elvis preview versions or deleted photos), while keeping `thumbUrl`
 * intact so deep undo still shows the picture.
 */
function compactOldSnapshots(activeAssets: TrackerDocument['assets']): void {
  const cutoff = past.length - FULL_ASSET_RETENTION;
  for (let i = 0; i < cutoff; i++) {
    const snap = past[i];
    if (snap.assets === activeAssets) continue;
    let nextAssets: TrackerDocument['assets'] | null = null;
    for (const hash in snap.assets) {
      if (activeAssets[hash]) continue;
      const asset = snap.assets[hash];
      if (asset && asset.reviewUrl && asset.thumbUrl) {
        nextAssets = nextAssets ?? { ...snap.assets };
        nextAssets[hash] = { ...asset, reviewUrl: '' };
      }
    }
    if (nextAssets) {
      past[i] = { ...snap, assets: nextAssets };
    }
  }
}

export function onHistoryChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const canUndo = () => past.length > 0;
export const canRedo = () => future.length > 0;

export function startHistory(): () => void {
  return useTrackerStore.subscribe((state, prev) => {
    if (travelling) return;
    if (state.revision === prev.revision) return;
    if (state.doc === prev.doc) return;

    // Typing into one field is one edit, not one per keystroke: while the
    // same field keeps changing with under COALESCE_MS between keys, the
    // snapshot from before the first keystroke stays the undo target.
    const a = prev.lastEdit;
    const b = state.lastEdit;
    if (a && b && a !== b && a.key === b.key && b.at - a.at < COALESCE_MS) return;

    past.push(prev.doc);
    if (past.length > LIMIT) past.shift();
    if (prev.doc.assets !== state.doc.assets) {
      compactOldSnapshots(state.doc.assets);
    }
    if (future.length > 0) future = [];
    notify();
  });
}

function apply(doc: TrackerDocument) {
  travelling = true;
  try {
    useTrackerStore.setState((s) => ({
      doc,
      revision: s.revision + 1,
      selectedRowIds: s.selectedRowIds.filter((id) => Boolean(doc.rows[id])),
      pinnedRowIds: s.pinnedRowIds.filter((id) => Boolean(doc.rows[id])),
      activeRowId: s.activeRowId && doc.rows[s.activeRowId] ? s.activeRowId : null,
    }));
    const ui = useUiStore.getState();
    if (ui.focusedShot && !doc.rows[ui.focusedShot.rowId]) {
      ui.setFocusedShot(null);
    }
    if (ui.cropEditTarget && !doc.rows[ui.cropEditTarget.rowId]) {
      ui.setCropEditTarget(null);
    }
    if (ui.fullScreenTarget && !doc.rows[ui.fullScreenTarget.rowId]) {
      ui.closeFullScreen();
    }
    if (ui.qcMarkupTarget && !doc.rows[ui.qcMarkupTarget.rowId]) {
      ui.closeQcMarkup();
    }
    if (ui.notifyExecTarget && !doc.rows[ui.notifyExecTarget.rowId]) {
      ui.closeNotifyExec();
    }
  } finally {
    travelling = false;
  }
  notify();
}

export function undo(): void {
  const previous = past.pop();
  if (!previous) return;
  const current = useTrackerStore.getState().doc;
  future.push(current);
  // If `elvisFile` changed (e.g. undoing an accidental Join to another shared file),
  // restore the original project verbatim without injecting tombstones for the other file's shots.
  const sameSharedFile = current.elvisFile.trim() === previous.elvisFile.trim();
  apply(sameSharedFile ? restampForSync(current, previous) : previous);
}

export function redo(): void {
  const next = future.pop();
  if (!next) return;
  const current = useTrackerStore.getState().doc;
  past.push(current);
  const sameSharedFile = current.elvisFile.trim() === next.elvisFile.trim();
  apply(sameSharedFile ? restampForSync(current, next) : next);
}

/**
 * Restore a saved Restore Point snapshot into the live store.
 * - Undoable with ⌘Z (recorded as a normal edit via `applyMergedDoc`).
 * - Sync-safe: when rolling back within the same Elvis shared file, causally
 *   restamps removed/reverted items so Elvis propagates the rollback instead of
 *   overwriting it; when rolling back across different `elvisFile` paths (or
 *   when `disconnectElvis` is requested), restores cleanly without pushing
 *   deletions to the other shared file.
 */
export function restoreDocumentSnapshot(
  targetDoc: TrackerDocument,
  options?: { disconnectElvis?: boolean },
): void {
  const store = useTrackerStore.getState();
  const current = store.doc;
  const disconnect = Boolean(options?.disconnectElvis);
  const targetWithFile = disconnect ? { ...targetDoc, elvisFile: '' } : targetDoc;
  const sameSharedFile = !disconnect && current.elvisFile.trim() === targetWithFile.elvisFile.trim();
  const nextDoc = sameSharedFile ? restampForSync(current, targetWithFile) : targetWithFile;

  store.applyMergedDoc(nextDoc);
  store.clearSelection();

  const ui = useUiStore.getState();
  if (ui.focusedShot && !nextDoc.rows[ui.focusedShot.rowId]) ui.setFocusedShot(null);
  if (ui.cropEditTarget && !nextDoc.rows[ui.cropEditTarget.rowId]) ui.setCropEditTarget(null);
  if (ui.fullScreenTarget && !nextDoc.rows[ui.fullScreenTarget.rowId]) ui.closeFullScreen();
  if (ui.qcMarkupTarget && !nextDoc.rows[ui.qcMarkupTarget.rowId]) ui.closeQcMarkup();
  if (ui.notifyExecTarget && !nextDoc.rows[ui.notifyExecTarget.rowId]) ui.closeNotifyExec();
}

/** Drop the stack — after opening a file or starting a new project. */
export function resetHistory(): void {
  past = [];
  future = [];
  notify();
}
