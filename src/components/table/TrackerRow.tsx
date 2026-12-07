import { memo, type CSSProperties } from 'react';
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
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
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
}

const STAGE_PILL_SHORT: Record<PipelineStage, string> = {
  retouched: '1 Ret',
  qc: '2 QC OK',
  assembled: '3 Asm',
  submitted: '4 Sub',
  approved: '5 App',
};

function TrackerRowImpl({
  rowId,
  rowIndex = 0,
  focusedProp = null,
  roleVariant,
  connectedMainRow = null,
  slotOptions = [],
  onJumpToProperty,
}: TrackerRowProps) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const thumbUrl = useTrackerStore((s) => (row?.imageHash ? s.doc.assets[row.imageHash]?.thumbUrl : undefined));
  const showThumbnails = useTrackerStore((s) => s.doc.sheet.showThumbnails);
  const selected = useTrackerStore((s) => s.selectedRowIds.includes(rowId));
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const toggleSelect = useTrackerStore((s) => s.toggleSelect);
  const reorderRow = useTrackerStore((s) => s.reorderRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const { importInto, duplicateAndPickPhoto } = useFileImport();
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';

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
          void importInto(rowId, e.dataTransfer.files[0]);
          return;
        }
        const dragged = e.dataTransfer.getData(ROW_DRAG_TYPE);
        if (dragged && dragged !== rowId) reorderRow(dragged, rowId);
      }}
    >
      <td className="col-check sticky-col sticky-col-1 no-print center">
        <input type="checkbox" checked={selected} onChange={() => toggleSelect(rowId)} />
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
            <img
              className={`sheet-thumb ${roleVariant === 'alt' ? 'sheet-thumb-alt' : ''}`}
              src={thumbUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onClick={() => openRow(rowId)}
              title="Click to inspect · drop a photo here to replace"
            />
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

      {/* Description (What the shot is) + Shot Type */}
      <td className="notes-cell">
        <div className="notes-cell-inner">
          <textarea
            className="cell cell-notes"
            rows={roleVariant === 'alt' ? 1 : 2}
            value={row.notes}
            placeholder="What the shot is…"
            onChange={(e) => text('notes', e.target.value)}
          />
          <div className="notes-cell-meta">
            <select
              className="cell cell-select-compact"
              value={row.shotType}
              onChange={(e) => setField(rowId, 'shotType', e.target.value as ShotType)}
              title="Shot type (Close-up or Longshot)"
            >
              <option value="unassigned">Type: —</option>
              <option value="closeup">Close-up (CU)</option>
              <option value="longshot">Longshot (LS)</option>
            </select>
          </div>
        </div>
      </td>

      {/* Role (Select vs Alt) + 1-click Swap with Select */}
      <td className="select-col">
        {perSide(({ id: side, short }) => {
          const isMain = trackOf(row, side).selectType === 'main';
          return (
            <div className="role-cell-stack">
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
              </div>
              {focusedProp && !isMain && connectedMainRow && (
                <button
                  type="button"
                  className="swap-select-link no-print"
                  onClick={() => handleSwapWithMain(side)}
                  title={`Promote this Alt to Main Select and demote ${connectedMainRow.shotNum || 'current Select'} to Alt`}
                >
                  Swap w/ Select
                </button>
              )}
              <button
                type="button"
                className="swap-select-link no-print"
                onClick={() => duplicateAndPickPhoto(rowId, side)}
                title="Duplicate this shot's slide/spread, description, and shot type as an Alt and choose a photo"
              >
                + Duplicate as Alt
              </button>
            </div>
          );
        })}
      </td>

      {/* Position (Spread # / Slide #) + Quick Slot Linker */}
      <td className="pos-cell">
        {perSide((prop) => {
          const curPos = trackOf(row, prop.id).position;
          return (
            <div className="pos-cell-wrap">
              {!focusedProp && live.length > 1 && <span className="track-label">{prop.short}</span>}
              <input
                className="cell cell-pos"
                value={curPos}
                placeholder={prop.positionLabel.replace(/\s*#$/, '')}
                onChange={(e) => text(trackPath(prop.id, 'position'), e.target.value)}
              />
              {focusedProp && slotOptions.length > 0 && (
                <select
                  className="slot-link-select no-print"
                  value=""
                  title={`Link or move to an existing ${prop.positionLabel}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    const [mode, targetPos] = val.split('::');
                    handlePickSlot(prop.id, targetPos, mode === 'alt');
                  }}
                >
                  <option value="">Link…</option>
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

      {/* Cross-Property Connections ("Also On") OR Runs In — Compact 2-Line Property Boxes */}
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
                    className="cross-prop-add no-print"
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
                  className="cross-prop-pill cross-prop-pill-2line"
                  style={propertyStyle(op.color) as CSSProperties}
                >
                  <div className="cross-prop-line1">
                    <button
                      type="button"
                      className="cross-prop-jump"
                      title={`Connected to ${op.name} (${ot.position ? `${posPrefix} ${ot.position}` : 'No slot yet'}) — click to view on ${op.name} sheet`}
                      onClick={() => onJumpToProperty?.(op.id, rowId)}
                    >
                      <span className="track-label">{op.short}</span>
                      <span className={`cross-prop-role ${ot.selectType === 'main' ? 'is-main' : 'is-alt'}`}>
                        {ot.selectType === 'main' ? 'SEL' : 'ALT'}
                      </span>
                      <span
                        className="milestone-sq-inline"
                        style={{ '--ms-color': om.color } as CSSProperties}
                        title={`${op.name} status: ${om.label}`}
                      />
                    </button>
                    <button
                      type="button"
                      className="cross-prop-remove no-print"
                      title={`Take out of ${op.name}`}
                      onClick={() => setField(rowId, trackPath(op.id, 'on'), false)}
                    >
                      ×
                    </button>
                  </div>
                  <button
                    type="button"
                    className="cross-prop-line2"
                    title={`Jump to ${op.name} (${ot.position ? `${posPrefix} ${ot.position}` : 'Unplaced'})`}
                    onClick={() => onJumpToProperty?.(op.id, rowId)}
                  >
                    <span className="cross-prop-pos">
                      {ot.position ? `${posPrefix} ${ot.position}` : 'Unplaced'}
                    </span>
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
                  className={`track-label run-tag ${on ? 'run-tag-on' : 'run-tag-off no-print'}`}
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

      {/* Retoucher */}
      <td className="retoucher-cell">
        {perSide(({ id: side, short }) => {
          const curRet = trackOf(row, side).retoucher;
          return (
            <div className="sheet-retoucher-wrap">
              {!focusedProp && live.length > 1 && <span className="track-label">{short}</span>}
              <div className="sheet-retoucher-controls">
                <input
                  className="cell cell-retoucher"
                  list="phototrack-retoucher-list"
                  value={curRet}
                  placeholder="Retoucher"
                  onChange={(e) => text(trackPath(side, 'retoucher'), e.target.value)}
                  onBlur={(e) => {
                    if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
                  }}
                />
                {retouchers.length > 0 && (
                  <select
                    className="sheet-retoucher-picker no-print"
                    value=""
                    title="Pick retoucher from production staff"
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setField(rowId, trackPath(side, 'retoucher'), val === '__clear__' ? '' : val);
                    }}
                  >
                    <option value="">▾</option>
                    {myStaffName && <option value={myStaffName}>Me ({myStaffName})</option>}
                    {retouchers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                    {curRet.trim() && <option value="__clear__">— Clear —</option>}
                  </select>
                )}
              </div>
            </div>
          );
        })}
      </td>

      {/* Color-Coded Current Step Badge + Streamlined Pipeline Strip (with 2-Step QC OK / QC Reject) */}
      <td className="pipeline-strip-cell">
        {perSide(({ id: side, short, name }) => {
          const milestone = currentMilestone(row, side);
          const track = trackOf(row, side);
          return (
            <div className="pipeline-track-stack">
              <div className="pipeline-row-wrap">
                {!focusedProp && live.length > 1 && <span className="track-label">{short}</span>}
                <MilestoneBadge row={row} side={side} />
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

                    // Split QC into 2 paired steps: QC OK vs QC Reject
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
                            <span>2 QC OK</span>
                          </button>
                          <button
                            type="button"
                            className={`stage-pill qc-pair-reject ${isQcReject ? 'qc-pair-reject-on' : ''}`}
                            title={`${isQcReject ? 'Clear' : 'Mark'} QC Reject (write reject points & attach reference JPEG) — ${name}${rejWho ? ` (${rejWho})` : ''}`}
                            onClick={() => setQcDecision(rowId, side, isQcReject ? 'clear' : 'reject')}
                          >
                            <span className="stage-pill-box">{isQcReject ? '✕' : ''}</span>
                            <span>QC Reject</span>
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
                    className="sheet-notify-exec-btn no-print"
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

      {/* Office Reject Only + Office Reject Notes */}
      <td className="reject-col">
        {perSide(({ id: side, name }) => {
          const on = trackOf(row, side).officeReject;
          const who = row.fieldTimes[trackPath(side, 'officeReject')]?.u;
          return (
            <div className="office-reject-stack">
              <button
                type="button"
                className={`reject-cell ${on ? 'reject-cell-on' : ''}`}
                title={`${on ? 'Clear' : 'Mark'} ${REJECT_LABELS.officeReject} — ${name}${who ? ` · ${who}` : ''}`}
                onClick={() => setField(rowId, trackPath(side, 'officeReject'), !on)}
              >
                {on ? 'OFFICE REJECT' : 'Office Reject'}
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

