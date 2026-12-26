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
import { fetchHighResElvisPreview } from '@/lib/elvis/autoSync';
import { importImageFile } from '@/lib/images';
import { stampTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { propertyStyle } from '@/state/properties';
import { qcMarkupProgress } from '@/state/selectors';
import {
  effectiveImageHash,
  trackOf,
  trackPath,
  type QcMarkupItem,
  type QcMarkupTool,
  type QcStroke,
  type Side,
} from '@/state/schema';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { useProperties } from '@/components/ui/hooks';

type CanvasMode = 'select' | QcMarkupTool | 'pan';

const MARKUP_COLORS = [
  { id: 'red', label: 'Red', hex: '#ef4444' },
  { id: 'yellow', label: 'Yellow', hex: '#facc15' },
  { id: 'cyan', label: 'Cyan', hex: '#22d3ee' },
  { id: 'green', label: 'Lime', hex: '#4ade80' },
  { id: 'magenta', label: 'Magenta', hex: '#f472b6' },
];

const LINE_WIDTH_PRESETS: Array<{ id: string; label: string; width: number; hint: string }> = [
  { id: 'xs', label: 'XS', width: 1.2, hint: 'Hairline (1.2) — best for small faces & wide group shots' },
  { id: 's', label: 'S', width: 2.0, hint: 'Fine line (2.0)' },
  { id: 'm', label: 'M', width: 3.2, hint: 'Standard line (3.2)' },
  { id: 'l', label: 'L', width: 5.0, hint: 'Bold line (5.0)' },
];

const POINT_SCALE_PRESETS: Array<{ id: string; label: string; scale: number; hint: string }> = [
  { id: 'xs', label: 'XS', scale: 0.6, hint: 'Micro # badges & pins (60%) — keeps small people visible' },
  { id: 's', label: 'S', scale: 0.8, hint: 'Small # badges & pins (80%)' },
  { id: 'm', label: 'M', scale: 1.0, hint: 'Standard # badges & pins (100%)' },
  { id: 'l', label: 'L', scale: 1.25, hint: 'Large # badges & pins (125%)' },
];

const TOOL_OPTIONS: Array<{ id: CanvasMode; label: string; icon: string; hint: string }> = [
  {
    id: 'select',
    label: 'Edit / Move',
    icon: '↖',
    hint: 'Select, move, or resize any existing mark or # pin (Shortcut: V)',
  },
  { id: 'circle', label: 'Circle', icon: '◯', hint: 'Drag to circle an area on the photo' },
  { id: 'arrow', label: 'Arrow', icon: '↗', hint: 'Drag to point an arrow at a detail' },
  { id: 'rect', label: 'Box', icon: '▢', hint: 'Drag a box around a region' },
  { id: 'pen', label: 'Draw', icon: '✎', hint: 'Freehand draw on the photo' },
  { id: 'pin', label: 'Pin', icon: '●', hint: 'Click to drop a numbered pin' },
  { id: 'pan', label: 'Pan', icon: '✋', hint: 'Drag to pan around when zoomed in (or hold Space)' },
];

type DragHandleRole =
  | 'nw'
  | 'ne'
  | 'se'
  | 'sw'
  | 'start'
  | 'end'
  | 'pin';

type ActiveManipulation =
  | {
      kind: 'move-anchor';
      itemId: string;
      startMouse: [number, number];
      initialAnchor: [number, number];
      initialStrokes: QcStroke[];
      movePinToo: boolean;
      moved: boolean;
    }
  | {
      kind: 'move-stroke';
      itemId: string;
      strokeIdx: number;
      startMouse: [number, number];
      initialStrokes: QcStroke[];
      initialAnchor: [number, number];
    }
  | {
      kind: 'resize-handle';
      itemId: string;
      strokeIdx: number;
      handle: DragHandleRole;
      startMouse: [number, number];
      initialStrokes: QcStroke[];
      initialAnchor: [number, number];
    };

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Math.round(v * 10000) / 10000));
}

