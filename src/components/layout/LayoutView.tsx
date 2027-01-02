import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUpDown,
  Bell,
  CheckSquare,
  Columns2,
  Crop as CropIcon,
  ImagePlus,
  LayoutTemplate,
  Maximize2,
  PenTool,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import {
  activeSides,
  layoutSlots,
  openConcerns,
  qcMarkupProgress,
  sideStatusLabel,
} from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import {
  MAX_CROP_ZOOM,
  STAGE_LABELS,
  effectiveElvisAsset,
  effectiveImageHash,
  hasCustomPropertyAsset,
  hasDistinctPropertyAssets,
  slotTemplateKey,
  stagePath,
  trackOf,
  trackPath,
  type AssetMeta,
  type Crop,
  type PipelineStage,
  type PropertyDef,
  type ShotRow,
  type ShotType,
  type SlotTemplateLayerMode,
} from '@/state/schema';
import { stampTime } from '@/lib/format';
import { parsePositionNumber } from '@/lib/renumber';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
import { BatchBar } from '@/components/grid/BatchBar';
import { useFileImport } from '@/components/grid/useFileImport';
import { ElvisLink } from '@/components/inspector/ElvisLink';
import {
  CompositePageFrame,
  NO_CROP,
  SlotPagePreview,
  placement,
  shotOutlineStatus,
  type ShotOutlineId,
} from './SlotPagePreview';

/**
 * The Layout workspace — the main default view of PhotoTrack.
 *
 * One property at a time, slot by slot (Spread 1, Slide 2, …):
 * - Property bar includes "+ Property" so users can add Photo Drill, extra Magazines, etc.
 * - Built-in Layout Search finds shots by shot #, slide/spread #, notes, or retoucher
 *   and highlights matches in other properties too.
 * - Left column: Spread/Slide label + Page Layout Preview (BG layer or alpha PNG overlay)
 *   with a user-defined replaceable photo box so every Select and Alt previews inside the real page.
 * - Middle & Right: Main Select + Alt Shots ("+ Add Alt" on the slot line is the sole way to add Alts).
 * - Shared shots across 2+ properties can hold separate retouched assets/Elvis links per property
 *   while showing cross-property pills and a live Property Previews verification strip.
 * - Click any card to edit in-place right on the card (no sidebar), or press Spacebar for full screen.
 */

type Size = 's' | 'm' | 'l';
type Shape = 'original' | 'landscape' | 'portrait' | 'square';
type CardRenderMode = 'layout' | 'photo';
type OutlineFilter = 'all' | Exclude<ShotOutlineId, 'none'>;

const SIZES: Record<Size, { label: string; main: number }> = {
  s: { label: 'S', main: 250 },
  m: { label: 'M', main: 340 },
  l: { label: 'L', main: 460 },
};
const SHAPES: Record<Shape, { label: string; ratio: number | null }> = {
  original: { label: 'Original', ratio: null },
  landscape: { label: '3:2', ratio: 3 / 2 },
  portrait: { label: '2:3', ratio: 2 / 3 },
  square: { label: '1:1', ratio: 1 },
};
const ALT_SCALE = 0.76;
const CROP_PRESETS = [1, 1.25, 1.5, 2, 3];

/** Module-level drag payload so dragOver can inspect the dragged card across browsers. */
let activeLayoutDrag: { rowId: string; propId: string; position: string; kind: 'main' | 'alt' } | null = null;

function usePref<T extends string>(key: string, fallback: T, allowed: readonly string[]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(`phototrack.layout.${key}`);
      return v && allowed.includes(v) ? (v as T) : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(`phototrack.layout.${key}`, v);
    } catch {
      /* private mode */
    }
  };
  return [value, set];
}

/** Check whether a shot in a given property matches a Layout search query (supports space-separated tokens). */
export function matchesLayoutSearch(
  row: ShotRow,
  side: string,
  assets: Record<string, AssetMeta>,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const track = trackOf(row, side);
  const imgHash = effectiveImageHash(row, side);
  const asset = imgHash ? assets[imgHash] : undefined;
  const elvis = effectiveElvisAsset(row, side);
  const haystack = [
    row.shotNum,
    row.elvisName,
    elvis.name,
    asset?.fileName ?? '',
    track.position,
    track.retoucher,
    row.notes,
    track.qcRejectNotes,
    track.officeRejectNotes,
  ]
    .join(' ')
    .toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => haystack.includes(tok));
}

