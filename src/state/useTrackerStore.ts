import { create } from 'zustand';
import { newId } from '@/lib/compat';
import { observeDocumentStamps } from '@/lib/delta';
import { getDeviceId } from '@/lib/deviceId';
import { rowsLinkedTo } from '@/lib/elvis/link';
import { ensureNewerStamp, getIdentity, nextMonotonicTime, stampNow } from '@/lib/identity';
import { extractShotNumber } from '@/lib/images';
import { planPositionRenumber, type RenumberOptions } from '@/lib/renumber';
import { resetHistory } from './history';
import { activeSides, defaultFilters, type Filters } from './selectors';
import { allProperties, newProperty, propertyList } from './properties';
import { useUiStore } from './ui';
import {
  LONGSHOT_EXEMPT_STAGES,
  emptyDocument,
  makeRow,
  mergeStaffRoster,
  normalizeSlotBox,
  pruneUnusedAssets,
  slotTemplateKey,
  stagePath,
  touchRowField,
  trackOf,
  trackPath,
  type AssetMeta,
  type CommentKind,
  type FieldStamp,
  type PipelineStage,
  type PropertyDef,
  type QcMarkupItem,
  type QcStroke,
  type RejectRoundEntry,
  type ReviewNotification,
  type ReviewNotificationKind,
  type RowFieldPath,
  type ShotComment,
  type ShotRow,
  type Side,
  type SlotBox,
  type SlotTemplate,
  type SlotTemplateLayerMode,
  type TrackerDocument,
} from './schema';

/**
 * Why the state is shaped this way.
 *
 * Rows live in an id-keyed record with the draw order held apart in
 * `rowIds`: editing one row replaces exactly that entry, so views that
 * subscribe per row (grid tiles, sheet lines) re-render only the row that
 * changed.
 *
 * Every write goes through `touchRowField`, which records who changed the
 * field and when. That stamp is how two sites — or a site and Elvis — merge
 * without either one's work overwriting the other's.
 *
 * `usage` and `shotType` only decide what's shown and counted. Switching
 * either never clears a field: a longshot's assembled/submitted/approved are
 * hidden, not reset, and come back intact if the shot type changes back.
 */

export type ViewMode = 'overview' | 'shots' | 'layout' | 'sheet' | 'analytics';
/** A batch change aims at one property, or at every property each shot runs in. */
export type SideTarget = Side | 'active';

/** The last edit, so history can fold a burst of typing into one undo step. */
export interface LastEdit {
  key: string;
  at: number;
}

export interface AddRowOptions {
  propIds?: Side[];
  selectType?: 'main' | 'alt';
  position?: string;
  shotNum?: string;
  /** Per-file explicit shot numbers (parallel to assets array in addRowsFromAssets). */
  shotNums?: string[];
  notes?: string;
  shotType?: ShotRow['shotType'];
  afterRowId?: string | null;
}

interface UiState {
  view: ViewMode;
  filters: Filters;
  selectedRowIds: string[];
  /** Rows created or whose property assignment changed in the current view/filter session, kept visible until the user switches tabs or filters. */
  pinnedRowIds: string[];
  /** Row open in the inspector. */
  activeRowId: string | null;
  gridZoom: number;
  currentPath: string | null;
  savedRevision: number;
  lastEdit: null | LastEdit;
}

interface TrackerStore extends UiState {
  doc: TrackerDocument;
  revision: number;

  /** Replace the whole document — a file opened, a new project. Clears history. */
  setDoc: (doc: TrackerDocument, path?: string | null, options?: { dirty?: boolean }) => void;
  newProject: () => void;
  markSaved: (path: string | null) => void;
  isDirty: () => boolean;
  /**
   * Replace the document with a merge result (delta file, Elvis pull) as an
   * ordinary edit, so it stays undoable and doesn't reset the file state.
   */
  applyMergedDoc: (doc: TrackerDocument) => void;

  setHeader: (patch: Partial<TrackerDocument['header']>) => void;
  /** Share this project through a file in Elvis (a path), or stop ('' ). */
  setElvisFile: (path: string) => void;

  addRow: (options?: AddRowOptions) => string;
  /** Duplicate an existing shot's slot/position, description, and shotType as an Alt in the target property. */
  duplicateRowAsAlt: (sourceRowId: string, targetPropId?: Side) => string | null;
  addRowsFromAssets: (assets: AssetMeta[], options?: AddRowOptions) => string[];
  clearPinnedRows: () => void;
  deleteRows: (rowIds: string[]) => void;
  reorderRow: (rowId: string, beforeRowId: string | null) => void;
  /** Move a row left (-1) or right (+1) relative to a list of sibling rowIds (e.g. Alts in a Layout slot). */
  moveRowAmongSiblings: (rowId: string, siblingIds: string[], delta: -1 | 1) => void;
  /** Ensure a production staff member's name is in the shared project staffRoster. */
  registerStaffMember: (name: string) => void;
  /** Attach/replace the shared shot image, or a property-specific retouched override when `side` is passed. */
  assignImage: (rowId: string, asset: AssetMeta, side?: Side | null) => void;
  /** Clear a property-specific image override so that property falls back to the shot's shared image. */
  clearTrackImage: (rowId: string, side: Side) => void;
  /** Attach or remove a QC reject reference JPEG on a specific property track. */
  assignQcRejectRef: (rowId: string, side: Side, asset: AssetMeta | null) => void;

  /** Any single field. `typing` folds consecutive keystrokes into one undo step. */
  setField: (rowId: string, path: RowFieldPath, value: unknown, options?: { typing?: boolean }) => void;
  setStage: (rowId: string, side: Side, stage: PipelineStage, done: boolean) => void;
  toggleStage: (rowId: string, side: Side, stage: PipelineStage) => void;
  /** Set QC outcome on a property track: 'ok' (QC OK), 'reject' (QC Reject), or 'clear'. */
  setQcDecision: (rowId: string, side: Side, decision: 'ok' | 'reject' | 'clear') => void;

  /** Add a numbered QC drawing/pin linked to a reject checklist note; returns the new item id. */
  addQcMarkupItem: (
    rowId: string,
    side: Side,
    input: { note?: string; strokes: QcStroke[]; anchor: [number, number]; scale?: number },
  ) => string;
  /** Append an additional drawing stroke (arrow/circle/pen) to an existing numbered QC point. */
  addStrokeToQcMarkupItem: (rowId: string, side: Side, itemId: string, stroke: QcStroke) => void;
  /** Replace all strokes and anchor on an existing numbered QC point (when redrawing a mark). */
  replaceQcMarkupItemStrokes: (
    rowId: string,
    side: Side,
    itemId: string,
    strokes: QcStroke[],
    anchor: [number, number],
  ) => void;
  /** Move, resize, re-style, or rescale a numbered QC markup item (supports coalesced undo while dragging). */
  updateQcMarkupItemGeometry: (
    rowId: string,
    side: Side,
    itemId: string,
    patch: { strokes?: QcStroke[]; anchor?: [number, number]; scale?: number },
    options?: { dragging?: boolean },
  ) => void;
  /** Apply a line width and/or point badge scale across all QC markup items on this property track. */
  applyQcMarkupStyleToAll: (
    rowId: string,
    side: Side,
    patch: { width?: number; scale?: number },
  ) => void;
  /** Update the written note on a numbered QC markup item. */
  updateQcMarkupNote: (rowId: string, side: Side, itemId: string, note: string) => void;
  /** Remove a numbered QC markup item and renumber the remaining items sequentially. */
  deleteQcMarkupItem: (rowId: string, side: Side, itemId: string) => void;
  /** Retoucher check-off: toggle or set `fixed` on a numbered QC reject item. */
  toggleQcMarkupFixed: (rowId: string, side: Side, itemId: string, fixed?: boolean) => void;
  /** Mark all reject notes fixed & new file uploaded for physical print Re-QC. */
  setQcReadyForRecheck: (rowId: string, side: Side, ready: boolean) => void;

  addComment: (rowId: string, input: { kind: CommentKind; text: string; side: Side | null; replyTo?: string | null }) => void;
  setCommentResolved: (rowId: string, commentId: string, resolved: boolean) => void;

  /** Send a review notification to the Executive council (returns notification id). */
  sendNotification: (input: {
    rowId: string;
    side: Side;
    kind: ReviewNotificationKind;
    title?: string;
    message?: string;
  }) => string;
  /** Mark a review notification as acknowledged/reviewed (or unacknowledged). */
  acknowledgeNotification: (id: string, acknowledged?: boolean) => void;
  /** Mark all unacknowledged review notifications as acknowledged. */
  acknowledgeAllNotifications: () => void;

