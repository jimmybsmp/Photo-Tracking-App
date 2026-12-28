import { useRef, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { activeSides, applicableStages, nextStage, rejectLabel, rejectsOf, sideProgress } from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import {
  REJECT_LABELS,
  STAGE_LABELS,
  effectiveImageHash,
  hasCustomPropertyAsset,
  stagePath,
  trackOf,
  trackPath,
  type PropertyDef,
  type RowFieldPath,
  type ShotRow,
  type ShotType,
} from '@/state/schema';
import { stampTime } from '@/lib/format';
import { useFileImport } from '@/components/grid/useFileImport';
import { OfficeRejectDetailPanel, QcRejectDetailPanel } from '@/components/ui/RejectDetails';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
import { CommentThread } from './CommentThread';
import { ElvisLink } from './ElvisLink';

/**
 * Everything about one shot. Taking a shot out of a property or changing its
 * shot type is purely a display decision: hiding a property's track, or a
 * longshot's last three stages, never clears what was entered — switching
 * back shows the same values again.
 */
export function Inspector() {
  const rowId = useTrackerStore((s) => s.activeRowId);
  const row = useTrackerStore((s) => (rowId ? s.doc.rows[rowId] : undefined));
  const rowIds = useTrackerStore((s) => s.doc.rowIds);
  // A picture shared from another site before it reached Elvis is thumbnail-only.
  const reviewUrl = useTrackerStore((s) => {
    const asset = row?.imageHash ? s.doc.assets[row.imageHash] : undefined;
    return asset ? asset.reviewUrl || asset.thumbUrl : undefined;
  });
  const setField = useTrackerStore((s) => s.setField);
  const openRow = useTrackerStore((s) => s.openRow);
  const deleteRows = useTrackerStore((s) => s.deleteRows);
  const openProperties = useUiStore((s) => s.openProperties);
  const properties = useProperties();
  const { importInto } = useFileImport();
  const fileRef = useRef<HTMLInputElement>(null);

  if (!row || !rowId) return null;
  const sides = activeSides(row, properties);
  const text = (path: RowFieldPath, value: string) => setField(rowId, path, value, { typing: true });
  const rowIndex = rowIds.indexOf(rowId);
  const prevRowId = rowIndex > 0 ? rowIds[rowIndex - 1] : null;
  const nextRowId = rowIndex >= 0 && rowIndex < rowIds.length - 1 ? rowIds[rowIndex + 1] : null;

  return (
    <aside className="inspector no-print">
      <div className="inspector-head">
        <div className="inspector-title-block">
          <h2>{row.shotNum || row.elvisName || 'Untitled shot'}</h2>
          {row.notes && <p className="inspector-subtitle">{row.notes}</p>}
          {row.elvisAssetId && (
            <span className="muted small" title={row.elvisAssetId}>
              In Elvis · {row.elvisName}
            </span>
          )}
        </div>
        <div className="inspector-head-actions">
          {rowIds.length > 1 && (
            <div className="inspector-nav">
              <button
                type="button"
                className="icon-btn"
                disabled={!prevRowId}
                onClick={() => prevRowId && openRow(prevRowId)}
                title="Previous shot"
              >
                ←
              </button>
              <span className="muted small inspector-pos">
                {rowIndex + 1}/{rowIds.length}
              </span>
              <button
                type="button"
                className="icon-btn"
                disabled={!nextRowId}
                onClick={() => nextRowId && openRow(nextRowId)}
                title="Next shot"
              >
                →
              </button>
            </div>
          )}
          <button className="icon-btn" onClick={() => openRow(null)} title="Close (Esc)">
            ✕
          </button>
        </div>
      </div>

      <div className="inspector-scroll">
        <div
          className="preview"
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
              void importInto(rowId, e.dataTransfer.files[0]);
            }
          }}
        >
          {reviewUrl ? (
            <img
              src={reviewUrl}
              alt=""
              style={{ cursor: 'zoom-in' }}
              title="Click to open Full Screen shot review (Space)"
              onClick={() => useUiStore.getState().openFullScreen(rowId, sides[0] ?? properties[0]?.id ?? 'mag')}
            />
          ) : (
            <div className="preview-empty">No photo — drop or click below</div>
          )}
          <div className="row-gap">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => useUiStore.getState().openFullScreen(rowId, sides[0] ?? properties[0]?.id ?? 'mag')}
              title="Open full-screen review & inline editor (Space)"
            >
              Full Screen
            </button>
            {(reviewUrl || row.elvisAssetId) && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => useUiStore.getState().openQcMarkup(rowId, sides[0] ?? properties[0]?.id ?? 'mag')}
                title="Open high-resolution preview & executive markup studio"
              >
                QC Markup
              </button>
            )}
            <button className="btn btn-sm" onClick={() => fileRef.current?.click()}>
              {reviewUrl ? 'Replace photo' : 'Add photo'}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              void importInto(rowId, e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        <ElvisLink row={row} />

        <div className="form-grid">
          <label className="field-label">
            <span>Shot #</span>
            <input className="field" value={row.shotNum} onChange={(e) => text('shotNum', e.target.value)} placeholder="e.g. 02C1234" />
          </label>
          <div className="field-label">
            <span>Shot type</span>
            <div className="segmented segmented-sm">
              {(['unassigned', 'closeup', 'longshot'] as ShotType[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={row.shotType === t ? 'seg-active' : ''}
                  onClick={() => setField(rowId, 'shotType', t)}
                >
                  {t === 'unassigned' ? '—' : t === 'closeup' ? 'Close-up' : 'Longshot'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="field-label">
          <span>What the shot is (Description)</span>
          <textarea
            className="field"
            rows={2}
            value={row.notes}
            onChange={(e) => text('notes', e.target.value)}
            placeholder="Describe subject, talent, angle, or key notes…"
          />
        </label>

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
                  onClick={() => setField(rowId, trackPath(p.id, 'on'), !on)}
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

        {properties
          .filter((p) => sides.includes(p.id))
          .map((p, i) => (
            <PropertySection key={p.id} row={row} prop={p} hotkey={i === 0 ? '' : i === 1 ? '⇧' : null} />
          ))}
        {sides.length === 0 && <p className="muted small">Choose where this shot runs to track its progress.</p>}

        <section className="inspector-section">
          <h3>Notes &amp; concerns</h3>
          <CommentThread key={row.id} row={row} />
        </section>

        <button
          className="btn btn-danger btn-sm delete-shot"
          onClick={() => {
            if (confirm('Delete this shot? Undo with ⌘Z.')) deleteRows([rowId]);
          }}
        >
          Delete shot
        </button>
      </div>
    </aside>
  );
}

/**
 * One property's track. `hotkey` is the modifier its 1–5 shortcuts use: none
 * for the first property the shot runs in, ⇧ for the second, and no
 * shortcuts (null) beyond that.
 */
function PropertySection({ row, prop, hotkey }: { row: ShotRow; prop: PropertyDef; hotkey: string | null }) {
  const setField = useTrackerStore((s) => s.setField);
  const toggleStage = useTrackerStore((s) => s.toggleStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const clearTrackImage = useTrackerStore((s) => s.clearTrackImage);
  const assets = useTrackerStore((s) => s.doc.assets);
  const identity = useIdentity();
  const properties = useProperties();
  const retouchers = useRetouchers();
  const { importInto } = useFileImport();
  const propFileRef = useRef<HTMLInputElement>(null);
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const side = prop.id;
  const isSharedShot = activeSides(row, properties).length > 1;
  const stages = applicableStages(row);
  const next = nextStage(row, side);
  const { done, total } = sideProgress(row, side);
  const p = trackOf(row, side);
  const rejects = rejectsOf(row, side);
  const text = (path: RowFieldPath, value: string) => setField(row.id, path, value, { typing: true });
  const officeRejectStamp = row.fieldTimes[trackPath(side, 'officeReject')];
  const propImgHash = effectiveImageHash(row, side);
  const propAsset = propImgHash ? assets[propImgHash] : undefined;
  const isCustomPropAsset = hasCustomPropertyAsset(row, side);

  return (
    <section className={`property-section ${rejects.length ? 'property-rejected' : ''}`} style={propertyStyle(prop.color) as CSSProperties}>
      <header>
        <h3>{prop.name}</h3>
        {rejects.length ? (
          <span className="status-text reject-text">On {rejectLabel(rejects)}</span>
        ) : (
          <span className={`status-text ${next ? '' : 'status-complete'}`}>{next ? `Waiting on ${STAGE_LABELS[next]}` : 'Complete'}</span>
        )}
        <span className="muted small">
          {done}/{total}
        </span>
        <button
          type="button"
          className="inspector-notify-btn"
          onClick={() =>
            useUiStore
              .getState()
              .openNotifyExec(
                row.id,
                side,
                p.qcReject || p.officeReject || p.qcReadyForRecheck ? 'fix-ready' : 'shot-ready',
              )
          }
          title="Notify Executive Council that this shot or fix is ready for review"
        >
          🔔 Notify Exec
        </button>
      </header>

      {isSharedShot && (
        <div className="prop-asset-strip">
          {propAsset?.thumbUrl ? (
            <img
              src={propAsset.thumbUrl}
              alt=""
              className="prop-asset-mini-thumb"
              onClick={() => useUiStore.getState().openFullScreen(row.id, side, 'compare')}
              title={`Click to compare previews across all properties`}
            />
          ) : (
            <span className="prop-asset-mini-thumb prop-asset-mini-empty" />
          )}
          <div className="prop-asset-strip-meta">
            <span className={`prop-asset-badge ${isCustomPropAsset ? 'is-custom' : ''}`}>
              {isCustomPropAsset ? `Custom ${prop.short} Asset` : 'Using Shared Preview'}
            </span>
            <span className="muted small prop-asset-fname" title={p.elvisName || propAsset?.fileName || ''}>
              {p.elvisName || propAsset?.fileName || 'No file yet'}
            </span>
          </div>
          <div className="prop-asset-strip-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => propFileRef.current?.click()}
              title={`Attach a separate retouched file just for ${prop.name}`}
            >
              {isCustomPropAsset ? 'Replace' : `Custom ${prop.short}`}
            </button>
            {isCustomPropAsset && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => clearTrackImage(row.id, side)}
                title="Revert this property to use the shared shot photo"
              >
                Use Shared
              </button>
            )}
            <input
              ref={propFileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                void importInto(row.id, e.target.files?.[0], side);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}

      <div className="field-label">
        <span>Role (Select vs Alt)</span>
        <div className="select-role-switch">
          <button
            type="button"
            className={`select-role-btn select-role-btn-main ${p.selectType === 'main' ? 'active' : ''}`}
            onClick={() => setField(row.id, trackPath(side, 'selectType'), 'main')}
          >
            Main Select
          </button>
          <button
            type="button"
            className={`select-role-btn select-role-btn-alt ${p.selectType === 'alt' ? 'active' : ''}`}
            onClick={() => setField(row.id, trackPath(side, 'selectType'), 'alt')}
          >
            Alt Shot
          </button>
        </div>
      </div>

      <div className="form-grid">
        <label className="field-label">
          <span>{prop.positionLabel}</span>
          <input className="field" value={p.position} onChange={(e) => text(trackPath(side, 'position'), e.target.value)} />
        </label>
        <div className="field-label">
          <div className="retoucher-label-row">
            <span>Retoucher</span>
            {myStaffName && p.retoucher.trim().toLowerCase() !== myStaffName.toLowerCase() && (
              <button
                type="button"
                className="link-btn small"
                onClick={() => setField(row.id, trackPath(side, 'retoucher'), myStaffName)}
                title={`Assign to ${myStaffName}`}
              >
                Assign to me
              </button>
            )}
          </div>
          <div className="retoucher-combo">
            {retouchers.length > 0 && (
              <select
                className="field field-select retoucher-select"
                value={retouchers.find((n) => n.toLowerCase() === p.retoucher.trim().toLowerCase()) ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setField(row.id, trackPath(side, 'retoucher'), val === '__clear__' ? '' : val);
                }}
                title="Select from signed-in production staff"
              >
                <option value="">{p.retoucher.trim() ? p.retoucher.trim() : 'Pick staff…'}</option>
                {retouchers.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                {p.retoucher.trim() && <option value="__clear__">— Unassign —</option>}
              </select>
            )}
            <input
              className="field"
              list="phototrack-retoucher-list"
              value={p.retoucher}
              onChange={(e) => text(trackPath(side, 'retoucher'), e.target.value)}
              onBlur={(e) => {
                if (e.target.value.trim()) useTrackerStore.getState().registerStaffMember(e.target.value.trim());
              }}
              placeholder="Name or initials"
            />
          </div>
        </div>
      </div>

      <ul className="checklist">
        {stages.map((stage, i) => {
          // Split QC into 2 steps: QC OK vs QC Reject
          if (stage === 'qc') {
            const isQcOk = p.pipeline.qc && !p.qcReject;
            const isQcReject = p.qcReject;
            const okStamp = row.fieldTimes[stagePath(side, 'qc')];
            const rejStamp = row.fieldTimes[trackPath(side, 'qcReject')];
            return (
              <li key="qc-step" className="checklist-qc-item">
                <div className="checklist-qc-split">
                  <button
                    type="button"
                    className={`check ${isQcOk ? 'check-done' : ''} ${stage === next && !isQcReject ? 'check-next' : ''}`}
                    onClick={() => setQcDecision(row.id, side, isQcOk ? 'clear' : 'ok')}
                  >
                    <span className="check-box">{isQcOk ? '✓' : ''}</span>
                    <span className="check-label">QC OK</span>
                    {hotkey !== null && (
                      <span className="check-key muted small" title="Keyboard shortcut">
                        {hotkey}
                        {i + 1}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`reject-toggle qc-split-reject-btn ${isQcReject ? 'reject-toggle-on' : ''}`}
                    aria-pressed={isQcReject}
                    title={rejStamp?.u ? `${isQcReject ? 'Set' : 'Cleared'} by ${rejStamp.u} · ${stampTime(rejStamp.t)}` : 'Mark QC Reject to write reject points & upload reference JPEG'}
                    onClick={() => setQcDecision(row.id, side, isQcReject ? 'clear' : 'reject')}
                  >
                    <span className="check-box">{isQcReject ? '✕' : ''}</span>
                    QC Reject
                  </button>
                </div>
                {okStamp?.u && okStamp.t > 1 && isQcOk && (
                  <span className="check-who muted small">
                    {okStamp.u} · {stampTime(okStamp.t)}
                  </span>
                )}
                <QcRejectDetailPanel row={row} side={side} variant="inspector" />
              </li>
            );
          }

          const isDone = p.pipeline[stage];
          const stamp = row.fieldTimes[stagePath(side, stage)];
          return (
            <li key={stage}>
              <button className={`check ${isDone ? 'check-done' : ''} ${stage === next ? 'check-next' : ''}`} onClick={() => toggleStage(row.id, side, stage)}>
                <span className="check-box">{isDone ? '✓' : ''}</span>
                <span className="check-label">{STAGE_LABELS[stage]}</span>
                {hotkey !== null && (
                  <span className="check-key muted small" title="Keyboard shortcut">
                    {hotkey}
                    {i + 1}
                  </span>
                )}
              </button>
              {stamp?.u && stamp.t > 1 && (
                <span className="check-who muted small">
                  {isDone ? '' : 'unchecked · '}
                  {stamp.u} · {stampTime(stamp.t)}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <div className="reject-toggles">
        <button
          type="button"
          className={`reject-toggle ${p.officeReject ? 'reject-toggle-on' : ''}`}
          aria-pressed={p.officeReject}
          title={officeRejectStamp?.u ? `${p.officeReject ? 'Set' : 'Cleared'} by ${officeRejectStamp.u} · ${stampTime(officeRejectStamp.t)}` : undefined}
          onClick={() => setField(row.id, trackPath(side, 'officeReject'), !p.officeReject)}
        >
          <span className="check-box">{p.officeReject ? '✕' : ''}</span>
          {REJECT_LABELS.officeReject}
        </button>
      </div>
      <OfficeRejectDetailPanel row={row} side={side} variant="inspector" />

      {row.shotType === 'longshot' && <p className="muted small">Longshot — assembly, submission and approval don't apply.</p>}
    </section>
  );
}
