import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Crop as CropIcon,
  ImagePlus,
  LayoutTemplate,
  PenTool,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import {
  activeSides,
  applicableStages,
  layoutSlots,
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
  type Crop,
  type PipelineStage,
  type PropertyDef,
  type RowFieldPath,
  type ShotType,
  type Side,
} from '@/state/schema';
import { fetchHighResElvisPreview } from '@/lib/elvis/autoSync';
import { stampTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { ElvisLink } from '@/components/inspector/ElvisLink';
import { CommentThread } from '@/components/inspector/CommentThread';
import { OfficeRejectDetailPanel, QcRejectDetailPanel } from '@/components/ui/RejectDetails';
import {
  CompositePageFrame,
  NO_CROP,
  shotOutlineStatus,
  useFittedBox,
} from '@/components/layout/SlotPagePreview';

const BOX_CROP_PRESETS = [1, 1.25, 1.5, 2, 3];

const ZOOM_PRESETS = [
  { label: 'Fit', value: 1 },
  { label: '150%', value: 1.5 },
  { label: '250%', value: 2.5 },
  { label: '400%', value: 4 },
];

type StageMode = 'photo' | 'layout' | 'compare';

/**
 * Full-screen Spacebar Shot Review & Edit Studio:
 * Left (~68%): High-res zoomable photo (auto-pulled from Elvis when linked), live
 *              "In Page Layout" composite with crop controls, OR "Verify Props"
 *              side-by-side comparison across properties for shared shots with
 *              separate retouched versions.
 * Right (~32%): Every key option editable right there — Shot #, Slide/Spread #,
 *               Retoucher, Notes, QC OK / QC Reject, Approved / Disapprove, Runs In
 *               (+ Property), per-property Elvis link, Comments, Notify Exec, Replace Photo.
 */
export function ShotReviewModal() {
  const target = useUiStore((s) => s.fullScreenTarget);
  const closeFullScreen = useUiStore((s) => s.closeFullScreen);
  const openFullScreen = useUiStore((s) => s.openFullScreen);
  const openProperties = useUiStore((s) => s.openProperties);
  const setFocusedShot = useUiStore((s) => s.setFocusedShot);
  const openQcMarkup = useUiStore((s) => s.openQcMarkup);

  const doc = useTrackerStore((s) => s.doc);
  const retoucherFilter = useTrackerStore((s) => s.filters.retoucher);
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const clearTrackImage = useTrackerStore((s) => s.clearTrackImage);
  const deleteRows = useTrackerStore((s) => s.deleteRows);

  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const { importInto } = useFileImport();

  const row = target ? doc.rows[target.rowId] : undefined;
  const side: Side = target?.side ?? properties[0]?.id ?? 'mag';
  const prop = properties.find((p) => p.id === side) ?? properties[0] ?? null;
  const track = row && prop ? trackOf(row, prop.id) : null;
  const effectiveHash = row && prop ? effectiveImageHash(row, prop.id) : null;
  const effectiveElvis = row && prop ? effectiveElvisAsset(row, prop.id) : null;
  const localAsset = effectiveHash ? doc.assets[effectiveHash] : undefined;
  const sides = useMemo(() => (row ? activeSides(row, properties) : []), [row, properties]);
  const isSharedShot = sides.length > 1;
  const hasDistinctAssets = useMemo(
    () => (row ? hasDistinctPropertyAssets(row, sides) : false),
    [row, sides],
  );

  const tplKey = prop && track?.position.trim() ? slotTemplateKey(prop.id, track.position) : '';
  const slotTemplate = tplKey ? doc.slotTemplates?.[tplKey] : undefined;
  const bgAsset = slotTemplate?.imageHash ? doc.assets[slotTemplate.imageHash] : undefined;
  const hasPageTemplate = Boolean(bgAsset && slotTemplate?.box);

  // Build ordered navigation list matching the current property's layout order
  const navOrder = useMemo(() => {
    if (!prop) return doc.rowIds;
    const slots = layoutSlots(doc, prop.id, retoucherFilter);
    const ordered: string[] = [];
    for (const sl of slots) {
      for (const id of sl.mains) ordered.push(id);
      for (const id of sl.alts) ordered.push(id);
    }
    if (target && !ordered.includes(target.rowId) && doc.rows[target.rowId]) {
      ordered.unshift(target.rowId);
    }
    return ordered.length > 0 ? ordered : doc.rowIds;
  }, [doc, prop, retoucherFilter, target]);

  const currentIdx = target ? navOrder.indexOf(target.rowId) : -1;
  const prevId = currentIdx > 0 ? navOrder[currentIdx - 1] : null;
  const nextId = currentIdx >= 0 && currentIdx < navOrder.length - 1 ? navOrder[currentIdx + 1] : null;

  // Existing positions in the current property for slide/spread autocomplete
  const existingPositions = useMemo(() => {
    if (!prop) return [];
    const set = new Set<string>();
    for (const id of doc.rowIds) {
      const r = doc.rows[id];
      if (!r || !r.tracks[prop.id]?.on) continue;
      const pos = trackOf(r, prop.id).position.trim();
      if (pos) set.add(pos);
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }, [doc.rowIds, doc.rows, prop]);

  // High-res Elvis preview loading state
  const [highResUrl, setHighResUrl] = useState<string | null>(null);
  const [highResSource, setHighResSource] = useState<
    'elvis-original' | 'elvis-highres' | 'elvis-preview' | 'local' | 'local-thumb' | null
  >(null);
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const [loadingHighRes, setLoadingHighRes] = useState(false);
  const blobUrlRef = useRef<string | null>(null);
  const sharedFileRef = useRef<HTMLInputElement>(null);
  const propFileRef = useRef<HTMLInputElement>(null);
  const compareUploadTargetRef = useRef<Side | null>(null);
  const compareFileRef = useRef<HTMLInputElement>(null);

  // Stage view & zoom/pan state
  const [stageMode, setStageMode] = useState<StageMode>(() => target?.initialMode ?? 'photo');
  const [compareUseLayout, setCompareUseLayout] = useState(false);
  const [cropEditing, setCropEditing] = useState(false);
  const [liveBoxCrop, setLiveBoxCrop] = useState<Crop | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const layoutStageRef = useRef<HTMLDivElement>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const backdropDownRef = useRef(false);

  const fittedLayout = useFittedBox(
    layoutStageRef,
    bgAsset && bgAsset.width > 0 ? bgAsset.width : 16,
    bgAsset && bgAsset.height > 0 ? bgAsset.height : 10,
    16,
    cropEditing ? 96 : 48,
  );

  useEffect(() => {
    setLiveBoxCrop(null);
  }, [target?.rowId, prop?.id, track?.crop, cropEditing]);

  // Sync stageMode if opened with an explicit initialMode (e.g. "Verify Side-by-Side" from a card)
  useEffect(() => {
    if (target?.initialMode) {
      setStageMode(target.initialMode);
    }
  }, [target?.rowId, target?.initialMode]);

  // Key-scoped buffered position input so editing Slide/Spread # never jumps mid-keystroke or bleeds across shots/properties
  const posKey = row && prop ? `${row.id}::${prop.id}` : '';
  const [posEdit, setPosEdit] = useState<{ key: string; rowId: string; side: Side; value: string; dirty: boolean }>({
    key: '',
    rowId: '',
    side: 'mag',
    value: '',
    dirty: false,
  });
  const posEditRef = useRef(posEdit);
  posEditRef.current = posEdit;

  const updatePosEdit = useCallback(
    (next: { key: string; rowId: string; side: Side; value: string; dirty: boolean }) => {
      posEditRef.current = next;
      setPosEdit(next);
    },
    [],
  );

  const flushPendingPosition = useCallback(() => {
    const cur = posEditRef.current;
    if (!cur.dirty || !cur.rowId || !cur.side) return;
    const latestRow = useTrackerStore.getState().doc.rows[cur.rowId];
    const trimmed = cur.value.trim();
    updatePosEdit({ ...cur, value: trimmed, dirty: false });
    if (latestRow && trimmed !== trackOf(latestRow, cur.side).position) {
      setField(cur.rowId, trackPath(cur.side, 'position'), trimmed);
    }
  }, [setField, updatePosEdit]);

  const revokeCurrentBlob = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const loadPreview = useCallback(
    async (rowIdToLoad: string, sideToLoad: Side, showToast = false, isCancelled?: () => boolean) => {
      setLoadingHighRes(true);
      try {
        const res = await fetchHighResElvisPreview(rowIdToLoad, sideToLoad);
        if (isCancelled?.()) {
          if (res.ok && res.url && res.revokeOnClose) URL.revokeObjectURL(res.url);
          return;
        }
        if (res.ok && res.url) {
          revokeCurrentBlob();
          if (res.revokeOnClose) {
            blobUrlRef.current = res.url;
          }
          setHighResUrl(res.url);
          setHighResSource(res.source ?? 'local');
          if (res.width && res.height) {
            setImageDims({ width: res.width, height: res.height });
          }
          if (showToast) {
            const dimLabel = res.width && res.height ? ` · ${res.width}×${res.height}` : '';
            const label =
              res.source === 'elvis-original'
                ? `Pulled full-res Elvis original${dimLabel}`
                : res.source === 'elvis-highres'
                  ? `Pulled high-res Elvis preview${dimLabel}`
                  : res.source === 'elvis-preview'
                    ? `Pulled Elvis preview${dimLabel}`
                    : `Loaded local review preview${dimLabel}`;
            toast(label, res.source === 'local-thumb' ? 'info' : 'good', 2400);
          }
        } else if (showToast && res.error) {
          toast(res.error, 'bad');
        }
      } catch (err) {
        if (!isCancelled?.() && showToast) toast(String(err), 'bad');
      } finally {
        if (!isCancelled?.()) setLoadingHighRes(false);
      }
    },
    [revokeCurrentBlob],
  );

  // Reload high-res preview & reset zoom whenever switching shots, properties, or asset overrides
  useEffect(() => {
    if (!target || !row || !prop) return undefined;
    let cancelled = false;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCropEditing(false);
    setHighResUrl(null);
    setHighResSource(null);
    setImageDims(localAsset && localAsset.width > 0 ? { width: localAsset.width, height: localAsset.height } : null);
    revokeCurrentBlob();
    if (effectiveHash || effectiveElvis?.assetId) {
      void loadPreview(row.id, prop.id, false, () => cancelled);
    }
    return () => {
      cancelled = true;
      revokeCurrentBlob();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.rowId, prop?.id, effectiveHash, effectiveElvis?.assetId]);

  // Fall back to 'photo' mode if current mode no longer applies
  useEffect(() => {
    if (!hasPageTemplate && stageMode === 'layout') {
      setStageMode('photo');
      setCropEditing(false);
    }
    if (!isSharedShot && stageMode === 'compare') {
      setStageMode('photo');
    }
  }, [hasPageTemplate, isSharedShot, stageMode]);

  const handleClose = useCallback(() => {
    flushPendingPosition();
    closeFullScreen();
  }, [closeFullScreen, flushPendingPosition]);

  const stepTo = useCallback(
    (nextRowId: string | null) => {
      if (!nextRowId || !prop) return;
      flushPendingPosition();
      setFocusedShot({ rowId: nextRowId, side: prop.id });
      openFullScreen(nextRowId, prop.id);
    },
    [flushPendingPosition, openFullScreen, prop, setFocusedShot],
  );

  // Keyboard shortcuts inside Full-Screen Studio: Esc / Space to close, ← / → to step, 1–5 to toggle stages
  useEffect(() => {
    if (!target || !row || !prop) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        useUiStore.getState().qcMarkupTarget ||
        useUiStore.getState().notifyExecTarget ||
        useUiStore.getState().propertiesOpen
      ) {
        return;
      }
      const el = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable;

      if (e.key === 'Escape') {
        if (typing) {
          el.blur();
          return;
        }
        e.preventDefault();
        if (cropEditing) {
          setCropEditing(false);
        } else {
          handleClose();
        }
        return;
      }

      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space' && el.tagName !== 'BUTTON') {
        e.preventDefault();
        handleClose();
        return;
      }
      if (e.key === 'ArrowLeft' && prevId) {
        e.preventDefault();
        stepTo(prevId);
        return;
      }
      if (e.key === 'ArrowRight' && nextId) {
        e.preventDefault();
        stepTo(nextId);
        return;
      }
      const digit = /^Digit([1-5])$/.exec(e.code);
      if (digit) {
        const stages = applicableStages(row);
        const stage = stages[Number(digit[1]) - 1];
        if (stage) {
          e.preventDefault();
          toggleStage(row.id, prop.id, stage);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, row, prop, prevId, nextId, cropEditing, handleClose, stepTo, toggleStage]);

  if (!target || !row || !prop || !track) return null;

  const outline = shotOutlineStatus(row, prop.id);
  const isLongshot = row.shotType === 'longshot';
  const isQcOk = track.pipeline.qc && !track.qcReject;
  const isQcReject = track.qcReject;
  const isFinalOk = track.pipeline.approved && !track.officeReject && !track.qcReject;
  const isCustomPropAsset = hasCustomPropertyAsset(row, prop.id);
  const { total: markupTotal, fixed: markupFixed, readyForRecheck } = qcMarkupProgress(row, prop.id);
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const displayUrl = highResUrl || localAsset?.reviewUrl || localAsset?.thumbUrl || undefined;
  const posLabel = prop.positionLabel.replace(/\s*#$/, '') || 'Slide';
  const text = (path: RowFieldPath, value: string) => setField(row.id, path, value, { typing: true });
  const displayedPos = posEdit.key === posKey && posEdit.dirty ? posEdit.value : track.position;

  const commitPosition = () => {
    flushPendingPosition();
  };

  const handleWheelZoom = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (stageMode !== 'photo') return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    setZoom((z) => {
      const next = Math.min(6, Math.max(1, Math.round(z * factor * 100) / 100));
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleStageMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (stageMode !== 'photo' || zoom <= 1.01 || e.button !== 0) return;
    e.preventDefault();
    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
  };

  const handleStageMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const d = panDragRef.current;
    if (!d) return;
    setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) });
  };

  const handleStageMouseUp = () => {
    panDragRef.current = null;
  };

  const commitBoxCrop = (c: Crop, typing = false) => {
    setField(row.id, trackPath(prop.id, 'crop'), c, { typing });
  };

  const sourceBadge =
    highResSource === 'elvis-original'
      ? 'Elvis Full-Res'
      : highResSource === 'elvis-highres'
        ? 'Elvis High-Res'
        : highResSource === 'elvis-preview'
          ? 'Elvis Preview'
          : highResSource === 'local-thumb'
            ? 'Synced Thumb'
            : localAsset
              ? 'Local Preview'
              : null;

  const activePropDefs: PropertyDef[] = properties.filter((p) => sides.includes(p.id));
  const anyCompareHasTemplate = activePropDefs.some((p) => {
    const pos = trackOf(row, p.id).position.trim();
    if (!pos) return false;
    const tpl = doc.slotTemplates?.[slotTemplateKey(p.id, pos)];
    return Boolean(tpl?.imageHash && doc.assets[tpl.imageHash] && tpl.box);
  });

  const renderStageButton = (num: number, stage: PipelineStage, customLabel?: string) => {
    const done = track.pipeline[stage];
    const stamp = row.fieldTimes[stagePath(prop.id, stage)];
    return (
      <button
        key={stage}
        type="button"
        className={`srm-stage-btn srm-stage-${stage} ${done ? 'is-done' : ''}`}
        onClick={() => toggleStage(row.id, prop.id, stage)}
        title={
          stamp?.u && stamp.t > 1
            ? `${STAGE_LABELS[stage]}: ${done ? 'Done' : 'Unchecked'} by ${stamp.u} · ${stampTime(stamp.t)}`
            : `Toggle ${STAGE_LABELS[stage]} (Key ${num})`
        }
      >
        <span className="srm-stage-check">{done ? '✓' : num}</span>
        <span>{customLabel ?? STAGE_LABELS[stage]}</span>
      </button>
    );
  };

  return (
    <div
      className="modal-backdrop srm-backdrop no-print"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) handleClose();
        backdropDownRef.current = false;
      }}
    >
      <div
        className={`srm-shell srm-outline-${outline.id}`}
        role="dialog"
        aria-modal="true"
        aria-label={`Shot ${row.shotNum || row.elvisName || 'review'}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <header className="srm-head">
          <div className="srm-head-left">
            <div className="srm-nav-group">
              <button
                type="button"
                className="icon-btn"
                disabled={!prevId}
                onClick={() => stepTo(prevId)}
                title="Previous shot (←)"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="srm-counter">
                {currentIdx >= 0 ? `${currentIdx + 1} / ${navOrder.length}` : '1 / 1'}
              </span>
              <button
                type="button"
                className="icon-btn"
                disabled={!nextId}
                onClick={() => stepTo(nextId)}
                title="Next shot (→)"
              >
                <ChevronRight size={16} />
              </button>
            </div>

            <div className="srm-title-block">
              <h2>{row.shotNum || effectiveElvis?.name || 'Untitled shot'}</h2>
              <span className="prop-pill" style={propertyStyle(prop.color) as CSSProperties}>
                {prop.name}
                {track.position ? ` · ${posLabel} ${track.position}` : ''}
              </span>
              <span className={`select-badge ${track.selectType === 'main' ? 'select-badge-main' : 'select-badge-alt'}`}>
                {track.selectType === 'main' ? 'SELECT' : 'ALT'}
              </span>
              {isSharedShot && isCustomPropAsset && (
                <span className="srm-custom-asset-pill" title={`This shot has a custom retouched asset specifically for ${prop.name}`}>
                  Custom {prop.short} Asset
                </span>
              )}
              {outline.id !== 'none' && (
                <span className={`srm-outline-pill srm-outline-pill-${outline.id}`}>{outline.label}</span>
              )}
            </div>
          </div>

          <div className="srm-head-right">
            {(hasPageTemplate || isSharedShot) && (
              <div className="segmented segmented-sm" title="Switch view mode">
                <button
                  type="button"
                  className={stageMode === 'photo' ? 'seg-active' : ''}
                  onClick={() => {
                    setStageMode('photo');
                    setCropEditing(false);
                  }}
                >
                  Full Photo
                </button>
                {hasPageTemplate && (
                  <button
                    type="button"
                    className={stageMode === 'layout' ? 'seg-active' : ''}
                    onClick={() => {
                      setStageMode('layout');
                      setZoom(1);
                      setPan({ x: 0, y: 0 });
                    }}
                  >
                    <LayoutTemplate size={12} /> In Page Layout
                  </button>
                )}
                {isSharedShot && (
                  <button
                    type="button"
                    className={stageMode === 'compare' ? 'seg-active' : ''}
                    onClick={() => {
                      setStageMode('compare');
                      setCropEditing(false);
                      setZoom(1);
                      setPan({ x: 0, y: 0 });
                    }}
                    title="Verify each property's preview side-by-side for this shared shot"
                  >
                    <Columns2 size={12} /> Verify Props ({sides.length})
                  </button>
                )}
              </div>
            )}

            {stageMode === 'compare' && anyCompareHasTemplate && (
              <button
                type="button"
                className={`btn btn-sm ${compareUseLayout ? 'btn-primary' : ''}`}
                onClick={() => setCompareUseLayout((v) => !v)}
                title="Toggle comparing raw retouched photos vs page layout composites"
              >
                <LayoutTemplate size={12} />
                <span>{compareUseLayout ? 'In Page Layouts' : 'Show In Layouts'}</span>
              </button>
            )}

            {stageMode === 'photo' && (
              <div className="segmented segmented-sm">
                {ZOOM_PRESETS.map((z) => (
                  <button
                    key={z.label}
                    type="button"
                    className={Math.abs(zoom - z.value) < 0.08 ? 'seg-active' : ''}
                    onClick={() => {
                      setZoom(z.value);
                      if (z.value === 1) setPan({ x: 0, y: 0 });
                    }}
                  >
                    {z.label}
                  </button>
                ))}
              </div>
            )}

            {stageMode === 'layout' && hasPageTemplate && (
              <button
                type="button"
                className={`btn btn-sm ${cropEditing ? 'btn-primary' : ''}`}
                onClick={() => setCropEditing((v) => !v)}
                title="Drag photo to pan · drag corners or scroll to resize (100%–600%, aspect locked)"
              >
                <CropIcon size={12} />
                <span>{cropEditing ? 'Done Resizing' : 'Resize / Crop'}</span>
              </button>
            )}

            {(displayUrl || effectiveElvis?.assetId) && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => openQcMarkup(row.id, prop.id)}
                title="Open QC Light-Booth Markup Studio to draw callouts on high-res preview"
              >
                <PenTool size={12} />
                <span>QC Markup{markupTotal > 0 ? ` (${markupFixed}/${markupTotal})` : ''}</span>
              </button>
            )}

            {effectiveElvis?.assetId && stageMode !== 'compare' && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={loadingHighRes}
                onClick={() => void loadPreview(row.id, prop.id, true)}
                title="Refresh high-resolution preview directly from Elvis"
              >
                <RefreshCw size={12} className={loadingHighRes ? 'spin' : ''} />
                <span>{loadingHighRes ? 'Loading…' : 'High-Res'}</span>
              </button>
            )}

            <button type="button" className="icon-btn" onClick={handleClose} title="Close (Space or Esc)">
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Body: Left Visual Stage + Right Full Editable Controls */}
        <div className="srm-body">
          <div
            className={`srm-stage ${stageMode !== 'compare' ? `srm-stage-outline-${outline.id}` : ''} ${zoom > 1.01 && stageMode === 'photo' ? 'srm-stage-pannable' : ''}`}
            onWheel={handleWheelZoom}
            onMouseDown={handleStageMouseDown}
            onMouseMove={handleStageMouseMove}
            onMouseUp={handleStageMouseUp}
            onMouseLeave={handleStageMouseUp}
            onDragOver={(e) => {
              if (stageMode !== 'compare' && e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onDrop={(e) => {
              if (stageMode !== 'compare' && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                void importInto(row.id, e.dataTransfer.files[0], isSharedShot ? prop.id : null);
              }
            }}
          >
            {stageMode === 'compare' && isSharedShot ? (
              <div className="srm-compare-grid">
                <input
                  ref={compareFileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    const targetSide = compareUploadTargetRef.current;
                    if (targetSide) {
                      void importInto(row.id, e.target.files?.[0], targetSide);
                    }
                    e.target.value = '';
                  }}
                />
                {activePropDefs.map((p) => {
                  const pTrack = trackOf(row, p.id);
                  const pHash = effectiveImageHash(row, p.id);
                  const pAsset = pHash ? doc.assets[pHash] : undefined;
                  const pElvis = effectiveElvisAsset(row, p.id);
                  const pCustom = hasCustomPropertyAsset(row, p.id);
                  const pOutline = shotOutlineStatus(row, p.id);
                  const pUrl = pAsset ? pAsset.reviewUrl || pAsset.thumbUrl : undefined;
                  const pPos = pTrack.position.trim();
                  const pTpl = pPos ? doc.slotTemplates?.[slotTemplateKey(p.id, pPos)] : undefined;
                  const pBgAsset = pTpl?.imageHash ? doc.assets[pTpl.imageHash] : undefined;
                  const pHasLayout = Boolean(compareUseLayout && pBgAsset && pTpl?.box);
                  const pLabel = p.positionLabel.replace(/\s*#$/, '') || 'Slot';
                  const isCurrentPanel = p.id === prop.id;

                  return (
                    <div
                      key={p.id}
                      className={`srm-compare-pane ${isCurrentPanel ? 'is-current' : ''}`}
                      style={propertyStyle(p.color) as CSSProperties}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('Files')) {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      }}
                      onDrop={(e) => {
                        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                          e.preventDefault();
                          e.stopPropagation();
                          void importInto(row.id, e.dataTransfer.files[0], p.id);
                        }
                      }}
                    >
                      <div className="srm-compare-pane-head">
                        <div className="srm-compare-pane-title">
                          <span className="prop-pill" style={propertyStyle(p.color) as CSSProperties}>
                            {p.name}
                            {pPos ? ` · ${pLabel} ${pPos}` : ''}
                          </span>
                          <span className={`prop-asset-badge ${pCustom ? 'is-custom' : ''}`}>
                            {pCustom ? 'Separate Retouch' : 'Shared Photo'}
                          </span>
                          {pOutline.id !== 'none' && (
                            <span className={`srm-outline-pill srm-outline-pill-${pOutline.id}`}>{pOutline.label}</span>
                          )}
                        </div>
                        {!isCurrentPanel && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => openFullScreen(row.id, p.id, 'compare')}
                          >
                            Edit {p.short}
                          </button>
                        )}
                      </div>

                      <div className={`srm-compare-pane-media lc-frame-outline-${pOutline.id}`}>
                        {pHasLayout && pBgAsset && pTpl?.box ? (
                          <CompositePageFrame
                            bgAsset={pBgAsset}
                            box={pTpl.box}
                            layerMode={pTpl.layerMode}
                            shotUrl={pUrl}
                            shotAsset={pAsset}
                            crop={pTrack.crop}
                            highResBg
                            className="srm-compare-comp"
                          />
                        ) : pUrl ? (
                          <img src={pUrl} alt="" className="srm-compare-img" draggable={false} />
                        ) : (
                          <div className="srm-compare-empty muted small">No preview attached</div>
                        )}
                      </div>

                      <div className="srm-compare-pane-foot">
                        <span className="muted small srm-compare-fname" title={pElvis.name || pAsset?.fileName || ''}>
                          {pElvis.assetId ? `Elvis: ${pElvis.name || pElvis.assetId}` : pAsset?.fileName || 'No file'}
                        </span>
                        <div className="srm-compare-pane-btns">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              compareUploadTargetRef.current = p.id;
                              compareFileRef.current?.click();
                            }}
                            title={`Drop or choose a separate retouched file just for ${p.name}`}
                          >
                            <ImagePlus size={11} /> Replace {p.short}
                          </button>
                          {pCustom && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => clearTrackImage(row.id, p.id)}
                              title={`Revert ${p.name} back to the shared shot preview`}
                            >
                              <RotateCcw size={11} /> Use Shared
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : stageMode === 'layout' && bgAsset && slotTemplate?.box ? (
              <div ref={layoutStageRef} className="srm-layout-stage-inner">
                <CompositePageFrame
                  bgAsset={bgAsset}
                  box={slotTemplate.box}
                  layerMode={slotTemplate.layerMode}
                  shotUrl={displayUrl}
                  shotAsset={localAsset}
                  crop={track.crop}
                  editing={cropEditing}
                  onCommitCrop={commitBoxCrop}
                  onLiveCropChange={setLiveBoxCrop}
                  highResBg
                  showBoxOutline={cropEditing}
                  className="srm-comp-frame"
                  style={fittedLayout ? { width: `${fittedLayout.w}px`, height: `${fittedLayout.h}px` } : undefined}
                />
                {cropEditing && (() => {
                  const cur = liveBoxCrop ?? track.crop ?? NO_CROP;
                  const zoomPct = Math.round(cur.zoom * 100);
                  const setBoxZoom = (nextZoom: number, typing = false) => {
                    const clamped = Math.min(MAX_CROP_ZOOM, Math.max(1, Math.round(nextZoom * 100) / 100));
                    commitBoxCrop({ ...cur, zoom: clamped }, typing);
                  };
                  return (
                    <div className="srm-crop-bar">
                      <span className="lc-crop-pct">{zoomPct}%</span>
                      <span className="muted small">Aspect locked</span>
                      <button
                        type="button"
                        className="lc-crop-step-btn"
                        disabled={cur.zoom <= 1.01}
                        onClick={() => setBoxZoom(cur.zoom - 0.15)}
                        title="Zoom out 15%"
                      >
                        −
                      </button>
                      <input
                        type="range"
                        min={1}
                        max={MAX_CROP_ZOOM}
                        step={0.05}
                        value={cur.zoom}
                        onChange={(e) => setBoxZoom(Number(e.target.value), true)}
                        aria-label="Resize photo scale (aspect locked)"
                      />
                      <button
                        type="button"
                        className="lc-crop-step-btn"
                        disabled={cur.zoom >= MAX_CROP_ZOOM - 0.01}
                        onClick={() => setBoxZoom(cur.zoom + 0.15)}
                        title="Zoom in 15%"
                      >
                        +
                      </button>
                      <div className="lc-crop-presets">
                        {BOX_CROP_PRESETS.map((z) => (
                          <button
                            key={z}
                            type="button"
                            className={`lc-crop-preset-btn ${Math.abs(cur.zoom - z) < 0.04 ? 'is-active' : ''}`}
                            onClick={() => setBoxZoom(z)}
                          >
                            {Math.round(z * 100)}%
                          </button>
                        ))}
                      </div>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => commitBoxCrop(NO_CROP)}>
                        Reset
                      </button>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => setCropEditing(false)}>
                        Done
                      </button>
                    </div>
                  );
                })()}
              </div>
            ) : displayUrl ? (
              <div
                className="srm-photo-wrap"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                <img
                  src={displayUrl}
                  alt=""
                  draggable={false}
                  className="srm-photo-img"
                  onLoad={(e) => {
                    if (e.currentTarget.naturalWidth > 0) {
                      setImageDims({
                        width: e.currentTarget.naturalWidth,
                        height: e.currentTarget.naturalHeight,
                      });
                    }
                  }}
                />
              </div>
            ) : (
              <div className="srm-no-photo">
                <p>No photo attached yet</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => (isSharedShot ? propFileRef : sharedFileRef).current?.click()}
                >
                  <ImagePlus size={14} /> Choose or drop a photo…
                </button>
              </div>
            )}

            {/* Resolution & hint footer pill on stage */}
            <div className="srm-stage-footer">
              <span className="srm-stage-meta">
                {stageMode === 'compare' ? (
                  <span>
                    {hasDistinctAssets
                      ? `Showing separate retouched previews across ${sides.length} properties`
                      : `All ${sides.length} properties currently share the same photo — drop onto any pane to assign a property-specific retouch`}
                  </span>
                ) : (
                  <>
                    {sourceBadge && <span>{sourceBadge}</span>}
                    {imageDims && (
                      <span>
                        {imageDims.width}×{imageDims.height}px
                      </span>
                    )}
                    {isSharedShot && (
                      <span>{isCustomPropAsset ? `${prop.name} retouch` : 'Shared photo'}</span>
                    )}
                    {stageMode === 'photo' && zoom > 1.01 && <span>{Math.round(zoom * 100)}% · drag to pan</span>}
                  </>
                )}
              </span>
              <span className="muted small">
                {stageMode === 'compare'
                  ? 'Drop a file onto any property pane to update just that property · Esc to close'
                  : `Space / Esc to close · ← → next/prev · drop photo to replace${isSharedShot ? ` (${prop.short} only)` : ''}`}
              </span>
            </div>
          </div>

          {/* Right Panel: Every Option Editable Right Here */}
          <aside className="srm-panel">
            {isSharedShot && (
              <div className="srm-prop-switcher">
                {activePropDefs.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`prop-toggle ${p.id === prop.id ? 'prop-toggle-on' : ''}`}
                    style={propertyStyle(p.color) as CSSProperties}
                    onClick={() => {
                      flushPendingPosition();
                      openFullScreen(row.id, p.id, stageMode);
                    }}
                  >
                    {p.name}
                    {hasCustomPropertyAsset(row, p.id) ? ' ★' : ''}
                  </button>
                ))}
              </div>
            )}

            {/* Key Identification Row: Shot # & Slide/Spread # */}
            <div className="form-grid">
              <label className="field-label">
                <span>Shot #</span>
                <input
                  className="field"
                  value={row.shotNum}
                  onChange={(e) => text('shotNum', e.target.value)}
                  placeholder="e.g. 02C1234"
                />
              </label>
              <label className="field-label">
                <span>{prop.positionLabel}</span>
                <input
                  className="field"
                  list="srm-slot-positions"
                  value={displayedPos}
                  onChange={(e) =>
                    updatePosEdit({
                      key: posKey,
                      rowId: row.id,
                      side: prop.id,
                      value: e.target.value,
                      dirty: true,
                    })
                  }
                  onBlur={commitPosition}
                  onKeyDown={(e) => {
                    const inputEl = e.currentTarget;
                    if (e.key === 'Enter') {
                      commitPosition();
                      inputEl.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      updatePosEdit({
                        key: posKey,
                        rowId: row.id,
                        side: prop.id,
                        value: track.position,
                        dirty: false,
                      });
                      inputEl.blur();
                      requestAnimationFrame(() => inputEl.blur());
                    }
                  }}
                  placeholder="e.g. 1, Cover…"
                />
                <datalist id="srm-slot-positions">
                  {existingPositions.map((pos) => (
                    <option key={pos} value={pos} />
                  ))}
                </datalist>
              </label>
            </div>

            {/* Role & Shot Type */}
            <div className="form-grid">
              <div className="field-label">
                <span>Role in {prop.short}</span>
                <div className="segmented segmented-sm">
                  <button
                    type="button"
                    className={track.selectType === 'main' ? 'seg-active' : ''}
                    onClick={() => setField(row.id, trackPath(prop.id, 'selectType'), 'main')}
                  >
                    Select
                  </button>
                  <button
                    type="button"
                    className={track.selectType === 'alt' ? 'seg-active' : ''}
                    onClick={() => setField(row.id, trackPath(prop.id, 'selectType'), 'alt')}
                  >
                    Alt
                  </button>
                </div>
              </div>
              <div className="field-label">
                <span>Shot type</span>
                <div className="segmented segmented-sm">
                  {(['unassigned', 'closeup', 'longshot'] as ShotType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={row.shotType === t ? 'seg-active' : ''}
                      onClick={() => setField(row.id, 'shotType', t)}
                    >
                      {t === 'unassigned' ? '—' : t === 'closeup' ? 'CU' : 'LS'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Retoucher */}
            <div className="field-label">
              <div className="retoucher-label-row">
                <span>Retoucher</span>
                {myStaffName && track.retoucher.trim().toLowerCase() !== myStaffName.toLowerCase() && (
                  <button
                    type="button"
                    className="link-btn small"
                    onClick={() => setField(row.id, trackPath(prop.id, 'retoucher'), myStaffName)}
                  >
                    Assign to me
                  </button>
                )}
              </div>
              <div className="retoucher-combo">
                {retouchers.length > 0 && (
                  <select
                    className="field field-select retoucher-select"
                    value={retouchers.find((n) => n.toLowerCase() === track.retoucher.trim().toLowerCase()) ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setField(row.id, trackPath(prop.id, 'retoucher'), val === '__clear__' ? '' : val);
                    }}
                  >
                    <option value="">{track.retoucher.trim() ? track.retoucher.trim() : 'Pick staff…'}</option>
                    {retouchers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                    {track.retoucher.trim() && <option value="__clear__">— Unassign —</option>}
                  </select>
                )}
                <input
                  className="field"
                  list="phototrack-retoucher-list"
                  value={track.retoucher}
                  onChange={(e) => text(trackPath(prop.id, 'retoucher'), e.target.value)}
                  onBlur={(e) => {
                    if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
                  }}
                  placeholder="Retoucher name"
                />
              </div>
            </div>

            {/* Notes / Description */}
            <label className="field-label">
              <span>Notes / Description</span>
              <textarea
                className="field"
                rows={3}
                value={row.notes}
                onChange={(e) => text('notes', e.target.value)}
                placeholder="Describe shot, retouch notes, cropping direction…"
              />
            </label>

            {/* Approval & Pipeline Decisions */}
            <section className="srm-decisions">
              <div className="srm-decisions-head">
                <span>Progress &amp; Approvals</span>
                <span className="muted small">{sideStatusLabel(row, prop.id)}</span>
              </div>

              <div className="srm-decision-grid">
                <button
                  type="button"
                  className={`srm-decision-btn srm-dec-qc-ok ${isQcOk ? 'is-on' : ''}`}
                  onClick={() => setQcDecision(row.id, prop.id, isQcOk ? 'clear' : 'ok')}
                >
                  {isQcOk ? '✓ QC OK' : 'QC OK'}
                </button>
                <button
                  type="button"
                  className={`srm-decision-btn srm-dec-reject ${isQcReject ? 'is-on' : ''}`}
                  onClick={() => setQcDecision(row.id, prop.id, isQcReject ? 'clear' : 'reject')}
                >
                  {isQcReject ? '✕ QC Reject' : 'QC Reject'}
                </button>
                {!isLongshot && (
                  <button
                    type="button"
                    className={`srm-decision-btn srm-dec-final-ok ${isFinalOk ? 'is-on' : ''}`}
                    onClick={() => toggleStage(row.id, prop.id, 'approved')}
                  >
                    {isFinalOk ? '✓ Final OK' : 'Final OK (Approve)'}
                  </button>
                )}
                <button
                  type="button"
                  className={`srm-decision-btn srm-dec-reject ${track.officeReject ? 'is-on' : ''}`}
                  onClick={() => setField(row.id, trackPath(prop.id, 'officeReject'), !track.officeReject)}
                >
                  {track.officeReject ? '✕ Disapproved' : 'Disapprove'}
                </button>
              </div>

              <div className="srm-stage-row">
                {renderStageButton(1, 'retouched', 'Retouched')}
                {!isLongshot ? (
                  <>
                    {renderStageButton(3, 'assembled', 'Assembled')}
                    {renderStageButton(4, 'submitted', 'Submitted')}
                  </>
                ) : (
                  <span className="muted small">Longshot — steps 3–5 N/A</span>
                )}
              </div>

              {isQcReject && (
                <div className="srm-reject-details">
                  <QcRejectDetailPanel row={row} side={prop.id} variant="inspector" />
                  <button
                    type="button"
                    className={`btn btn-sm ${readyForRecheck ? 'btn-primary' : ''}`}
                    onClick={() => setQcReadyForRecheck(row.id, prop.id, !readyForRecheck)}
                  >
                    {readyForRecheck ? '✓ Marked Ready for Re-QC' : 'Mark Ready for Re-QC'}
                  </button>
                </div>
              )}
              {track.officeReject && <OfficeRejectDetailPanel row={row} side={prop.id} variant="inspector" />}
            </section>

            {/* Runs In Properties + Add New Property */}
            <div className="field-label">
              <span>Runs in</span>
              <div className="runs-in">
                {properties.map((p) => {
                  const on = sides.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`prop-toggle ${on ? 'prop-toggle-on' : ''}`}
                      style={propertyStyle(p.color) as CSSProperties}
                      aria-pressed={on}
                      onClick={() => setField(row.id, trackPath(p.id, 'on'), !on)}
                    >
                      <span className="prop-toggle-box">{on ? '✓' : ''}</span>
                      {p.name}
                    </button>
                  );
                })}
                <button type="button" className="link-btn small" onClick={openProperties}>
                  + Property…
                </button>
              </div>
            </div>

            <ElvisLink row={row} side={prop.id} />

            <section className="inspector-section">
              <h3>Comments &amp; concerns</h3>
              <CommentThread key={row.id} row={row} />
            </section>

            <div className="srm-panel-footer">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  useUiStore
                    .getState()
                    .openNotifyExec(
                      row.id,
                      prop.id,
                      isQcReject || readyForRecheck ? 'fix-ready' : 'shot-ready',
                    )
                }
              >
                <Bell size={12} /> Notify Exec
              </button>
              {isSharedShot ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => propFileRef.current?.click()}
                    title={`Attach or replace a separate retouched preview specifically for ${prop.name}`}
                  >
                    <ImagePlus size={12} /> {prop.short} Photo
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => sharedFileRef.current?.click()}
                    title="Replace the base shared photo used by properties without a custom override"
                  >
                    Shared Photo
                  </button>
                  {isCustomPropAsset && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => clearTrackImage(row.id, prop.id)}
                      title={`Revert ${prop.name} to use the shared shot photo`}
                    >
                      <RotateCcw size={12} /> Use Shared
                    </button>
                  )}
                </>
              ) : (
                <button type="button" className="btn btn-sm" onClick={() => sharedFileRef.current?.click()}>
                  <ImagePlus size={12} /> {displayUrl ? 'Replace' : 'Add Photo'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  if (confirm('Delete this shot? Undo with ⌘Z.')) {
                    const fallbackNext = nextId ?? prevId;
                    deleteRows([row.id]);
                    if (fallbackNext) openFullScreen(fallbackNext, prop.id);
                    else closeFullScreen();
                  }
                }}
              >
                <Trash2 size={12} /> Delete
              </button>
              <input
                ref={sharedFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  void importInto(row.id, e.target.files?.[0], null);
                  e.target.value = '';
                }}
              />
              <input
                ref={propFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  void importInto(row.id, e.target.files?.[0], prop.id);
                  e.target.value = '';
                }}
              />
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