export function LayoutView() {
  const doc = useTrackerStore((s) => s.doc);
  const retoucherFilter = useTrackerStore((s) => s.filters.retoucher);
  const setFilters = useTrackerStore((s) => s.setFilters);
  const activeRowId = useTrackerStore((s) => s.activeRowId);
  const openRow = useTrackerStore((s) => s.openRow);
  const selectedRowIds = useTrackerStore(useShallow((s) => s.selectedRowIds));
  const selectRows = useTrackerStore((s) => s.select);
  const toggleSelect = useTrackerStore((s) => s.toggleSelect);
  const clearSelection = useTrackerStore((s) => s.clearSelection);
  const storeActivePropId = useUiStore((s) => s.activePropertyId);
  const focusedShot = useUiStore((s) => s.focusedShot);
  const cropEditTarget = useUiStore((s) => s.cropEditTarget);
  const openProperties = useUiStore((s) => s.openProperties);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const { promptAndImportFiles, duplicateAndPickPhoto } = useFileImport();

  const [chosen, setChosen] = usePref<string>('property', properties[0]?.id ?? '', properties.map((p) => p.id));
  const [size, setSize] = usePref<Size>('size', 'm', Object.keys(SIZES));
  const [shape, setShape] = usePref<Shape>('shape', 'original', Object.keys(SHAPES));
  const [cardMode, setCardMode] = usePref<CardRenderMode>('cardMode', 'layout', ['layout', 'photo']);
  const [outlineFilter, setOutlineFilter] = useState<OutlineFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [hoveredSlotRow, setHoveredSlotRow] = useState<Record<string, string | null>>({});
  const [dropSlotKey, setDropSlotKey] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const lastSelectedRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isSelecting = selectMode || selectedRowIds.length > 0;
  const selectedSet = useMemo(() => new Set(selectedRowIds), [selectedRowIds]);

  // Sync property selection if Overview, TopBar, PropertiesDialog, or ImportPhotosModal switches activePropertyId.
  useEffect(() => {
    if (storeActivePropId && properties.some((p) => p.id === storeActivePropId) && storeActivePropId !== chosen) {
      setChosen(storeActivePropId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeActivePropId, properties]);

  const prop = properties.find((p) => p.id === chosen) ?? properties[0];

  useEffect(() => {
    if (prop?.id && useUiStore.getState().activePropertyId !== prop.id) {
      useUiStore.getState().setActivePropertyId(prop.id);
    }
  }, [prop?.id]);

  // Whenever a shot or Alt drops into a slot that has a Page Layout template, ensure Page Layout mode is active.
  useEffect(() => {
    if (!cropEditTarget || !prop || cropEditTarget.side !== prop.id || cardMode === 'layout') return;
    const row = doc.rows[cropEditTarget.rowId];
    if (!row) return;
    const pos = trackOf(row, prop.id).position.trim();
    const tpl = pos ? doc.slotTemplates?.[slotTemplateKey(prop.id, pos)] : undefined;
    if (tpl?.imageHash && doc.assets[tpl.imageHash] && tpl.box) {
      setCardMode('layout');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cropEditTarget, prop?.id]);

  // ⌘F / Ctrl+F focuses the Layout search box cleanly when no modal is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        const ui = useUiStore.getState();
        if (
          ui.fullScreenTarget ||
          ui.qcMarkupTarget ||
          ui.propertiesOpen ||
          ui.pendingPhotoImport ||
          ui.renumberTarget ||
          ui.restorePointsOpen ||
          ui.bulkCleanupOpen ||
          ui.printLayoutOpen
        ) {
          return;
        }
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape' && selectMode && useTrackerStore.getState().selectedRowIds.length === 0) {
        setSelectMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode]);

  // Clear local slot drop highlight reliably on any drop or dragend anywhere in the window.
  useEffect(() => {
    const clear = () => setDropSlotKey(null);
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear, true);
    return () => {
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear, true);
    };
  }, []);

  const allSlots = useMemo(
    () => (prop ? layoutSlots(doc, prop.id, retoucherFilter) : []),
    [doc, prop, retoucherFilter],
  );

  // Existing slot names for autocomplete inside card inline editors
  const existingPositions = useMemo(() => {
    const out: string[] = [];
    for (const s of allSlots) {
      if (s.position) out.push(s.position);
    }
    return out;
  }, [allSlots]);

  // Status outline counts across this property for the interactive legend/filter bar
  const outlineCounts = useMemo(() => {
    const counts: Record<Exclude<ShotOutlineId, 'none'>, number> = {
      'qc-ok': 0,
      'final-ok': 0,
      reject: 0,
      reqc: 0,
    };
    if (!prop) return counts;
    for (const sl of allSlots) {
      for (const id of [...sl.mains, ...sl.alts]) {
        const row = doc.rows[id];
        if (!row) continue;
        const st = shotOutlineStatus(row, prop.id).id;
        if (st !== 'none') counts[st]++;
      }
    }
    return counts;
  }, [allSlots, doc.rows, prop]);

  // Apply outline filter AND Layout shot search query
  const trimmedSearch = searchQuery.trim();
  const slots = useMemo(() => {
    if (!prop) return [];
    if (outlineFilter === 'all' && !trimmedSearch) return allSlots;
    const match = (id: string) => {
      const r = doc.rows[id];
      if (!r) return false;
      if (outlineFilter !== 'all' && shotOutlineStatus(r, prop.id).id !== outlineFilter) return false;
      if (trimmedSearch && !matchesLayoutSearch(r, prop.id, doc.assets, trimmedSearch)) return false;
      return true;
    };
    return allSlots
      .map((sl) => ({
        position: sl.position,
        mains: sl.mains.filter(match),
        alts: sl.alts.filter(match),
      }))
      .filter((sl) => sl.mains.length > 0 || sl.alts.length > 0);
  }, [allSlots, doc.rows, doc.assets, prop, outlineFilter, trimmedSearch]);

  // Publish currently visible Layout card order so Spacebar always opens a visible shot on the active tab
  const visibleRowIds = useMemo(
    () => slots.flatMap((sl) => [...sl.mains, ...sl.alts]),
    [slots],
  );
  useEffect(() => {
    useUiStore.getState().setLayoutVisibleIds(visibleRowIds);
  }, [visibleRowIds]);
  useEffect(
    () => () => {
      useUiStore.getState().setLayoutVisibleIds(null);
    },
    [],
  );

  // When searching, also count matches in OTHER properties so users can jump straight to a shot on another tab
  const otherPropertyMatches = useMemo(() => {
    if (!trimmedSearch || !prop) return [];
    const results: Array<{ prop: PropertyDef; count: number }> = [];
    for (const other of properties) {
      if (other.id === prop.id) continue;
      let count = 0;
      for (const id of doc.rowIds) {
        const r = doc.rows[id];
        if (!r || !r.tracks[other.id]?.on) continue;
        if (matchesLayoutSearch(r, other.id, doc.assets, trimmedSearch)) count++;
      }
      if (count > 0) results.push({ prop: other, count });
    }
    return results;
  }, [trimmedSearch, prop, properties, doc.rowIds, doc.rows, doc.assets]);

  // Check whether any slot in this property currently has a page layout template with a box
  const hasAnyTemplate = useMemo(() => {
    if (!prop) return false;
    return allSlots.some((sl) => {
      if (!sl.position) return false;
      const tpl = doc.slotTemplates?.[slotTemplateKey(prop.id, sl.position)];
      return Boolean(tpl?.imageHash && doc.assets[tpl.imageHash] && tpl.box);
    });
  }, [allSlots, doc.slotTemplates, doc.assets, prop]);

  if (!prop) {
    return (
      <div className="empty-state">
        <p className="muted">No active properties yet.</p>
        <button type="button" className="btn btn-primary" onClick={openProperties}>
          + Add Property
        </button>
      </div>
    );
  }

  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const isMyShotsActive =
    Boolean(myStaffName) &&
    (retoucherFilter === 'mine' || retoucherFilter.trim().toLowerCase() === myStaffName.toLowerCase());

  const main = SIZES[size].main;
  const frame = { main, alt: Math.round(main * ALT_SCALE), ratio: SHAPES[shape].ratio };
  const placed = allSlots.filter((s) => s.position);
  const totalMains = allSlots.reduce((n, s) => n + s.mains.length, 0);
  const totalAlts = allSlots.reduce((n, s) => n + s.alts.length, 0);
  const totalShots = totalMains + totalAlts;
  const shownShots = slots.reduce((n, s) => n + s.mains.length + s.alts.length, 0);

  const selectProp = (id: string) => {
    setChosen(id);
    const ui = useUiStore.getState();
    ui.setActivePropertyId(id);
    ui.setCropEditTarget(null);
    setHoveredSlotRow({});
    setOutlineFilter('all');
    if (selectedRowIds.length > 0) clearSelection();
    setSelectMode(false);
    lastSelectedRef.current = null;
    if (activeRowId && doc.rows[activeRowId]?.tracks[id]?.on) {
      ui.setFocusedShot({ rowId: activeRowId, side: id });
    } else {
      if (activeRowId) openRow(null);
      ui.setFocusedShot(null);
    }
  };

  const handleCardToggleSelect = (rowId: string, shiftKey: boolean) => {
    if (activeRowId) openRow(null);
    if (!selectMode) setSelectMode(true);
    if (shiftKey && lastSelectedRef.current && lastSelectedRef.current !== rowId) {
      const a = visibleRowIds.indexOf(lastSelectedRef.current);
      const b = visibleRowIds.indexOf(rowId);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const merged = new Set(selectedRowIds);
        for (let i = lo; i <= hi; i++) merged.add(visibleRowIds[i]);
        selectRows([...merged]);
        lastSelectedRef.current = rowId;
        return;
      }
    }
    toggleSelect(rowId);
    lastSelectedRef.current = rowId;
  };

  const toggleSlotSelection = (slotRowIds: string[]) => {
    if (slotRowIds.length === 0) return;
    if (!selectMode) setSelectMode(true);
    const allIn = slotRowIds.every((id) => selectedSet.has(id));
    if (allIn) {
      const remove = new Set(slotRowIds);
      selectRows(selectedRowIds.filter((id) => !remove.has(id)));
    } else {
      selectRows([...new Set([...selectedRowIds, ...slotRowIds])]);
    }
  };

  const jumpToShotOnProperty = (targetPropId: string, targetRowId: string) => {
    setChosen(targetPropId);
    const ui = useUiStore.getState();
    ui.setActivePropertyId(targetPropId);
    ui.setCropEditTarget(null);
    ui.setFocusedShot({ rowId: targetRowId, side: targetPropId });
    setHoveredSlotRow({});
    setOutlineFilter('all');
    openRow(targetRowId);
  };

  return (
    <div className="view-col">
      <div className="layout-bar no-print">
        <div className="layout-props">
          {properties.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`prop-toggle ${p.id === prop.id ? 'prop-toggle-on' : ''}`}
              style={propertyStyle(p.color) as CSSProperties}
              onClick={() => selectProp(p.id)}
            >
              {p.name}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-sm btn-ghost layout-add-prop-btn"
            onClick={openProperties}
            title="Add or manage properties (e.g. Photo Drill, another Magazine, Website)"
          >
            <Plus size={12} strokeWidth={2.4} />
            <span>Property</span>
          </button>
        </div>

        {/* Fast Shot # / Slide / Notes Search on Layout */}
        <div className={`layout-search-wrap ${trimmedSearch ? 'has-query' : ''}`}>
          <Search size={13} className="layout-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="field field-sm layout-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.stopPropagation();
                setSearchQuery('');
              }
            }}
            placeholder="Search shot #, slide…"
            aria-label="Search shots in Layout"
            title="Search by shot number, slide/spread, retoucher, or notes (⌘F)"
          />
          {searchQuery && (
            <button
              type="button"
              className="layout-search-clear"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              title="Clear search"
              aria-label="Clear search"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* Status outline legend & quick filter */}
        <div className="layout-outline-legend" role="group" aria-label="Status outline filter">
          <button
            type="button"
            className={`outline-chip outline-chip-qc-ok ${outlineFilter === 'qc-ok' ? 'is-active' : ''}`}
            onClick={() => setOutlineFilter((f) => (f === 'qc-ok' ? 'all' : 'qc-ok'))}
            title="Bright cyan outline = QC OK (click to filter)"
          >
            <span className="outline-dot" />
            <span>QC OK</span>
            {outlineCounts['qc-ok'] > 0 && <b>{outlineCounts['qc-ok']}</b>}
          </button>
          <button
            type="button"
            className={`outline-chip outline-chip-final-ok ${outlineFilter === 'final-ok' ? 'is-active' : ''}`}
            onClick={() => setOutlineFilter((f) => (f === 'final-ok' ? 'all' : 'final-ok'))}
            title="Bright green outline = Final OK / Approved (click to filter)"
          >
            <span className="outline-dot" />
            <span>Final OK</span>
            {outlineCounts['final-ok'] > 0 && <b>{outlineCounts['final-ok']}</b>}
          </button>
          <button
            type="button"
            className={`outline-chip outline-chip-reject ${outlineFilter === 'reject' ? 'is-active' : ''}`}
            onClick={() => setOutlineFilter((f) => (f === 'reject' ? 'all' : 'reject'))}
            title="Bold red outline = QC Reject or Disapproved (click to filter)"
          >
            <span className="outline-dot" />
            <span>Reject</span>
            {outlineCounts.reject > 0 && <b>{outlineCounts.reject}</b>}
          </button>
          {outlineCounts.reqc > 0 && (
            <button
              type="button"
              className={`outline-chip outline-chip-reqc ${outlineFilter === 'reqc' ? 'is-active' : ''}`}
              onClick={() => setOutlineFilter((f) => (f === 'reqc' ? 'all' : 'reqc'))}
              title="Amber outline = Ready for Re-QC (click to filter)"
            >
              <span className="outline-dot" />
              <span>Re-QC</span>
              <b>{outlineCounts.reqc}</b>
            </button>
          )}
        </div>

        <span className="spacer" />

        <select
          className={`field field-select ${retoucherFilter !== 'all' ? 'field-active' : ''}`}
          value={retoucherFilter}
          onChange={(e) => setFilters({ retoucher: e.target.value })}
          title="Filter layout by assigned retoucher"
        >
          <option value="all">All retouchers</option>
          {myStaffName && <option value="mine">My shots ({myStaffName})</option>}
          <option value="unassigned">Unassigned retoucher</option>
          {retouchers.length > 0 && (
            <optgroup label="Production staff">
              {retouchers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        {myStaffName && (
          <button
            type="button"
            className={`btn btn-sm ${isMyShotsActive ? 'btn-primary' : ''}`}
            onClick={() => setFilters({ retoucher: isMyShotsActive ? 'all' : 'mine' })}
            title={`Show only shots assigned to ${myStaffName}`}
          >
            My Shots
          </button>
        )}

        {hasAnyTemplate && (
          <div className="segmented segmented-sm" title="Show shots dropped inside each slot's page layout or as plain photos">
            <button
              type="button"
              className={cardMode === 'layout' ? 'seg-active' : ''}
              onClick={() => setCardMode('layout')}
            >
              <LayoutTemplate size={12} /> Page Layout
            </button>
            <button
              type="button"
              className={cardMode === 'photo' ? 'seg-active' : ''}
              onClick={() => setCardMode('photo')}
            >
              Photo Only
            </button>
          </div>
        )}

        <div className="segmented segmented-sm" title="Frame shape (when showing plain photos)">
          {(Object.keys(SHAPES) as Shape[]).map((k) => (
            <button key={k} type="button" className={shape === k ? 'seg-active' : ''} onClick={() => setShape(k)}>
              {SHAPES[k].label}
            </button>
          ))}
        </div>

        <div className="segmented segmented-sm" title="Picture size">
          {(Object.keys(SIZES) as Size[]).map((k) => (
            <button key={k} type="button" className={size === k ? 'seg-active' : ''} onClick={() => setSize(k)}>
              {SIZES[k].label}
            </button>
          ))}
        </div>

        <span className="muted small">
          {trimmedSearch || outlineFilter !== 'all'
            ? `${shownShots} of ${totalShots} shown`
            : `${totalMains} sel · ${totalAlts} alt · ${placed.length} ${prop.positionLabel.replace(/\s*#$/, '').toLowerCase() || 'slot'}${placed.length === 1 ? '' : 's'}`}
        </span>
      </div>

      <div className="layout-scroll">
        <div className="layout-page" style={propertyStyle(prop.color) as CSSProperties}>
          <header className="layout-head">
            <div className="layout-head-left">
              <h1>{prop.name} — layout</h1>
              <span className="muted small no-print">
                Click any photo to edit in-place · Press <kbd>Space</kbd> for full screen · Drop photos anywhere
              </span>
            </div>
            <div className="layout-head-right">
              {totalShots > 0 && (
                <>
                  <button
                    type="button"
                    className={`btn btn-sm no-print ${isSelecting ? 'btn-primary' : ''}`}
                    onClick={() => {
                      if (isSelecting) {
                        clearSelection();
                        setSelectMode(false);
                      } else {
                        if (activeRowId) openRow(null);
                        setSelectMode(true);
                      }
                    }}
                    title="Select multiple photos (or Shift+Click a range) to bulk edit or delete"
                  >
                    <CheckSquare size={12} />
                    <span>{selectedRowIds.length > 0 ? `Select (${selectedRowIds.length})` : isSelecting ? 'Selecting…' : 'Select'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost no-print"
                    onClick={() => useUiStore.getState().openBulkCleanup()}
                    title="Bulk remove photos by import wave, property, unplaced status, or shot # prefix"
                  >
                    <Trash2 size={12} />
                    <span>Clean Up…</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm no-print"
                    onClick={() => useUiStore.getState().openPrintLayout(prop.id)}
                    title={`Print ${prop.name} photos, shot numbers, ${prop.positionLabel.replace(/\s*#$/, '').toLowerCase()}s & Alts — scaled to your chosen images per page (⌘P)`}
                  >
                    <Printer size={12} />
                    <span>Print…</span>
                  </button>
                </>
              )}
              {placed.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm layout-renumber-btn no-print"
                  onClick={() => useUiStore.getState().openRenumber({ side: prop.id })}
                  title={`Shift all ${prop.positionLabel.replace(/\s*#$/, '').toLowerCase()} numbers (+1, -1, etc.) or close gaps in one click`}
                >
                  <ArrowUpDown size={12} />
                  <span>Shift / Renumber…</span>
                </button>
              )}
              <span className="layout-legend">
                <span className="select-badge select-badge-main">Main Selects ({totalMains})</span>
                <span className="select-badge select-badge-alt">Alt Shots ({totalAlts})</span>
              </span>
            </div>
          </header>

          {/* Cross-property search hits banner */}
          {trimmedSearch && otherPropertyMatches.length > 0 && (
            <div className="layout-cross-search-bar no-print">
              <span className="muted small">
                Matches for <strong>“{trimmedSearch}”</strong> in other properties:
              </span>
              {otherPropertyMatches.map(({ prop: otherProp, count }) => (
                <button
                  key={otherProp.id}
                  type="button"
                  className="prop-toggle lc-mini-prop prop-toggle-on"
                  style={propertyStyle(otherProp.color) as CSSProperties}
                  onClick={() => selectProp(otherProp.id)}
                >
                  {otherProp.name} ({count})
                </button>
              ))}
            </div>
          )}

          {totalShots === 0 ? (
            <div className="muted center layout-empty">
              {retoucherFilter !== 'all' ? (
                <div className="layout-empty-filter">
                  <p>
                    No shots in {prop.name} match the retoucher filter{' '}
                    <strong>{retoucherFilter === 'mine' ? myStaffName || 'My Shots' : retoucherFilter}</strong>.
                  </p>
                  <button type="button" className="btn btn-sm" onClick={() => setFilters({ retoucher: 'all' })}>
                    Show all retouchers
                  </button>
                </div>
              ) : (
                <div className="layout-empty-filter">
                  <p>
                    No shots run in {prop.name} yet — drop photos right onto this page, or click{' '}
                    <strong>+ New Shot</strong> / <strong>Photos</strong> in the top bar.
                  </p>
                </div>
              )}
            </div>
          ) : shownShots === 0 ? (
            <div className="muted center layout-empty">
              <div className="layout-empty-filter">
                <p>
                  {trimmedSearch
                    ? `No shots in ${prop.name} match “${trimmedSearch}”.`
                    : `No shots in ${prop.name} match that status filter.`}
                </p>
                <div className="row-gap center">
                  {trimmedSearch && (
                    <button type="button" className="btn btn-sm" onClick={() => setSearchQuery('')}>
                      Clear search
                    </button>
                  )}
                  {outlineFilter !== 'all' && (
                    <button type="button" className="btn btn-sm" onClick={() => setOutlineFilter('all')}>
                      Show all statuses
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            slots.map((slot) => {
              const slotKey = slot.position || '__unplaced__';
              const posLen = slot.position.length;
              const numSizeClass = posLen > 18 ? 'slot-num-xlong' : posLen > 5 ? 'slot-num-long' : '';
              const parsedSlotNum = slot.position ? parsePositionNumber(slot.position) : null;
              const leadRowId = slot.mains[0] ?? slot.alts[0] ?? null;
              const slotRowIds = [...slot.mains, ...slot.alts];

              const hoveredId = hoveredSlotRow[slotKey];
              const focusedInSlot =
                (activeRowId && slotRowIds.includes(activeRowId) ? activeRowId : null) ??
                (focusedShot && focusedShot.side === prop.id && slotRowIds.includes(focusedShot.rowId)
                  ? focusedShot.rowId
                  : null);
              const previewRowId =
                (hoveredId && slotRowIds.includes(hoveredId) ? hoveredId : null) ??
                focusedInSlot ??
                leadRowId;
              const previewAltIndex = previewRowId ? slot.alts.indexOf(previewRowId) : -1;
              const previewLabel = previewRowId
                ? previewAltIndex >= 0
                  ? slot.alts.length > 1
                    ? `Alt #${previewAltIndex + 1}`
                    : 'Alt'
                  : 'Select'
                : undefined;

              const slotTpl = slot.position ? doc.slotTemplates?.[slotTemplateKey(prop.id, slot.position)] : undefined;
              const slotBgAsset = slotTpl?.imageHash ? doc.assets[slotTpl.imageHash] : undefined;
              const useCompositeCards = Boolean(cardMode === 'layout' && slotBgAsset && slotTpl?.box);

              return (
                <section
                  key={slotKey}
                  className={`layout-slot ${slot.position ? '' : 'layout-slot-unplaced'} ${dropSlotKey === slotKey ? 'layout-slot-drop' : ''}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) {
                      e.preventDefault();
                      if (dropSlotKey !== slotKey) setDropSlotKey(slotKey);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      if (dropSlotKey === slotKey) setDropSlotKey(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setDropSlotKey(null);
                      promptAndImportFiles(e.dataTransfer.files, {
                        propIds: [prop.id],
                        position: slot.position,
                      });
                    }
                  }}
                >
                  <div className="slot-label">
                    {slot.position ? (
                      <>
                        <span className="slot-kind">{prop.positionLabel.replace(/\s*#$/, '')}</span>
                        <span className={`slot-num ${numSizeClass}`} title={slot.position}>
                          {slot.position}
                        </span>
                        <span className="muted small">
                          {slot.mains.length} sel · {slot.alts.length} alt
                        </span>
                        {isSelecting && slotRowIds.length > 0 && (
                          <button
                            type="button"
                            className={`slot-select-btn no-print ${slotRowIds.every((id) => selectedSet.has(id)) ? 'is-all' : ''}`}
                            onClick={() => toggleSlotSelection(slotRowIds)}
                            title={`Select or deselect all ${slotRowIds.length} shot(s) in this slot`}
                          >
                            {slotRowIds.every((id) => selectedSet.has(id))
                              ? `✓ Slot selected (${slotRowIds.length})`
                              : `Select slot (${slotRowIds.length})`}
                          </button>
                        )}
                        {parsedSlotNum && (
                          <button
                            type="button"
                            className="slot-insert-before-btn no-print"
                            onClick={() =>
                              useUiStore.getState().openRenumber({
                                side: prop.id,
                                initialFrom: parsedSlotNum.primary,
                                initialDelta: 1,
                                initialCreateBlank: true,
                              })
                            }
                            title={`Insert a new ${prop.positionLabel.replace(/\s*#$/, '').toLowerCase()} here and shift ${slot.position}+ up by +1`}
                          >
                            + Insert before
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="slot-kind">Not placed yet</span>
                        <span className="muted small">No {prop.positionLabel.toLowerCase()} set</span>
                        {isSelecting && slotRowIds.length > 0 && (
                          <button
                            type="button"
                            className={`slot-select-btn no-print ${slotRowIds.every((id) => selectedSet.has(id)) ? 'is-all' : ''}`}
                            onClick={() => toggleSlotSelection(slotRowIds)}
                          >
                            {slotRowIds.every((id) => selectedSet.has(id))
                              ? `✓ All unplaced (${slotRowIds.length})`
                              : `Select all unplaced (${slotRowIds.length})`}
                          </button>
                        )}
                      </>
                    )}

                    {/* Page Layout Preview directly under the Spread / Slide heading */}
                    <SlotPagePreview
                      prop={prop}
                      position={slot.position}
                      previewRowId={previewRowId}
                      previewLabel={previewLabel}
                    />
                  </div>

                  <div className="slot-mains">
                    <div className="slot-col-header">
                      <span className="select-badge select-badge-main">SELECT</span>
                      {slot.mains.length > 1 && <span className="muted small">{slot.mains.length} selects</span>}
                    </div>
                    <div className="slot-cards-row">
                      {slot.mains.length === 0 ? (
                        <div className="slot-missing" style={{ width: frame.main, aspectRatio: String(frame.ratio ?? 3 / 2) }}>
                          No main select chosen
                        </div>
                      ) : (
                        slot.mains.map((id, idx) => (
                          <LayoutCard
                            key={id}
                            rowId={id}
                            prop={prop}
                            width={frame.main}
                            ratio={frame.ratio}
                            kind="main"
                            slotPosition={slot.position}
                            siblingIds={slot.mains}
                            siblingIndex={idx}
                            slotMainIds={slot.mains}
                            existingPositions={existingPositions}
                            useComposite={useCompositeCards}
                            slotBgAsset={slotBgAsset}
                            slotBox={slotTpl?.box ?? null}
                            slotLayerMode={slotTpl?.layerMode ?? 'background'}
                            selectMode={isSelecting}
                            isSelected={selectedSet.has(id)}
                            onToggleSelect={handleCardToggleSelect}
                            onJumpToProperty={jumpToShotOnProperty}
                            onHoverChange={(hovering) =>
                              setHoveredSlotRow((prev) => ({ ...prev, [slotKey]: hovering ? id : null }))
                            }
                          />
                        ))
                      )}
                    </div>
                  </div>

                  <div className="slot-alts">
                    <div className="slot-col-header">
                      <span className="select-badge select-badge-alt">ALT SHOTS</span>
                      {slot.alts.length > 0 && (
                        <span className="muted small">
                          {slot.alts.length} backup{slot.alts.length === 1 ? '' : 's'}
                          {slot.alts.length > 1 ? ' · drag or ← →' : ''}
                        </span>
                      )}
                      {leadRowId && (
                        <button
                          type="button"
                          className="btn btn-sm slot-add-alt-btn no-print"
                          onClick={() => duplicateAndPickPhoto(leadRowId, prop.id)}
                          title="Add an Alt shot on this line and pick its photo"
                        >
                          + Add Alt
                        </button>
                      )}
                    </div>
                    <div className="slot-cards-row">
                      {slot.alts.length === 0 ? (
                        <span className="muted small slot-noalts">No alt shots yet — click + Add Alt on this line</span>
                      ) : (
                        slot.alts.map((id, idx) => (
                          <LayoutCard
                            key={id}
                            rowId={id}
                            prop={prop}
                            width={frame.alt}
                            ratio={frame.ratio}
                            kind="alt"
                            slotPosition={slot.position}
                            siblingIds={slot.alts}
                            siblingIndex={idx}
                            slotMainIds={slot.mains}
                            existingPositions={existingPositions}
                            useComposite={useCompositeCards}
                            slotBgAsset={slotBgAsset}
                            slotBox={slotTpl?.box ?? null}
                            slotLayerMode={slotTpl?.layerMode ?? 'background'}
                            selectMode={isSelecting}
                            isSelected={selectedSet.has(id)}
                            onToggleSelect={handleCardToggleSelect}
                            onJumpToProperty={jumpToShotOnProperty}
                            onHoverChange={(hovering) =>
                              setHoveredSlotRow((prev) => ({ ...prev, [slotKey]: hovering ? id : null }))
                            }
                          />
                        ))
                      )}
                    </div>
                  </div>
                </section>
              );
            })
          )}
        </div>
      </div>

      <BatchBar
        activeProp={prop}
        visibleIds={visibleRowIds}
        selectMode={selectMode}
        onExitSelectMode={() => setSelectMode(false)}
        onOpenCleanup={() => useUiStore.getState().openBulkCleanup()}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function LayoutCardImpl({
  rowId,
  prop,
  width,
  ratio,
  kind,
  slotPosition,
  siblingIds,
  siblingIndex,
  slotMainIds,
  existingPositions,
  useComposite,
  slotBgAsset,
  slotBox,
  slotLayerMode,
  selectMode,
  isSelected,
  onToggleSelect,
  onJumpToProperty,
  onHoverChange,
}: {
  rowId: string;
  prop: PropertyDef;
  width: number;
  ratio: number | null;
  kind: 'main' | 'alt';
  slotPosition: string;
  siblingIds: string[];
  siblingIndex: number;
  slotMainIds: string[];
  existingPositions: string[];
  useComposite: boolean;
  slotBgAsset?: AssetMeta;
  slotBox: { x: number; y: number; w: number; h: number } | null;
  slotLayerMode: SlotTemplateLayerMode;
  selectMode: boolean;
  isSelected: boolean;
  onToggleSelect: (rowId: string, shiftKey: boolean) => void;
  onJumpToProperty: (propId: string, rowId: string) => void;
  onHoverChange: (hovering: boolean) => void;
}) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const allAssets = useTrackerStore((s) => s.doc.assets);
  const expanded = useTrackerStore((s) => s.activeRowId === rowId);
  const isFocused = useUiStore((s) => s.focusedShot?.rowId === rowId && s.focusedShot?.side === prop.id);
  const cropEditing = useUiStore((s) => s.cropEditTarget?.rowId === rowId && s.cropEditTarget?.side === prop.id);
  const setCropEditTarget = useUiStore((s) => s.setCropEditTarget);
  const openProperties = useUiStore((s) => s.openProperties);
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const clearTrackImage = useTrackerStore((s) => s.clearTrackImage);
  const moveRowAmongSiblings = useTrackerStore((s) => s.moveRowAmongSiblings);
  const reorderRow = useTrackerStore((s) => s.reorderRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const deleteRows = useTrackerStore((s) => s.deleteRows);

  const identity = useIdentity();
  const properties = useProperties();
  const retouchers = useRetouchers();
  const { importInto } = useFileImport();

  const setCropEditing = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(cropEditing) : next;
    if (resolved) {
      useUiStore.getState().setFocusedShot({ rowId, side: prop.id });
    }
    setCropEditTarget(resolved ? { rowId, side: prop.id } : null);
  };

  const [loadedDim, setLoadedDim] = useState<{ w: number; h: number } | null>(null);
  const [liveCropUi, setLiveCropUi] = useState<Crop | null>(null);
  const [dragTarget, setDragTarget] = useState<'before' | 'after' | null>(null);
  const [fileDropOver, setFileDropOver] = useState(false);
  const [showElvisInline, setShowElvisInline] = useState(false);

  const cardRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const sharedPhotoRef = useRef<HTMLInputElement>(null);
  const propPhotoRef = useRef<HTMLInputElement>(null);
  const live = useRef<Crop | null>(null);
  const drag = useRef<{ x: number; y: number; start: Crop } | null>(null);

  const effectiveHash = row ? effectiveImageHash(row, prop.id) : null;
  const asset = effectiveHash ? allAssets[effectiveHash] : undefined;
  const saved = row ? trackOf(row, prop.id).crop : null;
  const posKey = `${rowId}::${prop.id}`;
  const [posEdit, setPosEdit] = useState<{ key: string; value: string; dirty: boolean }>({
    key: posKey,
    value: '',
    dirty: false,
  });
  const posEditRef = useRef(posEdit);
  posEditRef.current = posEdit;
  const updatePosEdit = (next: { key: string; value: string; dirty: boolean }) => {
    posEditRef.current = next;
    setPosEdit(next);
  };

  const needsHighRes = cropEditing || expanded || (saved?.zoom ?? 1) > 1.35 || width >= 400;
  const url = asset ? (needsHighRes ? asset.reviewUrl || asset.thumbUrl : asset.thumbUrl || asset.reviewUrl) : undefined;

  // Reset decoded natural dimensions whenever the image URL changes so a replacement shot is never squashed.
  useEffect(() => {
    setLoadedDim(null);
  }, [url]);

  useEffect(() => {
    live.current = saved;
    setLiveCropUi(null);
  }, [saved]);

  useEffect(() => {
    if (!cropEditing) setLiveCropUi(null);
  }, [cropEditing]);

  // Auto-scroll newly focused/expanded/crop-editing card gently into view
  useEffect(() => {
    if ((expanded || cropEditing) && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [expanded, cropEditing]);

  useEffect(() => {
    if (!cropEditing) return undefined;
    const done = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        setCropEditTarget(null);
      }
    };
    window.addEventListener('keydown', done);
    return () => window.removeEventListener('keydown', done);
  }, [cropEditing, setCropEditTarget]);

  // Clear file & card drop highlights cleanly if any drag finishes anywhere in the window
  useEffect(() => {
    const clear = () => {
      setFileDropOver(false);
      setDragTarget(null);
    };
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear, true);
    return () => {
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear, true);
    };
  }, []);

  // Prefer decoded img.naturalWidth/Height once loaded so stale metadata can never squash an image.
  const natural =
    loadedDim && loadedDim.w > 0 && loadedDim.h > 0
      ? loadedDim
      : asset && asset.width > 0 && asset.height > 0
        ? { w: asset.width, h: asset.height }
        : null;

  // Non-passive wheel zoom when cropping in plain-photo mode (CompositePageFrame handles its own wheel zoom)
  useEffect(() => {
    const el = frameRef.current;
    if (!el || !cropEditing || useComposite) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const c = live.current ?? NO_CROP;
      commit({ ...c, zoom: Math.min(MAX_CROP_ZOOM, Math.max(1, c.zoom * (1 - e.deltaY * 0.0018))) }, true);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  if (!row) return null;

  const side = prop.id;
  const track = trackOf(row, side);
  const outline = shotOutlineStatus(row, side);
  const concerns = openConcerns(row);
  const { total: markupTotal, fixed: markupFixed, readyForRecheck } = qcMarkupProgress(row, side);
  const isLongshot = row.shotType === 'longshot';
  const isQcOk = track.pipeline.qc && !track.qcReject;
  const isQcReject = track.qcReject;
  const isFinalOk = track.pipeline.approved && !track.officeReject && !track.qcReject;
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const sides = activeSides(row, properties);
  const isSharedShot = sides.length > 1;
  const otherProps = properties.filter((p) => p.id !== side && sides.includes(p.id));
  const isCustomPropAsset = hasCustomPropertyAsset(row, side);
  const hasDistinctAssets = hasDistinctPropertyAssets(row, sides);
  const effectiveElvis = effectiveElvisAsset(row, side);

  const cardWidth = expanded ? Math.max(width, 365) : width;
  const effectiveRatio = ratio ?? (natural ? Math.min(2.2, Math.max(0.55, natural.w / natural.h)) : 3 / 2);
  const height = Math.round(cardWidth / effectiveRatio);
  const place = (c: Crop | null) => (natural ? placement(c, cardWidth, height, natural.w, natural.h) : null);

  const paint = (c: Crop) => {
    const p = place(c);
    live.current = p ? p.shown : c;
    setLiveCropUi(live.current);
    if (imgRef.current && p) {
      Object.assign(imgRef.current.style, {
        width: `${p.w}px`,
        height: `${p.h}px`,
        left: `${p.left}px`,
        top: `${p.top}px`,
      });
    }
  };

  const commit = (c: Crop, typing = false) => {
    if (!useComposite) paint(c);
    else setLiveCropUi(c);
    setField(rowId, trackPath(prop.id, 'crop'), (useComposite ? c : live.current) ?? c, { typing });
  };

  const onDown = (e: ReactPointerEvent) => {
    if (!cropEditing || useComposite || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: place(live.current)?.shown ?? live.current ?? NO_CROP };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = place(d.start);
    if (!p) return;
    paint({
      zoom: d.start.zoom,
      x: clamp(d.start.x - ((e.clientX - d.x) / p.w) * 100),
      y: clamp(d.start.y - ((e.clientY - d.y) / p.h) * 100),
    });
  };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    if (live.current) commit(live.current);
  };

  const label = row.shotNum || effectiveElvis.name || row.elvisName || 'Untitled';
  const notes = row.notes.trim();
  const canMoveLeft = siblingIndex > 0;
  const canMoveRight = siblingIndex < siblingIds.length - 1;
  const canDragReorder = !selectMode && !cropEditing && !expanded && siblingIds.length > 1;

  const toggleRole = () => {
    useUiStore.getState().setFocusedShot({ rowId, side });
    if (kind === 'alt' && slotMainIds.length === 1) {
      setField(slotMainIds[0], trackPath(prop.id, 'selectType'), 'alt');
      setField(rowId, trackPath(prop.id, 'selectType'), 'main');
    } else {
      setField(rowId, trackPath(prop.id, 'selectType'), kind === 'main' ? 'alt' : 'main');
    }
  };

  const displayedPos = posEdit.key === posKey && posEdit.dirty ? posEdit.value : track.position;

  const commitPosition = () => {
    const cur = posEditRef.current;
    if (cur.key !== posKey || !cur.dirty) return;
    const trimmed = cur.value.trim();
    updatePosEdit({ key: posKey, value: trimmed, dirty: false });
    if (trimmed !== track.position) {
      setField(rowId, trackPath(side, 'position'), trimmed);
    }
  };

  const handleCloseInlineEditor = () => {
    commitPosition();
    useUiStore.getState().setFocusedShot({ rowId, side });
    openRow(null);
  };

  const handleCardClick = (e: ReactMouseEvent) => {
    if (cropEditing) return;
    if (selectMode || e.metaKey || e.ctrlKey || e.shiftKey) {
      e.preventDefault();
      onToggleSelect(rowId, e.shiftKey);
      return;
    }
    useUiStore.getState().setFocusedShot({ rowId, side });
    openRow(expanded ? null : rowId);
  };

  const handleOpenFullScreen = (mode?: 'photo' | 'layout' | 'compare') => {
    commitPosition();
    useUiStore.getState().setFocusedShot({ rowId, side });
    useUiStore.getState().openFullScreen(rowId, side, mode);
  };

  /**
   * Compute the exact insertion side ('before' | 'after') from pointer geometry
   * and sibling adjacency so dropping onto an immediate neighbor always moves
   * past that neighbor (zero dead zones) and `dragleave` across child DOM nodes
   * can never corrupt the drop side.
   */
  const resolveSiblingDropSide = (draggedRowId: string, rect: DOMRect, clientX: number): 'before' | 'after' => {
    const draggedIdx = siblingIds.indexOf(draggedRowId);
    if (draggedIdx === siblingIndex - 1) return 'after';
    if (draggedIdx === siblingIndex + 1) return 'before';
    return clientX > rect.left + rect.width / 2 ? 'after' : 'before';
  };

  const onFrameDragStart = (e: ReactDragEvent<HTMLElement>) => {
    if (!canDragReorder) {
      e.preventDefault();
      return;
    }
    const target = e.target as HTMLElement;
    if (['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(target.tagName) || target.closest('button')) {
      e.preventDefault();
      return;
    }
    activeLayoutDrag = { rowId, propId: prop.id, position: slotPosition, kind };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', rowId);
  };

  const onDragOver = (e: ReactDragEvent<HTMLElement>) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.stopPropagation();
      if (!fileDropOver) setFileDropOver(true);
      return;
    }
    const d = activeLayoutDrag;
    // Strict same-property, same-slot, same-role (Select vs Alt) guard so dragging never switches sections!
    if (!d || d.rowId === rowId || d.propId !== prop.id || d.position !== slotPosition || d.kind !== kind) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const nextSide = resolveSiblingDropSide(d.rowId, rect, e.clientX);
    if (dragTarget !== nextSide) setDragTarget(nextSide);
  };

  const onDragLeave = (e: ReactDragEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const stillInside =
      e.clientX > rect.left &&
      e.clientX < rect.right &&
      e.clientY > rect.top &&
      e.clientY < rect.bottom;
    if (stillInside && e.relatedTarget && e.currentTarget.contains(e.relatedTarget as Node)) {
      return;
    }
    if (!stillInside) {
      if (dragTarget) setDragTarget(null);
      if (fileDropOver) setFileDropOver(false);
    }
  };

  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setDragTarget(null);
      setFileDropOver(false);
      const droppedFile = e.dataTransfer.files[0];
      useUiStore.getState().setFocusedShot({ rowId, side });
      // On a shared shot (2+ properties), dropping onto this property's card sets this property's retouch only!
      void (async () => {
        await importInto(rowId, droppedFile, isSharedShot ? side : null);
        // When this slot has a Page Layout template, immediately open aspect-locked Resize/Crop so the shot can be fit right away!
        if (slotBgAsset && slotBox) {
          useUiStore.getState().setFocusedShot({ rowId, side });
          setCropEditTarget({ rowId, side });
        }
      })();
      return;
    }
    const d = activeLayoutDrag;
    setDragTarget(null);
    activeLayoutDrag = null;
    if (!d || d.rowId === rowId || d.propId !== prop.id || d.position !== slotPosition || d.kind !== kind) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = e.currentTarget.getBoundingClientRect();
    const dropSide = resolveSiblingDropSide(d.rowId, rect, e.clientX);
    useUiStore.getState().setFocusedShot({ rowId: d.rowId, side: prop.id });

    if (dropSide === 'before') {
      reorderRow(d.rowId, rowId);
    } else {
      const nextSibling = siblingIds[siblingIndex + 1] ?? null;
      if (nextSibling === d.rowId) return;
      // When placing at the end of this section, insert right after the current last sibling (`rowId`)
      // rather than at the very end of `doc.rowIds` (which could contain other slots/properties).
      if (!nextSibling) {
        const allIds = useTrackerStore.getState().doc.rowIds.filter((id) => id !== d.rowId);
        const targetIdx = allIds.indexOf(rowId);
        const afterRowInDoc = targetIdx >= 0 ? (allIds[targetIdx + 1] ?? null) : null;
        reorderRow(d.rowId, afterRowInDoc);
      } else {
        reorderRow(d.rowId, nextSibling);
      }
    }
  };

  const onDragEnd = () => {
    setDragTarget(null);
    activeLayoutDrag = null;
  };

  const STAGE_CARD_SHORT: Record<PipelineStage, string> = {
    retouched: 'Ret',
    qc: 'QC',
    assembled: 'Asm',
    submitted: 'Sub',
    approved: 'Final OK',
  };

  const renderStageBtn = (num: number, stage: PipelineStage) => {
    const done = track.pipeline[stage];
    const stamp = row.fieldTimes[stagePath(side, stage)];
    return (
      <button
        key={stage}
        type="button"
        className={`lc-step-btn lc-step-${stage} ${done ? 'lc-step-done' : ''}`}
        onClick={() => toggleStage(rowId, side, stage)}
        title={
          stamp?.u && stamp.t > 1
            ? `${STAGE_LABELS[stage]}: ${done ? 'Done' : 'Unchecked'} by ${stamp.u} · ${stampTime(stamp.t)}`
            : `Toggle ${STAGE_LABELS[stage]}`
        }
      >
        <span className="lc-step-num">{num}</span>
        <span>{STAGE_CARD_SHORT[stage]}</span>
      </button>
    );
  };

  return (
    <figure
      ref={cardRef}
      className={[
        'layout-card',
        `layout-card-${kind}`,
        `lc-outline-${outline.id}`,
        expanded ? 'layout-card-expanded' : '',
        isFocused && !expanded && !isSelected ? 'layout-card-focused' : '',
        isSelected ? 'layout-card-selected' : '',
        selectMode ? 'layout-card-selecting' : '',
        fileDropOver ? 'layout-card-file-drop' : '',
        dragTarget ? `layout-card-drop-${dragTarget}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ width: cardWidth }}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      {/* Visual Frame with Bold Color Status Outline */}
      <div
        ref={frameRef}
        className={`lc-frame lc-frame-outline-${outline.id} ${useComposite ? 'lc-frame-composite' : ''} ${cropEditing ? 'lc-frame-editing' : ''}`}
        style={useComposite ? undefined : { height }}
        draggable={canDragReorder}
        onDragStart={onFrameDragStart}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={handleCardClick}
        title={
          selectMode
            ? 'Click to select/deselect · Shift+Click to select a range'
            : cropEditing
              ? 'Drag to move · scroll to zoom'
              : isSharedShot
                ? `Click to select & edit · Drop photo to update ${prop.name} preview only · Press Space for full screen`
                : 'Click to select & edit · Press Space for full screen · Drop photo to replace'
        }
      >
        {useComposite && slotBgAsset && slotBox ? (
          <CompositePageFrame
            bgAsset={slotBgAsset}
            box={slotBox}
            layerMode={slotLayerMode}
            shotUrl={url}
            shotAsset={asset}
            crop={saved}
            editing={cropEditing}
            onCommitCrop={commit}
            onLiveCropChange={setLiveCropUi}
            showBoxOutline={cropEditing || !url}
          />
        ) : url ? (
          <>
            <img
              ref={imgRef}
              src={url}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              className={natural ? 'lc-placed' : ''}
              style={place(liveCropUi ?? saved)?.style}
              onLoad={(e) => setLoadedDim({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
            />
            {cropEditing && (
              <span className="comp-page-zoom-hud lc-plain-zoom-hud no-print">
                {Math.round(((liveCropUi ?? saved)?.zoom ?? 1) * 100)}% · Locked
              </span>
            )}
          </>
        ) : (
          <button
            type="button"
            className="lc-empty lc-empty-btn no-print"
            onClick={(e) => {
              e.stopPropagation();
              if (selectMode || e.metaKey || e.ctrlKey || e.shiftKey) {
                onToggleSelect(rowId, e.shiftKey);
                return;
              }
              useUiStore.getState().setFocusedShot({ rowId, side });
              useUiStore.getState().requestAltPhotoPicker(rowId);
            }}
            title={
              selectMode
                ? 'Click to select/deselect this shot'
                : 'Click to choose a photo or drop a JPEG directly onto this card'
            }
          >
            <ImagePlus size={18} strokeWidth={1.7} />
            <span>Choose or drop photo</span>
          </button>
        )}

        {/* Multi-select checkbox (visible in Select Mode or when selected) */}
        {(selectMode || isSelected) && (
          <button
            type="button"
            className={`lc-select-check no-print ${isSelected ? 'is-checked' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(rowId, e.shiftKey);
            }}
            aria-label={isSelected ? 'Deselect shot' : 'Select shot'}
            title="Click to toggle selection · Shift+Click for a range"
          >
            {isSelected ? '✓' : ''}
          </button>
        )}

        {/* Role pill (top-left) */}
        <span
          className={`lc-role-badge select-badge ${kind === 'main' ? 'select-badge-main' : 'select-badge-alt'} ${selectMode || isSelected ? 'lc-role-shifted' : ''}`}
        >
          {kind === 'main'
            ? siblingIds.length > 1
              ? `SELECT #${siblingIndex + 1}`
              : 'SELECT'
            : siblingIds.length > 1
              ? `ALT #${siblingIndex + 1}`
              : 'ALT'}
        </span>

        {/* Custom property retouch badge (bottom-left) */}
        {isSharedShot && isCustomPropAsset && (
          <span
            className="lc-custom-asset-pill"
            title={`This shot uses a separate retouched asset for ${prop.name} (${effectiveElvis.name || asset?.fileName || 'custom'})`}
          >
            {prop.short} Retouch
          </span>
        )}

        {/* Unmistakable Status Outline Badge (top-right) */}
        {outline.id !== 'none' && (
          <span className={`lc-outline-badge lc-outline-badge-${outline.id}`}>
            {outline.label}
          </span>
        )}

        {/* File Drop Hint Overlay */}
        {fileDropOver && (
          <div className="lc-drop-hint no-print">
            {isSharedShot
              ? `Drop to set ${prop.name} preview only`
              : slotBgAsset && slotBox
                ? 'Drop to place in page layout & resize'
                : 'Drop to replace photo'}
          </div>
        )}

        {/* Clean Hover Actions (NO "+ Alt" here — "+ Add Alt" on the slot line is the sole way to add Alts!) */}
        {!cropEditing && (
          <div className="lc-actions no-print" onClick={(e) => e.stopPropagation()}>
            {siblingIds.length > 1 && (
              <>
                <button
                  type="button"
                  className="lc-action-btn"
                  disabled={!canMoveLeft}
                  onClick={() => {
                    useUiStore.getState().setFocusedShot({ rowId, side });
                    moveRowAmongSiblings(rowId, siblingIds, -1);
                  }}
                  title="Move earlier in this slot"
                >
                  ←
                </button>
                <button
                  type="button"
                  className="lc-action-btn"
                  disabled={!canMoveRight}
                  onClick={() => {
                    useUiStore.getState().setFocusedShot({ rowId, side });
                    moveRowAmongSiblings(rowId, siblingIds, 1);
                  }}
                  title="Move later in this slot"
                >
                  →
                </button>
              </>
            )}
            {isSharedShot && (
              <button
                type="button"
                className="lc-action-btn"
                onClick={() => handleOpenFullScreen('compare')}
                title="Verify previews side-by-side across all properties this shot runs in"
              >
                <Columns2 size={11} /> Verify
              </button>
            )}
            <button
              type="button"
              className="lc-action-btn"
              onClick={() => handleOpenFullScreen()}
              title="Open full-screen review & edit (Space)"
            >
              <Maximize2 size={11} />
            </button>
            <button
              type="button"
              className="lc-action-btn"
              onClick={toggleRole}
              title={kind === 'main' ? 'Move to Alt shots' : 'Promote to Main Select'}
            >
              {kind === 'main' ? 'Make Alt' : 'Promote'}
            </button>
            {url && (
              <button
                type="button"
                className="lc-action-btn lc-action-btn-accent"
                onClick={() => setCropEditing(true)}
                title={
                  useComposite
                    ? 'Resize (100%–600%, aspect locked) & crop this photo inside the page layout'
                    : 'Resize (100%–600%, aspect locked) & crop this photo'
                }
              >
                <CropIcon size={10} /> Resize
              </button>
            )}
          </div>
        )}
      </div>

      {/* Aspect-Locked Resize & Crop Controls (100%–600%) */}
      {cropEditing && (() => {
        const currentCrop = liveCropUi ?? saved ?? NO_CROP;
        const currentZoom = currentCrop.zoom;
        const zoomPct = Math.round(currentZoom * 100);
        const setZoom = (nextZoom: number, typing = false) => {
          const clamped = Math.min(MAX_CROP_ZOOM, Math.max(1, Math.round(nextZoom * 100) / 100));
          commit({ ...currentCrop, zoom: clamped }, typing);
        };
        return (
          <div className="lc-crop-panel no-print" onClick={(e) => e.stopPropagation()}>
            <div className="lc-crop-bar-top">
              <span className="lc-crop-pct" title="Exact shot proportions are locked — never squashed">
                {zoomPct}%
              </span>
              <button
                type="button"
                className="lc-crop-step-btn"
                disabled={currentZoom <= 1.01}
                onClick={() => setZoom(currentZoom - 0.15)}
                title="Zoom out 15%"
              >
                −
              </button>
              <input
                type="range"
                min={1}
                max={MAX_CROP_ZOOM}
                step={0.05}
                value={currentZoom}
                onChange={(e) => setZoom(Number(e.target.value), true)}
                aria-label="Resize scale (aspect locked)"
              />
              <button
                type="button"
                className="lc-crop-step-btn"
                disabled={currentZoom >= MAX_CROP_ZOOM - 0.01}
                onClick={() => setZoom(currentZoom + 0.15)}
                title="Zoom in 15%"
              >
                +
              </button>
            </div>
            <div className="lc-crop-bar-bottom">
              <div className="lc-crop-presets">
                {CROP_PRESETS.map((z) => (
                  <button
                    key={z}
                    type="button"
                    className={`lc-crop-preset-btn ${Math.abs(currentZoom - z) < 0.04 ? 'is-active' : ''}`}
                    onClick={() => setZoom(z)}
                    title={`Scale to ${Math.round(z * 100)}% (aspect locked)`}
                  >
                    {Math.round(z * 100)}%
                  </button>
                ))}
              </div>
              <span className="spacer" />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => commit(NO_CROP)}>
                Reset
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setCropEditing(false)}>
                Done
              </button>
            </div>
            <div className="lc-crop-hint muted small">
              Aspect locked · drag photo to pan · drag corners or scroll to resize
            </div>
          </div>
        );
      })()}

      {/* Compact Summary Footer when collapsed */}
      {!expanded ? (
        <figcaption className="lc-caption lc-caption-compact" onClick={handleCardClick}>
          <div className="lc-caption-top">
            <span className="lc-name">{label}</span>
            {row.shotType !== 'unassigned' && (
              <span className={`shot-type-tag shot-type-${row.shotType}`}>
                {row.shotType === 'closeup' ? 'CU' : 'LS'}
              </span>
            )}
            <span className="spacer" />
            {track.retoucher.trim() && (
              <span className="lc-retoucher-chip" title={`Retoucher: ${track.retoucher}`}>
                {track.retoucher}
              </span>
            )}
            {concerns.length > 0 && (
              <span className="lc-concern-chip" title={`${concerns.length} open executive concern(s)`}>
                ! {concerns.length}
              </span>
            )}
            {isQcReject && markupTotal > 0 && (
              <button
                type="button"
                className="lc-markup-chip no-print"
                onClick={(e) => {
                  e.stopPropagation();
                  useUiStore.getState().openQcMarkup(rowId, side);
                }}
                title="Open QC Markup Studio"
              >
                {markupFixed}/{markupTotal}
              </button>
            )}
          </div>

          {/* Cross-property indicator so everyone sees it's the same shot across tabs & whether it has separate assets */}
          {isSharedShot && (
            <div className="lc-shared-row" onClick={(e) => e.stopPropagation()}>
              <span className="lc-shared-label">Same shot:</span>
              {otherProps.map((op) => {
                const opTrack = trackOf(row, op.id);
                const opPos = opTrack.position.trim();
                return (
                  <button
                    key={op.id}
                    type="button"
                    className="lc-shared-pill"
                    style={propertyStyle(op.color) as CSSProperties}
                    onClick={() => onJumpToProperty(op.id, rowId)}
                    title={`Jump to this same shot on ${op.name}${opPos ? ` (${op.positionLabel.replace(/\s*#$/, '')} ${opPos})` : ''}`}
                  >
                    {op.short}
                    {opPos ? ` ${opPos}` : ''}
                  </button>
                );
              })}
              {hasDistinctAssets && (
                <button
                  type="button"
                  className="lc-distinct-pill no-print"
                  onClick={() => handleOpenFullScreen('compare')}
                  title="This shot has separate retouched assets across properties — click to verify both side-by-side"
                >
                  <Columns2 size={10} /> {sides.length} Versions
                </button>
              )}
            </div>
          )}

          {notes && <p className="lc-notes">{notes}</p>}
          <div className="lc-compact-meta muted small">
            <span>{sideStatusLabel(row, side)}</span>
            {url && (useComposite || (saved?.zoom ?? 1) > 1.01) ? (
              <button
                type="button"
                className={`lc-crop-quick-btn no-print ${(saved?.zoom ?? 1) > 1.01 ? 'is-zoomed' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setCropEditing(!cropEditing);
                }}
                title="Resize (100%–600%, aspect locked) & crop inside this page layout"
              >
                <CropIcon size={10} />
                <span>
                  {(saved?.zoom ?? 1) > 1.01 ? `${Math.round((saved?.zoom ?? 1) * 100)}% · Resize` : 'Resize / Fit'}
                </span>
              </button>
            ) : (
              <span className="lc-edit-cue no-print">
                {isFocused ? 'Selected · Space' : 'Click to edit · Space'}
              </span>
            )}
          </div>
        </figcaption>
      ) : (
        /* In-Place Editor right on the card (NO Sidebar!) */
        <div className="lc-inline-editor no-print" onClick={(e) => e.stopPropagation()}>
          <div className="lc-inline-head">
            <span className="lc-inline-title">Edit Shot</span>
            <div className="lc-inline-head-actions">
              {isSharedShot && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleOpenFullScreen('compare')}
                  title="Verify each property's preview side-by-side"
                >
                  <Columns2 size={12} /> Verify ({sides.length})
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => handleOpenFullScreen()}
                title="Expand to full-screen studio (Space)"
              >
                <Maximize2 size={12} /> Full Screen
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={handleCloseInlineEditor}
                title="Close editor (Esc)"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {/* Shot # & Slide/Spread # */}
          <div className="lc-inline-grid-2">
            <label className="lc-inline-field">
              <span>Shot #</span>
              <input
                className="field field-sm"
                value={row.shotNum}
                onChange={(e) => setField(rowId, 'shotNum', e.target.value, { typing: true })}
                placeholder="e.g. 02C1234"
              />
            </label>
            <label className="lc-inline-field">
              <span>{prop.positionLabel}</span>
              <input
                className="field field-sm"
                list={`layout-positions-${prop.id}`}
                value={displayedPos}
                onChange={(e) => updatePosEdit({ key: posKey, value: e.target.value, dirty: true })}
                onBlur={commitPosition}
                onKeyDown={(e) => {
                  const inputEl = e.currentTarget;
                  if (e.key === 'Enter') {
                    commitPosition();
                    inputEl.blur();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    updatePosEdit({ key: posKey, value: track.position, dirty: false });
                    inputEl.blur();
                    requestAnimationFrame(() => inputEl.blur());
                  }
                }}
                placeholder="e.g. 1, Cover"
              />
              <datalist id={`layout-positions-${prop.id}`}>
                {existingPositions.map((pos) => (
                  <option key={pos} value={pos} />
                ))}
              </datalist>
            </label>
          </div>

          {/* Retoucher & Shot Type */}
          <div className="lc-inline-grid-2">
            <div className="lc-inline-field">
              <div className="lc-inline-field-head">
                <span>Retoucher</span>
                {myStaffName && track.retoucher.trim().toLowerCase() !== myStaffName.toLowerCase() && (
                  <button
                    type="button"
                    className="link-btn small"
                    onClick={() => setField(rowId, trackPath(side, 'retoucher'), myStaffName)}
                  >
                    Me
                  </button>
                )}
              </div>
              <div className="lc-retoucher-inline-combo">
                {retouchers.length > 0 && (
                  <select
                    className="field field-sm field-select"
                    value={retouchers.find((n) => n.toLowerCase() === track.retoucher.trim().toLowerCase()) ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setField(rowId, trackPath(side, 'retoucher'), val === '__clear__' ? '' : val);
                    }}
                    title="Pick retoucher"
                  >
                    <option value="">{track.retoucher.trim() ? track.retoucher.trim() : 'Pick…'}</option>
                    {retouchers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                    {track.retoucher.trim() && <option value="__clear__">— Clear —</option>}
                  </select>
                )}
                <input
                  className="field field-sm"
                  list="phototrack-retoucher-list"
                  value={track.retoucher}
                  onChange={(e) => setField(rowId, trackPath(side, 'retoucher'), e.target.value, { typing: true })}
                  onBlur={(e) => {
                    if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
                  }}
                  placeholder="Name…"
                />
              </div>
            </div>

            <div className="lc-inline-field">
              <span>Shot Type</span>
              <div className="segmented segmented-sm">
                {(['unassigned', 'closeup', 'longshot'] as ShotType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={row.shotType === t ? 'seg-active' : ''}
                    onClick={() => setField(rowId, 'shotType', t)}
                  >
                    {t === 'unassigned' ? '—' : t === 'closeup' ? 'CU' : 'LS'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Notes */}
          <label className="lc-inline-field">
            <span>Notes</span>
            <textarea
              className="field field-sm"
              rows={2}
              value={row.notes}
              onChange={(e) => setField(rowId, 'notes', e.target.value, { typing: true })}
              placeholder="Shot notes, description, retouch instructions…"
            />
          </label>

          {/* Primary Decision Buttons: QC OK, QC Reject, Final OK, Disapprove */}
          <div className="lc-decision-grid">
            <button
              type="button"
              className={`lc-dec-btn lc-dec-qc-ok ${isQcOk ? 'is-on' : ''}`}
              onClick={() => setQcDecision(rowId, side, isQcOk ? 'clear' : 'ok')}
            >
              {isQcOk ? '✓ QC OK' : 'QC OK'}
            </button>
            <button
              type="button"
              className={`lc-dec-btn lc-dec-reject ${isQcReject ? 'is-on' : ''}`}
              onClick={() => setQcDecision(rowId, side, isQcReject ? 'clear' : 'reject')}
            >
              {isQcReject ? '✕ QC Reject' : 'QC Reject'}
            </button>
            {!isLongshot && (
              <button
                type="button"
                className={`lc-dec-btn lc-dec-final-ok ${isFinalOk ? 'is-on' : ''}`}
                onClick={() => toggleStage(rowId, side, 'approved')}
              >
                {isFinalOk ? '✓ Final OK' : 'Final OK'}
              </button>
            )}
            <button
              type="button"
              className={`lc-dec-btn lc-dec-reject ${track.officeReject ? 'is-on' : ''}`}
              onClick={() => setField(rowId, trackPath(side, 'officeReject'), !track.officeReject)}
            >
              {track.officeReject ? '✕ Disapproved' : 'Disapprove'}
            </button>
          </div>

          {/* Supporting Pipeline Steps */}
          <div className="lc-step-bar">
            {renderStageBtn(1, 'retouched')}
            {!isLongshot ? (
              <>
                {renderStageBtn(3, 'assembled')}
                {renderStageBtn(4, 'submitted')}
              </>
            ) : (
              <span className="lc-ls-exempt">Longshot — steps 3–5 N/A</span>
            )}
          </div>

          {/* QC Reject Inline Controls */}
          {isQcReject && (
            <div className={`lc-qc-bar lc-qc-bar-expanded ${readyForRecheck ? 'lc-qc-bar-ready' : ''}`}>
              <div className="lc-qc-bar-top">
                <span className="lc-qc-status">
                  {readyForRecheck
                    ? `✓ READY FOR RE-QC${markupTotal > 0 ? ` (${markupFixed}/${markupTotal})` : ''}`
                    : `QC REJECT${markupTotal > 0 ? ` · ${markupFixed}/${markupTotal} fixed` : ''}`}
                </span>
                <div className="lc-qc-actions">
                  <button
                    type="button"
                    className="lc-qc-btn"
                    onClick={() => useUiStore.getState().openQcMarkup(rowId, side)}
                  >
                    <PenTool size={10} /> Markup{markupTotal > 0 ? ` (${markupTotal})` : ''}
                  </button>
                  <button
                    type="button"
                    className={`lc-qc-btn ${readyForRecheck ? 'lc-qc-btn-ready-on' : ''}`}
                    onClick={() => setQcReadyForRecheck(rowId, side, !readyForRecheck)}
                  >
                    {readyForRecheck ? '✓ Ready' : 'Mark Ready'}
                  </button>
                </div>
              </div>
              <input
                className="field field-sm lc-qc-note-input"
                value={track.qcRejectNotes}
                onChange={(e) => setField(rowId, trackPath(side, 'qcRejectNotes'), e.target.value, { typing: true })}
                placeholder="QC reject notes…"
              />
            </div>
          )}

          {/* Disapprove / Office Reject Notes */}
          {track.officeReject && (
            <div className="lc-qc-bar lc-qc-bar-expanded">
              <span className="lc-qc-status">DISAPPROVED / OFFICE REJECT</span>
              <input
                className="field field-sm lc-qc-note-input"
                value={track.officeRejectNotes}
                onChange={(e) => setField(rowId, trackPath(side, 'officeRejectNotes'), e.target.value, { typing: true })}
                placeholder="Reason for disapproval…"
              />
            </div>
          )}

          {/* Runs In Properties + "+ Property…" */}
          <div className="lc-inline-runs">
            <span className="muted small">Runs in:</span>
            {properties.map((p) => {
              const on = sides.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`prop-toggle lc-mini-prop ${on ? 'prop-toggle-on' : ''}`}
                  style={propertyStyle(p.color) as CSSProperties}
                  aria-pressed={on}
                  onClick={() => setField(rowId, trackPath(p.id, 'on'), !on)}
                >
                  {on ? '✓ ' : ''}
                  {p.short}
                </button>
              );
            })}
            <button
              type="button"
              className="link-btn small"
              onClick={openProperties}
              title="Add a new property (e.g. Photo Drill, another Magazine)"
            >
              + Property…
            </button>
          </div>

          {/* Multi-Property Asset Verification Strip (Same Shot Across 2+ Properties) */}
          {isSharedShot && (
            <div className="lc-prop-versions">
              <div className="lc-prop-versions-head">
                <span>Property Previews (Same Shot)</span>
                <button
                  type="button"
                  className="link-btn small"
                  onClick={() => handleOpenFullScreen('compare')}
                >
                  Verify Side-by-Side
                </button>
              </div>
              <div className="lc-prop-versions-grid">
                {properties
                  .filter((p) => sides.includes(p.id))
                  .map((p) => {
                    const pHash = effectiveImageHash(row, p.id);
                    const pAsset = pHash ? allAssets[pHash] : undefined;
                    const pElvis = effectiveElvisAsset(row, p.id);
                    const pCustom = hasCustomPropertyAsset(row, p.id);
                    const pPos = trackOf(row, p.id).position.trim();
                    const isHere = p.id === side;
                    return (
                      <div
                        key={p.id}
                        className={`lc-prop-ver-item ${isHere ? 'is-current' : ''}`}
                        style={propertyStyle(p.color) as CSSProperties}
                        onClick={() => (!isHere ? onJumpToProperty(p.id, rowId) : handleOpenFullScreen('compare'))}
                        title={
                          isHere
                            ? `${p.name} preview (${pCustom ? 'separate retouch' : 'shared'}) — click to compare side-by-side`
                            : `Click to jump to ${p.name} tab for this shot`
                        }
                      >
                        {pAsset?.thumbUrl ? (
                          <img src={pAsset.thumbUrl} alt="" className="lc-prop-ver-thumb" />
                        ) : (
                          <span className="lc-prop-ver-thumb lc-prop-ver-empty" />
                        )}
                        <div className="lc-prop-ver-meta">
                          <div className="lc-prop-ver-top">
                            <strong>{p.short}</strong>
                            {pPos && <span className="muted">{pPos}</span>}
                            <span className={`prop-asset-badge ${pCustom ? 'is-custom' : ''}`}>
                              {pCustom ? 'Custom' : 'Shared'}
                            </span>
                          </div>
                          <span className="muted lc-prop-ver-file" title={pElvis.name || pAsset?.fileName || ''}>
                            {pElvis.name || pAsset?.fileName || 'No photo'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Optional Elvis Link Drawer (property-aware when shared!) */}
          {showElvisInline && (
            <div className="lc-inline-elvis">
              <ElvisLink row={row} side={side} />
            </div>
          )}

          {/* Footer Action Row */}
          <div className="lc-inline-foot">
            {isSharedShot ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost lc-prop-photo-btn"
                  onClick={() => propPhotoRef.current?.click()}
                  title={`Upload a separate retouched file just for ${prop.name} (other properties keep their own preview)`}
                >
                  <ImagePlus size={12} /> {prop.short} Photo
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => sharedPhotoRef.current?.click()}
                  title="Replace the base shared photo for all properties without a custom asset"
                >
                  Shared
                </button>
                {isCustomPropAsset && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => clearTrackImage(rowId, side)}
                    title={`Revert ${prop.name} back to the shared shot photo`}
                  >
                    <RotateCcw size={11} /> Reset
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => sharedPhotoRef.current?.click()}
                title="Choose or replace this shot's photo"
              >
                <ImagePlus size={12} /> Photo
              </button>
            )}
            {url && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setCropEditing((v) => !v)}
                title="Resize (100%–600%, aspect locked) & crop photo inside layout"
              >
                <CropIcon size={12} /> {cropEditing ? 'Done Resize' : 'Resize / Crop'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() =>
                useUiStore
                  .getState()
                  .openNotifyExec(rowId, side, isQcReject || readyForRecheck ? 'fix-ready' : 'shot-ready')
              }
              title="Notify Executive console"
            >
              <Bell size={12} /> Notify
            </button>
            <button
              type="button"
              className={`btn btn-sm btn-ghost ${effectiveElvis.assetId ? 'lc-elvis-linked-btn' : ''}`}
              onClick={() => setShowElvisInline((v) => !v)}
              title="Link or inspect WoodWing Elvis asset"
            >
              {effectiveElvis.assetId ? (effectiveElvis.isOverride ? `Elvis ${prop.short} ✓` : 'Elvis ✓') : 'Elvis'}
            </button>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-sm btn-ghost lc-delete-btn"
              onClick={() => {
                if (confirm('Delete this shot? Undo with ⌘Z.')) deleteRows([rowId]);
              }}
              title="Delete shot"
            >
              <Trash2 size={12} />
            </button>
            <input
              ref={sharedPhotoRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void (async () => {
                    await importInto(rowId, f, null);
                    if (slotBgAsset && slotBox) setCropEditTarget({ rowId, side });
                  })();
                }
                e.target.value = '';
              }}
            />
            <input
              ref={propPhotoRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void (async () => {
                    await importInto(rowId, f, side);
                    if (slotBgAsset && slotBox) setCropEditTarget({ rowId, side });
                  })();
                }
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}
    </figure>
  );
}

const clamp = (n: number) => Math.min(100, Math.max(0, n));

const LayoutCard = memo(LayoutCardImpl);
