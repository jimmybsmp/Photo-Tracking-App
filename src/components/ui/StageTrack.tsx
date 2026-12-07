import type { CSSProperties } from 'react';
import { applicableStages, currentMilestone, isSideComplete, nextStage, rejectLabel, rejectsOf } from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import { STAGE_LABELS, trackOf, type PropertyDef, type ShotRow, type Side } from '@/state/schema';

/**
 * Clean color-coded stage square + label badge showing which progress step a
 * shot is currently at (`Waiting`, `Retouched`, `QC'd`, `Assembled`,
 * `Submitted`, `Approved`, or `Reject`).
 */
export function MilestoneBadge({
  row,
  side,
  compact = false,
}: {
  row: ShotRow;
  side: Side;
  compact?: boolean;
}) {
  const m = currentMilestone(row, side);
  const complete = isSideComplete(row, side);
  return (
    <span
      className={`milestone-badge milestone-${m.id} ${compact ? 'milestone-badge-sm' : ''}`}
      style={
        {
          '--ms-color': m.color,
          '--ms-bg': m.bg,
          '--ms-border': m.border,
        } as CSSProperties
      }
      title={`Current step: ${m.label}${complete && m.id === 'qc' ? ' (Longshot complete)' : ''}`}
    >
      <span className={`milestone-sq ${m.id === 'waiting' ? 'milestone-sq-hollow' : ''}`} />
      <span className="milestone-text">
        {m.shortLabel}
        {complete && m.id === 'qc' ? ' ✓' : ''}
      </span>
    </span>
  );
}

/**
 * One property's progress at a glance: property tag, whether it is a Main
 * Select or Alt shot, its position (Spread # / Slide #), a color-coded
 * stage square badge, a dot per stage that applies, and retoucher.
 */
export function StageTrack({ row, prop, compact = false }: { row: ShotRow; prop: PropertyDef; compact?: boolean }) {
  const stages = applicableStages(row);
  const next = nextStage(row, prop.id);
  const milestone = currentMilestone(row, prop.id);
  const track = trackOf(row, prop.id);
  const pipeline = track.pipeline;
  const rejects = rejectsOf(row, prop.id);
  const isAlt = track.selectType === 'alt';
  const pos = track.position.trim();
  const retoucher = track.retoucher.trim();
  const posPrefix = prop.positionLabel.replace(/\s*#$/, '').slice(0, 3);

  return (
    <div className={`track ${compact ? 'track-compact' : ''} ${isAlt ? 'track-is-alt' : 'track-is-main'}`} style={propertyStyle(prop.color) as CSSProperties}>
      <span className="track-label" title={prop.name}>
        {prop.short}
      </span>
      <span className={`select-badge ${isAlt ? 'select-badge-alt' : 'select-badge-main'}`} title={isAlt ? 'Alternate shot' : 'Main select'}>
        {isAlt ? 'ALT' : 'SELECT'}
      </span>
      {pos && (
        <span className="track-pos" title={`${prop.positionLabel}: ${pos}`}>
          {posPrefix} {pos}
        </span>
      )}
      <span
        className="milestone-sq-inline"
        style={{ '--ms-color': milestone.color } as CSSProperties}
        title={`Current step: ${milestone.label}`}
      />
      <span className="track-dots" aria-hidden>
        {stages.map((stage) => (
          <span
            key={stage}
            className={`track-dot ${pipeline[stage] ? 'track-dot-done' : ''} ${stage === next ? 'track-dot-next' : ''}`}
            style={stage === milestone.id ? ({ '--dot-active': milestone.color } as CSSProperties) : undefined}
            title={`${STAGE_LABELS[stage]}: ${pipeline[stage] ? 'done' : 'not done'}`}
          />
        ))}
      </span>
      {!compact &&
        (rejects.length ? (
          <span className="track-status reject-text">{rejectLabel(rejects)}</span>
        ) : (
          <span className="track-status" style={{ color: milestone.id !== 'waiting' ? milestone.color : undefined, fontWeight: milestone.id !== 'waiting' ? 700 : undefined }}>
            {milestone.shortLabel}
            {retoucher ? ` · ${retoucher}` : ''}
          </span>
        ))}
    </div>
  );
}

/** A property's tag, in its colour. */
export function PropertyTag({ prop }: { prop: PropertyDef }) {
  return (
    <span className="track-label" style={propertyStyle(prop.color) as CSSProperties} title={prop.name}>
      {prop.short}
    </span>
  );
}