/** Compute the visual attachment point of a stroke so a leader line can connect to the #N badge if moved away. */
function getStrokeReferencePoint(stroke: QcStroke | undefined): [number, number] | null {
  if (!stroke || stroke.points.length === 0) return null;
  if (stroke.tool === 'pin' || stroke.tool === 'arrow') {
    return stroke.points[0];
  }
  if (stroke.tool === 'circle' || stroke.tool === 'rect') {
    const p0 = stroke.points[0];
    const p1 = stroke.points[stroke.points.length - 1];
    return [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  }
  return stroke.points[0];
}

export function QcMarkupModal() {
  const target = useUiStore((s) => s.qcMarkupTarget);
  const closeQcMarkup = useUiStore((s) => s.closeQcMarkup);
  const openQcMarkup = useUiStore((s) => s.openQcMarkup);

  const row = useTrackerStore((s) => (target ? s.doc.rows[target.rowId] : undefined));
  const properties = useProperties();
  const side: Side = target?.side ?? properties[0]?.id ?? 'mag';
  const prop = properties.find((p) => p.id === side) ?? properties[0];
  const track = row ? trackOf(row, side) : null;
  const effectiveHash = row ? effectiveImageHash(row, side) : null;
  const localAsset = useTrackerStore((s) =>
    effectiveHash ? s.doc.assets[effectiveHash] : undefined,
  );
  const setField = useTrackerStore((s) => s.setField);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const addQcMarkupItem = useTrackerStore((s) => s.addQcMarkupItem);
  const addStrokeToQcMarkupItem = useTrackerStore((s) => s.addStrokeToQcMarkupItem);
  const replaceQcMarkupItemStrokes = useTrackerStore((s) => s.replaceQcMarkupItemStrokes);
  const updateQcMarkupItemGeometry = useTrackerStore((s) => s.updateQcMarkupItemGeometry);
  const applyQcMarkupStyleToAll = useTrackerStore((s) => s.applyQcMarkupStyleToAll);
  const updateQcMarkupNote = useTrackerStore((s) => s.updateQcMarkupNote);
  const deleteQcMarkupItem = useTrackerStore((s) => s.deleteQcMarkupItem);
  const toggleQcMarkupFixed = useTrackerStore((s) => s.toggleQcMarkupFixed);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const assignQcRejectRef = useTrackerStore((s) => s.assignQcRejectRef);

  const refAsset = useTrackerStore((s) =>
    track?.qcRejectRefHash ? s.doc.assets[track.qcRejectRefHash] : undefined,
  );

  // High-res Elvis preview state
  const [highResUrl, setHighResUrl] = useState<string | null>(null);
  const [highResSource, setHighResSource] = useState<
    'elvis-original' | 'elvis-highres' | 'elvis-preview' | 'local' | 'local-thumb' | null
  >(null);
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const [loadingHighRes, setLoadingHighRes] = useState(false);
  const [highResError, setHighResError] = useState<string | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const backdropDownRef = useRef(false);

  // Canvas interaction state
  const [tool, setTool] = useState<CanvasMode>('circle');
  const [color, setColor] = useState<string>('#ef4444');
  const [lineWidth, setLineWidth] = useState<number>(2.0);
  const [pointScale, setPointScale] = useState<number>(0.8);
  const [drawTargetMode, setDrawTargetMode] = useState<'new' | 'append' | 'redraw'>('new');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [hideMarks, setHideMarks] = useState<boolean>(false);
  const [filterMode, setFilterMode] = useState<'all' | 'open' | 'fixed'>('all');

  // Zoom & Pan state
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState<boolean>(false);
  const isPanningRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(
    null,
  );

  // Active drawing stroke or manipulation in progress
  const [draftStroke, setDraftStroke] = useState<QcStroke | null>(null);
  const activeManipRef = useRef<ActiveManipulation | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const noteInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const refFileInputRef = useRef<HTMLInputElement | null>(null);

  const revokeCurrentBlob = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const loadPreview = useCallback(
    async (showToast = false) => {
      if (!row) return;
      setLoadingHighRes(true);
      setHighResError(null);
      try {
        const res = await fetchHighResElvisPreview(row.id, side);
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
                ? `Pulled full-res Elvis original (${res.fileName || 'latest'}${dimLabel})`
                : res.source === 'elvis-highres'
                  ? `Pulled high-res Elvis preview (${res.fileName || 'latest'}${dimLabel})`
                  : res.source === 'elvis-preview'
                    ? `Pulled Elvis preview (${res.fileName || 'latest'}${dimLabel})`
                    : res.source === 'local-thumb'
                      ? 'Only a synced thumbnail is available locally — link to Elvis for high-res'
                      : `Loaded local review preview${dimLabel}`;
            toast(label, res.source === 'local-thumb' ? 'info' : 'good', 2600);
          }
        } else {
          setHighResError(res.error ?? 'Could not load preview');
          if (showToast && res.error) toast(res.error, 'bad');
        }
      } catch (err) {
        setHighResError(String(err));
      } finally {
        setLoadingHighRes(false);
      }
    },
    [row, side, revokeCurrentBlob],
  );

  useEffect(() => {
    if (!target || !row) return;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHighResUrl(null);
    setHighResSource(null);
    setImageDims(null);
    revokeCurrentBlob();
    void loadPreview(false);
    return () => {
      revokeCurrentBlob();
    };
  }, [target?.rowId, target?.side]);

  // Select first item by default when opening
  useEffect(() => {
    if (!track) return;
    if (track.qcMarkupItems.length > 0 && !selectedItemId) {
      setSelectedItemId(track.qcMarkupItems[0].id);
    } else if (
      selectedItemId &&
      !track.qcMarkupItems.some((item) => item.id === selectedItemId)
    ) {
      setSelectedItemId(track.qcMarkupItems[0]?.id ?? null);
      setDrawTargetMode('new');
    }
  }, [track?.qcMarkupItems, selectedItemId]);

  // Sync toolbar width/scale/color indicators when user clicks a different #N item
  const selectedItem: QcMarkupItem | undefined = useMemo(
    () => track?.qcMarkupItems.find((i) => i.id === selectedItemId),
    [track?.qcMarkupItems, selectedItemId],
  );

  useEffect(() => {
    if (!selectedItem) return;
    if (selectedItem.scale !== undefined) {
      setPointScale(selectedItem.scale);
    }
    const primaryStroke = selectedItem.strokes[selectedItem.strokes.length - 1];
    if (primaryStroke) {
      if (primaryStroke.width !== undefined) setLineWidth(primaryStroke.width);
      if (primaryStroke.color) setColor(primaryStroke.color);
    }
  }, [selectedItemId]);

  // Keyboard shortcuts inside the modal (Esc to close, H to hide marks, Space to pan, V for Select/Edit)
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing =
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(el?.tagName) || el?.isContentEditable;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (drawTargetMode !== 'new') {
          setDrawTargetMode('new');
          return;
        }
        closeQcMarkup();
        return;
      }
      if (typing) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
      } else if (e.key.toLowerCase() === 'h') {
        setHideMarks(true);
      } else if (e.key.toLowerCase() === 'v') {
        setTool('select');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
      if (e.key.toLowerCase() === 'h') setHideMarks(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [target, closeQcMarkup, drawTargetMode]);

  const items = track?.qcMarkupItems ?? [];
  const filteredItems = useMemo(() => {
    if (filterMode === 'open') return items.filter((i) => !i.fixed);
    if (filterMode === 'fixed') return items.filter((i) => i.fixed);
    return items;
  }, [items, filterMode]);

  if (!target || !row || !track || !prop) return null;

  const displayUrl = highResUrl || localAsset?.reviewUrl || localAsset?.thumbUrl || null;
  const progress = qcMarkupProgress(row, side);
  const stamp = row.fieldTimes[trackPath(side, 'qcReject')];

  /** Convert a mouse event on the SVG overlay to normalized [0..1, 0..1] coordinates. */
  const getNormalizedPoint = (e: { clientX: number; clientY: number }): [number, number] => {
    const svg = svgRef.current;
    if (!svg) return [0.5, 0.5];
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return [0.5, 0.5];
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
  };

  /** Start moving a #N callout badge directly on the photo. */
  const handleStartDragAnchor = (e: ReactMouseEvent, item: QcMarkupItem) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedItemId(item.id);
    const pt = getNormalizedPoint(e);
    // If the item is a single Pin and the badge hasn't been detached, moving the badge moves the pin too unless Alt/Shift is held
    const isSinglePin =
      item.strokes.length === 1 &&
      item.strokes[0].tool === 'pin' &&
      Math.hypot(
        item.anchor[0] - item.strokes[0].points[0][0],
        item.anchor[1] - item.strokes[0].points[0][1],
      ) < 0.04 &&
      !e.altKey &&
      !e.shiftKey;

    activeManipRef.current = {
      kind: 'move-anchor',
      itemId: item.id,
      startMouse: pt,
      initialAnchor: [...item.anchor],
      initialStrokes: item.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p]) })),
      movePinToo: isSinglePin,
      moved: false,
    };
  };

  /** Start moving an existing stroke when grabbed on the canvas. */
  const handleStartMoveStroke = (
    e: ReactMouseEvent,
    item: QcMarkupItem,
    strokeIdx: number,
  ) => {
    if (e.button !== 0 || spacePressed || tool === 'pan') return;
    e.stopPropagation();
    setSelectedItemId(item.id);
    const pt = getNormalizedPoint(e);
    activeManipRef.current = {
      kind: 'move-stroke',
      itemId: item.id,
      strokeIdx,
      startMouse: pt,
      initialStrokes: item.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p]) })),
      initialAnchor: [...item.anchor],
    };
  };

  /** Start dragging a resize or endpoint handle on the selected stroke. */
  const handleStartResizeHandle = (
    e: ReactMouseEvent,
    item: QcMarkupItem,
    strokeIdx: number,
    handle: DragHandleRole,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedItemId(item.id);
    const pt = getNormalizedPoint(e);
    activeManipRef.current = {
      kind: 'resize-handle',
      itemId: item.id,
      strokeIdx,
      handle,
      startMouse: pt,
      initialStrokes: item.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p]) })),
      initialAnchor: [...item.anchor],
    };
  };

  const handleCanvasMouseDown = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (tool === 'pan' || spacePressed) {
      isPanningRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        panX: pan.x,
        panY: pan.y,
      };
      return;
    }

    if (tool === 'select') {
      // In Edit/Move mode, dragging empty canvas pans when zoomed in
      if (zoom > 1) {
        isPanningRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          panX: pan.x,
          panY: pan.y,
        };
      }
      return;
    }

    const pt = getNormalizedPoint(e);
    if (tool === 'pin') {
      const stroke: QcStroke = { tool: 'pin', color, width: lineWidth, points: [pt] };
      // Offset the #N badge slightly above-right of the pin target so the number never covers a small face
      const pinAnchor: [number, number] = [
        clamp01(pt[0] + 0.016 * pointScale),
        clamp01(pt[1] - 0.022 * pointScale),
      ];
      commitStroke(stroke, pinAnchor);
      return;
    }

    setDraftStroke({
      tool,
      color,
      width: lineWidth,
      points: tool === 'pen' ? [pt] : [pt, pt],
    });
  };

  const handleCanvasMouseMove = (e: ReactMouseEvent<HTMLDivElement | SVGSVGElement>) => {
    if (isPanningRef.current) {
      const dx = e.clientX - isPanningRef.current.startX;
      const dy = e.clientY - isPanningRef.current.startY;
      setPan({
        x: isPanningRef.current.panX + dx,
        y: isPanningRef.current.panY + dy,
      });
      return;
    }

    const manip = activeManipRef.current;
    if (manip) {
      const pt = getNormalizedPoint(e);
      const dx = pt[0] - manip.startMouse[0];
      const dy = pt[1] - manip.startMouse[1];

      if (manip.kind === 'move-anchor') {
        if (Math.hypot(dx, dy) > 0.002) manip.moved = true;
        const nextAnchor: [number, number] = [
          clamp01(manip.initialAnchor[0] + dx),
          clamp01(manip.initialAnchor[1] + dy),
        ];
        if (manip.movePinToo && manip.initialStrokes.length === 1) {
          const s0 = manip.initialStrokes[0];
          const nextStrokes: QcStroke[] = [
            {
              ...s0,
              points: s0.points.map((p) => [clamp01(p[0] + dx), clamp01(p[1] + dy)]),
            },
          ];
          updateQcMarkupItemGeometry(
            row.id,
            side,
            manip.itemId,
            { anchor: nextAnchor, strokes: nextStrokes },
            { dragging: true },
          );
        } else {
          updateQcMarkupItemGeometry(
            row.id,
            side,
            manip.itemId,
            { anchor: nextAnchor },
            { dragging: true },
          );
        }
        return;
      }

      if (manip.kind === 'move-stroke') {
        const nextStrokes = manip.initialStrokes.map((st, idx) => {
          if (idx !== manip.strokeIdx) return st;
          return {
            ...st,
            points: st.points.map((p) => [clamp01(p[0] + dx), clamp01(p[1] + dy)] as [number, number]),
          };
        });
        const nextAnchor: [number, number] =
          manip.strokeIdx === 0
            ? [clamp01(manip.initialAnchor[0] + dx), clamp01(manip.initialAnchor[1] + dy)]
            : manip.initialAnchor;
        updateQcMarkupItemGeometry(
          row.id,
          side,
          manip.itemId,
          { strokes: nextStrokes, anchor: nextAnchor },
          { dragging: true },
        );
        return;
      }

      if (manip.kind === 'resize-handle') {
        const orig = manip.initialStrokes[manip.strokeIdx];
        if (!orig || orig.points.length === 0) return;
        let updatedStroke: QcStroke = orig;

        if (orig.tool === 'pin') {
          updatedStroke = { ...orig, points: [[clamp01(pt[0]), clamp01(pt[1])]] };
        } else if (orig.tool === 'arrow' && orig.points.length >= 2) {
          const p0: [number, number] =
            manip.handle === 'start' ? [clamp01(pt[0]), clamp01(pt[1])] : orig.points[0];
          const p1: [number, number] =
            manip.handle === 'end'
              ? [clamp01(pt[0]), clamp01(pt[1])]
              : orig.points[orig.points.length - 1];
          updatedStroke = { ...orig, points: [p0, p1] };
        } else if ((orig.tool === 'circle' || orig.tool === 'rect') && orig.points.length >= 2) {
          const [a, b] = [orig.points[0], orig.points[orig.points.length - 1]];
          let minX = Math.min(a[0], b[0]);
          let maxX = Math.max(a[0], b[0]);
          let minY = Math.min(a[1], b[1]);
          let maxY = Math.max(a[1], b[1]);

          if (manip.handle === 'nw') {
            minX = clamp01(pt[0]);
            minY = clamp01(pt[1]);
          } else if (manip.handle === 'ne') {
            maxX = clamp01(pt[0]);
            minY = clamp01(pt[1]);
          } else if (manip.handle === 'se') {
            maxX = clamp01(pt[0]);
            maxY = clamp01(pt[1]);
          } else if (manip.handle === 'sw') {
            minX = clamp01(pt[0]);
            maxY = clamp01(pt[1]);
          }
          updatedStroke = {
            ...orig,
            points: [
              [minX, minY],
              [maxX, maxY],
            ],
          };
        } else if (orig.tool === 'pen' && orig.points.length >= 2) {
          // Scale freehand points within bounding box
          const xs = orig.points.map((p) => p[0]);
          const ys = orig.points.map((p) => p[1]);
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minY = Math.min(...ys);
          const maxY = Math.max(...ys);
          const spanX = Math.max(0.01, maxX - minX);
          const spanY = Math.max(0.01, maxY - minY);

          let newMinX = minX;
          let newMaxX = maxX;
          let newMinY = minY;
          let newMaxY = maxY;
          if (manip.handle === 'nw') {
            newMinX = clamp01(pt[0]);
            newMinY = clamp01(pt[1]);
          } else if (manip.handle === 'ne') {
            newMaxX = clamp01(pt[0]);
            newMinY = clamp01(pt[1]);
          } else if (manip.handle === 'se') {
            newMaxX = clamp01(pt[0]);
            newMaxY = clamp01(pt[1]);
          } else if (manip.handle === 'sw') {
            newMinX = clamp01(pt[0]);
            newMaxY = clamp01(pt[1]);
          }
          const newSpanX = Math.max(0.008, newMaxX - newMinX);
          const newSpanY = Math.max(0.008, newMaxY - newMinY);
          updatedStroke = {
            ...orig,
            points: orig.points.map((p) => [
              clamp01(newMinX + ((p[0] - minX) / spanX) * newSpanX),
              clamp01(newMinY + ((p[1] - minY) / spanY) * newSpanY),
            ]),
          };
        }

        const nextStrokes = manip.initialStrokes.map((st, idx) =>
          idx === manip.strokeIdx ? updatedStroke : st,
        );
        updateQcMarkupItemGeometry(
          row.id,
          side,
          manip.itemId,
          { strokes: nextStrokes },
          { dragging: true },
        );
        return;
      }
    }

    if (!draftStroke) return;
    const pt = getNormalizedPoint(e);
    setDraftStroke((prev) => {
      if (!prev) return null;
      if (prev.tool === 'pen') {
        return { ...prev, points: [...prev.points, pt] };
      }
      return { ...prev, points: [prev.points[0], pt] };
    });
  };

  const commitStroke = (stroke: QcStroke, defaultAnchor: [number, number]) => {
    if (
      drawTargetMode === 'redraw' &&
      selectedItemId &&
      items.some((i) => i.id === selectedItemId)
    ) {
      replaceQcMarkupItemStrokes(row.id, side, selectedItemId, [stroke], defaultAnchor);
      setDrawTargetMode('new');
      toast(
        `Updated mark #${items.find((i) => i.id === selectedItemId)?.number ?? ''}`,
        'good',
        1800,
      );
      return;
    }

    if (
      drawTargetMode === 'append' &&
      selectedItemId &&
      items.some((i) => i.id === selectedItemId)
    ) {
      addStrokeToQcMarkupItem(row.id, side, selectedItemId, stroke);
      setTimeout(() => {
        noteInputRefs.current[selectedItemId]?.focus();
      }, 30);
      return;
    }

    const newId = addQcMarkupItem(row.id, side, {
      note: '',
      strokes: [stroke],
      anchor: defaultAnchor,
      scale: pointScale,
    });
    setSelectedItemId(newId);
    setTimeout(() => {
      noteInputRefs.current[newId]?.focus();
    }, 40);
  };

  const handleCanvasMouseUp = () => {
    if (isPanningRef.current) {
      isPanningRef.current = null;
      return;
    }
    if (activeManipRef.current) {
      const manip = activeManipRef.current;
      activeManipRef.current = null;
      if (manip.kind === 'move-anchor' && !manip.moved) {
        noteInputRefs.current[manip.itemId]?.focus();
      }
      return;
    }
    if (!draftStroke) return;
    const stroke = draftStroke;
    setDraftStroke(null);

    if (stroke.points.length >= 2) {
      const [p0, p1] = [stroke.points[0], stroke.points[stroke.points.length - 1]];
      const dist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      // If user just clicked without dragging on circle/rect/arrow, create a small proportional circle around the click
      if (dist < 0.006 && stroke.tool !== 'pen') {
        const r = 0.022 * pointScale;
        const adjusted: QcStroke = {
          ...stroke,
          tool: 'circle',
          points: [
            [Math.max(0, p0[0] - r), Math.max(0, p0[1] - r)],
            [Math.min(1, p0[0] + r), Math.min(1, p0[1] + r)],
          ],
        };
        commitStroke(adjusted, [p0[0], Math.max(0.02, p0[1] - r)]);
        return;
      }
      const anchor: [number, number] =
        stroke.tool === 'arrow'
          ? p0
          : [Math.min(p0[0], p1[0]), Math.max(0.02, Math.min(p0[1], p1[1]))];
      commitStroke(stroke, anchor);
    }
  };

  const handleSelectColor = (nextHex: string) => {
    setColor(nextHex);
    if (selectedItem && selectedItem.strokes.length > 0) {
      const nextStrokes = selectedItem.strokes.map((st) => ({ ...st, color: nextHex }));
      updateQcMarkupItemGeometry(row.id, side, selectedItem.id, { strokes: nextStrokes });
    }
  };

  const handleSelectLineWidth = (nextW: number) => {
    setLineWidth(nextW);
    if (selectedItem && selectedItem.strokes.length > 0) {
      const nextStrokes = selectedItem.strokes.map((st) => ({ ...st, width: nextW }));
      updateQcMarkupItemGeometry(row.id, side, selectedItem.id, { strokes: nextStrokes });
    }
  };

  const handleSelectPointScale = (nextScale: number) => {
    setPointScale(nextScale);
    if (selectedItem) {
      updateQcMarkupItemGeometry(row.id, side, selectedItem.id, { scale: nextScale });
    }
  };

  const handleApplySizeToAll = () => {
    if (items.length === 0) return;
    applyQcMarkupStyleToAll(row.id, side, { width: lineWidth, scale: pointScale });
    toast(
      `Applied line & point size to all ${items.length} mark${items.length === 1 ? '' : 's'}`,
      'good',
      2000,
    );
  };

  const handleUndoLastStrokeOnItem = (item: QcMarkupItem) => {
    if (item.strokes.length === 0) return;
    const nextStrokes = item.strokes.slice(0, -1);
    updateQcMarkupItemGeometry(row.id, side, item.id, { strokes: nextStrokes });
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoom((z) => {
      const next = Math.min(6, Math.max(1, Math.round((z + delta) * 100) / 100));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleAddTextOnlyPoint = () => {
    const offset = (items.length % 8) * 0.06;
    const newId = addQcMarkupItem(row.id, side, {
      note: '',
      strokes: [],
      anchor: [0.05, Math.min(0.88, 0.07 + offset)],
      scale: pointScale,
    });
    setSelectedItemId(newId);
    setTimeout(() => {
      noteInputRefs.current[newId]?.focus();
    }, 40);
  };

  const handleRefFileUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('Please choose a JPEG or PNG image.', 'bad');
      return;
    }
    try {
      const asset = await importImageFile(file);
      assignQcRejectRef(row.id, side, asset);
      toast(`Attached reference JPEG (${file.name})`, 'good', 2400);
    } catch {
      toast(`Could not read ${file.name}`, 'bad');
    }
  };

  const handleMarkAllReadyForRecheck = () => {
    const nextReady = !track.qcReadyForRecheck;
    setQcReadyForRecheck(row.id, side, nextReady);
    if (nextReady) {
      toast(
        `Marked ${row.shotNum || 'shot'} Ready for Print Re-QC (${items.length}/${items.length} fixed)`,
        'good',
        3000,
      );
    } else {
      toast('Reopened QC Reject status', 'info', 2000);
    }
  };

  const handleFinishAndReadyForRecheck = () => {
    setQcReadyForRecheck(row.id, side, true);
    toast(
      `Finished fixes — ${row.shotNum || 'Shot'} is now marked Ready for Re-QC`,
      'good',
      3200,
    );
    closeQcMarkup();
  };

  const handleApproveQcOk = () => {
    setQcDecision(row.id, side, 'ok');
    toast(`Approved 2 QC OK on ${row.shotNum || 'shot'} (${prop.name})`, 'good', 2400);
    closeQcMarkup();
  };

  // Counter-scale factor so zooming in to 200%-300% keeps lines and badges crisp instead of huge
  const zoomCompensation = Math.pow(zoom, 0.55);

  const isElvisHighRes =
    highResSource === 'elvis-original' ||
    highResSource === 'elvis-highres' ||
    highResSource === 'elvis-preview';
  const dimSuffix = imageDims ? ` · ${imageDims.width}×${imageDims.height}` : '';

  return (
    <div
      className="modal-backdrop qc-markup-backdrop no-print"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          closeQcMarkup();
        }
        backdropDownRef.current = false;
      }}
      role="dialog"
      aria-modal="true"
      aria-label="QC Light-Booth Markup & Retoucher Checklist"
    >
      <div className="qc-markup-modal" onClick={(e) => e.stopPropagation()}>
        {/* Top Header */}
        <header className="qc-markup-topbar">
          <div className="qc-markup-title-group">
            <span className="qc-markup-badge-icon">QC LIGHT BOOTH</span>
            <h2>{row.shotNum || row.elvisName || 'Untitled Shot'}</h2>
            {row.notes && <span className="qc-markup-shot-desc">{row.notes}</span>}
            <div className="qc-markup-prop-tabs">
              {properties.map((p) => {
                const isCurrent = p.id === side;
                const pTrack = trackOf(row, p.id);
                const pCount = pTrack.qcMarkupItems.length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`qc-prop-pill ${isCurrent ? 'active' : ''}`}
                    style={propertyStyle(p.color) as CSSProperties}
                    onClick={() => openQcMarkup(row.id, p.id)}
                  >
                    <span>{p.name}</span>
                    {pTrack.position && <span className="qc-prop-pos">#{pTrack.position}</span>}
                    {pCount > 0 && <span className="qc-prop-count">{pCount}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="qc-markup-topbar-right">
            {/* High-Res Elvis Source Status */}
            <div className="qc-elvis-status">
              <span
                className={`qc-source-pill ${isElvisHighRes ? 'is-elvis' : 'is-local'}`}
                title={
                  highResSource === 'local-thumb'
                    ? 'Only a synced thumbnail is stored locally. Link this shot to Elvis to pull a full high-res review image.'
                    : undefined
                }
              >
                {loadingHighRes
                  ? '⟳ Pulling High-Res Preview…'
                  : highResSource === 'elvis-original'
                    ? `✓ Elvis Full-Res${dimSuffix}`
                    : highResSource === 'elvis-highres'
                      ? `✓ Elvis High-Res${dimSuffix}`
                      : highResSource === 'elvis-preview'
                        ? `✓ Elvis Preview${dimSuffix}`
                        : highResSource === 'local-thumb'
                          ? `⚠ Synced Thumb Only${dimSuffix}`
                          : row.elvisAssetId
                            ? `Elvis Asset: ${row.elvisName || row.elvisAssetId}${dimSuffix}`
                            : `Local Review${dimSuffix}`}
              </span>
              {row.elvisAssetId && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingHighRes}
                  onClick={() => void loadPreview(true)}
                  title="Pull the latest high-resolution preview rendition from WoodWing Elvis"
                >
                  {loadingHighRes ? 'Pulling…' : '↻ Pull High-Res'}
                </button>
              )}
            </div>

            <button type="button" className="btn btn-sm" onClick={closeQcMarkup}>
              Close (Esc)
            </button>
          </div>
        </header>

        {/* Main Split Workspace: Interactive High-Res Canvas Left, Numbered Checklist Right */}
        <div className="qc-markup-workspace">
          {/* LEFT: Interactive High-Res Canvas */}
          <div className="qc-canvas-column">
            {/* Drawing, Size & Zoom Toolbar */}
            <div className="qc-canvas-toolbar">
              <div className="qc-tool-group" role="group" aria-label="Markup drawing tools">
                {TOOL_OPTIONS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`qc-tool-btn ${tool === t.id && !spacePressed ? 'active' : ''}`}
                    onClick={() => setTool(t.id)}
                    title={t.hint}
                  >
                    <span className="qc-tool-icon">{t.icon}</span>
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>

              <div className="qc-color-group" role="group" aria-label="Markup color">
                {MARKUP_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`qc-color-swatch ${color === c.hex ? 'active' : ''}`}
                    style={{ '--swatch': c.hex } as CSSProperties}
                    onClick={() => handleSelectColor(c.hex)}
                    title={`Markup color: ${c.label} (updates selected mark & new drawings)`}
                  />
                ))}
              </div>

              {/* Line Thickness & Point/Badge Size Controls */}
              <div className="qc-size-controls" role="group" aria-label="Line and point size">
                <div className="qc-size-pill-group">
                  <span className="qc-size-label">Line</span>
                  {LINE_WIDTH_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`qc-size-btn ${Math.abs(lineWidth - p.width) < 0.3 ? 'active' : ''}`}
                      onClick={() => handleSelectLineWidth(p.width)}
                      title={p.hint}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="qc-size-pill-group">
                  <span className="qc-size-label">Point</span>
                  {POINT_SCALE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`qc-size-btn ${Math.abs(pointScale - p.scale) < 0.08 ? 'active' : ''}`}
                      onClick={() => handleSelectPointScale(p.scale)}
                      title={p.hint}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {items.length > 1 && (
                  <button
                    type="button"
                    className="qc-apply-all-size-btn"
                    onClick={handleApplySizeToAll}
                    title="Apply the current Line & Point size to all marks on this photo"
                  >
                    Size All ({items.length})
                  </button>
                )}
              </div>

              {selectedItem && (
                <div className="qc-target-mode-group">
                  <button
                    type="button"
                    className={`qc-mode-toggle ${drawTargetMode === 'redraw' ? 'is-redraw' : ''}`}
                    onClick={() => {
                      setDrawTargetMode((m) => (m === 'redraw' ? 'new' : 'redraw'));
                      if (tool === 'select' || tool === 'pan') setTool('circle');
                    }}
                    title={`Replace #${selectedItem.number}'s drawing on the photo while keeping its note text`}
                  >
                    {drawTargetMode === 'redraw'
                      ? `↺ Redrawing #${selectedItem.number} (Draw now)`
                      : `↺ Redraw #${selectedItem.number}`}
                  </button>

                  <button
                    type="button"
                    className={`qc-mode-toggle ${drawTargetMode === 'append' ? 'active' : ''}`}
                    onClick={() => {
                      setDrawTargetMode((m) => (m === 'append' ? 'new' : 'append'));
                      if (tool === 'select' || tool === 'pan') setTool('arrow');
                    }}
                    title="When enabled, new drawings attach to the currently selected checklist item instead of creating a new number"
                  >
                    {drawTargetMode === 'append'
                      ? `➕ Adding to #${selectedItem.number}`
                      : `➕ Add to #${selectedItem.number}`}
                  </button>
                </div>
              )}

              <div className="qc-zoom-group">
                <button
                  type="button"
                  className={`qc-tool-btn ${hideMarks ? 'active' : ''}`}
                  onClick={() => setHideMarks((v) => !v)}
                  title="Temporarily hide drawings to inspect underlying retouching (or hold H)"
                >
                  {hideMarks ? '👁 Hidden' : '👁 Hide (H)'}
                </button>
                <div className="qc-zoom-pills">
                  {[1, 1.5, 2, 3, 4].map((z) => (
                    <button
                      key={z}
                      type="button"
                      className={`qc-zoom-btn ${Math.abs(zoom - z) < 0.1 ? 'active' : ''}`}
                      onClick={() => {
                        setZoom(z);
                        if (z === 1) setPan({ x: 0, y: 0 });
                      }}
                    >
                      {z * 100}%
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Light-Booth Viewport */}
            <div
              className={`qc-canvas-viewport ${
                tool === 'pan' || spacePressed
                  ? 'cursor-grab'
                  : tool === 'select'
                    ? 'cursor-default'
                    : 'cursor-crosshair'
              }`}
              onWheel={handleWheel}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
              onMouseLeave={handleCanvasMouseUp}
            >
              {displayUrl ? (
                <div
                  className="qc-canvas-stage"
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  }}
                >
                  <img
                    src={displayUrl}
                    alt={row.shotNum || 'Shot preview'}
                    className="qc-canvas-img"
                    draggable={false}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setImageDims({ width: img.naturalWidth, height: img.naturalHeight });
                      }
                    }}
                  />
                  <svg
                    ref={svgRef}
                    className="qc-canvas-svg"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    onMouseDown={handleCanvasMouseDown}
                  >
                    <defs>
                      {MARKUP_COLORS.map((c) => (
                        <marker
                          key={c.id}
                          id={`qc-arrow-${c.id}`}
                          viewBox="0 0 10 10"
                          refX="8"
                          refY="5"
                          markerWidth="4.2"
                          markerHeight="4.2"
                          orient="auto-start-reverse"
                        >
                          <path d="M 0 1.2 L 10 5 L 0 8.8 z" fill={c.hex} />
                        </marker>
                      ))}
                      <marker
                        id="qc-arrow-fixed"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="4.2"
                        markerHeight="4.2"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1.2 L 10 5 L 0 8.8 z" fill="#22c55e" />
                      </marker>
                    </defs>

                    {!hideMarks &&
                      items.map((item) => {
                        const isSelected = item.id === selectedItemId;
                        const itemScale = item.scale ?? 0.8;
                        const primaryRefPt = getStrokeReferencePoint(item.strokes[0]);
                        const anchorDist = primaryRefPt
                          ? Math.hypot(
                              item.anchor[0] - primaryRefPt[0],
                              item.anchor[1] - primaryRefPt[1],
                            )
                          : 0;
                        const leaderColor = item.fixed
                          ? '#22c55e'
                          : item.strokes[0]?.color ?? '#ef4444';

                        return (
                          <g
                            key={item.id}
                            className={`qc-svg-item ${item.fixed ? 'is-fixed' : ''} ${
                              isSelected ? 'is-selected' : ''
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedItemId(item.id);
                            }}
                          >
                            {/* Subtle leader line when the #N badge is positioned away from a small detail */}
                            {primaryRefPt && anchorDist > 0.014 && (
                              <line
                                x1={item.anchor[0] * 1000}
                                y1={item.anchor[1] * 1000}
                                x2={primaryRefPt[0] * 1000}
                                y2={primaryRefPt[1] * 1000}
                                stroke={leaderColor}
                                strokeWidth={Math.max(0.8, 1.1 / zoomCompensation)}
                                strokeDasharray={`${3 / zoomCompensation} ${3 / zoomCompensation}`}
                                opacity={0.85}
                              />
                            )}

                            {item.strokes.map((st, sIdx) =>
                              renderSvgStroke({
                                stroke: st,
                                strokeIdx: sIdx,
                                fixed: item.fixed,
                                selected: isSelected,
                                itemScale,
                                zoomCompensation,
                                onMouseDownMove: (e) => handleStartMoveStroke(e, item, sIdx),
                                onMouseDownHandle: (e, role) =>
                                  handleStartResizeHandle(e, item, sIdx, role),
                              }),
                            )}
                          </g>
                        );
                      })}

                    {!hideMarks &&
                      draftStroke &&
                      renderSvgStroke({
                        stroke: draftStroke,
                        strokeIdx: -1,
                        fixed: false,
                        selected: true,
                        itemScale: pointScale,
                        zoomCompensation,
                      })}
                  </svg>

                  {/* HTML Overlay Callout Badges (#1, #2, #3...) — draggable & scalable */}
                  {!hideMarks && (
                    <div className="qc-badges-layer">
                      {items.map((item) => {
                        const isSelected = item.id === selectedItemId;
                        const primaryColor = item.strokes[0]?.color ?? '#ef4444';
                        const itemScale = item.scale ?? 0.8;
                        const effectiveBadgeScale = itemScale / zoomCompensation;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`qc-callout-pin ${item.fixed ? 'is-fixed' : ''} ${
                              isSelected ? 'is-selected' : ''
                            }`}
                            style={
                              {
                                left: `${item.anchor[0] * 100}%`,
                                top: `${item.anchor[1] * 100}%`,
                                '--pin-color': item.fixed ? '#16a34a' : primaryColor,
                                '--pin-scale': effectiveBadgeScale,
                              } as CSSProperties
                            }
                            title={`#${item.number}: ${item.note || '(No note text yet)'} — Drag to move #${
                              item.number
                            } badge`}
                            onMouseDown={(e) => handleStartDragAnchor(e, item)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span>{item.number}</span>
                            {item.fixed && <span className="qc-pin-check">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="qc-canvas-empty">
                  <p>{highResError || 'No photo attached to this shot yet.'}</p>
                  {row.elvisAssetId && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void loadPreview(true)}
                    >
                      Pull High-Res Preview from Elvis
                    </button>
                  )}
                </div>
              )}

              <div className="qc-canvas-hint-bar">
                <span>
                  {drawTargetMode === 'redraw' && selectedItem ? (
                    <strong className="qc-hint-highlight">
                      ↺ Redraw Mode active for #{selectedItem.number}: Draw or click on the photo now to replace its mark (Esc to cancel).
                    </strong>
                  ) : (
                    <>
                      <strong>Edit anytime:</strong> Drag any <b># number</b>, shape, or white handle to move/resize it · Use <b>Line / Point (XS–L)</b> to shrink marks for small faces · Hold <kbd>Space</kbd> to pan · Hold <kbd>H</kbd> to hide marks.
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>

          {/* RIGHT: Numbered Reject Points & Retoucher Checklist */}
          <aside className="qc-checklist-column">
            {/* Progress & Status Header */}
            <div
              className={`qc-checklist-status-banner ${
                track.qcReadyForRecheck ? 'is-ready-recheck' : 'is-on-reject'
              }`}
            >
              <div className="qc-status-banner-top">
                <div>
                  <span className="qc-status-kicker">
                    {track.qcReadyForRecheck
                      ? 'READY FOR PRINT RE-QC'
                      : track.qcReject
                        ? 'ON QC REJECT'
                        : 'QC MARKUP STUDIO'}
                  </span>
                  {stamp?.u && stamp.t > 1 && (
                    <span className="qc-status-stamp">
                      by {stamp.u} · {stampTime(stamp.t)}
                    </span>
                  )}
                </div>
                <span className="qc-progress-pill">
                  {progress.fixed} / {progress.total} Fixed
                </span>
              </div>
              {progress.total > 0 && (
                <div className="qc-progress-bar-track">
                  <div
                    className="qc-progress-bar-fill"
                    style={{
                      width: `${Math.round((progress.fixed / progress.total) * 100)}%`,
                    }}
                  />
                </div>
              )}
            </div>

            {/* Filter & Add Note Bar */}
            <div className="qc-checklist-controls">
              <div className="segmented segmented-sm">
                <button
                  type="button"
                  className={filterMode === 'all' ? 'seg-active' : ''}
                  onClick={() => setFilterMode('all')}
                >
                  All ({items.length})
                </button>
                <button
                  type="button"
                  className={filterMode === 'open' ? 'seg-active' : ''}
                  onClick={() => setFilterMode('open')}
                >
                  Open ({items.length - progress.fixed})
                </button>
                <button
                  type="button"
                  className={filterMode === 'fixed' ? 'seg-active' : ''}
                  onClick={() => setFilterMode('fixed')}
                >
                  Fixed ({progress.fixed})
                </button>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleAddTextOnlyPoint}
                title="Add a numbered checklist note without drawing on the photo"
              >
                + Add # Point
              </button>
            </div>

            {/* Numbered Checklist Items */}
            <div className="qc-checklist-scroll">
              {filteredItems.length === 0 ? (
                <div className="qc-checklist-empty">
                  {items.length === 0 ? (
                    <>
                      <strong>No numbered reject points yet.</strong>
                      <p>
                        Draw directly on the photo on the left (Circle, Arrow, Box, Pen, or Pin) or click <b>+ Add # Point</b> to write out QC reject notes for the retoucher.
                      </p>
                    </>
                  ) : (
                    <p>No {filterMode} points to show.</p>
                  )}
                </div>
              ) : (
                <ul className="qc-item-list">
                  {filteredItems.map((item) => {
                    const isSelected = item.id === selectedItemId;
                    const badgeColor = item.strokes[0]?.color ?? '#ef4444';
                    const isRedrawingThis = isSelected && drawTargetMode === 'redraw';
                    const isAppendingThis = isSelected && drawTargetMode === 'append';
                    return (
                      <li
                        key={item.id}
                        className={`qc-item-card ${item.fixed ? 'is-fixed' : ''} ${
                          isSelected ? 'is-selected' : ''
                        }`}
                        onClick={() => setSelectedItemId(item.id)}
                      >
                        <div className="qc-item-card-head">
                          <label
                            className="qc-retoucher-checkbox"
                            onClick={(e) => e.stopPropagation()}
                            title="Retoucher: check this box once this reject point is fixed"
                          >
                            <input
                              type="checkbox"
                              checked={item.fixed}
                              onChange={(e) =>
                                toggleQcMarkupFixed(row.id, side, item.id, e.target.checked)
                              }
                            />
                            <span
                              className="qc-item-num-badge"
                              style={
                                {
                                  '--pin-color': item.fixed ? '#16a34a' : badgeColor,
                                } as CSSProperties
                              }
                            >
                              #{item.number}
                            </span>
                            <span className="qc-item-fix-status">
                              {item.fixed
                                ? `Fixed${item.fixedBy ? ` by ${item.fixedBy}` : ''}`
                                : 'Needs Fix'}
                            </span>
                          </label>

                          <div className="qc-item-head-actions">
                            <button
                              type="button"
                              className={`qc-item-add-stroke-btn ${
                                isRedrawingThis ? 'is-redraw' : ''
                              }`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedItemId(item.id);
                                setDrawTargetMode(isRedrawingThis ? 'new' : 'redraw');
                                if (tool === 'select' || tool === 'pan') setTool('circle');
                              }}
                              title="Redraw this point's mark on the photo while keeping the note"
                            >
                              {isRedrawingThis ? '↺ Draw Now…' : '↺ Redraw'}
                            </button>

                            <button
                              type="button"
                              className={`qc-item-add-stroke-btn ${
                                isAppendingThis ? 'active' : ''
                              }`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedItemId(item.id);
                                setDrawTargetMode(isAppendingThis ? 'new' : 'append');
                                if (tool === 'select' || tool === 'pan') setTool('arrow');
                              }}
                              title="Draw additional arrows or circles for this same point"
                            >
                              + Draw
                            </button>

                            {item.strokes.length > 1 && (
                              <button
                                type="button"
                                className="qc-item-add-stroke-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUndoLastStrokeOnItem(item);
                                }}
                                title="Remove the last added drawing stroke from this point"
                              >
                                ⌫
                              </button>
                            )}

                            <button
                              type="button"
                              className="qc-item-del-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteQcMarkupItem(row.id, side, item.id);
                              }}
                              title="Delete this reject point"
                            >
                              ×
                            </button>
                          </div>
                        </div>

                        <textarea
                          ref={(el) => {
                            noteInputRefs.current[item.id] = el;
                          }}
                          className={`qc-item-note-input ${item.fixed ? 'is-fixed-text' : ''}`}
                          rows={2}
                          value={item.note}
                          placeholder={`Write reject instruction for point #${item.number}…`}
                          onChange={(e) =>
                            updateQcMarkupNote(row.id, side, item.id, e.target.value)
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* General QC Notes & Optional Legacy Reference Scan Upload */}
              <div className="qc-general-notes-section">
                <label className="qc-general-label">
                  <span>General QC Summary Note (Optional)</span>
                  <textarea
                    className="reject-notes-input"
                    rows={2}
                    value={track.qcRejectNotes}
                    placeholder="Overall QC note (e.g. overall density / skin tone direction)…"
                    onChange={(e) =>
                      setField(row.id, trackPath(side, 'qcRejectNotes'), e.target.value, {
                        typing: true,
                      })
                    }
                  />
                </label>

                <div className="qc-legacy-ref-row">
                  <span className="muted small">External Reference JPEG (Optional):</span>
                  {refAsset ? (
                    <div className="qc-legacy-ref-pill">
                      <span>📎 {refAsset.fileName || 'Reference.jpg'}</span>
                      <button
                        type="button"
                        className="qc-ref-btn"
                        onClick={() => refFileInputRef.current?.click()}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        className="qc-ref-btn qc-ref-btn-danger"
                        onClick={() => assignQcRejectRef(row.id, side, null)}
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => refFileInputRef.current?.click()}
                    >
                      📎 Attach Reference JPEG…
                    </button>
                  )}
                  <input
                    ref={refFileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/*"
                    hidden
                    onChange={(e) => {
                      void handleRefFileUpload(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Footer Action Bar for Retoucher & QC */}
            <footer className="qc-checklist-footer">
              <div className="qc-retoucher-submit-box">
                <span className="qc-footer-role-label">Retoucher Action (When Fixed &amp; Uploaded to Elvis):</span>
                <div className="qc-retoucher-btn-row">
                  <button
                    type="button"
                    className={`btn qc-ready-recheck-btn ${
                      track.qcReadyForRecheck
                        ? 'is-ready'
                        : progress.allFixed
                          ? 'is-all-checked'
                          : ''
                    }`}
                    onClick={handleFinishAndReadyForRecheck}
                    title="Check off all reject points, mark this shot Ready for Re-QC in amber-gold, and close"
                  >
                    {progress.total > 0
                      ? `✓ Finished — Ready for Re-QC (${progress.total}/${progress.total})`
                      : '✓ Finished — Ready for Re-QC'}
                  </button>
                  {track.qcReadyForRecheck && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={handleMarkAllReadyForRecheck}
                      title="Reopen QC Reject status"
                    >
                      Reopen Reject
                    </button>
                  )}
                </div>
              </div>

              <div className="qc-footer-bottom-row">
                <button
                  type="button"
                  className="btn btn-sm qc-approve-btn"
                  onClick={handleApproveQcOk}
                  title="Approve this shot for Step 2 QC OK and clear QC Reject"
                >
                  ✓ Approve Shot (2 QC OK)
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={closeQcMarkup}
                >
                  Done
                </button>
              </div>
            </footer>
          </aside>
        </div>
      </div>
    </div>
  );
}

