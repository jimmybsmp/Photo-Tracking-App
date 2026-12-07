import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { activeSides, filterRowIds, isRejected, rejectLabel, rejectsOf } from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import { trackOf, trackPath, type PropertyDef, type ShotRow, type ShotType } from '@/state/schema';
import { useProperties } from '@/components/ui/hooks';
import { StageTrack } from '@/components/ui/StageTrack';
import { toast } from '@/lib/toast';

type CompareScope = 'all' | 'slot' | 'selected';

/**
 * Full-screen Side-by-Side "Cull & Compare" Loupe Mode.
 *
 * Lets editors pin a reference shot (usually the current ★ Main Select) on the
 * Left and step through candidate shots / Alts on the Right with synchronized
 * 2× zoom/pan, one-key Select/Alt promotion, and instant "Swap Select" (`S`)
 * to promote an Alt while demoting the previous Select.
 */
export function CompareModal() {
  const closeCompare = useUiStore((s) => s.closeCompare);
  const options = useUiStore((s) => s.compareOptions);
  const doc = useTrackerStore((s) => s.doc);
  const filters = useTrackerStore((s) => s.filters);
  const activeRowId = useTrackerStore((s) => s.activeRowId);
  const selectedRowIds = useTrackerStore((s) => s.selectedRowIds);
  const setField = useTrackerStore((s) => s.setField);
  const openRow = useTrackerStore((s) => s.openRow);
  const properties = useProperties();

  // Default property: options.propId -> current filter property -> first property
  const [propId, setPropId] = useState<string>(() => {
    if (options?.propId && properties.some((p) => p.id === options.propId)) return options.propId;
    if (filters.property !== 'all' && filters.property !== 'shared' && filters.property !== 'none') {
      if (properties.some((p) => p.id === filters.property)) return filters.property;
    }
    return properties[0]?.id ?? 'mag';
  });
  const prop = properties.find((p) => p.id === propId) ?? properties[0];

  const [scope, setScope] = useState<CompareScope>(() => {
    if (options?.rowIds && options.rowIds.length >= 2) return 'selected';
    if (options?.position !== undefined) return 'slot';
    if (selectedRowIds.length >= 2) return 'selected';
    const seedId = activeRowId ?? selectedRowIds[0];
    if (seedId && prop && doc.rows[seedId] && trackOf(doc.rows[seedId], prop.id).position.trim()) {
      return 'slot';
    }
    return 'all';
  });

  // Determine the slot position when in 'slot' scope
  const [slotPos, setSlotPos] = useState<string>(() => {
    if (options?.position !== undefined) return options.position;
    const seedId = activeRowId ?? selectedRowIds[0] ?? doc.rowIds[0];
    if (seedId && prop && doc.rows[seedId]) {
      return trackOf(doc.rows[seedId], prop.id).position.trim();
    }
    return '';
  });

  // All distinct slot positions in the active property
  const availablePositions = useMemo(() => {
    if (!prop) return [];
    const set = new Set<string>();
    for (const id of doc.rowIds) {
      const r = doc.rows[id];
      if (!r || !r.tracks[prop.id]?.on) continue;
      const pos = trackOf(r, prop.id).position.trim();
      set.add(pos);
    }
    return [...set].sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [doc.rowIds, doc.rows, prop]);

  // Compute the list of shot IDs in the current comparison pool
  const poolIds = useMemo(() => {
    if (scope === 'selected') {
      const source = options?.rowIds && options.rowIds.length >= 2 ? options.rowIds : selectedRowIds;
      const valid = source.filter((id) => Boolean(doc.rows[id]));
      if (valid.length > 0) return valid;
    }
    if (scope === 'slot' && prop) {
      const targetPos = slotPos.trim().toLowerCase();
      const matching = doc.rowIds.filter((id) => {
        const r = doc.rows[id];
        if (!r || !r.tracks[prop.id]?.on) return false;
        return trackOf(r, prop.id).position.trim().toLowerCase() === targetPos;
      });
      if (matching.length > 0) return matching;
    }
    const filtered = filterRowIds(doc.rowIds, doc.rows, filters, properties);
    return filtered.length > 0 ? filtered : doc.rowIds;
  }, [scope, options?.rowIds, selectedRowIds, prop, slotPos, doc.rowIds, doc.rows, filters, properties]);

  // Left (pinned reference) and Right (active candidate) row IDs
  const [leftId, setLeftId] = useState<string | null>(() => {
    if (!prop) return poolIds[0] ?? null;
    const firstMain = poolIds.find((id) => doc.rows[id] && trackOf(doc.rows[id], prop.id).selectType === 'main');
    return firstMain ?? activeRowId ?? poolIds[0] ?? null;
  });

  const [rightId, setRightId] = useState<string | null>(() => {
    const firstOther = poolIds.find((id) => id !== leftId);
    return firstOther ?? poolIds[0] ?? null;
  });

  // Keep leftId and rightId valid when pool changes
  useEffect(() => {
    if (poolIds.length === 0) {
      setLeftId(null);
      setRightId(null);
      return;
    }
    let nextLeft = leftId && poolIds.includes(leftId) ? leftId : null;
    if (!nextLeft) {
      const mainInPool = prop ? poolIds.find((id) => doc.rows[id] && trackOf(doc.rows[id], prop.id).selectType === 'main') : undefined;
      nextLeft = mainInPool ?? poolIds[0];
      setLeftId(nextLeft);
    }
    if (!rightId || !poolIds.includes(rightId) || (poolIds.length > 1 && rightId === nextLeft)) {
      const nextRight = poolIds.find((id) => id !== nextLeft) ?? nextLeft;
      setRightId(nextRight);
    }
  }, [poolIds, leftId, rightId, prop, doc.rows]);

  // Synchronized Zoom & Pan
  const [zoom, setZoom] = useState<1 | 2 | 3>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const stepRight = (delta: 1 | -1) => {
    if (poolIds.length === 0) return;
    if (poolIds.length === 1) {
      setRightId(poolIds[0]);
      return;
    }
    const candidates = poolIds.length > 1 ? poolIds.filter((id) => id !== leftId) : poolIds;
    const idx = rightId ? candidates.indexOf(rightId) : -1;
    const nextIdx = idx === -1 ? 0 : (idx + delta + candidates.length) % candidates.length;
    const nextId = candidates[nextIdx];
    if (nextId) {
      setRightId(nextId);
      openRow(nextId);
    }
  };

  const setRole = (rowId: string, role: 'main' | 'alt') => {
    if (!prop) return;
    const row = doc.rows[rowId];
    if (!row) return;
    if (!row.tracks[prop.id]?.on) {
      setField(rowId, trackPath(prop.id, 'on'), true);
    }
    setField(rowId, trackPath(prop.id, 'selectType'), role);
  };

  /**
   * Promote the Right candidate to ★ Main Select, demote the Left reference to
   * Alt, and pin the newly promoted Main Select on the Left so you can keep
   * comparing remaining Alts against the new winner.
   */
  const swapSelectWithRight = () => {
    if (!prop || !rightId) return;
    const rightRow = doc.rows[rightId];
    if (!rightRow) return;
    if (leftId && leftId !== rightId && doc.rows[leftId]) {
      setRole(leftId, 'alt');
    }
    setRole(rightId, 'main');
    const oldLeft = leftId;
    setLeftId(rightId);
    if (oldLeft && oldLeft !== rightId) {
      setRightId(oldLeft);
    }
    toast(
      `Promoted ${rightRow.shotNum || rightRow.elvisName || 'shot'} to Main Select on ${prop.name}`,
      'good',
      2600,
    );
  };

  // Keyboard shortcuts inside Compare Modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;
      if (typing) {
        if (e.key === 'Escape') (target as HTMLElement).blur();
        return;
      }

      if (e.key === 'Escape' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        closeCompare();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'j') {
        e.preventDefault();
        stepRight(1);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'k') {
        e.preventDefault();
        stepRight(-1);
        return;
      }
      const key = e.key.toLowerCase();
      const targetId = rightId ?? leftId;
      if (!targetId) return;

      if (key === 'm') {
        e.preventDefault();
        setRole(targetId, 'main');
        return;
      }
      if (key === 'a') {
        e.preventDefault();
        setRole(targetId, 'alt');
        return;
      }
      if (key === 's') {
        e.preventDefault();
        swapSelectWithRight();
        return;
      }
      if (key === 'p' && rightId) {
        e.preventDefault();
        setLeftId(rightId);
        stepRight(1);
        return;
      }
      if (key === 'c') {
        e.preventDefault();
        setField(targetId, 'shotType', 'closeup');
        return;
      }
      if (key === 'l') {
        e.preventDefault();
        setField(targetId, 'shotType', 'longshot');
        return;
      }
      if (key === 'z') {
        e.preventDefault();
        setZoom((z) => {
          if (z === 1) return 2;
          setPan({ x: 0, y: 0 });
          return 1;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  if (!prop) return null;

  const leftRow = leftId ? doc.rows[leftId] : undefined;
  const rightRow = rightId ? doc.rows[rightId] : undefined;

  return (
    <div className="compare-backdrop no-print" role="dialog" aria-modal="true" aria-label="Side-by-Side Cull and Compare">
      {/* Top Toolbar */}
      <header className="compare-topbar">
        <div className="compare-topbar-left">
          <span className="compare-title">Cull &amp; Compare</span>
          <div className="compare-props">
            {properties.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`prop-toggle ${p.id === prop.id ? 'prop-toggle-on' : ''}`}
                style={propertyStyle(p.color) as CSSProperties}
                onClick={() => setPropId(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>

          <div className="segmented segmented-sm">
            <button
              type="button"
              className={scope === 'all' ? 'seg-active' : ''}
              onClick={() => setScope('all')}
            >
              All Visible ({filterRowIds(doc.rowIds, doc.rows, filters, properties).length || doc.rowIds.length})
            </button>
            <button
              type="button"
              className={scope === 'slot' ? 'seg-active' : ''}
              onClick={() => setScope('slot')}
            >
              By {prop.positionLabel.replace(/\s*#$/, '')}
            </button>
            {(selectedRowIds.length >= 2 || (options?.rowIds && options.rowIds.length >= 2)) && (
              <button
                type="button"
                className={scope === 'selected' ? 'seg-active' : ''}
                onClick={() => setScope('selected')}
              >
                Selected ({selectedRowIds.length || options?.rowIds?.length})
              </button>
            )}
          </div>

          {scope === 'slot' && (
            <select
              className="field field-select field-sm"
              value={slotPos}
              onChange={(e) => setSlotPos(e.target.value)}
              aria-label={`Choose ${prop.positionLabel}`}
            >
              {availablePositions.map((pos) => (
                <option key={pos || '__unplaced__'} value={pos}>
                  {pos ? `${prop.positionLabel.replace(/\s*#$/, '')} ${pos}` : 'No position assigned'}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="compare-topbar-right">
          <div className="segmented segmented-sm">
            {([1, 2, 3] as const).map((z) => (
              <button
                key={z}
                type="button"
                className={zoom === z ? 'seg-active' : ''}
                onClick={() => {
                  setZoom(z);
                  if (z === 1) setPan({ x: 0, y: 0 });
                }}
              >
                {z}×
              </button>
            ))}
          </div>
          {zoom > 1 && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={resetZoom}>
              Reset pan
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={closeCompare} title="Close (Space or Esc)">
            Done (Esc)
          </button>
        </div>
      </header>

      {/* Main Side-by-Side Stage */}
      <div className="compare-stage">
        {leftRow ? (
          <ComparePane
            sideLabel="LEFT · PINNED REFERENCE"
            row={leftRow}
            prop={prop}
            properties={properties}
            imageUrl={
              leftRow.imageHash
                ? doc.assets[leftRow.imageHash]?.reviewUrl || doc.assets[leftRow.imageHash]?.thumbUrl
                : undefined
            }
            zoom={zoom}
            pan={pan}
            onStartPan={(e) => {
              if (zoom === 1) return;
              dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
            }}
            onMovePan={(e) => {
              if (!dragRef.current) return;
              setPan({
                x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
                y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
              });
            }}
            onEndPan={() => {
              dragRef.current = null;
            }}
            onSetRole={(role) => setRole(leftRow.id, role)}
          />
        ) : (
          <div className="compare-pane compare-pane-empty">No shot in pool</div>
        )}

        {/* Center Swap / Navigation Divider */}
        <div className="compare-divider">
          <button
            type="button"
            className="btn btn-primary btn-sm compare-swap-btn"
            disabled={!rightRow || rightRow.id === leftRow?.id}
            onClick={swapSelectWithRight}
            title="Promote Right shot to Main Select, demote Left shot to Alt, and pin the new Select on the Left (Shortcut: S)"
          >
            Make Right the Select &amp; Demote Left (S)
          </button>
          <div className="compare-step-group">
            <button
              type="button"
              className="btn btn-sm"
              disabled={poolIds.length <= 1}
              onClick={() => stepRight(-1)}
              title="Previous candidate (←)"
            >
              ← Prev
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={poolIds.length <= 1}
              onClick={() => stepRight(1)}
              title="Next candidate (→)"
            >
              Next →
            </button>
          </div>
          {rightRow && rightRow.id !== leftRow?.id && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setLeftId(rightRow.id);
                stepRight(1);
              }}
              title="Pin Right shot to the Left reference pane (Shortcut: P)"
            >
              Pin Right on Left (P)
            </button>
          )}
        </div>

        {rightRow ? (
          <ComparePane
            sideLabel="RIGHT · CANDIDATE (← / →)"
            row={rightRow}
            prop={prop}
            properties={properties}
            imageUrl={
              rightRow.imageHash
                ? doc.assets[rightRow.imageHash]?.reviewUrl || doc.assets[rightRow.imageHash]?.thumbUrl
                : undefined
            }
            zoom={zoom}
            pan={pan}
            onStartPan={(e) => {
              if (zoom === 1) return;
              dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
            }}
            onMovePan={(e) => {
              if (!dragRef.current) return;
              setPan({
                x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
                y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
              });
            }}
            onEndPan={() => {
              dragRef.current = null;
            }}
            onSetRole={(role) => setRole(rightRow.id, role)}
            isCandidate
          />
        ) : (
          <div className="compare-pane compare-pane-empty">Select a candidate shot below</div>
        )}
      </div>

      {/* Bottom Filmstrip */}
      <footer className="compare-footer">
        <div className="compare-filmstrip">
          {poolIds.map((id) => {
            const r = doc.rows[id];
            if (!r) return null;
            const thumb = r.imageHash ? doc.assets[r.imageHash]?.thumbUrl : undefined;
            const track = trackOf(r, prop.id);
            const isMain = r.tracks[prop.id]?.on && track.selectType === 'main';
            const isLeft = id === leftId;
            const isRight = id === rightId;
            return (
              <div
                key={id}
                className={`compare-strip-item ${isMain ? 'strip-item-main' : 'strip-item-alt'} ${isLeft ? 'strip-item-left' : ''} ${isRight ? 'strip-item-right' : ''}`}
                onClick={(e) => {
                  if (e.shiftKey) {
                    setLeftId(id);
                  } else {
                    setRightId(id);
                    openRow(id);
                  }
                }}
                title="Click to view on Right · Shift+Click to pin on Left"
              >
                <div className="strip-thumb-wrap">
                  {thumb ? <img src={thumb} alt="" /> : <span className="muted small">No photo</span>}
                  <div className="strip-badges">
                    {isLeft && <span className="strip-pin strip-pin-left">L</span>}
                    {isRight && <span className="strip-pin strip-pin-right">R</span>}
                  </div>
                  {r.tracks[prop.id]?.on && (
                    <span className={`strip-role ${isMain ? 'strip-role-main' : 'strip-role-alt'}`}>
                      {isMain ? 'SELECT' : 'ALT'}
                    </span>
                  )}
                </div>
                <div className="strip-meta">
                  <span className="strip-shotnum">{r.shotNum || r.elvisName || 'Untitled'}</span>
                  {track.position && <span className="strip-pos">{track.position}</span>}
                </div>
              </div>
            );
          })}
        </div>

        <div className="compare-hotkeys">
          <span><kbd>←</kbd> <kbd>→</kbd> Cycle Right candidate</span>
          <span><kbd>S</kbd> Promote Right to Select &amp; demote Left</span>
          <span><kbd>M</kbd> Make Select</span>
          <span><kbd>A</kbd> Make Alt</span>
          <span><kbd>P</kbd> Pin Right to Left</span>
          <span><kbd>C</kbd> / <kbd>L</kbd> Close-up / Longshot</span>
          <span><kbd>Z</kbd> Toggle 2× Sync Zoom</span>
          <span><kbd>Shift</kbd>+Click filmstrip to pin Left</span>
          <span><kbd>Space</kbd> / <kbd>Esc</kbd> Close</span>
        </div>
      </footer>
    </div>
  );
}

function ComparePane({
  sideLabel,
  row,
  prop,
  properties,
  imageUrl,
  zoom,
  pan,
  onStartPan,
  onMovePan,
  onEndPan,
  onSetRole,
  isCandidate,
}: {
  sideLabel: string;
  row: ShotRow;
  prop: PropertyDef;
  properties: PropertyDef[];
  imageUrl: string | undefined;
  zoom: number;
  pan: { x: number; y: number };
  onStartPan: (e: React.MouseEvent) => void;
  onMovePan: (e: React.MouseEvent) => void;
  onEndPan: () => void;
  onSetRole: (role: 'main' | 'alt') => void;
  isCandidate?: boolean;
}) {
  const setField = useTrackerStore((s) => s.setField);
  const track = trackOf(row, prop.id);
  const isOn = row.tracks[prop.id]?.on;
  const isMain = isOn && track.selectType === 'main';
  const rejects = rejectsOf(row, prop.id);
  const rejectedAny = isRejected(row, properties);
  const active = activeSides(row, properties);

  return (
    <section className={`compare-pane ${isMain ? 'compare-pane-main' : 'compare-pane-alt'} ${isCandidate ? 'compare-pane-candidate' : ''}`}>
      <div className="compare-pane-head">
        <div className="compare-pane-title">
          <span className="compare-side-tag">{sideLabel}</span>
          <div className="compare-shot-heading">
            <h3>{row.shotNum || row.elvisName || 'Untitled shot'}</h3>
            {row.elvisName && row.elvisName !== row.shotNum && (
              <span className="muted small">{row.elvisName}</span>
            )}
            {rejects.length > 0 && <span className="reject-text small">On {rejectLabel(rejects)}</span>}
          </div>
        </div>

        <div className="compare-role-controls">
          <button
            type="button"
            className={`select-role-btn select-role-btn-main ${isMain ? 'active' : ''}`}
            onClick={() => onSetRole('main')}
          >
            Main Select
          </button>
          <button
            type="button"
            className={`select-role-btn select-role-btn-alt ${isOn && !isMain ? 'active' : ''}`}
            onClick={() => onSetRole('alt')}
          >
            Alt Shot
          </button>
        </div>
      </div>

      <div
        className={`compare-viewport ${zoom > 1 ? 'compare-viewport-zoomed' : ''} ${rejectedAny ? 'compare-viewport-rejected' : ''}`}
        onMouseDown={onStartPan}
        onMouseMove={onMovePan}
        onMouseUp={onEndPan}
        onMouseLeave={onEndPan}
      >
        {imageUrl ? (
          <img
            src={imageUrl}
            alt=""
            draggable={false}
            style={
              zoom > 1
                ? {
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  }
                : undefined
            }
          />
        ) : (
          <div className="compare-empty-img">No photo attached</div>
        )}

        <span className={`compare-corner-badge ${isMain ? 'compare-corner-main' : 'compare-corner-alt'}`}>
          {!isOn ? `Not in ${prop.short}` : isMain ? `${prop.short} SELECT` : `${prop.short} ALT`}
        </span>
      </div>

      {/* Inline Shot Identity & Metadata Bar */}
      <div className="compare-meta-bar">
        <label className="field-label compare-desc-field">
          <span>What the shot is (Description)</span>
          <input
            className="field"
            value={row.notes}
            placeholder="Describe subject, angle, expression, or notes…"
            onChange={(e) => setField(row.id, 'notes', e.target.value, { typing: true })}
          />
        </label>

        <label className="field-label compare-pos-field">
          <span>{prop.positionLabel}</span>
          <input
            className="field"
            value={track.position}
            placeholder="e.g. 12"
            onChange={(e) => {
              if (!isOn) setField(row.id, trackPath(prop.id, 'on'), true);
              setField(row.id, trackPath(prop.id, 'position'), e.target.value, { typing: true });
            }}
          />
        </label>

        <div className="field-label">
          <span>Shot Type</span>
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

      <div className="compare-tracks-row">
        {properties
          .filter((p) => active.includes(p.id))
          .map((p) => (
            <StageTrack key={p.id} row={row} prop={p} />
          ))}
      </div>
    </section>
  );
}
