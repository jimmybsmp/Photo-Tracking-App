import { memo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import {
  MILESTONE_META,
  activeSides,
  applicableStages,
  currentMilestone,
  isRejected,
  openConcerns,
  rejectsOf,
} from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import {
  PIPELINE_STAGES,
  REJECT_LABELS,
  STAGE_LABELS,
  effectiveImageHash,
  hasCustomPropertyAsset,
  stagePath,
  trackOf,
  trackPath,
  type PipelineStage,
  type PropertyDef,
  type RowFieldPath,
  type ShotRow,
  type ShotType,
} from '@/state/schema';
import { ROW_DRAG_TYPE } from '@/components/grid/PhotoTile';
import { MilestoneBadge } from '@/components/ui/StageTrack';
import { OfficeRejectDetailPanel, QcRejectDetailPanel } from '@/components/ui/RejectDetails';
import { useProperties } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { toast } from '@/lib/toast';

export interface SlotOption {
  position: string;
  mainRowId: string | null;
  mainLabel: string;
}

interface TrackerRowProps {
  rowId: string;
  /** Visual index of the row for high-contrast alternating zebra striping. */
  rowIndex?: number;
  /** When focused on a single property tab, only this property's track is shown in the main columns. */
  focusedProp?: PropertyDef | null;
  /** Visual hierarchy role when grouped by slot on a property tab. */
  roleVariant?: 'main' | 'alt' | 'unplaced';
  /** The primary Main Select row in the same slot (when this row is an indented Alt). */
  connectedMainRow?: ShotRow | null;
  /** Available slots in the focused property for 1-click linking of Alts to a Main Select's slot. */
  slotOptions?: SlotOption[];
  /** Switch the Sheet's active property tab when clicking a Cross-Property ("Also On") badge. */
  onJumpToProperty?: (propId: string, rowId: string) => void;
  /** Optional range-aware selection toggle (supports Shift+Click range select in Sheet). */
  onToggleSelect?: (rowId: string, shiftKey: boolean) => void;
}

const STAGE_PILL_SHORT: Record<PipelineStage, string> = {
  retouched: 'Ret',
  qc: 'QC',
  assembled: 'Asm',
  submitted: 'Sub',
  approved: 'App',
};

const SHOT_TYPE_CYCLE: Record<ShotType, ShotType> = {
  unassigned: 'closeup',
  closeup: 'longshot',
  longshot: 'unassigned',
};

const SHOT_TYPE_LABEL: Record<ShotType, string> = {
  unassigned: '—',
  closeup: 'CU',
  longshot: 'LS',
};

function TrackerRowImpl({
  rowId,
  rowIndex = 0,
  focusedProp = null,
  roleVariant,
  connectedMainRow = null,
  slotOptions = [],
  onJumpToProperty,
  onToggleSelect,
}: TrackerRowProps) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const thumbHash = row ? effectiveImageHash(row, focusedProp?.id) : null;
  const thumbUrl = useTrackerStore((s) => (thumbHash ? s.doc.assets[thumbHash]?.thumbUrl : undefined));
  const showThumbnails = useTrackerStore((s) => s.doc.sheet.showThumbnails);
  const selected = useTrackerStore((s) => s.selectedRowIds.includes(rowId));
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const toggleSelect = useTrackerStore((s) => s.toggleSelect);
  const reorderRow = useTrackerStore((s) => s.reorderRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const properties = useProperties();
  const { importInto } = useFileImport();
  const [posDrafts, setPosDrafts] = useState<Record<string, string>>({});
  const skipNextPosBlurRef = useRef<string | null>(null);

  if (!row) return null;
  const stages = applicableStages(row);
  const active = activeSides(row, properties);
  const live = focusedProp
    ? row.tracks[focusedProp.id]?.on
      ? [focusedProp]
      : []
    : properties.filter((p) => active.includes(p.id));
  const concerns = openConcerns(row).length;
  const rejected = focusedProp ? rejectsOf(row, focusedProp.id).length > 0 : isRejected(row, properties);
  const readyForReQc = focusedProp
    ? Boolean(
        trackOf(row, focusedProp.id).qcReject &&
          trackOf(row, focusedProp.id).qcReadyForRecheck &&
          !trackOf(row, focusedProp.id).officeReject,
      )
    : active.some((s) => trackOf(row, s).qcReject && trackOf(row, s).qcReadyForRecheck && !trackOf(row, s).officeReject);
  const text = (path: RowFieldPath, value: string) => setField(rowId, path, value, { typing: true });

  // Swap this Alt with the slot's current Main Select
  const handleSwapWithMain = (side: string) => {
    if (connectedMainRow && connectedMainRow.id !== rowId) {
      setField(connectedMainRow.id, trackPath(side, 'selectType'), 'alt');
    }
    setField(rowId, trackPath(side, 'selectType'), 'main');
    toast(
      `Promoted ${row.shotNum || row.elvisName || 'shot'} to Main Select`,
      'good',
      2400,
    );
  };

  // Connect an unplaced shot or reassign an Alt to an existing slot
  const handlePickSlot = (side: string, newPos: string, asAlt: boolean) => {
    if (!row.tracks[side]?.on) {
      setField(rowId, trackPath(side, 'on'), true);
    }
    setField(rowId, trackPath(side, 'position'), newPos);
    if (asAlt) {
      setField(rowId, trackPath(side, 'selectType'), 'alt');
    }
  };

  const perSide = (render: (prop: PropertyDef) => JSX.Element) =>
    live.length === 0 ? (
      <button
        type="button"
        className="btn btn-sm btn-ghost no-print"
        onClick={() => focusedProp && setField(rowId, trackPath(focusedProp.id, 'on'), true)}
      >
        + Add to {focusedProp?.short ?? 'property'}
      </button>
    ) : (
      live.map((prop) => (
        <div
          key={prop.id}
          className={`split ${rejectsOf(row, prop.id).length ? 'split-rejected' : ''}`}
          style={propertyStyle(prop.color) as CSSProperties}
        >
          {render(prop)}
        </div>
      ))
    );

  // Other properties this shot crosses into (when viewing a single focused property tab)
  const otherProps = focusedProp ? properties.filter((p) => p.id !== focusedProp.id) : [];

  const rowRoleClass =
    roleVariant === 'main'
      ? 'sheet-row-main'
      : roleVariant === 'alt'
        ? 'sheet-row-alt'
        : roleVariant === 'unplaced'
          ? 'sheet-row-unplaced'
          : '';
  const stripeClass = rowIndex % 2 === 0 ? 'sheet-row-even' : 'sheet-row-odd';

  return (
    <tr
      id={`sheet-row-${rowId}`}
      className={`sheet-row ${stripeClass} ${rowRoleClass} ${selected ? 'sheet-row-selected' : ''} ${
        rejected ? (readyForReQc ? 'sheet-row-reqc' : 'sheet-row-rejected') : ''
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) {
          e.stopPropagation();
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.stopPropagation();
          const dropSide = focusedProp && active.length > 1 ? focusedProp.id : null;
          void importInto(rowId, e.dataTransfer.files[0], dropSide);
          return;
        }
        const dragged = e.dataTransfer.getData(ROW_DRAG_TYPE);
        if (dragged && dragged !== rowId) reorderRow(dragged, rowId);
      }}
    >
      <td className="col-check sticky-col sticky-col-1 no-print center">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => {
            if (!onToggleSelect) toggleSelect(rowId);
          }}
          onClick={(e) => {
            if (onToggleSelect) {
              onToggleSelect(rowId, e.shiftKey);
            }
          }}
          title="Select shot (Shift+Click for a range)"
        />
      </td>
      <td
        className="col-drag sticky-col sticky-col-2 no-print center drag-handle"
        draggable
        title="Drag to reorder"
        onDragStart={(e) => {
          e.dataTransfer.setData(ROW_DRAG_TYPE, rowId);
          e.dataTransfer.effectAllowed = 'move';
          const tr = (e.currentTarget as HTMLElement).closest('tr');
          if (tr) e.dataTransfer.setDragImage(tr, 10, 10);
        }}
      >
        ⋮⋮
      </td>
      {showThumbnails && (
        <td className="col-photo sticky-col sticky-col-3 center">
          {thumbUrl ? (
            <div className="sheet-thumb-wrap">
              <img
                className={`sheet-thumb ${roleVariant === 'alt' ? 'sheet-thumb-alt' : ''}`}
                src={thumbUrl}
                alt=""
                loading="lazy"
                decoding="async"
                onClick={() => openRow(rowId)}
                title={
                  focusedProp && hasCustomPropertyAsset(row, focusedProp.id)
                    ? `Custom ${focusedProp.name} retouch preview · click to inspect · drop a photo to replace for ${focusedProp.name}`
                    : 'Click to inspect · drop a photo here to replace'
                }
              />
              {focusedProp && active.length > 1 && hasCustomPropertyAsset(row, focusedProp.id) && (
                <span className="sheet-thumb-custom-tag" title={`Separate retouched asset for ${focusedProp.name}`}>
                  {focusedProp.short}
                </span>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-ghost sheet-add-photo-btn no-print"
              onClick={() => useUiStore.getState().requestAltPhotoPicker(rowId)}
              title="Choose a photo for this shot (or drop a JPEG onto this row)"
            >
              + Photo
            </button>
          )}
        </td>
      )}

      {/* Shot # + Indented Alt Connector */}
      <td className={`shot-cell sticky-col ${showThumbnails ? 'sticky-col-4' : 'sticky-col-3-nothumb'}`}>
        {roleVariant === 'alt' && (
          <div className="alt-connector-line">
            <span className="alt-tree-arm" aria-hidden />
            <span className="alt-backing-label">
              ALT{connectedMainRow ? ` · ${connectedMainRow.shotNum || connectedMainRow.elvisName || 'Select'}` : ''}
            </span>
          </div>
        )}
        <input
          className="cell cell-shot"
          value={row.shotNum}
          placeholder="Shot #"
          onChange={(e) => text('shotNum', e.target.value)}
        />
        {rejected && (
          <div className={`${readyForReQc ? 'reqc-text' : 'reject-text'} cell-sub`}>
            {readyForReQc ? 'Ready for Re-QC' : 'On reject'}
          </div>
        )}
        {row.elvisName && row.elvisName !== row.shotNum && (
          <div className="cell-sub" title={row.elvisName}>
            {row.elvisName}
          </div>
        )}
      </td>

      {/* Description + Inline Shot Type Pill */}
      <td className="notes-cell">
        <div className="notes-cell-inline">
          <input
            className="cell cell-notes-inline"
            value={row.notes}
            placeholder="Description…"
            onChange={(e) => text('notes', e.target.value)}
          />
          <button
            type="button"
            className={`shot-type-chip ${row.shotType !== 'unassigned' ? `is-${row.shotType}` : ''}`}
            onClick={() => setField(rowId, 'shotType', SHOT_TYPE_CYCLE[row.shotType])}
            title={`Shot type: ${row.shotType === 'closeup' ? 'Close-up' : row.shotType === 'longshot' ? 'Longshot' : 'Unassigned'} (click to cycle)`}
          >
            {SHOT_TYPE_LABEL[row.shotType]}
          </button>
        </div>
      </td>

      {/* Role (Select vs Alt) + hover Swap */}
      <td className="select-col">
        {perSide(({ id: side, short }) => {
          const isMain = trackOf(row, side).selectType === 'main';
          return (
            <div className="role-cell-line">
              {!focusedProp && live.length > 1 && <span className="track-label">{short}</span>}
              <button
                type="button"
                className={`select-cell-btn ${isMain ? 'select-cell-main' : 'select-cell-alt'}`}
                title={isMain ? 'Main Select — click to switch to Alt' : 'Alt Shot — click to promote to Main Select'}
                onClick={() => setField(rowId, trackPath(side, 'selectType'), isMain ? 'alt' : 'main')}
              >
                {isMain ? 'SELECT' : 'ALT'}
              </button>
              {focusedProp && !isMain && connectedMainRow && (
                <button
                  type="button"
                  className="swap-select-link sheet-hover-action no-print"
                  onClick={() => handleSwapWithMain(side)}
                  title={`Promote this Alt to Main Select and demote ${connectedMainRow.shotNum || 'current Select'} to Alt`}
                >
                  ↑ Swap
                </button>
              )}
            </div>
          );
        })}
      </td>

      {/* Position (Spread # / Slide #) + hover Slot Linker */}
      <td className="pos-cell">
        {perSide((prop) => {
          const curPos = trackOf(row, prop.id).position;
          const draft = posDrafts[prop.id];
          const shownPos = draft !== undefined ? draft : curPos;
          const commitPos = (raw: string) => {
            const trimmed = raw.trim();
            setPosDrafts((prev) => {
              if (!(prop.id in prev)) return prev;
              const next = { ...prev };
              delete next[prop.id];
              return next;
            });
            if (trimmed !== curPos) {
              setField(rowId, trackPath(prop.id, 'position'), trimmed);
            }
          };
          return (
            <div className="pos-cell-wrap">
              {!focusedProp && live.length > 1 && <span className="track-label">{prop.short}</span>}
              <input
                className="cell cell-pos"
                value={shownPos}
                placeholder="—"
                onFocus={() => {
                  if (skipNextPosBlurRef.current === prop.id) {
                    skipNextPosBlurRef.current = null;
                  }
                }}
                onChange={(e) => setPosDrafts((prev) => ({ ...prev, [prop.id]: e.target.value }))}
                onBlur={() => {
                  if (skipNextPosBlurRef.current === prop.id) {
                    skipNextPosBlurRef.current = null;
                    return;
                  }
                  if (draft !== undefined) commitPos(draft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitPos(shownPos);
                    skipNextPosBlurRef.current = prop.id;
                    (e.target as HTMLElement).blur();
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setPosDrafts((prev) => {
                      const next = { ...prev };
                      delete next[prop.id];
                      return next;
                    });
                    skipNextPosBlurRef.current = prop.id;
                    (e.target as HTMLElement).blur();
                  }
                }}
              />
              {focusedProp && slotOptions.length > 0 && (
                <select
                  className="slot-link-select sheet-hover-action no-print"
                  value=""
                  title={`Link or move to an existing ${prop.positionLabel}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    const [mode, targetPos] = val.split('::');
                    handlePickSlot(prop.id, targetPos, mode === 'alt');
                  }}
                >
                  <option value="">▾</option>
                  <optgroup label={`Connect as Alt to existing ${prop.positionLabel.replace(/\s*#$/, '')}`}>
                    {slotOptions.map((opt) => (
                      <option key={`alt::${opt.position}`} value={`alt::${opt.position}`}>
                        Alt for {prop.positionLabel.replace(/\s*#$/, '')} {opt.position} ({opt.mainLabel})
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={`Set ${prop.positionLabel.replace(/\s*#$/, '')} number`}>
                    {slotOptions.map((opt) => (
                      <option key={`pos::${opt.position}`} value={`pos::${opt.position}`}>
                        {prop.positionLabel.replace(/\s*#$/, '')} {opt.position}
                      </option>
                    ))}
                  </optgroup>
                </select>
              )}
            </div>
          );
        })}
      </td>

      {/* Cross-Property Connections ("Also On") OR Runs In — Clean Single-Line Chips */}
      <td className="cross-prop-cell">
        {focusedProp ? (
          <div className="cross-prop-list">
            {otherProps.map((op) => {
              const isOn = Boolean(row.tracks[op.id]?.on);
              if (!isOn) {
                return (
                  <button
                    key={op.id}
                    type="button"
                    className="cross-prop-add sheet-hover-action no-print"
                    style={propertyStyle(op.color) as CSSProperties}
                    title={`Also add this shot to ${op.name}`}
                    onClick={() => setField(rowId, trackPath(op.id, 'on'), true)}
                  >
                    + {op.short}
                  </button>
                );
              }
              const ot = trackOf(row, op.id);
              const om = currentMilestone(row, op.id);
              const posPrefix = op.positionLabel.replace(/\s*#$/, '');
              return (
                <div
                  key={op.id}
                  className="cross-prop-pill cross-prop-pill-compact"
                  style={propertyStyle(op.color) as CSSProperties}
                >
                  <button
                    type="button"
                    className="cross-prop-jump"
                    title={`${op.name} (${ot.selectType === 'main' ? 'Select' : 'Alt'} · ${ot.position ? `${posPrefix} ${ot.position}` : 'Unplaced'} · ${om.label}) — click to jump`}
                    onClick={() => onJumpToProperty?.(op.id, rowId)}
                  >
                    <span
                      className="milestone-sq-inline"
                      style={{ '--ms-color': om.color } as CSSProperties}
                    />
                    <span className="track-label">{op.short}</span>
                    {ot.position && <span className="cross-prop-pos">#{ot.position}</span>}
                  </button>
                  <button
                    type="button"
                    className="cross-prop-remove sheet-hover-action no-print"
                    title={`Take out of ${op.name}`}
                    onClick={() => setField(rowId, trackPath(op.id, 'on'), false)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="runs-in-cell">
            {properties.map((prop) => {
              const on = active.includes(prop.id);
              return (
                <button
                  key={prop.id}
                  type="button"
                  className={`track-label run-tag ${on ? 'run-tag-on' : 'run-tag-off sheet-hover-action no-print'}`}
                  style={propertyStyle(prop.color) as CSSProperties}
                  title={`${on ? 'Take out of' : 'Add to'} ${prop.name}`}
                  onClick={() => setField(rowId, trackPath(prop.id, 'on'), !on)}
                >
                  {prop.short}
                </button>
              );
            })}
          </div>
        )}
      </td>

      {/* Retoucher (single clean input with native datalist autocomplete) */}
      <td className="retoucher-cell">
        {perSide(({ id: side, short }) => {
          const curRet = trackOf(row, side).retoucher;
          return (
            <div className="sheet-retoucher-wrap">
              {!focusedProp && live.length > 1 && <span className="track-label">{short}</span>}
              <input
                className="cell cell-retoucher"
                list="phototrack-retoucher-list"
                value={curRet}
                placeholder="—"
                onChange={(e) => text(trackPath(side, 'retoucher'), e.target.value)}
                onBlur={(e) => {
                  if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
                }}
              />
            </div>
          );
        })}
      </td>

      {/* Aligned Current Step Badge + Clean Pipeline Strip */}
      <td className="pipeline-strip-cell">
        {perSide(({ id: side, short, name }) => {
          const milestone = currentMilestone(row, side);
          const track = trackOf(row, side);
          return (
            <div className="pipeline-track-stack">
              <div className="pipeline-row-wrap">
                {!focusedProp && live.length > 1 && <span className="track-label">{short}</span>}
                <div className="pipeline-milestone-slot">
                  <MilestoneBadge row={row} side={side} />
                </div>
                <div className="pipeline-strip" role="group" aria-label="Pipeline stages">
                  {PIPELINE_STAGES.map((stage) => {
                    const eligible = stages.includes(stage);
                    if (!eligible) {
                      return (
                        <span
                          key={stage}
                          className="stage-pill stage-pill-skip"
                          title={`${STAGE_LABELS[stage]} — skipped for Longshot`}
                        >
                          —
                        </span>
                      );
                    }

                    // Split QC into paired QC OK + quiet QC Reject toggle
                    if (stage === 'qc') {
                      const isQcOk = track.pipeline.qc && !track.qcReject;
                      const isQcReject = track.qcReject;
                      const isCurrentOk = isQcOk && milestone.id === 'qc';
                      const stageMeta = MILESTONE_META.qc;
                      const okWho = row.fieldTimes[stagePath(side, 'qc')]?.u;
                      const rejWho = row.fieldTimes[trackPath(side, 'qcReject')]?.u;

                      return (
                        <div key="qc-pair" className="qc-step-pair" role="group" aria-label="QC decision">
                          <button
                            type="button"
                            className={`stage-pill qc-pair-ok ${isQcOk ? 'stage-pill-done' : ''} ${isCurrentOk ? 'stage-pill-current' : ''}`}
                            style={
                              {
                                '--st-color': stageMeta.color,
                                '--st-bg': stageMeta.bg,
                                '--st-border': stageMeta.border,
                              } as CSSProperties
                            }
                            title={`QC OK — ${name}${okWho ? ` (${okWho})` : ''}`}
                            onClick={() => setQcDecision(rowId, side, isQcOk ? 'clear' : 'ok')}
                          >
                            <span className="stage-pill-box">{isQcOk ? '✓' : ''}</span>
                            <span>QC</span>
                          </button>
                          <button
                            type="button"
                            className={`stage-pill qc-pair-reject ${isQcReject ? 'qc-pair-reject-on' : 'qc-pair-reject-quiet'}`}
                            title={`${isQcReject ? 'Clear' : 'Mark'} QC Reject — ${name}${rejWho ? ` (${rejWho})` : ''}`}
                            onClick={() => setQcDecision(rowId, side, isQcReject ? 'clear' : 'reject')}
                          >
                            <span>{isQcReject ? '✕ Rej' : '✕'}</span>
                          </button>
                        </div>
                      );
                    }

                    const done = track.pipeline[stage];
                    const isCurrentReached = done && milestone.id === stage;
                    const stageMeta = MILESTONE_META[stage];
                    const who = row.fieldTimes[stagePath(side, stage)]?.u;
                    return (
                      <button
                        key={stage}
                        type="button"
                        className={`stage-pill ${done ? 'stage-pill-done' : ''} ${isCurrentReached ? 'stage-pill-current' : ''}`}
                        style={
                          {
                            '--st-color': stageMeta.color,
                            '--st-bg': stageMeta.bg,
                            '--st-border': stageMeta.border,
                          } as CSSProperties
                        }
                        title={`${STAGE_LABELS[stage]}${who ? ` — ${who}` : ''}`}
                        onClick={() => toggleStage(rowId, side, stage)}
                      >
                        <span className="stage-pill-box">{done ? '✓' : ''}</span>
                        <span>{STAGE_PILL_SHORT[stage]}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="sheet-notify-exec-btn sheet-hover-action no-print"
                    onClick={() =>
                      useUiStore
                        .getState()
                        .openNotifyExec(
                          rowId,
                          side,
                          track.qcReject || track.officeReject || track.qcReadyForRecheck ? 'fix-ready' : 'shot-ready',
                        )
                    }
                    title={`Notify Executive Council that ${name} is ready for review`}
                  >
                    🔔
                  </button>
                </div>
              </div>
              <QcRejectDetailPanel row={row} side={side} variant="sheet" />
            </div>
          );
        })}
      </td>

      {/* Office Reject Only (quiet at rest, bold red when active) */}
      <td className="reject-col">
        {perSide(({ id: side, name }) => {
          const on = trackOf(row, side).officeReject;
          const who = row.fieldTimes[trackPath(side, 'officeReject')]?.u;
          return (
            <div className="office-reject-stack">
              <button
                type="button"
                className={`reject-cell ${on ? 'reject-cell-on' : 'reject-cell-quiet'}`}
                title={`${on ? 'Clear' : 'Mark'} ${REJECT_LABELS.officeReject} — ${name}${who ? ` · ${who}` : ''}`}
                onClick={() => setField(rowId, trackPath(side, 'officeReject'), !on)}
              >
                {on ? 'REJECT' : '—'}
              </button>
              <OfficeRejectDetailPanel row={row} side={side} variant="sheet" />
            </div>
          );
        })}
      </td>

      <td className="col-open no-print center">
        <button
          type="button"
          className={`concern-cell ${concerns ? 'concern-cell-open' : ''}`}
          onClick={() => openRow(rowId)}
          title="Open shot in Inspector"
        >
          {concerns ? `${concerns}` : '›'}
        </button>
      </td>
    </tr>
  );
}

export const TrackerRow = memo(TrackerRowImpl);

