import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Crop as CropIcon, ImagePlus, Layers, Trash2, X } from 'lucide-react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { isSideComplete } from '@/state/selectors';
import {
  MAX_CROP_ZOOM,
  effectiveImageHash,
  slotTemplateKey,
  trackOf,
  type AssetMeta,
  type Crop,
  type PropertyDef,
  type ShotRow,
  type Side,
  type SlotBox,
  type SlotTemplateLayerMode,
} from '@/state/schema';
import { detectImageAlpha, importImageFile } from '@/lib/images';
import { toast } from '@/lib/toast';

export type ShotOutlineId = 'none' | 'qc-ok' | 'final-ok' | 'reject' | 'reqc';

export interface ShotOutlineInfo {
  id: ShotOutlineId;
  label: string;
  color: string;
}

/**
 * Unmistakable border/outline state for every image card & full-screen review stage:
 * - Office Reject / QC Reject -> bold red (#ef4444)
 * - Ready for Re-QC           -> bold amber (#f59e0b)
 * - Final OK (Approved)       -> bold emerald green (#22c55e)
 * - QC OK                     -> bold bright blue/cyan (#38bdf8)
 */
export function shotOutlineStatus(row: ShotRow, side: Side): ShotOutlineInfo {
  const track = trackOf(row, side);
  if (track.officeReject) {
    return { id: 'reject', label: 'OFFICE REJECT', color: '#ef4444' };
  }
  if (track.qcReject && track.qcReadyForRecheck) {
    return { id: 'reqc', label: 'READY FOR RE-QC', color: '#f59e0b' };
  }
  if (track.qcReject) {
    return { id: 'reject', label: 'QC REJECT', color: '#ef4444' };
  }
  if (track.pipeline.approved || (row.shotType === 'longshot' && isSideComplete(row, side))) {
    return { id: 'final-ok', label: 'FINAL OK', color: '#22c55e' };
  }
  if (track.pipeline.qc) {
    return { id: 'qc-ok', label: 'QC OK', color: '#38bdf8' };
  }
  return { id: 'none', label: '', color: '' };
}

export const NO_CROP: Crop = { x: 50, y: 50, zoom: 1 };

const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/**
 * Where the photo sits in its frame for a crop: scaled to cover the frame,
 * times the crop's zoom, with the crop's point (percent of the photo) in the
 * middle of the frame — moved only as far as keeps the frame covered.
 */
export function placement(crop: Crop | null, frameW: number, frameH: number, natW: number, natH: number) {
  if (frameW <= 0 || frameH <= 0 || natW <= 0 || natH <= 0) {
    return {
      shown: crop ?? NO_CROP,
      w: Math.max(1, frameW),
      h: Math.max(1, frameH),
      style: { width: '100%', height: '100%', left: 0, top: 0 } as CSSProperties,
    };
  }
  const c = crop ?? NO_CROP;
  const scale = Math.max(frameW / natW, frameH / natH) * c.zoom;
  const w = natW * scale;
  const h = natH * scale;
  const halfX = (frameW / 2 / w) * 100;
  const halfY = (frameH / 2 / h) * 100;
  const x = Math.min(100 - halfX, Math.max(halfX, c.x));
  const y = Math.min(100 - halfY, Math.max(halfY, c.y));
  return {
    shown: { x, y, zoom: c.zoom },
    w,
    h,
    style: {
      width: w,
      height: h,
      left: frameW / 2 - (x / 100) * w,
      top: frameH / 2 - (y / 100) * h,
    } as CSSProperties,
  };
}

/**
 * Renders a slot page template together with a shot photo cropped inside the
 * replaceable photo box. Supports two layer orders:
 * - 'background' (default): Template sits behind, shot photo sits ON TOP inside the box.
 * - 'overlay': Shot photo sits behind inside the box, transparent PNG template sits ON TOP
 *              so mastheads, text, frames, or alpha cutouts cleanly overlap the photo.
 */