interface RenderStrokeProps {
  stroke: QcStroke;
  strokeIdx: number;
  fixed: boolean;
  selected: boolean;
  itemScale: number;
  zoomCompensation: number;
  onMouseDownMove?: (e: ReactMouseEvent) => void;
  onMouseDownHandle?: (e: ReactMouseEvent, role: DragHandleRole) => void;
}

/** Render a single normalized vector stroke + interactive move/resize handles inside the 1000x1000 SVG space. */
function renderSvgStroke({
  stroke,
  strokeIdx,
  fixed,
  selected,
  itemScale,
  zoomCompensation,
  onMouseDownMove,
  onMouseDownHandle,
}: RenderStrokeProps) {
  const strokeColor = fixed ? '#22c55e' : stroke.color;
  const baseWidth = stroke.width ?? 2.0;
  const effectiveWidth = Math.max(0.75, (selected ? baseWidth * 1.15 : baseWidth) / zoomCompensation);
  const hitWidth = Math.max(12, 16 / zoomCompensation);
  const handleR = Math.max(2.5, (4.8 * Math.max(0.75, itemScale)) / zoomCompensation);
  const handleStrokeW = Math.max(0.9, 1.5 / zoomCompensation);

  const pts = stroke.points;
  if (pts.length === 0) return null;

  if (stroke.tool === 'pin') {
    const [x, y] = [pts[0][0] * 1000, pts[0][1] * 1000];
    const pinR = Math.max(2.2, (6.5 * itemScale) / zoomCompensation);
    const dotR = Math.max(1.2, (2.2 * itemScale) / zoomCompensation);
    return (
      <g key={strokeIdx} className="qc-stroke-group">
        {/* Invisible grab target for moving the pin target */}
        {onMouseDownHandle && (
          <circle
            cx={x}
            cy={y}
            r={Math.max(10, pinR * 2)}
            fill="transparent"
            className="qc-svg-hit-move"
            onMouseDown={(e) => onMouseDownHandle(e, 'pin')}
          />
        )}
        <circle
          cx={x}
          cy={y}
          r={pinR}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveWidth}
          pointerEvents="none"
        />
        <circle cx={x} cy={y} r={dotR} fill={strokeColor} pointerEvents="none" />
      </g>
    );
  }

  if (stroke.tool === 'circle' && pts.length >= 2) {
    const [p0, p1] = [pts[0], pts[pts.length - 1]];
    const minX = Math.min(p0[0], p1[0]) * 1000;
    const maxX = Math.max(p0[0], p1[0]) * 1000;
    const minY = Math.min(p0[1], p1[1]) * 1000;
    const maxY = Math.max(p0[1], p1[1]) * 1000;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = Math.max(3, (maxX - minX) / 2);
    const ry = Math.max(3, (maxY - minY) / 2);
    const corners: Array<{ role: DragHandleRole; x: number; y: number }> = [
      { role: 'nw', x: minX, y: minY },
      { role: 'ne', x: maxX, y: minY },
      { role: 'se', x: maxX, y: maxY },
      { role: 'sw', x: minX, y: maxY },
    ];

    return (
      <g key={strokeIdx} className="qc-stroke-group">
        {onMouseDownMove && (
          <ellipse
            cx={cx}
            cy={cy}
            rx={rx}
            ry={ry}
            fill="transparent"
            stroke="transparent"
            strokeWidth={hitWidth}
            className="qc-svg-hit-move"
            onMouseDown={onMouseDownMove}
          />
        )}
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill={selected ? 'rgba(255, 255, 255, 0.04)' : 'none'}
          stroke={strokeColor}
          strokeWidth={effectiveWidth}
          pointerEvents="none"
        />
        {selected && onMouseDownHandle && (
          <>
            <rect
              x={minX}
              y={minY}
              width={maxX - minX}
              height={maxY - minY}
              fill="none"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth={Math.max(0.7, 1 / zoomCompensation)}
              strokeDasharray={`${3 / zoomCompensation} ${3 / zoomCompensation}`}
              pointerEvents="none"
            />
            {corners.map((c) => (
              <circle
                key={c.role}
                cx={c.x}
                cy={c.y}
                r={handleR}
                fill="#ffffff"
                stroke={strokeColor}
                strokeWidth={handleStrokeW}
                className={`qc-svg-handle qc-handle-${c.role}`}
                onMouseDown={(e) => onMouseDownHandle(e, c.role)}
              />
            ))}
          </>
        )}
      </g>
    );
  }

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const [p0, p1] = [pts[0], pts[pts.length - 1]];
    const minX = Math.min(p0[0], p1[0]) * 1000;
    const maxX = Math.max(p0[0], p1[0]) * 1000;
    const minY = Math.min(p0[1], p1[1]) * 1000;
    const maxY = Math.max(p0[1], p1[1]) * 1000;
    const w = Math.max(4, maxX - minX);
    const h = Math.max(4, maxY - minY);
    const corners: Array<{ role: DragHandleRole; x: number; y: number }> = [
      { role: 'nw', x: minX, y: minY },
      { role: 'ne', x: maxX, y: minY },
      { role: 'se', x: maxX, y: maxY },
      { role: 'sw', x: minX, y: maxY },
    ];

    return (
      <g key={strokeIdx} className="qc-stroke-group">
        {onMouseDownMove && (
          <rect
            x={minX}
            y={minY}
            width={w}
            height={h}
            fill="transparent"
            stroke="transparent"
            strokeWidth={hitWidth}
            className="qc-svg-hit-move"
            onMouseDown={onMouseDownMove}
          />
        )}
        <rect
          x={minX}
          y={minY}
          width={w}
          height={h}
          rx={3 / zoomCompensation}
          fill={selected ? 'rgba(255, 255, 255, 0.04)' : 'none'}
          stroke={strokeColor}
          strokeWidth={effectiveWidth}
          pointerEvents="none"
        />
        {selected &&
          onMouseDownHandle &&
          corners.map((c) => (
            <circle
              key={c.role}
              cx={c.x}
              cy={c.y}
              r={handleR}
              fill="#ffffff"
              stroke={strokeColor}
              strokeWidth={handleStrokeW}
              className={`qc-svg-handle qc-handle-${c.role}`}
              onMouseDown={(e) => onMouseDownHandle(e, c.role)}
            />
          ))}
      </g>
    );
  }

  if (stroke.tool === 'arrow' && pts.length >= 2) {
    const [p0, p1] = [pts[0], pts[pts.length - 1]];
    const x1 = p0[0] * 1000;
    const y1 = p0[1] * 1000;
    const x2 = p1[0] * 1000;
    const y2 = p1[1] * 1000;
    const colorObj = MARKUP_COLORS.find((c) => c.hex === stroke.color) ?? MARKUP_COLORS[0];
    const markerId = fixed ? 'qc-arrow-fixed' : `qc-arrow-${colorObj.id}`;
    return (
      <g key={strokeIdx} className="qc-stroke-group">
        {onMouseDownMove && (
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke="transparent"
            strokeWidth={hitWidth}
            className="qc-svg-hit-move"
            onMouseDown={onMouseDownMove}
          />
        )}
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={strokeColor}
          strokeWidth={effectiveWidth}
          strokeLinecap="round"
          markerEnd={`url(#${markerId})`}
          pointerEvents="none"
        />
        {selected && onMouseDownHandle && (
          <>
            <circle
              cx={x1}
              cy={y1}
              r={handleR}
              fill="#ffffff"
              stroke={strokeColor}
              strokeWidth={handleStrokeW}
              className="qc-svg-handle qc-handle-endpoint"
              onMouseDown={(e) => onMouseDownHandle(e, 'start')}
            />
            <circle
              cx={x2}
              cy={y2}
              r={handleR * 1.1}
              fill="#ffffff"
              stroke={strokeColor}
              strokeWidth={handleStrokeW}
              className="qc-svg-handle qc-handle-endpoint"
              onMouseDown={(e) => onMouseDownHandle(e, 'end')}
            />
          </>
        )}
      </g>
    );
  }

  if (stroke.tool === 'pen') {
    const d = pts
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt[0] * 1000} ${pt[1] * 1000}`)
      .join(' ');
    const xs = pts.map((p) => p[0] * 1000);
    const ys = pts.map((p) => p[1] * 1000);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const corners: Array<{ role: DragHandleRole; x: number; y: number }> = [
      { role: 'nw', x: minX, y: minY },
      { role: 'ne', x: maxX, y: minY },
      { role: 'se', x: maxX, y: maxY },
      { role: 'sw', x: minX, y: maxY },
    ];

    return (
      <g key={strokeIdx} className="qc-stroke-group">
        {onMouseDownMove && (
          <path
            d={d}
            fill="none"
            stroke="transparent"
            strokeWidth={hitWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="qc-svg-hit-move"
            onMouseDown={onMouseDownMove}
          />
        )}
        <path
          d={d}
          fill="none"
          stroke={strokeColor}
          strokeWidth={effectiveWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          pointerEvents="none"
        />
        {selected && onMouseDownHandle && pts.length >= 2 && (
          <>
            <rect
              x={minX}
              y={minY}
              width={Math.max(4, maxX - minX)}
              height={Math.max(4, maxY - minY)}
              fill="transparent"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth={Math.max(0.7, 1 / zoomCompensation)}
              strokeDasharray={`${3 / zoomCompensation} ${3 / zoomCompensation}`}
              className="qc-svg-hit-move"
              onMouseDown={onMouseDownMove}
            />
            {corners.map((c) => (
              <circle
                key={c.role}
                cx={c.x}
                cy={c.y}
                r={handleR}
                fill="#ffffff"
                stroke={strokeColor}
                strokeWidth={handleStrokeW}
                className={`qc-svg-handle qc-handle-${c.role}`}
                onMouseDown={(e) => onMouseDownHandle(e, c.role)}
              />
            ))}
          </>
        )}
      </g>
    );
  }

  return null;
}
