import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import {
  currentMilestone,
  layoutSlots,
  qcMarkupProgress,
  rejectLabel,
  rejectsOf,
  sideStatusLabel,
} from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import {
  MAX_CROP_ZOOM,
  STAGE_LABELS,
  stagePath,
  trackOf,
  trackPath,
  type Crop,
  type PipelineStage,
  type PropertyDef,
} from '@/state/schema';
import { stampTime } from '@/lib/format';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';

/**
 * The Layout page: one property at a time, slot by slot — spread 1, spread 2,
 * … — with the select large on the left and its alts beside it on the right,
 * so the whole run of a publication can be looked at AND tracked as pictures.
 *
 * Each photo sits in a fixed frame and can be framed in on its subject: press
 * Crop, drag to move, scroll (or the slider) to zoom. Every card also has
 * direct production controls (Retoucher picker, 1–5 stage buttons, QC Reject /
 * Markup launcher) and Alts can be re-ordered via drag-and-drop or ← / → buttons.
 */

type Size = 's' | 'm' | 'l';
type Shape = 'landscape' | 'portrait' | 'square';

const SIZES: Record<Size, { label: string; main: number }> = {
  s: { label: 'S', main: 240 },
  m: { label: 'M', main: 330 },
  l: { label: 'L', main: 460 },
};
const SHAPES: Record<Shape, { label: string; ratio: number }> = {
  landscape: { label: 'Landscape', ratio: 3 / 2 },
  portrait: { label: 'Portrait', ratio: 2 / 3 },
  square: { label: 'Square', ratio: 1 },
};
/** Alts beside a select, as a share of the select's width. */
const ALT_SCALE = 0.72;

/** Module-level drag payload so dragOver can inspect the dragged card across browsers. */
let activeLayoutDrag: { rowId: string; propId: string; position: string; kind: 'main' | 'alt' } | null = null;

/** A viewer's own preference — remembered on this computer, never in the project. */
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
      /* private mode: just not remembered */
    }
  };
  return [value, set];
}