export function CompositePageFrame({
  bgAsset,
  box,
  layerMode = 'background',
  shotUrl,
  shotAsset,
  crop,
  editing = false,
  onCommitCrop,
  highResBg = false,
  showBoxOutline = false,
  showCheckerboard = false,
  className = '',
  style,
}: {
  bgAsset: AssetMeta;
  box: SlotBox | null;
  layerMode?: SlotTemplateLayerMode;
  shotUrl?: string;
  shotAsset?: AssetMeta;
  crop: Crop | null;
  editing?: boolean;
  onCommitCrop?: (crop: Crop, typing?: boolean) => void;
  highResBg?: boolean;
  showBoxOutline?: boolean;
  showCheckerboard?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const [bgDim, setBgDim] = useState<{ w: number; h: number } | null>(null);
  const [shotDim, setShotDim] = useState<{ w: number; h: number } | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const live = useRef<Crop | null>(crop);
  const drag = useRef<{ x: number; y: number; start: Crop } | null>(null);

  useEffect(() => {
    live.current = crop;
  }, [crop]);

  // Track rendered pixel dimensions of the replaceable photo box so crop math is pixel-accurate at any scale.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [box?.x, box?.y, box?.w, box?.h]);

  const bgNatural =
    bgAsset.width > 0 && bgAsset.height > 0
      ? { w: bgAsset.width, h: bgAsset.height }
      : bgDim;
  const shotNatural =
    shotAsset && shotAsset.width > 0 && shotAsset.height > 0
      ? { w: shotAsset.width, h: shotAsset.height }
      : shotDim;

  const place = (c: Crop | null) =>
    shotNatural && boxSize.w > 0 && boxSize.h > 0
      ? placement(c, boxSize.w, boxSize.h, shotNatural.w, shotNatural.h)
      : null;

  const paint = (c: Crop) => {
    const p = place(c);
    live.current = p ? p.shown : c;
    if (imgRef.current && p) {
      Object.assign(imgRef.current.style, {
        width: `${p.w}px`,
        height: `${p.h}px`,
        left: `${p.style.left}px`,
        top: `${p.style.top}px`,
      });
    }
  };

  const commit = (c: Crop, typing = false) => {
    paint(c);
    onCommitCrop?.(live.current ?? c, typing);
  };

  // Non-passive wheel listener for zooming inside the replaceable box while editing crop
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !editing) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const c = live.current ?? NO_CROP;
      commit({ ...c, zoom: Math.min(MAX_CROP_ZOOM, Math.max(1, c.zoom * (1 - e.deltaY * 0.0015))) }, true);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const onDown = (e: ReactPointerEvent) => {
    if (!editing || !shotUrl) return;
    e.preventDefault();
    e.stopPropagation();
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
      x: clampPct(d.start.x - ((e.clientX - d.x) / p.w) * 100),
      y: clampPct(d.start.y - ((e.clientY - d.y) / p.h) * 100),
    });
  };

  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    if (live.current) commit(live.current);
  };

  const bgUrl = highResBg ? bgAsset.reviewUrl || bgAsset.thumbUrl : bgAsset.reviewUrl || bgAsset.thumbUrl;
  const aspectRatio = bgNatural ? `${bgNatural.w} / ${bgNatural.h}` : '16 / 10';
  const placed = place(crop);
  const isOverlay = layerMode === 'overlay';

  const templateImg = (
    <img
      src={bgUrl}
      alt=""
      draggable={false}
      className={isOverlay ? 'comp-page-overlay' : 'comp-page-bg'}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth > 0) {
          setBgDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
        }
      }}
    />
  );

  const photoBoxEl = box && (
    <div
      ref={boxRef}
      className={[
        'comp-page-box',
        isOverlay ? 'comp-page-box-under' : 'comp-page-box-over',
        editing ? 'comp-page-box-editing' : '',
        showBoxOutline ? 'comp-page-box-outlined' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        left: `${box.x}%`,
        top: `${box.y}%`,
        width: `${box.w}%`,
        height: `${box.h}%`,
      }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      title={
        editing
          ? isOverlay
            ? 'Drag to reposition photo behind PNG overlay · scroll to zoom'
            : 'Drag to reposition photo · scroll to zoom inside layout box'
          : undefined
      }
    >
      {shotUrl ? (
        <img
          ref={imgRef}
          src={shotUrl}
          alt=""
          draggable={false}
          className={placed ? 'comp-page-shot lc-placed' : 'comp-page-shot comp-page-shot-cover'}
          style={placed?.style}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setShotDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
            }
          }}
        />
      ) : (
        <div className="comp-page-box-empty">Photo box</div>
      )}
    </div>
  );

  return (
    <div
      className={[
        'comp-page-frame',
        isOverlay ? 'comp-page-frame-overlay' : 'comp-page-frame-bg',
        showCheckerboard && isOverlay ? 'comp-page-checkerboard' : '',
        editing ? 'comp-page-editing' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ aspectRatio, ...style }}
    >
      {isOverlay ? (
        <>
          {photoBoxEl}
          {templateImg}
        </>
      ) : (
        <>
          {templateImg}
          {photoBoxEl}
        </>
      )}
    </div>
  );
}