  batchSetStage: (rowIds: string[], side: SideTarget, stage: PipelineStage, done: boolean) => void;
  batchSetRetoucher: (rowIds: string[], side: SideTarget, retoucher: string) => void;
  batchSetSelectType: (rowIds: string[], side: SideTarget, selectType: 'main' | 'alt') => void;
  batchSetField: (rowIds: string[], path: RowFieldPath, value: unknown) => void;
  /** Put shots in a property, or take them out — their track in it is kept either way. */
  batchSetOn: (rowIds: string[], side: Side, on: boolean) => void;

  /** Add a property; returns its id. */
  addProperty: (name: string) => string;
  updateProperty: (id: Side, patch: Partial<Pick<PropertyDef, 'name' | 'short' | 'color' | 'positionLabel'>>) => void;
  /** Move a property up (-1) or down (+1) in the list. */
  moveProperty: (id: Side, step: -1 | 1) => void;
  /** Hide a property, or bring it back. Nothing in it is deleted. */
  setPropertyArchived: (id: Side, archived: boolean) => void;
  /**
   * Remove an entire property (archiving it with a causal stamp so Elvis sync
   * never resurrects it), clear its slot templates, and delete or unlink its
   * connected shots in one atomic, undoable step.
   */
  removePropertyAndShots: (
    id: Side,
    mode: 'exclusive' | 'all' | 'unlink-only',
  ) => { deletedCount: number; unlinkedCount: number; templatesCleared: number };

  /** Attach, adjust the replaceable photo box on, or clear a slot's page/spread layout mockup. */
  setSlotTemplate: (
    side: Side,
    position: string,
    patch: { image?: AssetMeta; box?: SlotBox | null; layerMode?: SlotTemplateLayerMode; clear?: boolean },
    options?: { typing?: boolean },
  ) => void;

  /**
   * Atomically shift or compact slide/spread numbers on a single property —
   * moving all Main Selects, Alt shots, and slot Page Layout templates together
   * in one undoable step (⌘Z) and optionally inserting a blank Select at the
   * newly opened slot.
   */
  renumberPropertyPositions: (
    side: Side,
    options: RenumberOptions & { createBlankAt?: string },
  ) => { rowsChanged: number; templatesMoved: number; createdRowId: string | null };

  /** Add or remove custom team rules in the Pre-QC Retoucher Watchlist. */
  addWatchlistRule: (rule: string) => void;
  removeWatchlistRule: (rule: string) => void;

  setFilters: (patch: Partial<Filters>) => void;
  resetFilters: () => void;
  setView: (view: ViewMode) => void;
  setGridZoom: (zoom: number) => void;

  select: (rowIds: string[]) => void;
  toggleSelect: (rowId: string) => void;
  clearSelection: () => void;
  /** Focus/open a row — switching from Overview/Analytics to Layout when needed. */
  openRow: (rowId: string | null) => void;
}

const isExempt = (row: ShotRow, stage: PipelineStage) =>
  row.shotType === 'longshot' && LONGSHOT_EXEMPT_STAGES.includes(stage);

const sidesOf = (row: ShotRow, target: SideTarget, properties: PropertyDef[]): Side[] =>
  target === 'active' ? activeSides(row, properties) : [target];

const uniqueEdit = (): LastEdit => ({ key: newId(), at: Date.now() });

/** Local user edit to a row field: guarantees the new stamp beats any prior stamp on that field even under peer clock skew. */
const touchLocalField = (row: ShotRow, path: RowFieldPath, value: unknown, baseStamp: FieldStamp): ShotRow =>
  touchRowField(row, path, value, ensureNewerStamp(baseStamp, row.fieldTimes[path]));

/** Format the current QC or Office reject notes on a track for a RejectRoundEntry. */
function summarizeRejectNotes(row: ShotRow, side: Side, kind: 'qc' | 'office'): { notes: string; itemCount: number } {
  const t = trackOf(row, side);
  if (kind === 'office') {
    return { notes: t.officeRejectNotes.trim(), itemCount: 0 };
  }
  const parts: string[] = [];
  if (t.qcRejectNotes.trim()) parts.push(t.qcRejectNotes.trim());
  for (const item of t.qcMarkupItems) {
    if (item.note.trim()) parts.push(`#${item.number}: ${item.note.trim()}`);
  }
  return { notes: parts.join(' · '), itemCount: t.qcMarkupItems.length };
}

/**
 * Append a new RejectRoundEntry when a shot enters a new rejection round,
 * or update the latest round entry of the same kind while notes/markup items
 * are being added within that active rejection cycle.
 */
function syncRejectRoundOnTrack(
  row: ShotRow,
  side: Side,
  kind: 'qc' | 'office',
  stamp: FieldStamp,
  forceNewRound: boolean,
): ShotRow {
  const t = trackOf(row, side);
  const { notes, itemCount } = summarizeRejectNotes(row, side, kind);
  const existing = [...t.rejectHistory];
  const by = stamp.u || getIdentity()?.name?.trim() || '';
  const retoucher = t.retoucher.trim();

  if (!forceNewRound) {
    for (let i = existing.length - 1; i >= 0; i--) {
      if (existing[i].kind === kind) {
        existing[i] = {
          ...existing[i],
          notes: notes || existing[i].notes,
          itemCount: kind === 'qc' ? itemCount : existing[i].itemCount,
          retoucher: retoucher || existing[i].retoucher,
          by: existing[i].by || by,
        };
        return touchLocalField(row, trackPath(side, 'rejectHistory'), existing, stamp);
      }
    }
  }

  const entry: RejectRoundEntry = {
    id: newId(),
    at: stamp.t,
    kind,
    by,
    retoucher,
    notes,
    itemCount,
  };
  return touchLocalField(row, trackPath(side, 'rejectHistory'), [...existing, entry], stamp);
}