export function LayoutView() {
  const doc = useTrackerStore((s) => s.doc);
  const retoucherFilter = useTrackerStore((s) => s.filters.retoucher);
  const setFilters = useTrackerStore((s) => s.setFilters);
  const addRow = useTrackerStore((s) => s.addRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const { promptAndImportFiles, duplicateAndPickPhoto } = useFileImport();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = usePref<string>('property', properties[0]?.id ?? '', properties.map((p) => p.id));
  const [size, setSize] = usePref<Size>('size', 'm', Object.keys(SIZES));
  const [shape, setShape] = usePref<Shape>('shape', 'landscape', Object.keys(SHAPES));
  const prop = properties.find((p) => p.id === chosen) ?? properties[0];

  useEffect(() => {
    if (prop?.id) {
      useUiStore.getState().setActivePropertyId(prop.id);
    }
  }, [prop?.id]);

  const slots = useMemo(
    () => (prop ? layoutSlots(doc, prop.id, retoucherFilter) : []),
    [doc, prop, retoucherFilter],
  );

  if (!prop) return <div className="empty-state">Add a property to lay out shots.</div>;

  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const isMyShotsActive =
    Boolean(myStaffName) &&
    (retoucherFilter === 'mine' || retoucherFilter.trim().toLowerCase() === myStaffName.toLowerCase());

  const main = SIZES[size].main;
  const frame = { main, alt: Math.round(main * ALT_SCALE), ratio: SHAPES[shape].ratio };
  const placed = slots.filter((s) => s.position);
  const totalMains = slots.reduce((n, s) => n + s.mains.length, 0);
  const totalAlts = slots.reduce((n, s) => n + s.alts.length, 0);
  const shots = totalMains + totalAlts;

  return (
    <div className="view-col">
      <div className="layout-bar no-print">
        <div className="layout-props">
          {properties.map((p) => (
            <button
              key={p.id}
              className={`prop-toggle ${p.id === prop.id ? 'prop-toggle-on' : ''}`}
              style={propertyStyle(p.color) as CSSProperties}
              onClick={() => setChosen(p.id)}
            >
              {p.name}
            </button>
          ))}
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
        <div className="segmented segmented-sm" title="Frame shape">
          {(Object.keys(SHAPES) as Shape[]).map((k) => (
            <button key={k} className={shape === k ? 'seg-active' : ''} onClick={() => setShape(k)}>
              {SHAPES[k].label}
            </button>
          ))}
        </div>
        <div className="segmented segmented-sm" title="Picture size">
          {(Object.keys(SIZES) as Size[]).map((k) => (
            <button key={k} className={size === k ? 'seg-active' : ''} onClick={() => setSize(k)}>
              {SIZES[k].label}
            </button>
          ))}
        </div>
        <span className="muted small">
          {totalMains} select{totalMains === 1 ? '' : 's'} · {totalAlts} alt{totalAlts === 1 ? '' : 's'} · {placed.length}{' '}
          {prop.positionLabel.replace(/\s*#$/, '').toLowerCase() || 'slot'}
          {placed.length === 1 ? '' : 's'}
        </span>
        {shots > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => useUiStore.getState().openCompare({ propId: prop.id })}
            title="Compare shots side-by-side (Space)"
          >
            Cull &amp; Compare
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => openRow(addRow({ propIds: [prop.id] }))}
          title={`Add a new shot to ${prop.name} (N)`}
        >
          + New shot
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => fileInputRef.current?.click()}
          title={`Import photos into ${prop.name}`}
        >
          Add photos…
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              promptAndImportFiles(e.target.files, { propIds: [prop.id] });
            }
            e.target.value = '';
          }}
        />
      </div>

      <div className="layout-scroll">
        <div className="layout-page" style={propertyStyle(prop.color) as CSSProperties}>
          <header className="layout-head">
            <h1>{prop.name} — layout</h1>
            <span className="layout-legend">
              <span className="select-badge select-badge-main">Main Selects ({totalMains})</span>
              <span className="select-badge select-badge-alt">Alt Shots ({totalAlts})</span>
            </span>
          </header>
          {shots === 0 ? (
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
                  <p>No shots run in {prop.name} yet — drop photos anywhere or add a shot right here.</p>
                  <div className="row-gap center">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => fileInputRef.current?.click()}>
                      Add photos to {prop.name}…
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => openRow(addRow({ propIds: [prop.id] }))}
                    >
                      + New shot in {prop.name}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            slots.map((slot) => {
              const posLen = slot.position.length;
              const numSizeClass = posLen > 18 ? 'slot-num-xlong' : posLen > 5 ? 'slot-num-long' : '';
              const leadRowId = slot.mains[0] ?? slot.alts[0] ?? null;
              return (
                <section
                  key={slot.position || '—'}
                  className={`layout-slot ${slot.position ? '' : 'layout-slot-unplaced'}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      promptAndImportFiles(e.dataTransfer.files, {
                        propIds: [prop.id],
                        position: slot.position,
                        selectType: 'main',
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
                      </>
                    ) : (
                      <>
                        <span className="slot-kind">Not placed yet</span>
                        <span className="muted small">No {prop.positionLabel.toLowerCase()} set</span>
                      </>
                    )}
                    {slot.mains.length + slot.alts.length >= 2 && (
                      <button
                        type="button"
                        className="btn btn-sm slot-compare-btn no-print"
                        onClick={() =>
                          useUiStore.getState().openCompare({
                            propId: prop.id,
                            position: slot.position,
                          })
                        }
                        title="Compare Select vs Alts for this slot side-by-side"
                      >
                        Compare
                      </button>
                    )}
                  </div>
                  <div className="slot-mains">
                    <div className="slot-col-header">
                      <span className="select-badge select-badge-main">SELECT</span>
                      {slot.mains.length > 1 && <span className="muted small">{slot.mains.length} selects</span>}
                    </div>
                    <div className="slot-cards-row">
                      {slot.mains.length === 0 ? (
                        <div className="slot-missing" style={{ width: frame.main, aspectRatio: String(frame.ratio) }}>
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
                          />
                        ))
                      )}
                    </div>
                  </div>
                  <div
                    className="slot-alts"
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('Files')) {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e) => {
                      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        promptAndImportFiles(e.dataTransfer.files, {
                          propIds: [prop.id],
                          position: slot.position,
                          selectType: 'alt',
                        });
                      }
                    }}
                  >
                    <div className="slot-col-header">
                      <span className="select-badge select-badge-alt">ALT SHOTS</span>
                      {slot.alts.length > 0 && (
                        <span className="muted small">
                          {slot.alts.length} backup{slot.alts.length === 1 ? '' : 's'}
                          {slot.alts.length > 1 ? ' · drag or use ← → to reorder' : ''}
                        </span>
                      )}
                      {leadRowId && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost slot-add-alt-btn no-print"
                          onClick={() => duplicateAndPickPhoto(leadRowId, prop.id)}
                          title="Duplicate this slot's general data (slide/spread, description, shot type) as an Alt and choose a photo"
                        >
                          + Add Alt
                        </button>
                      )}
                    </div>
                    <div className="slot-cards-row">
                      {slot.alts.length === 0 ? (
                        <span className="muted small slot-noalts">No alt shots for this slot</span>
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
    </div>
  );
}

/* ------------------------------------------------------------------ */

const NO_CROP: Crop = { x: 50, y: 50, zoom: 1 };

/**
 * Where the photo sits in its frame for a crop: scaled to cover the frame,
 * times the crop's zoom, with the crop's point (percent of the photo) in the
 * middle of the frame — moved only as far as keeps the frame covered.
 * Returns the framing actually shown, so a drag past an edge stops there.
 */
function placement(crop: Crop | null, frameW: number, frameH: number, natW: number, natH: number) {
  const c = crop ?? NO_CROP;
  const scale = Math.max(frameW / natW, frameH / natH) * c.zoom;
  const w = natW * scale;
  const h = natH * scale;
  // The centre point can't come closer to an edge than half the frame.
  const halfX = (frameW / 2 / w) * 100;
  const halfY = (frameH / 2 / h) * 100;
  const x = Math.min(100 - halfX, Math.max(halfX, c.x));
  const y = Math.min(100 - halfY, Math.max(halfY, c.y));
  return {
    shown: { x, y, zoom: c.zoom },
    w,
    h,
    style: { width: w, height: h, left: frameW / 2 - (x / 100) * w, top: frameH / 2 - (y / 100) * h } as CSSProperties,
  };
}

function LayoutCardImpl({
  rowId,
  prop,
  width,
  ratio,
  kind,
  slotPosition,
  siblingIds,
  siblingIndex,
}: {
  rowId: string;
  prop: PropertyDef;
  width: number;
  ratio: number;
  kind: 'main' | 'alt';
  slotPosition: string;
  siblingIds: string[];
  siblingIndex: number;
}) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const asset = useTrackerStore((s) => (row?.imageHash ? s.doc.assets[row.imageHash] : undefined));
  const active = useTrackerStore((s) => s.activeRowId === rowId);
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const moveRowAmongSiblings = useTrackerStore((s) => s.moveRowAmongSiblings);
  const reorderRow = useTrackerStore((s) => s.reorderRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const { importInto, duplicateAndPickPhoto } = useFileImport();
  const [editing, setEditing] = useState(false);
  const [loadedDim, setLoadedDim] = useState<{ w: number; h: number } | null>(null);
  const [dragTarget, setDragTarget] = useState<'before' | 'after' | 'swap' | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // The framing while it's being changed — drawn straight to the image and
  // saved once when the drag ends, never a store update per mouse move.
  const live = useRef<Crop | null>(null);
  const drag = useRef<{ x: number; y: number; start: Crop } | null>(null);

  const saved = row ? trackOf(row, prop.id).crop : null;
  const needsHighRes = editing || (saved?.zoom ?? 1) > 1.35 || width >= 400;
  const url = asset ? (needsHighRes ? asset.reviewUrl || asset.thumbUrl : asset.thumbUrl || asset.reviewUrl) : undefined;
  const natural =
    asset && asset.width > 0 && asset.height > 0
      ? { w: asset.width, h: asset.height }
      : loadedDim;

  useEffect(() => {
    live.current = saved;
  }, [saved]);
  useEffect(() => {
    if (!editing) return undefined;
    const done = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') setEditing(false);
    };
    window.addEventListener('keydown', done);
    return () => window.removeEventListener('keydown', done);
  }, [editing]);

  // Scrolling zooms while framing; a non-passive listener so the page doesn't scroll too.
  useEffect(() => {
    const el = frameRef.current;
    if (!el || !editing) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const c = live.current ?? NO_CROP;
      commit({ ...c, zoom: Math.min(MAX_CROP_ZOOM, Math.max(1, c.zoom * (1 - e.deltaY * 0.0015))) }, true);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  if (!row) return null;
  const side = prop.id;
  const track = trackOf(row, side);
  const rejects = rejectsOf(row, side);
  const milestone = currentMilestone(row, side);
  const { total: markupTotal, fixed: markupFixed, readyForRecheck } = qcMarkupProgress(row, side);
  const isLongshot = row.shotType === 'longshot';
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';

  const height = Math.round(width / ratio);
  const place = (c: Crop | null) => (natural ? placement(c, width, height, natural.w, natural.h) : null);

  const paint = (c: Crop) => {
    const p = place(c);
    live.current = p ? p.shown : c;
    if (imgRef.current && p) Object.assign(imgRef.current.style, { width: `${p.w}px`, height: `${p.h}px`, left: `${p.style.left}px`, top: `${p.style.top}px` });
  };
  /** Save a framing. `typing` folds a run of wheel or slider steps into one undo. */
  const commit = (c: Crop, typing = false) => {
    paint(c);
    // Save what's shown — a crop pushed past an edge is stored where it stopped.
    setField(rowId, trackPath(prop.id, 'crop'), live.current ?? c, { typing });
  };

  const onDown = (e: ReactPointerEvent) => {
    if (!editing) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: place(live.current)?.shown ?? live.current ?? NO_CROP };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    // The photo follows the hand: dragging right brings its left side into view.
    const p = place(d.start);
    if (!p) return;
    paint({ zoom: d.start.zoom, x: clamp(d.start.x - ((e.clientX - d.x) / p.w) * 100), y: clamp(d.start.y - ((e.clientY - d.y) / p.h) * 100) });
  };
  const onUp = () => {
    if (!drag.current) return;
    drag.current = null;
    if (live.current) commit(live.current);
  };

  const label = row.shotNum || row.elvisName || 'Untitled';
  const notes = row.notes.trim();
  const toggleRole = () => setField(rowId, trackPath(prop.id, 'selectType'), kind === 'main' ? 'alt' : 'main');
  const canMoveLeft = siblingIndex > 0;
  const canMoveRight = siblingIndex < siblingIds.length - 1;

  // Drag-and-drop reordering for Alts & Select/Alt role swapping within the same slot
  const onDragStart = (e: ReactDragEvent<HTMLElement>) => {
    if (editing) {
      e.preventDefault();
      return;
    }
    const target = e.target as HTMLElement;
    if (['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(target.tagName)) {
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
      return;
    }
    const d = activeLayoutDrag;
    if (!d || d.rowId === rowId || d.propId !== prop.id || d.position !== slotPosition) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (d.kind !== kind) {
      setDragTarget('swap');
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const isAfter = e.clientX > rect.left + rect.width / 2;
    setDragTarget(isAfter ? 'after' : 'before');
  };

  const onDragLeave = () => {
    if (dragTarget) setDragTarget(null);
  };

  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setDragTarget(null);
      void importInto(rowId, e.dataTransfer.files[0]);
      return;
    }
    e.preventDefault();
    const d = activeLayoutDrag;
    const dropMode = dragTarget;
    setDragTarget(null);
    activeLayoutDrag = null;
    if (!d || d.rowId === rowId || d.propId !== prop.id || d.position !== slotPosition) return;

    if (d.kind !== kind) {
      // Swap Main Select <-> Alt roles between the dragged card and target card
      setField(d.rowId, trackPath(prop.id, 'selectType'), kind);
      setField(rowId, trackPath(prop.id, 'selectType'), d.kind);
      return;
    }

    // Reorder within the same group (e.g. Alts in this slot)
    if (dropMode === 'before') {
      reorderRow(d.rowId, rowId);
    } else {
      const nextSibling = siblingIds[siblingIndex + 1] ?? null;
      reorderRow(d.rowId, nextSibling);
    }
  };

  const onDragEnd = () => {
    setDragTarget(null);
    activeLayoutDrag = null;
  };

  const isQcOk = track.pipeline.qc && !track.qcReject;
  const isQcReject = track.qcReject;

  const STAGE_CARD_SHORT: Record<PipelineStage, string> = {
    retouched: 'Ret',
    qc: 'QC',
    assembled: 'Asm',
    submitted: 'Sub',
    approved: 'App',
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
      className={`layout-card layout-card-${kind} ${active ? 'layout-card-active' : ''} ${rejects.length ? (readyForRecheck ? 'layout-card-reqc' : 'layout-card-rejected') : ''} ${dragTarget ? `layout-card-drop-${dragTarget}` : ''}`}
      style={{ width }}
      draggable={!editing}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <div
        ref={frameRef}
        className={`lc-frame ${editing ? 'lc-frame-editing' : ''}`}
        style={{ height }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={() => !editing && openRow(rowId)}
        title={editing ? 'Drag to move · scroll to zoom' : 'Click to inspect · drag card to reorder'}
      >
        {url ? (
          <img
            ref={imgRef}
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            className={natural ? 'lc-placed' : ''}
            style={place(saved)?.style}
            onLoad={(e) => setLoadedDim({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
          />
        ) : (
          <button
            type="button"
            className="lc-empty lc-empty-btn no-print"
            onClick={(e) => {
              e.stopPropagation();
              useUiStore.getState().requestAltPhotoPicker(rowId);
            }}
            title="Click to choose a photo or drop a JPEG directly onto this card"
          >
            + Choose or drop photo
          </button>
        )}
        <span className={`lc-role-badge select-badge ${kind === 'main' ? 'select-badge-main' : 'select-badge-alt'}`}>
          {kind === 'main'
            ? siblingIds.length > 1
              ? `SELECT #${siblingIndex + 1}`
              : 'SELECT'
            : siblingIds.length > 1
              ? `ALT #${siblingIndex + 1}`
              : 'ALT'}
        </span>
        {rejects.length > 0 && (
          <span className={`tile-reject ${readyForRecheck ? 'tile-reject-reqc' : ''}`}>
            {readyForRecheck ? 'Ready for Re-QC' : rejectLabel(rejects)}
          </span>
        )}
        {!editing && (
          <div className="lc-actions no-print" onClick={(e) => e.stopPropagation()}>
            {siblingIds.length > 1 && (
              <>
                <button
                  type="button"
                  className="lc-action-btn"
                  disabled={!canMoveLeft}
                  onClick={() => moveRowAmongSiblings(rowId, siblingIds, -1)}
                  title="Move earlier in this slot"
                >
                  ←
                </button>
                <button
                  type="button"
                  className="lc-action-btn"
                  disabled={!canMoveRight}
                  onClick={() => moveRowAmongSiblings(rowId, siblingIds, 1)}
                  title="Move later in this slot"
                >
                  →
                </button>
              </>
            )}
            <button
              type="button"
              className="lc-action-btn"
              onClick={() => duplicateAndPickPhoto(rowId, prop.id)}
              title="Duplicate this slide's data as an Alt and choose a replacement photo"
            >
              + Alt
            </button>
            <button
              type="button"
              className="lc-action-btn"
              onClick={toggleRole}
              title={kind === 'main' ? 'Move to Alt shots' : 'Promote to Main Select'}
            >
              {kind === 'main' ? 'Make Alt' : 'Make Select'}
            </button>
            {url && (
              <button type="button" className="lc-action-btn" onClick={() => setEditing(true)} title="Frame this photo on its subject">
                Crop
              </button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <div className="lc-crop-tools no-print">
          <input
            type="range"
            min={1}
            max={MAX_CROP_ZOOM}
            step={0.05}
            value={(live.current ?? saved)?.zoom ?? 1}
            onChange={(e) => commit({ ...(live.current ?? NO_CROP), zoom: Number(e.target.value) }, true)}
            aria-label="Zoom"
          />
          <button className="btn btn-sm btn-ghost" onClick={() => commit(NO_CROP)}>
            Reset
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => setEditing(false)}>
            Done
          </button>
        </div>
      )}
      <figcaption className="lc-caption" onClick={() => openRow(rowId)}>
        <div className="lc-caption-top">
          <span className="lc-name">{label}</span>
          {row.shotType !== 'unassigned' && (
            <span className={`shot-type-tag shot-type-${row.shotType}`}>
              {row.shotType === 'closeup' ? 'CU' : 'LS'}
            </span>
          )}
          {siblingIds.length > 1 && (
            <div className="lc-order-controls no-print" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="lc-order-btn"
                disabled={!canMoveLeft}
                onClick={() => moveRowAmongSiblings(rowId, siblingIds, -1)}
                title={`Move ${kind === 'alt' ? 'Alt' : 'Select'} left`}
              >
                ←
              </button>
              <button
                type="button"
                className="lc-order-btn"
                disabled={!canMoveRight}
                onClick={() => moveRowAmongSiblings(rowId, siblingIds, 1)}
                title={`Move ${kind === 'alt' ? 'Alt' : 'Select'} right`}
              >
                →
              </button>
            </div>
          )}
          <span
            className="lc-status-pill"
            style={{
              color: milestone.color,
              background: milestone.bg,
              borderColor: milestone.border,
            }}
            title={sideStatusLabel(row, side)}
          >
            {milestone.shortLabel}
          </span>
        </div>
        {notes && <p className="lc-notes">{notes}</p>}

        {/* Interactive Production Controls directly on every Layout View card */}
        <div className="lc-prod-deck no-print" onClick={(e) => e.stopPropagation()}>
          <div className="lc-retoucher-row">
            <span className="lc-retoucher-label">Retoucher</span>
            {retouchers.length > 0 && (
              <select
                className="lc-retoucher-select"
                value={retouchers.find((n) => n.toLowerCase() === track.retoucher.trim().toLowerCase()) ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setField(rowId, trackPath(side, 'retoucher'), val === '__clear__' ? '' : val);
                }}
                title="Pick retoucher from production staff"
              >
                <option value="">{track.retoucher.trim() ? track.retoucher.trim() : 'Pick…'}</option>
                {retouchers.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                {track.retoucher.trim() && <option value="__clear__">— Unassign —</option>}
              </select>
            )}
            <input
              className="lc-retoucher-input"
              list="phototrack-retoucher-list"
              value={track.retoucher}
              onChange={(e) => setField(rowId, trackPath(side, 'retoucher'), e.target.value, { typing: true })}
              onBlur={(e) => {
                if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
              }}
              placeholder="Assign…"
              title="Assigned retoucher"
            />
            {myStaffName && track.retoucher.trim().toLowerCase() !== myStaffName.toLowerCase() && (
              <button
                type="button"
                className="lc-assign-me-btn"
                onClick={() => setField(rowId, trackPath(side, 'retoucher'), myStaffName)}
                title={`Assign to ${myStaffName}`}
              >
                Me
              </button>
            )}
            <button
              type="button"
              className="lc-notify-exec-btn"
              onClick={() =>
                useUiStore
                  .getState()
                  .openNotifyExec(
                    rowId,
                    side,
                    isQcReject || readyForRecheck ? 'fix-ready' : 'shot-ready',
                  )
              }
              title="Send a popup notification to the Executive console that this shot or fix is ready for review"
            >
              🔔 Notify
            </button>
          </div>

          <div className="lc-step-bar">
            {renderStageBtn(1, 'retouched')}
            <button
              type="button"
              className={`lc-step-btn lc-step-qc ${isQcOk ? 'lc-step-done' : ''}`}
              onClick={() => setQcDecision(rowId, side, isQcOk ? 'clear' : 'ok')}
              title="Mark QC OK (Step 2)"
            >
              <span className="lc-step-num">2</span>
              <span>QC OK</span>
            </button>
            <button
              type="button"
              className={`lc-step-btn lc-step-reject ${isQcReject ? 'lc-step-reject-on' : ''}`}
              onClick={() => setQcDecision(rowId, side, isQcReject ? 'clear' : 'reject')}
              title="Mark QC Reject"
            >
              <span>QC Rej</span>
            </button>
            {!isLongshot ? (
              <>
                {renderStageBtn(3, 'assembled')}
                {renderStageBtn(4, 'submitted')}
                {renderStageBtn(5, 'approved')}
              </>
            ) : (
              <span className="lc-ls-exempt" title="Longshot — Assembly, Submission & Approval do not apply">
                LS 3–5 N/A
              </span>
            )}
            <button
              type="button"
              className={`lc-step-btn lc-step-reject ${track.officeReject ? 'lc-step-reject-on' : ''}`}
              onClick={() => setField(rowId, trackPath(side, 'officeReject'), !track.officeReject)}
              title="Toggle Office Reject"
            >
              <span>Off Rej</span>
            </button>
          </div>

          {isQcReject && (
            <div className={`lc-qc-bar ${readyForRecheck ? 'lc-qc-bar-ready' : ''}`}>
              <span className="lc-qc-status">
                {readyForRecheck
                  ? `✓ READY FOR RE-QC (${markupFixed}/${markupTotal})`
                  : `QC REJECT${markupTotal > 0 ? ` · ${markupFixed}/${markupTotal} fixed` : ''}`}
              </span>
              <div className="lc-qc-actions">
                <button
                  type="button"
                  className="lc-qc-btn"
                  onClick={() => useUiStore.getState().openQcMarkup(rowId, side)}
                  title="Open numbered QC Markup Studio"
                >
                  Markup{markupTotal > 0 ? ` (${markupTotal})` : ''}
                </button>
                <button
                  type="button"
                  className={`lc-qc-btn ${readyForRecheck ? 'lc-qc-btn-ready-on' : ''}`}
                  onClick={() => setQcReadyForRecheck(rowId, side, !readyForRecheck)}
                  title="Mark fixes complete & ready for Re-QC"
                >
                  {readyForRecheck ? '✓ Ready' : 'Mark Ready'}
                </button>
              </div>
            </div>
          )}
        </div>
      </figcaption>
    </figure>
  );
}

const clamp = (n: number) => Math.min(100, Math.max(0, n));

const LayoutCard = memo(LayoutCardImpl);