/**
 * Left-column page layout preview shown directly underneath a slot's Spread / Slide heading.
 * Supports both:
 * - Background layout images (photo placed on top inside the replaceable box)
 * - Transparent PNG overlays with alpha channels (PNG placed on top of the photo)
 */
export function SlotPagePreview({
  prop,
  position,
  previewRowId,
  previewLabel,
}: {
  prop: PropertyDef;
  position: string;
  previewRowId: string | null;
  previewLabel?: string;
}) {
  const key = position.trim() ? slotTemplateKey(prop.id, position) : '';
  const template = useTrackerStore((s) => (key ? s.doc.slotTemplates?.[key] : undefined));
  const bgAsset = useTrackerStore((s) => (template?.imageHash ? s.doc.assets[template.imageHash] : undefined));
  const previewRow = useTrackerStore((s) => (previewRowId ? s.doc.rows[previewRowId] : undefined));
  const previewHash = previewRow ? effectiveImageHash(previewRow, prop.id) : null;
  const previewAsset = useTrackerStore((s) => (previewHash ? s.doc.assets[previewHash] : undefined));
  const setSlotTemplate = useTrackerStore((s) => s.setSlotTemplate);

  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [boxEditorOpen, setBoxEditorOpen] = useState(false);

  if (!position.trim()) return null;

  const layerMode: SlotTemplateLayerMode = template?.layerMode === 'overlay' ? 'overlay' : 'background';

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name)) {
      toast('Please choose a JPEG or PNG image for the page layout preview.', 'bad');
      return;
    }
    setBusy(true);
    try {
      const [asset, hasAlpha] = await Promise.all([
        importImageFile(file, useTrackerStore.getState().doc.assets),
        detectImageAlpha(file),
      ]);
      const detectedMode: SlotTemplateLayerMode = hasAlpha ? 'overlay' : 'background';
      const defaultBox: SlotBox = hasAlpha ? { x: 0, y: 0, w: 100, h: 100 } : { x: 14, y: 14, w: 72, h: 72 };
      const nextBox = template?.box ?? defaultBox;
      setSlotTemplate(prop.id, position, { image: asset, box: nextBox, layerMode: detectedMode });
      if (!template?.box) {
        setBoxEditorOpen(true);
      }
      const posName = `${prop.positionLabel.replace(/\s*#$/, '')} ${position}`;
      toast(
        hasAlpha
          ? `PNG alpha detected — set as Overlay on top of photo (${posName})`
          : `Set background page layout (${posName})`,
        'good',
        2800,
      );
    } catch {
      toast(`Could not read ${file.name}`, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const toggleLayerMode = () => {
    const nextMode: SlotTemplateLayerMode = layerMode === 'overlay' ? 'background' : 'overlay';
    setSlotTemplate(prop.id, position, { layerMode: nextMode });
  };

  const onDragOver = (e: ReactDragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.stopPropagation();
      if (!dragOver) setDragOver(true);
    }
  };

  const onDragLeave = (e: ReactDragEvent) => {
    if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const onDrop = (e: ReactDragEvent) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      void handleFile(e.dataTransfer.files[0]);
    }
  };

  const previewUrl = previewAsset ? previewAsset.reviewUrl || previewAsset.thumbUrl : undefined;
  const previewCrop = previewRow ? trackOf(previewRow, prop.id).crop : null;

  return (
    <div
      className={`slot-page-preview ${dragOver ? 'slot-page-preview-drop' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {bgAsset ? (
        <>
          <div
            className="slot-page-thumb-wrap"
            onClick={() => setBoxEditorOpen(true)}
            title="Click to adjust the replaceable photo box or layer order on this page layout"
          >
            <CompositePageFrame
              bgAsset={bgAsset}
              box={template?.box ?? null}
              layerMode={layerMode}
              shotUrl={previewUrl}
              shotAsset={previewAsset}
              crop={previewCrop}
              showBoxOutline={!previewUrl}
            />
            {previewLabel && (
              <span className="slot-page-live-pill no-print">{previewLabel}</span>
            )}
            <button
              type="button"
              className={`slot-page-layer-pill no-print ${layerMode === 'overlay' ? 'is-overlay' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleLayerMode();
              }}
              title={
                layerMode === 'overlay'
                  ? 'Transparent PNG is ON TOP of photo — click to switch to Photo on Top'
                  : 'Photo is ON TOP of background — click to switch to PNG Overlay on Top'
              }
            >
              <Layers size={9} />
              <span>{layerMode === 'overlay' ? 'PNG Over' : 'BG Layer'}</span>
            </button>
          </div>
          <div className="slot-page-controls no-print">
            <button
              type="button"
              className="slot-page-btn slot-page-btn-primary"
              onClick={() => setBoxEditorOpen(true)}
              title="Draw or resize the replaceable photo box and choose background vs PNG alpha overlay"
            >
              <CropIcon size={11} />
              <span>{template?.box ? 'Edit Box' : 'Set Box'}</span>
            </button>
            <button
              type="button"
              className="slot-page-btn"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              title="Replace page background or transparent PNG overlay image"
            >
              <ImagePlus size={11} />
              <span>Page</span>
            </button>
            <button
              type="button"
              className="slot-page-btn slot-page-btn-danger"
              onClick={() => setSlotTemplate(prop.id, position, { clear: true })}
              title="Remove page layout preview"
            >
              <Trash2 size={11} />
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="slot-page-dropzone no-print"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          title="Drop a page background JPEG or transparent PNG overlay here (or click) so every shot & Alt previews right inside the page"
        >
          <ImagePlus size={16} strokeWidth={1.8} />
          <span>{busy ? 'Loading page…' : 'Page preview'}</span>
          <span className="slot-page-drop-hint">BG or alpha PNG</span>
        </button>
      )}

      {boxEditorOpen && bgAsset && (
        <SlotBoxEditorModal
          prop={prop}
          position={position}
          bgAsset={bgAsset}
          initialBox={template?.box ?? (layerMode === 'overlay' ? { x: 0, y: 0, w: 100, h: 100 } : { x: 14, y: 14, w: 72, h: 72 })}
          initialLayerMode={layerMode}
          previewUrl={previewUrl}
          previewAsset={previewAsset}
          previewCrop={previewCrop}
          onReplacePage={() => fileRef.current?.click()}
          onSave={(box, nextMode) => {
            setSlotTemplate(prop.id, position, { box, layerMode: nextMode });
            setBoxEditorOpen(false);
          }}
          onClose={() => setBoxEditorOpen(false)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

type HandleCorner = 'nw' | 'ne' | 'sw' | 'se';
type BoxDragMode =
  | { kind: 'draw'; startX: number; startY: number }
  | { kind: 'move'; startX: number; startY: number; orig: SlotBox }
  | { kind: 'resize'; corner: HandleCorner; startX: number; startY: number; orig: SlotBox };

function SlotBoxEditorModal({
  prop,
  position,
  bgAsset,
  initialBox,
  initialLayerMode,
  previewUrl,
  previewAsset,
  previewCrop,
  onReplacePage,
  onSave,
  onClose,
}: {
  prop: PropertyDef;
  position: string;
  bgAsset: AssetMeta;
  initialBox: SlotBox;
  initialLayerMode: SlotTemplateLayerMode;
  previewUrl?: string;
  previewAsset?: AssetMeta;
  previewCrop: Crop | null;
  onReplacePage: () => void;
  onSave: (box: SlotBox, layerMode: SlotTemplateLayerMode) => void;
  onClose: () => void;
}) {
  const [box, setBox] = useState<SlotBox>(initialBox);
  const [layerMode, setLayerMode] = useState<SlotTemplateLayerMode>(initialLayerMode);
  const [showPhotoPreview, setShowPhotoPreview] = useState(true);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<BoxDragMode | null>(null);
  const backdropDownRef = useRef(false);

  // If the user replaces the template image while the modal is open, keep layerMode synced to the newly detected mode.
  useEffect(() => {
    setLayerMode(initialLayerMode);
  }, [bgAsset.hash, initialLayerMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onSave(box, layerMode);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [box, layerMode, onClose, onSave]);

  const toPct = (clientX: number, clientY: number): [number, number] => {
    const el = stageRef.current;
    if (!el) return [0, 0];
    const r = el.getBoundingClientRect();
    return [
      clampPct(((clientX - r.left) / Math.max(1, r.width)) * 100),
      clampPct(((clientY - r.top) / Math.max(1, r.height)) * 100),
    ];
  };

  const onStageDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [px, py] = toPct(e.clientX, e.clientY);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { kind: 'draw', startX: px, startY: py };
    setBox({ x: px, y: py, w: 2, h: 2 });
  };

  const onBoxDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const [px, py] = toPct(e.clientX, e.clientY);
    stageRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = { kind: 'move', startX: px, startY: py, orig: box };
  };

  const onHandleDown = (corner: HandleCorner) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const [px, py] = toPct(e.clientX, e.clientY);
    stageRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = { kind: 'resize', corner, startX: px, startY: py, orig: box };
  };

  const onStageMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const [px, py] = toPct(e.clientX, e.clientY);
    const round2 = (n: number) => Math.round(n * 100) / 100;

    if (d.kind === 'draw') {
      const x1 = Math.min(d.startX, px);
      const y1 = Math.min(d.startY, py);
      const w = Math.max(2, Math.abs(px - d.startX));
      const h = Math.max(2, Math.abs(py - d.startY));
      setBox({
        x: round2(x1),
        y: round2(y1),
        w: round2(Math.min(100 - x1, w)),
        h: round2(Math.min(100 - y1, h)),
      });
      return;
    }

    if (d.kind === 'move') {
      const dx = px - d.startX;
      const dy = py - d.startY;
      const nx = Math.min(100 - d.orig.w, Math.max(0, d.orig.x + dx));
      const ny = Math.min(100 - d.orig.h, Math.max(0, d.orig.y + dy));
      setBox({ ...d.orig, x: round2(nx), y: round2(ny) });
      return;
    }

    const { orig, corner } = d;
    let left = orig.x;
    let top = orig.y;
    let right = orig.x + orig.w;
    let bottom = orig.y + orig.h;

    if (corner === 'nw' || corner === 'sw') left = Math.min(right - 2, Math.max(0, px));
    if (corner === 'ne' || corner === 'se') right = Math.max(left + 2, Math.min(100, px));
    if (corner === 'nw' || corner === 'ne') top = Math.min(bottom - 2, Math.max(0, py));
    if (corner === 'sw' || corner === 'se') bottom = Math.max(top + 2, Math.min(100, py));

    setBox({
      x: round2(left),
      y: round2(top),
      w: round2(right - left),
      h: round2(bottom - top),
    });
  };

  const onStageUp = () => {
    dragRef.current = null;
  };

  const posTitle = `${prop.positionLabel.replace(/\s*#$/, '')} ${position}`;
  const aspectRatio = bgAsset.width > 0 && bgAsset.height > 0 ? `${bgAsset.width} / ${bgAsset.height}` : '16 / 10';

  return (
    <div
      className="modal-backdrop no-print"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) onClose();
        backdropDownRef.current = false;
      }}
    >
      <div
        className="modal slot-box-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Set photo box for ${posTitle}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>Page Layout &amp; Photo Box — {posTitle}</h2>
            <p className="muted small">
              {layerMode === 'overlay'
                ? 'PNG Overlay on Top: your transparent PNG (masthead, text, cutout) sits OVER the photo. Size the box where the photo should appear behind it.'
                : 'Photo on Top: your page layout sits in the background and each shot & Alt drops ON TOP inside the blue photo opening.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)">
            <X size={15} />
          </button>
        </div>

        <div className="slot-box-editor-toolbar">
          <div className="segmented segmented-sm" role="group" aria-label="Template layer order">
            <button
              type="button"
              className={layerMode === 'background' ? 'seg-active' : ''}
              onClick={() => setLayerMode('background')}
              title="Template image is a background layer; the shot photo sits ON TOP inside the box"
            >
              <Layers size={11} /> Photo on Top (BG)
            </button>
            <button
              type="button"
              className={layerMode === 'overlay' ? 'seg-active' : ''}
              onClick={() => setLayerMode('overlay')}
              title="Template is a transparent PNG with alpha channel; it sits ON TOP of the shot photo"
            >
              <Layers size={11} /> PNG Overlay on Top
            </button>
          </div>

          <button
            type="button"
            className={`btn btn-sm ${showPhotoPreview ? 'btn-primary' : ''}`}
            onClick={() => setShowPhotoPreview((v) => !v)}
          >
            {showPhotoPreview ? 'Previewing Shot' : 'Show Shot Preview'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setBox({ x: 0, y: 0, w: 100, h: 100 })}
            title="Fill full page bleed"
          >
            Full Bleed
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setBox({ x: 5, y: 10, w: 43, h: 80 })}
            title="Left page of a 2-page spread"
          >
            Left Page
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setBox({ x: 52, y: 10, w: 43, h: 80 })}
            title="Right page of a 2-page spread"
          >
            Right Page
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onReplacePage}>
            Change File…
          </button>
          <span className="spacer" />
          <span className="muted small">
            X {Math.round(box.x)}% · Y {Math.round(box.y)}% · W {Math.round(box.w)}% · H {Math.round(box.h)}%
          </span>
        </div>

        <div className="slot-box-stage-wrap">
          <div
            ref={stageRef}
            className="slot-box-stage"
            style={{ aspectRatio }}
            onPointerDown={onStageDown}
            onPointerMove={onStageMove}
            onPointerUp={onStageUp}
            onPointerCancel={onStageUp}
          >
            <CompositePageFrame
              bgAsset={bgAsset}
              box={showPhotoPreview ? box : null}
              layerMode={layerMode}
              shotUrl={showPhotoPreview ? previewUrl : undefined}
              shotAsset={showPhotoPreview ? previewAsset : undefined}
              crop={previewCrop}
              highResBg
              showCheckerboard
              className="slot-box-stage-comp"
            />
            <div
              className="slot-box-overlay"
              style={{
                left: `${box.x}%`,
                top: `${box.y}%`,
                width: `${box.w}%`,
                height: `${box.h}%`,
              }}
              onPointerDown={onBoxDown}
            >
              <span className="slot-box-tag">
                {layerMode === 'overlay' ? 'Photo Behind PNG' : 'Photo Opening'}
              </span>
              {(['nw', 'ne', 'sw', 'se'] as HandleCorner[]).map((c) => (
                <div
                  key={c}
                  className={`slot-box-handle slot-box-handle-${c}`}
                  onPointerDown={onHandleDown(c)}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onSave(box, layerMode)}>
            Save Page Layout
          </button>
        </div>
      </div>
    </div>
  );
}