export const useTrackerStore = create<TrackerStore>((set, get) => {
  /** Apply a change to one row as one stamped edit. */
  const updateRow = (rowId: string, change: (row: ShotRow) => ShotRow, lastEdit: LastEdit = uniqueEdit()) =>
    set((s) => {
      const row = s.doc.rows[rowId];
      if (!row) return s;
      const next = change(row);
      if (next === row) return s;
      return { doc: { ...s.doc, rows: { ...s.doc.rows, [rowId]: next } }, revision: s.revision + 1, lastEdit };
    });

  /** Apply a change to several rows as one edit — one undo step for a batch. */
  const updateRows = (rowIds: string[], change: (row: ShotRow) => ShotRow) =>
    set((s) => {
      const rows = { ...s.doc.rows };
      let changed = false;
      for (const id of rowIds) {
        const row = rows[id];
        if (!row) continue;
        const next = change(row);
        if (next !== row) {
          rows[id] = next;
          changed = true;
        }
      }
      return changed ? { doc: { ...s.doc, rows }, revision: s.revision + 1, lastEdit: uniqueEdit() } : s;
    });

  /** Build or update a review notification for (rowId, side, kind) inside a doc snapshot. */
  const upsertNotificationInDoc = (
    doc: TrackerDocument,
    row: ShotRow,
    input: { side: Side; kind: ReviewNotificationKind; title?: string; message?: string },
  ): { notifications: Record<string, ReviewNotification>; id: string } => {
    const identity = getIdentity();
    const t = trackOf(row, input.side);
    const sender = identity?.name?.trim() || t.retoucher.trim() || 'Production staff';
    const senderDevice = getDeviceId();
    const shotLabel = row.shotNum || row.elvisName || 'Untitled shot';
    const propName = doc.properties[input.side]?.name ?? input.side.toUpperCase();
    const slotInfo = t.position ? ` · ${doc.properties[input.side]?.positionLabel || 'Pos'} ${t.position}` : '';

    const defaultTitle =
      input.kind === 'fix-ready'
        ? `Fix finished on Shot ${shotLabel} (${propName}${slotInfo}) — Ready for Review`
        : input.kind === 'submitted'
          ? `Shot ${shotLabel} (${propName}${slotInfo}) submitted for Executive approval`
          : `Shot ${shotLabel} (${propName}${slotInfo}) finished — Ready for Review`;

    const defaultMsg =
      input.kind === 'fix-ready'
        ? t.qcMarkupItems.length > 0
          ? `All ${t.qcMarkupItems.length} QC markup point${t.qcMarkupItems.length === 1 ? '' : 's'} fixed${t.qcRejectNotes ? ` · "${t.qcRejectNotes}"` : ''}.`
          : t.qcRejectNotes || t.officeRejectNotes || row.notes || 'Fixes completed and ready for review.'
        : row.notes || `${t.selectType === 'main' ? 'Main Select' : 'Alt Shot'} ready for review.`;

    const existingEntry = Object.values(doc.notifications ?? {}).find(
      (n) => n.rowId === row.id && n.side === input.side && n.kind === input.kind && !n.acknowledged,
    );
    const id = existingEntry?.id ?? newId();
    const minPrev = existingEntry ? Math.max(existingEntry.at, existingEntry.acknowledgedAt) : 0;
    const now = Math.max(nextMonotonicTime(), minPrev + 1);
    const notif: ReviewNotification = {
      id,
      rowId: row.id,
      side: input.side,
      kind: input.kind,
      title: (input.title ?? '').trim() || defaultTitle,
      message: (input.message ?? '').trim() || defaultMsg,
      sender,
      senderDevice,
      at: now,
      acknowledged: false,
      acknowledgedBy: '',
      acknowledgedAt: existingEntry?.acknowledgedAt ?? 0,
      acknowledgedDevice: existingEntry?.acknowledgedDevice ?? '',
    };
    return {
      notifications: { ...(doc.notifications ?? {}), [id]: notif },
      id,
    };
  };

  /** Acknowledge open notifications matching a predicate inside a doc snapshot. */
  const ackNotificationsWhere = (
    notifications: Record<string, ReviewNotification>,
    predicate: (n: ReviewNotification) => boolean,
  ): Record<string, ReviewNotification> => {
    const who = getIdentity()?.name?.trim() || 'Executive';
    const dev = getDeviceId();
    const baseNow = nextMonotonicTime();
    let next: Record<string, ReviewNotification> | null = null;
    for (const [id, n] of Object.entries(notifications ?? {})) {
      if (n.acknowledged || !predicate(n)) continue;
      next = next ?? { ...notifications };
      const ackAt = Math.max(baseNow, n.at + 1, n.acknowledgedAt + 1);
      next[id] = {
        ...n,
        acknowledged: true,
        acknowledgedBy: who,
        acknowledgedAt: ackAt,
        acknowledgedDevice: dev,
      };
    }
    return next ?? notifications;
  };

  return {
    doc: emptyDocument(),
    revision: 0,
    view: 'layout',
    filters: { ...defaultFilters },
    selectedRowIds: [],
    pinnedRowIds: [],
    activeRowId: null,
    gridZoom: 1,
    currentPath: null,
    savedRevision: 0,
    lastEdit: null,

    setDoc: (doc, path = null, options = {}) => {
      observeDocumentStamps(doc);
      resetHistory();
      const ui = useUiStore.getState();
      ui.setFocusedShot(null);
      ui.setCropEditTarget(null);
      ui.closeFullScreen();
      ui.closeQcMarkup();
      ui.closeNotifyExec();
      ui.closeRenumber();
      set((s) => ({
        doc,
        revision: s.revision + 1,
        // A restored crash-recovery copy is *not* saved anywhere yet, so it
        // has to stay dirty — otherwise closing the app would lose it again
        // without asking.
        savedRevision: options.dirty ? s.savedRevision : s.revision + 1,
        currentPath: path,
        selectedRowIds: [],
        pinnedRowIds: [],
        activeRowId: null,
        lastEdit: null,
      }));
    },

    newProject: () => get().setDoc(emptyDocument(), null),

    markSaved: (path) => set((s) => ({ currentPath: path, savedRevision: s.revision })),
    isDirty: () => get().revision !== get().savedRevision,

    applyMergedDoc: (doc) => {
      observeDocumentStamps(doc);
      const ui = useUiStore.getState();
      if (ui.focusedShot && !doc.rows[ui.focusedShot.rowId]) ui.setFocusedShot(null);
      if (ui.cropEditTarget && !doc.rows[ui.cropEditTarget.rowId]) ui.setCropEditTarget(null);
      if (ui.fullScreenTarget && !doc.rows[ui.fullScreenTarget.rowId]) ui.closeFullScreen();
      set((s) => ({
        doc,
        revision: s.revision + 1,
        lastEdit: uniqueEdit(),
        selectedRowIds: s.selectedRowIds.filter((id) => doc.rows[id]),
        pinnedRowIds: s.pinnedRowIds.filter((id) => doc.rows[id]),
        activeRowId: s.activeRowId && doc.rows[s.activeRowId] ? s.activeRowId : null,
      }));
    },

    setHeader: (patch) =>
      set((s) => ({
        doc: {
          ...s.doc,
          header: { ...s.doc.header, ...patch },
          headerTime: ensureNewerStamp(stampNow(), s.doc.headerTime),
        },
        revision: s.revision + 1,
        lastEdit: { key: `header:${Object.keys(patch).join(',')}`, at: Date.now() },
      })),

    setElvisFile: (path) =>
      set((s) =>
        s.doc.elvisFile === path ? s : { doc: { ...s.doc, elvisFile: path }, revision: s.revision + 1, lastEdit: uniqueEdit() },
      ),

    addRow: (options) => {
      let row = makeRow();
      const stamp = stampNow();
      if (options?.shotNum?.trim()) {
        row = touchRowField(row, 'shotNum', options.shotNum.trim(), stamp);
      }
      if (options?.notes) {
        row = touchRowField(row, 'notes', options.notes, stamp);
      }
      if (options?.shotType && options.shotType !== 'unassigned') {
        row = touchRowField(row, 'shotType', options.shotType, stamp);
      }
      if (options?.propIds?.length) {
        for (const side of options.propIds) {
          if (!side) continue;
          row = touchRowField(row, trackPath(side, 'on'), true, stamp);
          if (options.selectType) {
            row = touchRowField(row, trackPath(side, 'selectType'), options.selectType, stamp);
          }
          if (options.position !== undefined && options.position !== '') {
            row = touchRowField(row, trackPath(side, 'position'), options.position, stamp);
          }
        }
      }
      set((s) => {
        const afterIdx = options?.afterRowId ? s.doc.rowIds.indexOf(options.afterRowId) : -1;
        const rowIds =
          afterIdx >= 0
            ? [...s.doc.rowIds.slice(0, afterIdx + 1), row.id, ...s.doc.rowIds.slice(afterIdx + 1)]
            : [...s.doc.rowIds, row.id];
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [row.id]: row }, rowIds },
          pinnedRowIds: s.pinnedRowIds.includes(row.id) ? s.pinnedRowIds : [...s.pinnedRowIds, row.id],
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
      return row.id;
    },

    duplicateRowAsAlt: (sourceRowId, targetPropId) => {
      let createdId: string | null = null;
      const stamp = stampNow();
      set((s) => {
        const source = s.doc.rows[sourceRowId];
        if (!source) return s;
        const props = propertyList(s.doc.properties);
        const sourceSides = activeSides(source, props);
        const sidesToCopy = new Set<Side>(sourceSides);
        if (targetPropId) sidesToCopy.add(targetPropId);
        if (sidesToCopy.size === 0 && props[0]) sidesToCopy.add(props[0].id);

        let row = makeRow();
        if (source.notes) {
          row = touchRowField(row, 'notes', source.notes, stamp);
        }
        if (source.shotType !== 'unassigned') {
          row = touchRowField(row, 'shotType', source.shotType, stamp);
        }
        for (const side of sidesToCopy) {
          const srcTrack = trackOf(source, side);
          row = touchRowField(row, trackPath(side, 'on'), true, stamp);
          row = touchRowField(row, trackPath(side, 'selectType'), 'alt', stamp);
          if (srcTrack.position) {
            row = touchRowField(row, trackPath(side, 'position'), srcTrack.position, stamp);
          }
        }

        // Insert right after the source row (or after the last sibling in the same slot on targetPropId)
        let insertAfterId = sourceRowId;
        const primarySide = targetPropId ?? [...sidesToCopy][0];
        if (primarySide) {
          const slotPos = trackOf(source, primarySide).position.trim().toLowerCase();
          if (slotPos) {
            for (const id of s.doc.rowIds) {
              const r = s.doc.rows[id];
              if (r?.tracks[primarySide]?.on && trackOf(r, primarySide).position.trim().toLowerCase() === slotPos) {
                insertAfterId = id;
              }
            }
          }
        }
        const afterIdx = s.doc.rowIds.indexOf(insertAfterId);
        const rowIds =
          afterIdx >= 0
            ? [...s.doc.rowIds.slice(0, afterIdx + 1), row.id, ...s.doc.rowIds.slice(afterIdx + 1)]
            : [...s.doc.rowIds, row.id];

        createdId = row.id;
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [row.id]: row }, rowIds },
          pinnedRowIds: s.pinnedRowIds.includes(row.id) ? s.pinnedRowIds : [...s.pinnedRowIds, row.id],
          activeRowId: row.id,
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
      return createdId;
    },

    addRowsFromAssets: (assets, options) => {
      const ids: string[] = [];
      const touchedExistingIds: string[] = [];
      const stamp = stampNow();
      set((s) => {
        const rows = { ...s.doc.rows };
        const newAssets = { ...s.doc.assets };
        const rowIds = [...s.doc.rowIds];

        // A hash already tracked by an existing row is "already imported" —
        // the usual accident is the same folder dropped twice.
        const hashToRowId = new Map<string, string>();
        for (const id of rowIds) {
          const h = rows[id]?.imageHash;
          if (h) hashToRowId.set(h, id);
        }

        for (let idx = 0; idx < assets.length; idx++) {
          const asset = assets[idx];
          const explicitShotNum = (options?.shotNums?.[idx] ?? (assets.length === 1 ? options?.shotNum : undefined))?.trim();
          if (!newAssets[asset.hash]) newAssets[asset.hash] = asset;
          const existingId = hashToRowId.get(asset.hash);
          if (existingId) {
            // If the user explicitly chose properties/position/shotNum in the Import Prompt for a photo already in the project,
            // ensure those properties & values apply so it appears in the chosen property & slot!
            if (rows[existingId] && (options?.propIds?.length || explicitShotNum)) {
              let updated = rows[existingId];
              if (explicitShotNum) {
                updated = touchLocalField(updated, 'shotNum', explicitShotNum, stamp);
              }
              if (options?.propIds?.length) {
                for (const side of options.propIds) {
                  if (!side) continue;
                  updated = touchLocalField(updated, trackPath(side, 'on'), true, stamp);
                  if (options.selectType) {
                    updated = touchLocalField(updated, trackPath(side, 'selectType'), options.selectType, stamp);
                  }
                  if (options.position) {
                    updated = touchLocalField(updated, trackPath(side, 'position'), options.position, stamp);
                  }
                }
              }
              if (updated !== rows[existingId]) {
                rows[existingId] = updated;
                touchedExistingIds.push(existingId);
              }
            }
            continue;
          }
          hashToRowId.set(asset.hash, 'pending');

          let row = touchRowField(makeRow(), 'imageHash', asset.hash, stamp);
          const shotLabel = explicitShotNum || extractShotNumber(asset.fileName);
          if (shotLabel) row = touchRowField(row, 'shotNum', shotLabel, stamp);
          if (options?.notes) {
            row = touchRowField(row, 'notes', options.notes, stamp);
          }
          if (options?.shotType && options.shotType !== 'unassigned') {
            row = touchRowField(row, 'shotType', options.shotType, stamp);
          }
          if (options?.propIds?.length) {
            for (const side of options.propIds) {
              if (!side) continue;
              row = touchRowField(row, trackPath(side, 'on'), true, stamp);
              if (options.selectType) {
                row = touchRowField(row, trackPath(side, 'selectType'), options.selectType, stamp);
              }
              if (options.position) {
                row = touchRowField(row, trackPath(side, 'position'), options.position, stamp);
              }
            }
          }
          rows[row.id] = row;
          rowIds.push(row.id);
          ids.push(row.id);
          hashToRowId.set(asset.hash, row.id);
        }
        const nextPinned = new Set([...s.pinnedRowIds, ...ids, ...touchedExistingIds]);
        return {
          doc: { ...s.doc, rows, rowIds, assets: newAssets },
          pinnedRowIds: [...nextPinned],
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
      return ids;
    },

    clearPinnedRows: () => set({ pinnedRowIds: [] }),

    deleteRows: (rowIds) => {
      if (rowIds.length === 0) return;
      const stamp = stampNow();
      const gone = new Set(rowIds);
      const ui = useUiStore.getState();
      if (ui.focusedShot && gone.has(ui.focusedShot.rowId)) ui.setFocusedShot(null);
      if (ui.cropEditTarget && gone.has(ui.cropEditTarget.rowId)) ui.setCropEditTarget(null);
      if (ui.fullScreenTarget && gone.has(ui.fullScreenTarget.rowId)) ui.closeFullScreen();
      if (ui.qcMarkupTarget && gone.has(ui.qcMarkupTarget.rowId)) ui.closeQcMarkup();
      if (ui.notifyExecTarget && gone.has(ui.notifyExecTarget.rowId)) ui.closeNotifyExec();
      set((s) => {
        const rows = { ...s.doc.rows };
        const deletedRowIds = { ...s.doc.deletedRowIds };
        for (const id of rowIds) {
          const existing = rows[id];
          const prevStamps = existing ? Object.values(existing.fieldTimes) : [];
          delete rows[id];
          deletedRowIds[id] = ensureNewerStamp(stamp, deletedRowIds[id], ...prevStamps);
        }
        const notifications: Record<string, ReviewNotification> = {};
        for (const [nid, n] of Object.entries(s.doc.notifications ?? {})) {
          if (!gone.has(n.rowId)) notifications[nid] = n;
        }
        let nextDoc: TrackerDocument = {
          ...s.doc,
          rows,
          rowIds: s.doc.rowIds.filter((id) => !gone.has(id)),
          deletedRowIds,
          notifications,
        };
        if (Object.keys(s.doc.elvisPreviews).length > 0) {
          let elvisPreviews: TrackerDocument['elvisPreviews'] | null = null;
          for (const assetId of Object.keys(s.doc.elvisPreviews)) {
            if (rowsLinkedTo(nextDoc, assetId).length === 0) {
              elvisPreviews = elvisPreviews ?? { ...s.doc.elvisPreviews };
              delete elvisPreviews[assetId];
            }
          }
          if (elvisPreviews) nextDoc = { ...nextDoc, elvisPreviews };
        }
        const doc = pruneUnusedAssets(nextDoc);
        return {
          doc,
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
          selectedRowIds: s.selectedRowIds.filter((id) => !gone.has(id)),
          pinnedRowIds: s.pinnedRowIds.filter((id) => !gone.has(id)),
          activeRowId: s.activeRowId && gone.has(s.activeRowId) ? null : s.activeRowId,
        };
      });
    },

    reorderRow: (rowId, beforeRowId) =>
      set((s) => {
        if (rowId === beforeRowId || !s.doc.rows[rowId]) return s;
        const without = s.doc.rowIds.filter((id) => id !== rowId);
        const at = beforeRowId ? without.indexOf(beforeRowId) : -1;
        const index = at < 0 ? without.length : at;
        const rowIds = [...without.slice(0, index), rowId, ...without.slice(index)];
        if (rowIds.length === s.doc.rowIds.length && rowIds.every((id, i) => id === s.doc.rowIds[i])) {
          return s;
        }
        return { doc: { ...s.doc, rowIds }, revision: s.revision + 1, lastEdit: uniqueEdit() };
      }),

    moveRowAmongSiblings: (rowId, siblingIds, delta) =>
      set((s) => {
        const idx = siblingIds.indexOf(rowId);
        if (idx < 0) return s;
        const targetIdx = idx + delta;
        if (targetIdx < 0 || targetIdx >= siblingIds.length) return s;
        const targetSiblingId = siblingIds[targetIdx];
        const without = s.doc.rowIds.filter((id) => id !== rowId);
        const targetAt = without.indexOf(targetSiblingId);
        if (targetAt < 0) return s;
        const insertAt = delta < 0 ? targetAt : targetAt + 1;
        const rowIds = [...without.slice(0, insertAt), rowId, ...without.slice(insertAt)];
        if (rowIds.length === s.doc.rowIds.length && rowIds.every((id, i) => id === s.doc.rowIds[i])) {
          return s;
        }
        return { doc: { ...s.doc, rowIds }, revision: s.revision + 1, lastEdit: uniqueEdit() };
      }),

    registerStaffMember: (name) =>
      set((s) => {
        const trimmed = name.trim();
        if (!trimmed) return s;
        const baseRoster = Array.isArray(s.doc.staffRoster) ? s.doc.staffRoster : [];
        const exists = baseRoster.some((n) => n.toLowerCase() === trimmed.toLowerCase());
        if (exists) return s;
        const staffRoster = mergeStaffRoster(baseRoster, [trimmed]).roster;
        return { doc: { ...s.doc, staffRoster }, revision: s.revision + 1 };
      }),

    assignImage: (rowId, asset, side) => {
      const stamp = stampNow();
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        const assets = s.doc.assets[asset.hash] ? s.doc.assets : { ...s.doc.assets, [asset.hash]: asset };
        const path = side ? trackPath(side, 'imageHash') : 'imageHash';
        let next = touchLocalField(row, path, asset.hash, stamp);
        let unlinkedAssetId = '';

        // Dropping/picking a local photo replaces any prior Elvis link on that target so the new
        // local photo syncs via .photos.ptdelta and is never overwritten back to the old Elvis preview!
        if (side) {
          const prevTrackElvis = trackOf(row, side).elvisAssetId;
          if (prevTrackElvis) {
            unlinkedAssetId = prevTrackElvis;
            next = touchLocalField(next, trackPath(side, 'elvisAssetId'), '', stamp);
            next = touchLocalField(next, trackPath(side, 'elvisName'), '', stamp);
            next = touchLocalField(next, trackPath(side, 'elvisPath'), '', stamp);
          }
          // If assigning a property-specific photo to a shot that has no shared photo or Elvis link yet, seed the shared photo too
          if (!next.imageHash && !next.elvisAssetId) {
            next = touchLocalField(next, 'imageHash', asset.hash, stamp);
          }
        } else if (row.elvisAssetId) {
          unlinkedAssetId = row.elvisAssetId;
          next = touchLocalField(next, 'elvisAssetId', '', stamp);
          next = touchLocalField(next, 'elvisName', '', stamp);
          next = touchLocalField(next, 'elvisPath', '', stamp);
        }

        if (!next.shotNum.trim()) {
          const guess = extractShotNumber(asset.fileName);
          if (guess) next = touchLocalField(next, 'shotNum', guess, stamp);
        }

        let nextDoc: TrackerDocument = { ...s.doc, assets, rows: { ...s.doc.rows, [rowId]: next } };
        if (unlinkedAssetId && s.doc.elvisPreviews[unlinkedAssetId] && rowsLinkedTo(nextDoc, unlinkedAssetId).length === 0) {
          const elvisPreviews = { ...s.doc.elvisPreviews };
          delete elvisPreviews[unlinkedAssetId];
          nextDoc = { ...nextDoc, elvisPreviews };
        }
        return {
          doc: pruneUnusedAssets(nextDoc),
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
    },

    clearTrackImage: (rowId, side) => {
      const stamp = stampNow();
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        let next = row;
        const oldTrackElvis = trackOf(row, side).elvisAssetId;
        if (trackOf(row, side).imageHash) {
          next = touchLocalField(next, trackPath(side, 'imageHash'), '', stamp);
        }
        if (oldTrackElvis) {
          next = touchLocalField(next, trackPath(side, 'elvisAssetId'), '', stamp);
          next = touchLocalField(next, trackPath(side, 'elvisName'), '', stamp);
          next = touchLocalField(next, trackPath(side, 'elvisPath'), '', stamp);
        }
        if (next === row) return s;
        let nextDoc: TrackerDocument = { ...s.doc, rows: { ...s.doc.rows, [rowId]: next } };
        if (oldTrackElvis && s.doc.elvisPreviews[oldTrackElvis] && rowsLinkedTo(nextDoc, oldTrackElvis).length === 0) {
          const elvisPreviews = { ...s.doc.elvisPreviews };
          delete elvisPreviews[oldTrackElvis];
          nextDoc = { ...nextDoc, elvisPreviews };
        }
        return {
          doc: pruneUnusedAssets(nextDoc),
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
    },

    assignQcRejectRef: (rowId, side, asset) => {
      const stamp = stampNow();
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        const assets =
          asset && !s.doc.assets[asset.hash] ? { ...s.doc.assets, [asset.hash]: asset } : s.doc.assets;
        let next = touchLocalField(row, trackPath(side, 'qcRejectRefHash'), asset ? asset.hash : '', stamp);
        if (asset && !trackOf(next, side).qcReject) {
          next = touchLocalField(next, trackPath(side, 'qcReject'), true, stamp);
          if (trackOf(next, side).pipeline.qc) {
            next = touchLocalField(next, stagePath(side, 'qc'), false, stamp);
          }
        }
        return {
          doc: pruneUnusedAssets({ ...s.doc, assets, rows: { ...s.doc.rows, [rowId]: next } }),
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
    },

    setField: (rowId, path, value, options = {}) => {
      updateRow(
        rowId,
        (row) => {
          const stamp = stampNow();
          let next = touchLocalField(row, path, value, stamp);
          const dot = path.indexOf('.');
          if (dot > 0) {
            const side = path.slice(0, dot);
            const field = path.slice(dot + 1);
            const prevTrack = trackOf(row, side);
            const nextTrack = trackOf(next, side);
            if (field === 'qcReject' && nextTrack.qcReject && (!prevTrack.qcReject || prevTrack.qcReadyForRecheck)) {
              next = syncRejectRoundOnTrack(next, side, 'qc', stamp, true);
            } else if (field === 'officeReject' && nextTrack.officeReject && !prevTrack.officeReject) {
              next = syncRejectRoundOnTrack(next, side, 'office', stamp, true);
            } else if (field === 'qcRejectNotes' && nextTrack.qcReject && nextTrack.qcRejectNotes.trim()) {
              next = syncRejectRoundOnTrack(next, side, 'qc', stamp, false);
            } else if (field === 'officeRejectNotes' && nextTrack.officeReject && nextTrack.officeRejectNotes.trim()) {
              next = syncRejectRoundOnTrack(next, side, 'office', stamp, false);
            }
          }
          return next;
        },
        options.typing ? { key: `type:${rowId}:${path}`, at: Date.now() } : uniqueEdit(),
      );
      if (path.endsWith('.on')) {
        set((s) =>
          s.pinnedRowIds.includes(rowId) ? s : { pinnedRowIds: [...s.pinnedRowIds, rowId] },
        );
      }
      if (!options.typing && path.endsWith('.retoucher') && typeof value === 'string' && value.trim()) {
        get().registerStaffMember(value.trim());
      }
    },

    setStage: (rowId, side, stage, done) =>
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row || isExempt(row, stage) || trackOf(row, side).pipeline[stage] === done) return s;
        const nextRow = touchLocalField(row, stagePath(side, stage), done, stampNow());
        let notifications = s.doc.notifications ?? {};
        if (done && (stage === 'retouched' || stage === 'submitted')) {
          notifications = upsertNotificationInDoc(s.doc, nextRow, {
            side,
            kind: stage === 'submitted' ? 'submitted' : 'shot-ready',
          }).notifications;
        } else if (done && stage === 'approved') {
          notifications = ackNotificationsWhere(notifications, (n) => n.rowId === rowId && n.side === side);
        }
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [rowId]: nextRow }, notifications },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    toggleStage: (rowId, side, stage) => {
      const row = get().doc.rows[rowId];
      if (row) get().setStage(rowId, side, stage, !trackOf(row, side).pipeline[stage]);
    },

    setQcDecision: (rowId, side, decision) =>
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        const stamp = stampNow();
        const t = trackOf(row, side);
        const wantOk = decision === 'ok';
        const wantReject = decision === 'reject';
        const isNewRejectRound = wantReject && (!t.qcReject || t.qcReadyForRecheck);
        let next = row;
        if (!t.on) {
          next = touchLocalField(next, trackPath(side, 'on'), true, stamp);
        }
        if (t.pipeline.qc !== wantOk) {
          next = touchLocalField(next, stagePath(side, 'qc'), wantOk, stamp);
        }
        if (t.qcReject !== wantReject) {
          next = touchLocalField(next, trackPath(side, 'qcReject'), wantReject, stamp);
        }
        if (t.qcReadyForRecheck) {
          next = touchLocalField(next, trackPath(side, 'qcReadyForRecheck'), false, stamp);
        }
        if (isNewRejectRound) {
          next = syncRejectRoundOnTrack(next, side, 'qc', stamp, true);
        }
        if (next === row) return s;
        let notifications = s.doc.notifications ?? {};
        if (wantOk) {
          notifications = ackNotificationsWhere(
            notifications,
            (n) => n.rowId === rowId && n.side === side && n.kind === 'fix-ready',
          );
        }
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [rowId]: next }, notifications },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    addQcMarkupItem: (rowId, side, input) => {
      const id = newId();
      const stamp = stampNow();
      const who = getIdentity()?.name ?? '';
      updateRow(rowId, (row) => {
        let next = row;
        const t = trackOf(next, side);
        const isNewRejectRound = !t.qcReject || t.qcReadyForRecheck;
        if (!t.on) {
          next = touchLocalField(next, trackPath(side, 'on'), true, stamp);
        }
        if (!t.qcReject) {
          next = touchLocalField(next, trackPath(side, 'qcReject'), true, stamp);
        }
        if (t.pipeline.qc) {
          next = touchLocalField(next, stagePath(side, 'qc'), false, stamp);
        }
        if (t.qcReadyForRecheck) {
          next = touchLocalField(next, trackPath(side, 'qcReadyForRecheck'), false, stamp);
        }
        const existing = trackOf(next, side).qcMarkupItems;
        const nextNum = existing.reduce((max, item) => Math.max(max, item.number), 0) + 1;
        const newItem: QcMarkupItem = {
          id,
          number: nextNum,
          note: (input.note ?? '').trim(),
          strokes: input.strokes,
          anchor: input.anchor,
          ...(input.scale !== undefined ? { scale: input.scale } : {}),
          fixed: false,
          createdAt: stamp.t,
          createdBy: who || undefined,
        };
        next = touchLocalField(next, trackPath(side, 'qcMarkupItems'), [...existing, newItem], stamp);
        return syncRejectRoundOnTrack(next, side, 'qc', stamp, isNewRejectRound);
      });
      return id;
    },

    addStrokeToQcMarkupItem: (rowId, side, itemId, stroke) =>
      updateRow(rowId, (row) => {
        const t = trackOf(row, side);
        const idx = t.qcMarkupItems.findIndex((item) => item.id === itemId);
        if (idx < 0) return row;
        const stamp = stampNow();
        const items = t.qcMarkupItems.map((item, i) =>
          i === idx ? { ...item, strokes: [...item.strokes, stroke] } : item,
        );
        return touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
      }),

    replaceQcMarkupItemStrokes: (rowId, side, itemId, strokes, anchor) =>
      updateRow(rowId, (row) => {
        const t = trackOf(row, side);
        const idx = t.qcMarkupItems.findIndex((item) => item.id === itemId);
        if (idx < 0) return row;
        const stamp = stampNow();
        const items = t.qcMarkupItems.map((item, i) =>
          i === idx ? { ...item, strokes, anchor } : item,
        );
        return touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
      }),

    updateQcMarkupItemGeometry: (rowId, side, itemId, patch, options = {}) =>
      updateRow(
        rowId,
        (row) => {
          const t = trackOf(row, side);
          const idx = t.qcMarkupItems.findIndex((item) => item.id === itemId);
          if (idx < 0) return row;
          const stamp = stampNow();
          const items = t.qcMarkupItems.map((item, i) => {
            if (i !== idx) return item;
            return {
              ...item,
              ...(patch.strokes !== undefined ? { strokes: patch.strokes } : {}),
              ...(patch.anchor !== undefined ? { anchor: patch.anchor } : {}),
              ...(patch.scale !== undefined ? { scale: patch.scale } : {}),
            };
          });
          return touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
        },
        options.dragging ? { key: `drag:${rowId}:${side}:qcMarkup:${itemId}`, at: Date.now() } : uniqueEdit(),
      ),

    applyQcMarkupStyleToAll: (rowId, side, patch) =>
      updateRow(rowId, (row) => {
        const t = trackOf(row, side);
        if (t.qcMarkupItems.length === 0) return row;
        const stamp = stampNow();
        const items = t.qcMarkupItems.map((item) => ({
          ...item,
          ...(patch.scale !== undefined ? { scale: patch.scale } : {}),
          strokes:
            patch.width !== undefined
              ? item.strokes.map((st) => ({ ...st, width: patch.width }))
              : item.strokes,
        }));
        return touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
      }),

    updateQcMarkupNote: (rowId, side, itemId, note) =>
      updateRow(
        rowId,
        (row) => {
          const t = trackOf(row, side);
          const idx = t.qcMarkupItems.findIndex((item) => item.id === itemId);
          if (idx < 0 || t.qcMarkupItems[idx].note === note) return row;
          const stamp = stampNow();
          const items = t.qcMarkupItems.map((item, i) => (i === idx ? { ...item, note } : item));
          const next = touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
          return syncRejectRoundOnTrack(next, side, 'qc', stamp, false);
        },
        { key: `type:${rowId}:${side}:qcMarkup:${itemId}`, at: Date.now() },
      ),

    deleteQcMarkupItem: (rowId, side, itemId) =>
      updateRow(rowId, (row) => {
        const t = trackOf(row, side);
        if (!t.qcMarkupItems.some((item) => item.id === itemId)) return row;
        const stamp = stampNow();
        const filtered = t.qcMarkupItems
          .filter((item) => item.id !== itemId)
          .map((item, index) => ({ ...item, number: index + 1 }));
        return touchLocalField(row, trackPath(side, 'qcMarkupItems'), filtered, stamp);
      }),

    toggleQcMarkupFixed: (rowId, side, itemId, fixed) =>
      updateRow(rowId, (row) => {
        const t = trackOf(row, side);
        const idx = t.qcMarkupItems.findIndex((item) => item.id === itemId);
        if (idx < 0) return row;
        const target = t.qcMarkupItems[idx];
        const nextFixed = fixed !== undefined ? fixed : !target.fixed;
        if (target.fixed === nextFixed) return row;
        const stamp = stampNow();
        const who = getIdentity()?.name ?? '';
        const items = t.qcMarkupItems.map((item, i) =>
          i === idx
            ? {
                ...item,
                fixed: nextFixed,
                fixedBy: nextFixed ? who || undefined : undefined,
                fixedAt: nextFixed ? stamp.t : undefined,
              }
            : item,
        );
        let next = touchLocalField(row, trackPath(side, 'qcMarkupItems'), items, stamp);
        if (!nextFixed && t.qcReadyForRecheck) {
          next = touchLocalField(next, trackPath(side, 'qcReadyForRecheck'), false, stamp);
        }
        return next;
      }),

    setQcReadyForRecheck: (rowId, side, ready) =>
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        const t = trackOf(row, side);
        const stamp = stampNow();
        const who = getIdentity()?.name ?? '';
        let next = row;
        if (ready && t.qcMarkupItems.some((item) => !item.fixed)) {
          const allChecked = t.qcMarkupItems.map((item) =>
            item.fixed
              ? item
              : {
                  ...item,
                  fixed: true,
                  fixedBy: who || undefined,
                  fixedAt: stamp.t,
                },
          );
          next = touchLocalField(next, trackPath(side, 'qcMarkupItems'), allChecked, stamp);
        }
        if (trackOf(next, side).qcReadyForRecheck !== ready) {
          next = touchLocalField(next, trackPath(side, 'qcReadyForRecheck'), ready, stamp);
        }
        if (next === row) return s;
        let notifications = s.doc.notifications ?? {};
        if (ready) {
          notifications = upsertNotificationInDoc(s.doc, next, {
            side,
            kind: 'fix-ready',
          }).notifications;
        }
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [rowId]: next }, notifications },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    addComment: (rowId, input) => {
      const text = input.text.trim();
      if (!text) return;
      const identity = getIdentity();
      const comment: ShotComment = {
        id: newId(),
        kind: input.replyTo ? 'note' : input.kind,
        text,
        author: identity?.name ?? '',
        role: identity?.role ?? 'staff',
        at: nextMonotonicTime(),
        side: input.side,
        replyTo: input.replyTo ?? null,
        resolved: false,
        resolvedBy: '',
        resolvedAt: 0,
        resolvedDevice: '',
      };
      updateRow(rowId, (row) => ({ ...row, comments: { ...row.comments, [comment.id]: comment } }));
    },

    setCommentResolved: (rowId, commentId, resolved) =>
      set((s) => {
        const row = s.doc.rows[rowId];
        if (!row) return s;
        const c = row.comments[commentId];
        if (!c || c.resolved === resolved) return s;
        const resStamp = ensureNewerStamp(stampNow(), { t: c.resolvedAt, d: c.resolvedDevice });
        const updated: ShotComment = {
          ...c,
          resolved,
          resolvedBy: getIdentity()?.name ?? '',
          resolvedAt: resStamp.t,
          resolvedDevice: resStamp.d,
        };
        const nextRow: ShotRow = { ...row, comments: { ...row.comments, [commentId]: updated } };
        let notifications = s.doc.notifications ?? {};
        if (resolved && c.kind === 'concern') {
          const targetSide = c.side ?? activeSides(nextRow, propertyList(s.doc.properties))[0] ?? 'mag';
          notifications = upsertNotificationInDoc(s.doc, nextRow, {
            side: targetSide,
            kind: 'fix-ready',
            message: `Resolved concern: "${c.text}"`,
          }).notifications;
        }
        return {
          doc: { ...s.doc, rows: { ...s.doc.rows, [rowId]: nextRow }, notifications },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    sendNotification: (input) => {
      let createdId = '';
      set((s) => {
        const row = s.doc.rows[input.rowId];
        if (!row) return s;
        const res = upsertNotificationInDoc(s.doc, row, input);
        createdId = res.id;
        return {
          doc: { ...s.doc, notifications: res.notifications },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
      return createdId;
    },

    acknowledgeNotification: (id, acknowledged = true) =>
      set((s) => {
        const n = s.doc.notifications?.[id];
        if (!n || n.acknowledged === acknowledged) return s;
        const who = getIdentity()?.name?.trim() || 'Executive';
        const ackAt = Math.max(nextMonotonicTime(), n.at + 1, n.acknowledgedAt + 1);
        const updated: ReviewNotification = {
          ...n,
          acknowledged,
          acknowledgedBy: acknowledged ? who : '',
          acknowledgedAt: ackAt,
          acknowledgedDevice: getDeviceId(),
        };
        return {
          doc: { ...s.doc, notifications: { ...s.doc.notifications, [id]: updated } },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    acknowledgeAllNotifications: () =>
      set((s) => {
        const next = ackNotificationsWhere(s.doc.notifications ?? {}, () => true);
        if (next === s.doc.notifications) return s;
        return {
          doc: { ...s.doc, notifications: next },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    batchSetStage: (rowIds, target, stage, done) => {
      const stamp = stampNow();
      const properties = propertyList(get().doc.properties);
      updateRows(rowIds, (row) => {
        let next = row;
        for (const side of sidesOf(row, target, properties)) {
          if (isExempt(row, stage) || trackOf(next, side).pipeline[stage] === done) continue;
          next = touchLocalField(next, stagePath(side, stage), done, stamp);
        }
        return next;
      });
    },

    batchSetRetoucher: (rowIds, target, retoucher) => {
      const stamp = stampNow();
      const properties = propertyList(get().doc.properties);
      updateRows(rowIds, (row) => {
        let next = row;
        for (const side of sidesOf(row, target, properties)) {
          if (trackOf(next, side).retoucher === retoucher) continue;
          next = touchLocalField(next, `${side}.retoucher` as RowFieldPath, retoucher, stamp);
        }
        return next;
      });
      if (retoucher.trim()) {
        get().registerStaffMember(retoucher.trim());
      }
    },

    batchSetSelectType: (rowIds, target, selectType) => {
      const stamp = stampNow();
      const properties = propertyList(get().doc.properties);
      updateRows(rowIds, (row) => {
        let next = row;
        for (const side of sidesOf(row, target, properties)) {
          if (trackOf(next, side).selectType === selectType) continue;
          next = touchLocalField(next, trackPath(side, 'selectType'), selectType, stamp);
        }
        return next;
      });
    },

    batchSetField: (rowIds, path, value) => {
      const stamp = stampNow();
      updateRows(rowIds, (row) => touchLocalField(row, path, value, stamp));
    },

    batchSetOn: (rowIds, side, on) => {
      const stamp = stampNow();
      updateRows(rowIds, (row) =>
        trackOf(row, side).on === on && row.tracks[side]
          ? row
          : touchLocalField(row, trackPath(side, 'on'), on, stamp),
      );
      set((s) => {
        const merged = new Set([...s.pinnedRowIds, ...rowIds]);
        return { pinnedRowIds: [...merged] };
      });
    },

    addProperty: (name) => {
      const property = newProperty(get().doc.properties, name, stampNow());
      set((s) => ({
        doc: { ...s.doc, properties: { ...s.doc.properties, [property.id]: property } },
        revision: s.revision + 1,
        lastEdit: uniqueEdit(),
      }));
      return property.id;
    },

    updateProperty: (id, patch) =>
      set((s) => {
        const current = s.doc.properties[id];
        if (!current) return s;
        const next = { ...current, ...patch, t: ensureNewerStamp(stampNow(), current.t) };
        if (patch.short !== undefined) next.short = patch.short.toUpperCase().slice(0, 6);
        return {
          doc: { ...s.doc, properties: { ...s.doc.properties, [id]: next } },
          revision: s.revision + 1,
          // Typing a name folds into one undo step, like any text field.
          lastEdit: { key: `property:${id}:${Object.keys(patch).join(',')}`, at: Date.now() },
        };
      }),

    moveProperty: (id, step) =>
      set((s) => {
        const list = allProperties(s.doc.properties);
        const at = list.findIndex((p) => p.id === id);
        const to = at + step;
        if (at < 0 || to < 0 || to >= list.length) return s;
        [list[at], list[to]] = [list[to], list[at]];
        // Renumber the whole list, stamping only the definitions whose place changed.
        const stamp = stampNow();
        const properties = { ...s.doc.properties };
        list.forEach((p, i) => {
          if (p.order !== i) properties[p.id] = { ...p, order: i, t: ensureNewerStamp(stamp, p.t) };
        });
        return { doc: { ...s.doc, properties }, revision: s.revision + 1, lastEdit: uniqueEdit() };
      }),

    setPropertyArchived: (id, archived) =>
      set((s) => {
        const current = s.doc.properties[id];
        if (!current || current.archived === archived) return s;
        return {
          doc: {
            ...s.doc,
            properties: {
              ...s.doc.properties,
              [id]: { ...current, archived, t: ensureNewerStamp(stampNow(), current.t) },
            },
          },
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      }),

    removePropertyAndShots: (id, mode) => {
      let summary = { deletedCount: 0, unlinkedCount: 0, templatesCleared: 0 };
      const stamp = stampNow();
      const deletedSet = new Set<string>();

      set((s) => {
        const current = s.doc.properties[id];
        if (!current) return s;

        const otherVisibleIds = propertyList(s.doc.properties)
          .map((p) => p.id)
          .filter((pid) => pid !== id);

        const nextRows: Record<string, ShotRow> = { ...s.doc.rows };
        const nextDeleted = { ...s.doc.deletedRowIds };
        let deletedCount = 0;
        let unlinkedCount = 0;

        for (const rowId of s.doc.rowIds) {
          const row = nextRows[rowId];
          if (!row || !row.tracks[id]?.on) continue;

          const onOtherVisible = otherVisibleIds.some((oid) => Boolean(row.tracks[oid]?.on));
          const shouldDelete = mode === 'all' || (mode === 'exclusive' && !onOtherVisible);

          if (shouldDelete) {
            const prevStamps = Object.values(row.fieldTimes);
            delete nextRows[rowId];
            nextDeleted[rowId] = ensureNewerStamp(stamp, nextDeleted[rowId], ...prevStamps);
            deletedSet.add(rowId);
            deletedCount++;
          } else {
            let updated = touchLocalField(row, trackPath(id, 'on'), false, stamp);
            const t = trackOf(updated, id);
            if (t.imageHash) updated = touchLocalField(updated, trackPath(id, 'imageHash'), '', stamp);
            if (t.elvisAssetId) {
              updated = touchLocalField(updated, trackPath(id, 'elvisAssetId'), '', stamp);
              updated = touchLocalField(updated, trackPath(id, 'elvisName'), '', stamp);
              updated = touchLocalField(updated, trackPath(id, 'elvisPath'), '', stamp);
            }
            nextRows[rowId] = updated;
            unlinkedCount++;
          }
        }

        // Tombstone every Page Layout template belonging to this property so Elvis sync removes them too.
        const tplPrefix = `${id}::`;
        let nextTemplates = s.doc.slotTemplates ?? {};
        let templatesCleared = 0;
        for (const [key, tpl] of Object.entries(s.doc.slotTemplates ?? {})) {
          if (!key.startsWith(tplPrefix)) continue;
          if (tpl?.imageHash || tpl?.box) {
            if (nextTemplates === (s.doc.slotTemplates ?? {})) nextTemplates = { ...(s.doc.slotTemplates ?? {}) };
            nextTemplates[key] = {
              imageHash: '',
              box: null,
              layerMode: 'background',
              t: ensureNewerStamp(stamp, tpl?.t),
            };
            templatesCleared++;
          }
        }

        const nextNotifications: Record<string, ReviewNotification> = {};
        for (const [nid, n] of Object.entries(s.doc.notifications ?? {})) {
          if (!deletedSet.has(n.rowId) && n.side !== id) nextNotifications[nid] = n;
        }

        const nextProperties = {
          ...s.doc.properties,
          [id]: { ...current, archived: true, t: ensureNewerStamp(stamp, current.t) },
        };

        let nextDoc: TrackerDocument = {
          ...s.doc,
          properties: nextProperties,
          rows: nextRows,
          rowIds: deletedSet.size > 0 ? s.doc.rowIds.filter((rid) => !deletedSet.has(rid)) : s.doc.rowIds,
          deletedRowIds: nextDeleted,
          slotTemplates: nextTemplates,
          notifications: nextNotifications,
        };

        if (Object.keys(s.doc.elvisPreviews).length > 0) {
          let elvisPreviews: TrackerDocument['elvisPreviews'] | null = null;
          for (const assetId of Object.keys(s.doc.elvisPreviews)) {
            if (rowsLinkedTo(nextDoc, assetId).length === 0) {
              elvisPreviews = elvisPreviews ?? { ...s.doc.elvisPreviews };
              delete elvisPreviews[assetId];
            }
          }
          if (elvisPreviews) nextDoc = { ...nextDoc, elvisPreviews };
        }

        nextDoc = pruneUnusedAssets(nextDoc);
        summary = { deletedCount, unlinkedCount, templatesCleared };

        return {
          doc: nextDoc,
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
          selectedRowIds: s.selectedRowIds.filter((rid) => !deletedSet.has(rid)),
          pinnedRowIds: s.pinnedRowIds.filter((rid) => !deletedSet.has(rid)),
          activeRowId: s.activeRowId && deletedSet.has(s.activeRowId) ? null : s.activeRowId,
        };
      });

      const ui = useUiStore.getState();
      if (ui.activePropertyId === id) {
        const nextFirst = propertyList(get().doc.properties)[0]?.id ?? null;
        ui.setActivePropertyId(nextFirst);
      }
      if (ui.focusedShot && (ui.focusedShot.side === id || deletedSet.has(ui.focusedShot.rowId))) {
        ui.setFocusedShot(null);
      }
      if (ui.cropEditTarget && (ui.cropEditTarget.side === id || deletedSet.has(ui.cropEditTarget.rowId))) {
        ui.setCropEditTarget(null);
      }
      if (ui.fullScreenTarget && (ui.fullScreenTarget.side === id || deletedSet.has(ui.fullScreenTarget.rowId))) {
        ui.closeFullScreen();
      }
      if (ui.qcMarkupTarget && (ui.qcMarkupTarget.side === id || deletedSet.has(ui.qcMarkupTarget.rowId))) {
        ui.closeQcMarkup();
      }
      if (ui.notifyExecTarget && (ui.notifyExecTarget.side === id || deletedSet.has(ui.notifyExecTarget.rowId))) {
        ui.closeNotifyExec();
      }

      return summary;
    },

    setSlotTemplate: (side, position, patch, options) =>
      set((s) => {
        const trimmedPos = position.trim();
        if (!side || !trimmedPos) return s;
        const key = slotTemplateKey(side, trimmedPos);
        const current = s.doc.slotTemplates?.[key];
        const stamp = ensureNewerStamp(stampNow(), current?.t);
        const assets = patch.image && !s.doc.assets[patch.image.hash]
          ? { ...s.doc.assets, [patch.image.hash]: patch.image }
          : s.doc.assets;

        const nextTemplate: SlotTemplate = patch.clear
          ? { imageHash: '', box: null, layerMode: 'background', t: stamp }
          : {
              imageHash: patch.image ? patch.image.hash : current?.imageHash ?? '',
              box:
                patch.box !== undefined
                  ? normalizeSlotBox(patch.box)
                  : current?.box ?? null,
              layerMode: patch.layerMode ?? current?.layerMode ?? 'background',
              t: stamp,
            };

        const nextDoc = pruneUnusedAssets({
          ...s.doc,
          assets,
          slotTemplates: { ...(s.doc.slotTemplates ?? {}), [key]: nextTemplate },
        });
        return {
          doc: nextDoc,
          revision: s.revision + 1,
          lastEdit: options?.typing ? { key: `slotTemplate:${key}:box`, at: Date.now() } : uniqueEdit(),
        };
      }),

    renumberPropertyPositions: (side, options) => {
      let summary = { rowsChanged: 0, templatesMoved: 0, createdRowId: null as string | null };
      if (!side) return summary;
      const stamp = stampNow();
      set((s) => {
        const plan = planPositionRenumber(s.doc, side, options);
        if (plan.belowMinErrors.length > 0) return s;

        const blankPos = options.createBlankAt?.trim() ?? '';
        if (plan.rowUpdates.length === 0 && plan.templateMoves.length === 0 && !blankPos) {
          return s;
        }

        const nextRows = { ...s.doc.rows };
        for (const u of plan.rowUpdates) {
          const row = nextRows[u.rowId];
          if (!row) continue;
          nextRows[u.rowId] = touchLocalField(row, trackPath(side, 'position'), u.newPos, stamp);
        }

        // Move slotTemplates cleanly without collisions: collect originals first, tombstone vacated slots, write incoming.
        let nextTemplates = s.doc.slotTemplates ?? {};
        if (plan.templateMoves.length > 0) {
          const original = s.doc.slotTemplates ?? {};
          const incoming = new Map<string, SlotTemplate>();
          for (const mv of plan.templateMoves) {
            const src = original[mv.oldKey];
            if (!src) continue;
            incoming.set(mv.newKey, {
              ...src,
              t: ensureNewerStamp(stamp, src.t, original[mv.newKey]?.t),
            });
          }
          nextTemplates = { ...original };
          for (const mv of plan.templateMoves) {
            if (!incoming.has(mv.oldKey)) {
              nextTemplates[mv.oldKey] = {
                imageHash: '',
                box: null,
                layerMode: 'background',
                t: ensureNewerStamp(stamp, original[mv.oldKey]?.t),
              };
            }
          }
          for (const [newKey, tpl] of incoming.entries()) {
            nextTemplates[newKey] = tpl;
          }
        }

        let nextRowIds = s.doc.rowIds;
        let createdRowId: string | null = null;
        if (blankPos) {
          let blank = makeRow();
          blank = touchRowField(blank, trackPath(side, 'on'), true, stamp);
          blank = touchRowField(blank, trackPath(side, 'selectType'), 'main', stamp);
          blank = touchRowField(blank, trackPath(side, 'position'), blankPos, stamp);
          nextRows[blank.id] = blank;
          nextRowIds = [blank.id, ...s.doc.rowIds];
          createdRowId = blank.id;
        }

        const nextDoc = pruneUnusedAssets({
          ...s.doc,
          rows: nextRows,
          rowIds: nextRowIds,
          slotTemplates: nextTemplates,
        });

        summary = {
          rowsChanged: plan.rowUpdates.length,
          templatesMoved: plan.templateMoves.length,
          createdRowId,
        };
        return {
          doc: nextDoc,
          revision: s.revision + 1,
          lastEdit: uniqueEdit(),
        };
      });
      return summary;
    },

    addWatchlistRule: (rule) =>
      set((s) => {
        const trimmed = rule.trim();
        if (!trimmed) return s;
        const base = Array.isArray(s.doc.watchlistCustom) ? s.doc.watchlistCustom : [];
        if (base.some((r) => r.toLowerCase() === trimmed.toLowerCase())) return s;
        const watchlistCustom = mergeStaffRoster(base, [trimmed]).roster;
        return { doc: { ...s.doc, watchlistCustom }, revision: s.revision + 1, lastEdit: uniqueEdit() };
      }),

    removeWatchlistRule: (rule) =>
      set((s) => {
        const trimmed = rule.trim().toLowerCase();
        const base = Array.isArray(s.doc.watchlistCustom) ? s.doc.watchlistCustom : [];
        const watchlistCustom = base.filter((r) => r.toLowerCase() !== trimmed);
        if (watchlistCustom.length === base.length) return s;
        return { doc: { ...s.doc, watchlistCustom }, revision: s.revision + 1, lastEdit: uniqueEdit() };
      }),

    setFilters: (patch) => set((s) => ({ filters: { ...s.filters, ...patch }, pinnedRowIds: [] })),
    resetFilters: () => set({ filters: { ...defaultFilters }, pinnedRowIds: [] }),
    setView: (view) => set({ view, pinnedRowIds: [] }),
    setGridZoom: (zoom) => set({ gridZoom: Math.max(0.6, Math.min(1.8, zoom)) }),

    select: (rowIds) => set({ selectedRowIds: [...rowIds] }),
    toggleSelect: (rowId) =>
      set((s) => ({
        selectedRowIds: s.selectedRowIds.includes(rowId)
          ? s.selectedRowIds.filter((id) => id !== rowId)
          : [...s.selectedRowIds, rowId],
      })),
    clearSelection: () => set({ selectedRowIds: [] }),
    openRow: (rowId) =>
      set((s) => ({
        activeRowId: rowId,
        view: rowId && (s.view === 'overview' || s.view === 'analytics') ? 'layout' : s.view,
      })),
  };
});
