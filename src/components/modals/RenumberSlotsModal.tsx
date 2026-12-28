import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AlertTriangle, ArrowRight, ArrowUpDown, LayoutTemplate, X } from 'lucide-react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { propertyStyle } from '@/state/properties';
import type { PropertyDef } from '@/state/schema';
import { planPositionRenumber, type RenumberOptions } from '@/lib/renumber';
import { toast } from '@/lib/toast';

export interface RenumberSlotsModalProps {
  prop: PropertyDef;
  initialFrom?: number | null;
  initialDelta?: number;
  initialCreateBlank?: boolean;
  onClose: () => void;
}

const QUICK_DELTAS = [-2, -1, 1, 2] as const;

/**
 * Bulk Slide / Spread Shift & Renumber Studio Modal.
 *
 * Solves the common production scenario where a slide/page is inserted at the
 * beginning (or middle) or deleted: shifts every affected Main Select, Alt,
 * and Page Layout template together in one atomic, ⌘Z-undoable step.
 */
export function RenumberSlotsModal({
  prop,
  initialFrom,
  initialDelta = 1,
  initialCreateBlank = false,
  onClose,
}: RenumberSlotsModalProps) {
  const doc = useTrackerStore((s) => s.doc);
  const renumberPropertyPositions = useTrackerStore((s) => s.renumberPropertyPositions);
  const openRow = useTrackerStore((s) => s.openRow);

  // Initial scan to pick sensible defaults for Starting #
  const baseline = useMemo(
    () => planPositionRenumber(doc, prop.id, { mode: 'shift', from: 1, delta: 0 }),
    [doc, prop.id],
  );

  const [mode, setMode] = useState<'shift' | 'compact'>('shift');
  const [fromStr, setFromStr] = useState<string>(() =>
    String(initialFrom ?? baseline.firstNumericPos ?? 1),
  );
  const [throughStr, setThroughStr] = useState<string>('');
  const [deltaStr, setDeltaStr] = useState<string>(() => String(initialDelta));
  const [createBlank, setCreateBlank] = useState<boolean>(initialCreateBlank);
  const [compactStartStr, setCompactStartStr] = useState<string>('1');
  const [compactStep, setCompactStep] = useState<number>(1);
  const backdropDownRef = useRef(false);

  const posLabel = prop.positionLabel.replace(/\s*#$/, '') || 'Slide';
  const parsedFrom = Number.parseInt(fromStr, 10);
  const parsedThrough = throughStr.trim() === '' ? null : Number.parseInt(throughStr, 10);
  const parsedDelta = Number.parseInt(deltaStr, 10);
  const parsedCompactStart = Number.parseInt(compactStartStr, 10);

  const options: RenumberOptions = useMemo(() => {
    if (mode === 'shift') {
      return {
        mode: 'shift',
        from: Number.isFinite(parsedFrom) ? parsedFrom : 1,
        through: parsedThrough !== null && Number.isFinite(parsedThrough) ? parsedThrough : null,
        delta: Number.isFinite(parsedDelta) ? parsedDelta : 0,
      };
    }
    return {
      mode: 'compact',
      startAt: Number.isFinite(parsedCompactStart) ? Math.max(1, parsedCompactStart) : 1,
      step: compactStep,
    };
  }, [mode, parsedFrom, parsedThrough, parsedDelta, parsedCompactStart, compactStep]);

  const plan = useMemo(
    () => planPositionRenumber(doc, prop.id, options),
    [doc, prop.id, options],
  );

  const canCreateBlank =
    mode === 'shift' &&
    Number.isFinite(parsedDelta) &&
    parsedDelta > 0 &&
    Number.isFinite(parsedFrom) &&
    parsedFrom >= 1;
  const blankTargetPos = canCreateBlank && createBlank ? String(parsedFrom) : undefined;

  const hasChanges =
    plan.rowUpdates.length > 0 || plan.templateMoves.length > 0 || Boolean(blankTargetPos);
  const canApply = hasChanges && plan.belowMinErrors.length === 0;

  const handleApply = () => {
    if (!canApply) return;
    const res = renumberPropertyPositions(prop.id, {
      ...options,
      ...(blankTargetPos ? { createBlankAt: blankTargetPos } : {}),
    });

    if (res.createdRowId) {
      useUiStore.getState().setFocusedShot({ rowId: res.createdRowId, side: prop.id });
      openRow(null);
    }

    const parts: string[] = [];
    if (res.rowsChanged > 0) {
      parts.push(`updated ${res.rowsChanged} shot${res.rowsChanged === 1 ? '' : 's'}`);
    }
    if (res.templatesMoved > 0) {
      parts.push(`moved ${res.templatesMoved} page layout${res.templatesMoved === 1 ? '' : 's'}`);
    }
    if (res.createdRowId && blankTargetPos) {
      parts.push(`added blank ${posLabel} ${blankTargetPos}`);
    }
    toast(
      `${prop.name}: ${parts.join(', ')} (⌘Z to undo)`,
      'good',
      3800,
    );
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter') {
        const el = e.target as HTMLElement;
        if (el.tagName === 'BUTTON') return;
        e.preventDefault();
        if (canApply) handleApply();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const deltaNum = Number.isFinite(parsedDelta) ? parsedDelta : 0;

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
        className="modal renumber-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="renumber-modal-title"
        style={propertyStyle(prop.color) as CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2 id="renumber-modal-title" className="renumber-title">
              <ArrowUpDown size={16} />
              <span>Shift or Renumber {prop.name}</span>
            </h2>
            <p className="muted small">
              Updates all Main Selects, Alt shots, and Page Layout templates together in one step. Press <kbd>⌘Z</kbd> anytime to undo.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body renumber-body">
          <div className="segmented" role="tablist" aria-label="Renumber mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'shift'}
              className={mode === 'shift' ? 'seg-active' : ''}
              onClick={() => setMode('shift')}
            >
              Shift Numbers (+1 / −1)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'compact'}
              className={mode === 'compact' ? 'seg-active' : ''}
              onClick={() => setMode('compact')}
            >
              Close Gaps (1, 2, 3…)
            </button>
          </div>

          {mode === 'shift' ? (
            <div className="renumber-controls">
              <div className="renumber-grid">
                <label className="field-label">
                  <span>Starting at {posLabel} #</span>
                  <input
                    type="number"
                    min={1}
                    className="field"
                    value={fromStr}
                    onChange={(e) => setFromStr(e.target.value)}
                    autoFocus
                  />
                </label>

                <label className="field-label">
                  <span>Through # (optional)</span>
                  <input
                    type="number"
                    min={1}
                    className="field"
                    value={throughStr}
                    onChange={(e) => setThroughStr(e.target.value)}
                    placeholder={baseline.lastNumericPos ? `All (to ${baseline.lastNumericPos})` : 'All to end'}
                  />
                </label>

                <div className="field-label">
                  <span>Shift by</span>
                  <div className="renumber-delta-row">
                    <div className="renumber-quick-deltas">
                      {QUICK_DELTAS.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className={`btn btn-sm ${deltaNum === d ? 'btn-primary' : ''}`}
                          onClick={() => setDeltaStr(String(d))}
                        >
                          {d > 0 ? `+${d}` : String(d)}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      className="field renumber-delta-input"
                      value={deltaStr}
                      onChange={(e) => setDeltaStr(e.target.value)}
                      aria-label="Shift amount"
                    />
                  </div>
                </div>
              </div>

              {canCreateBlank && (
                <label className="renumber-checkbox">
                  <input
                    type="checkbox"
                    checked={createBlank}
                    onChange={(e) => setCreateBlank(e.target.checked)}
                  />
                  <span>
                    Also create an empty Main Select card at{' '}
                    <strong>
                      {posLabel} {parsedFrom}
                    </strong>{' '}
                    ready to drop the new photo onto
                  </span>
                </label>
              )}
            </div>
          ) : (
            <div className="renumber-controls">
              <div className="renumber-grid-2">
                <label className="field-label">
                  <span>Start numbering at</span>
                  <input
                    type="number"
                    min={1}
                    className="field"
                    value={compactStartStr}
                    onChange={(e) => setCompactStartStr(e.target.value)}
                  />
                </label>
                <div className="field-label">
                  <span>Step between {posLabel.toLowerCase()}s</span>
                  <div className="segmented segmented-sm">
                    <button
                      type="button"
                      className={compactStep === 1 ? 'seg-active' : ''}
                      onClick={() => setCompactStep(1)}
                    >
                      +1 (1, 2, 3…)
                    </button>
                    <button
                      type="button"
                      className={compactStep === 2 ? 'seg-active' : ''}
                      onClick={() => setCompactStep(2)}
                    >
                      +2 (Spreads: 1, 3, 5…)
                    </button>
                  </div>
                </div>
              </div>
              <p className="muted small">
                Packs numbered {posLabel.toLowerCase()}s sequentially to close gaps left by deleted slides. Sub-letters like{' '}
                <code>4A</code> / <code>4B</code> stay grouped together; non-numeric labels like <code>Cover</code> stay untouched.
              </p>
            </div>
          )}

          {/* Validation error if shift would drop below 1 */}
          {plan.belowMinErrors.length > 0 && (
            <div className="renumber-alert renumber-alert-bad">
              <AlertTriangle size={14} />
              <div>
                <strong>Cannot shift below 1:</strong> {plan.belowMinErrors[0]}
              </div>
            </div>
          )}

          {/* Collision warning if two slots would merge onto the same number */}
          {plan.belowMinErrors.length === 0 && plan.collisions.length > 0 && (
            <div className="renumber-alert renumber-alert-warn">
              <AlertTriangle size={14} />
              <div>
                <strong>Heads up — slots will merge:</strong>{' '}
                {plan.collisions
                  .slice(0, 3)
                  .map((c) => `${c.sources.join(' + ')} → ${posLabel} ${c.targetPos}`)
                  .join('; ')}
                {plan.collisions.length > 3 ? ` (+${plan.collisions.length - 3} more)` : ''}.
              </div>
            </div>
          )}

          {/* Live Before -> After Preview */}
          <div className="renumber-preview">
            <div className="renumber-preview-head">
              <span>Live preview</span>
              <span className="muted small">
                {plan.slotPreviews.length > 0
                  ? `${plan.rowUpdates.length} shot${plan.rowUpdates.length === 1 ? '' : 's'} across ${plan.slotPreviews.length} ${posLabel.toLowerCase()}${plan.slotPreviews.length === 1 ? '' : 's'}${
                      plan.templateMoves.length > 0
                        ? ` · ${plan.templateMoves.length} page layout${plan.templateMoves.length === 1 ? '' : 's'}`
                        : ''
                    }`
                  : baseline.numericSlotCount === 0
                    ? `No numbered ${posLabel.toLowerCase()}s in ${prop.name} yet`
                    : 'No changes with current settings'}
              </span>
            </div>

            {plan.slotPreviews.length === 0 && !blankTargetPos ? (
              <div className="renumber-preview-empty muted small">
                {baseline.numericSlotCount === 0
                  ? `Assign at least one numbered ${posLabel.toLowerCase()} (like 1, 2, 3) first.`
                  : mode === 'compact'
                    ? `All ${posLabel.toLowerCase()}s are already numbered sequentially with no gaps.`
                    : `Adjust the starting ${posLabel.toLowerCase()} # or shift amount above to preview changes.`}
              </div>
            ) : (
              <ul className="renumber-preview-list">
                {blankTargetPos && (
                  <li className="renumber-preview-row is-new-slot">
                    <span className="renumber-pos-badge is-new">NEW</span>
                    <ArrowRight size={12} className="renumber-arrow" />
                    <span className="renumber-pos-badge is-after">
                      {posLabel} {blankTargetPos}
                    </span>
                    <span className="muted small">Blank Main Select ready for your new photo</span>
                  </li>
                )}
                {plan.slotPreviews.map((sp) => (
                  <li key={`${sp.oldPos}->${sp.newPos}`} className="renumber-preview-row">
                    <span className="renumber-pos-badge is-before">
                      {posLabel} {sp.oldPos}
                    </span>
                    <ArrowRight size={12} className="renumber-arrow" />
                    <span className="renumber-pos-badge is-after">
                      {posLabel} {sp.newPos}
                    </span>
                    <span className="muted small renumber-row-counts">
                      {sp.mains} sel{sp.alts > 0 ? ` · ${sp.alts} alt${sp.alts === 1 ? '' : 's'}` : ''}
                    </span>
                    {sp.hasTemplate && (
                      <span className="renumber-tpl-pill" title="Slot page layout & photo box move along automatically">
                        <LayoutTemplate size={10} /> Page layout
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canApply}
            onClick={handleApply}
          >
            {mode === 'shift'
              ? `Shift ${plan.slotPreviews.length} ${posLabel}${plan.slotPreviews.length === 1 ? '' : 's'}${
                  deltaNum !== 0 ? ` (${deltaNum > 0 ? `+${deltaNum}` : deltaNum})` : ''
                }`
              : `Renumber ${plan.slotPreviews.length} ${posLabel}${plan.slotPreviews.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
