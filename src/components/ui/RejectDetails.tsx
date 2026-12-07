import { useRef, useState } from 'react';
import { importImageFile } from '@/lib/images';
import { stampTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { qcMarkupProgress } from '@/state/selectors';
import { trackOf, trackPath, type ShotRow, type Side } from '@/state/schema';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';

interface RejectDetailProps {
  row: ShotRow;
  side: Side;
  variant?: 'sheet' | 'inspector';
}

/**
 * Shown whenever a shot is on QC Reject (`track.qcReject === true`).
 * In Sheet View (`variant === 'sheet'`), starts collapsed by default as a slim
 * 1-line bar showing `QC REJECT` (or `✓ READY FOR RE-QC` in Amber-Gold),
 * a 1-click `Open Markup` button, a `✓ Ready for Re-QC` toggle, and an
 * `▸ Expand Notes` button so rows stay compact until expanded.
 */
export function QcRejectDetailPanel({ row, side, variant = 'sheet' }: RejectDetailProps) {
  const track = trackOf(row, side);
  const setField = useTrackerStore((s) => s.setField);
  const toggleQcMarkupFixed = useTrackerStore((s) => s.toggleQcMarkupFixed);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const assignQcRejectRef = useTrackerStore((s) => s.assignQcRejectRef);
  const openQcMarkup = useUiStore((s) => s.openQcMarkup);
  const refAsset = useTrackerStore((s) =>
    track.qcRejectRefHash ? s.doc.assets[track.qcRejectRefHash] : undefined,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [expanded, setExpanded] = useState<boolean>(variant !== 'sheet');

  if (!track.qcReject) return null;

  const stamp = row.fieldTimes[trackPath(side, 'qcReject')];
  const recheckStamp = row.fieldTimes[trackPath(side, 'qcReadyForRecheck')];
  const refUrl = refAsset ? refAsset.reviewUrl || refAsset.thumbUrl : undefined;
  const items = track.qcMarkupItems;
  const progress = qcMarkupProgress(row, side);
  const noteSnippet =
    track.qcRejectNotes.trim() ||
    items
      .map((i) => (i.note ? `#${i.number}: ${i.note}` : `#${i.number}`))
      .join(' · ');

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('Please choose a JPEG or PNG image for the QC reference.', 'bad');
      return;
    }
    setBusy(true);
    try {
      const asset = await importImageFile(file);
      assignQcRejectRef(row.id, side, asset);
      toast(`Attached QC reference JPEG (${file.name})`, 'good', 2400);
    } catch {
      toast(`Could not read ${file.name}`, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleReadyRecheck = () => {
    const nextReady = !track.qcReadyForRecheck;
    setQcReadyForRecheck(row.id, side, nextReady);
    if (nextReady) {
      toast(
        `Marked ${row.shotNum || 'shot'} Ready for Print Re-QC`,
        'good',
        2600,
      );
    }
  };

  const isCollapsedSheet = variant === 'sheet' && !expanded;

  return (
    <div
      className={`reject-detail-box reject-detail-qc reject-detail-${variant} ${
        track.qcReadyForRecheck ? 'reject-detail-ready-recheck' : ''
      } ${isCollapsedSheet ? 'reject-detail-collapsed' : 'reject-detail-expanded'}`}
    >
      <div className="reject-detail-head">
        <div className="reject-detail-head-left">
          <span
            className={`reject-detail-title ${
              track.qcReadyForRecheck ? 'reject-detail-title-reqc' : ''
            }`}
          >
            {track.qcReadyForRecheck
              ? '✓ READY FOR RE-QC'
              : variant === 'sheet'
                ? 'QC REJECT'
                : 'QC REJECT POINTS & LIGHT-BOOTH MARKUP'}
          </span>
          {progress.total > 0 && (
            <span
              className={`qc-inline-progress-badge ${
                track.qcReadyForRecheck
                  ? 'is-ready-recheck'
                  : progress.allFixed
                    ? 'is-all-fixed'
                    : ''
              }`}
            >
              {progress.fixed}/{progress.total} fixed
            </span>
          )}
          {isCollapsedSheet && noteSnippet && (
            <span className="reject-detail-snippet" title={noteSnippet}>
              {noteSnippet}
            </span>
          )}
          {!isCollapsedSheet &&
            (track.qcReadyForRecheck && recheckStamp?.u ? (
              <span className="reject-detail-stamp">
                fixed by {recheckStamp.u} · {stampTime(recheckStamp.t)}
              </span>
            ) : (
              stamp?.u &&
              stamp.t > 1 && (
                <span className="reject-detail-stamp">
                  by {stamp.u} · {stampTime(stamp.t)}
                </span>
              )
            ))}
        </div>

        <div className="reject-detail-head-actions no-print">
          <button
            type="button"
            className="qc-open-markup-btn"
            onClick={() => openQcMarkup(row.id, side)}
            title="Open high-res Elvis preview in the QC Light-Booth Markup Studio to draw callouts or check off retoucher fixes"
          >
            {items.length > 0
              ? `Open Markup (${progress.fixed}/${progress.total})`
              : 'Open Markup'}
          </button>

          <button
            type="button"
            className={`qc-inline-ready-btn ${track.qcReadyForRecheck ? 'is-ready' : ''}`}
            onClick={handleToggleReadyRecheck}
            title={
              track.qcReadyForRecheck
                ? 'Currently marked Ready for Print Re-QC — click to reopen'
                : 'Retoucher: mark fixes finished and ready for Re-QC'
            }
          >
            {track.qcReadyForRecheck ? '✓ Ready for Re-QC' : 'Mark Ready for Re-QC'}
          </button>

          {variant === 'sheet' && (
            <button
              type="button"
              className="qc-collapse-toggle-btn"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              title={expanded ? 'Collapse QC reject notes' : 'Expand QC reject notes & checklist'}
            >
              {expanded ? '▾ Hide Notes' : '▸ Expand Notes'}
            </button>
          )}
        </div>
      </div>

      {!isCollapsedSheet && (
        <>
          {/* Numbered QC Markup Checklist Items (if any drawn in Light Booth) */}
          {items.length > 0 && (
            <ul className="qc-inline-checklist">
              {items.map((item) => (
                <li
                  key={item.id}
                  className={`qc-inline-check-item ${item.fixed ? 'is-fixed' : ''}`}
                >
                  <label className="qc-inline-check-label">
                    <input
                      type="checkbox"
                      checked={item.fixed}
                      onChange={(e) =>
                        toggleQcMarkupFixed(row.id, side, item.id, e.target.checked)
                      }
                      className="no-print"
                    />
                    <button
                      type="button"
                      className="qc-inline-num-tag"
                      onClick={() => openQcMarkup(row.id, side)}
                      title="Click to inspect this numbered callout on the high-res photo"
                    >
                      #{item.number}
                    </button>
                    <span className="qc-inline-note-text">
                      {item.note || <em className="muted">(Drawn callout #{item.number})</em>}
                    </span>
                  </label>
                  {item.fixed && item.fixedBy && (
                    <span className="qc-inline-fixed-by">✓ {item.fixedBy}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="reject-detail-body">
            <textarea
              className="reject-notes-input"
              rows={variant === 'inspector' ? 2 : 1}
              value={track.qcRejectNotes}
              placeholder={
                items.length > 0
                  ? 'Additional general QC note (optional)…'
                  : 'Write QC reject points here or click "Open Markup" to mark up the preview…'
              }
              onChange={(e) => setField(row.id, trackPath(side, 'qcRejectNotes'), e.target.value, { typing: true })}
            />

            <div className="qc-ref-area">
              {refUrl ? (
                <div className="qc-ref-card">
                  <button
                    type="button"
                    className="qc-ref-thumb-btn"
                    onClick={() => setLightboxOpen(true)}
                    title="Click to view full-size QC reference JPEG"
                  >
                    <img src={refAsset?.thumbUrl || refUrl} alt="QC reference" className="qc-ref-thumb" />
                    <span className="qc-ref-zoom-tag">View Ref</span>
                  </button>
                  <div className="qc-ref-actions no-print">
                    <span className="qc-ref-filename" title={refAsset?.fileName}>
                      {refAsset?.fileName || 'Reference.jpg'}
                    </span>
                    <div className="qc-ref-btns">
                      <button
                        type="button"
                        className="qc-ref-btn"
                        onClick={() => setLightboxOpen(true)}
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        className="qc-ref-btn"
                        disabled={busy}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        className="qc-ref-btn qc-ref-btn-danger"
                        onClick={() => assignQcRejectRef(row.id, side, null)}
                        title="Remove reference JPEG"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="qc-ref-upload-btn no-print"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleFileChange(e.dataTransfer.files?.[0]);
                  }}
                  title="Optional: Upload or drop an external JPEG reference image"
                >
                  {busy ? 'Uploading…' : '+ Ref JPEG'}
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/*"
                hidden
                onChange={(e) => {
                  void handleFileChange(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </>
      )}

      {lightboxOpen && refUrl && (
        <div
          className="modal-backdrop qc-ref-lightbox-backdrop no-print"
          onClick={() => setLightboxOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="QC Reject Reference JPEG"
        >
          <div className="qc-ref-lightbox" onClick={(e) => e.stopPropagation()}>
            <header className="qc-ref-lightbox-head">
              <div>
                <strong>
                  QC Reject Reference — {row.shotNum || row.elvisName || 'Shot'}
                </strong>
                {refAsset?.fileName && <span className="muted small"> · {refAsset.fileName}</span>}
              </div>
              <div className="qc-ref-lightbox-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Replace JPEG
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setLightboxOpen(false)}
                >
                  Close
                </button>
              </div>
            </header>
            {track.qcRejectNotes.trim() && (
              <div className="qc-ref-lightbox-notes">
                <strong>Reject Points:</strong> {track.qcRejectNotes}
              </div>
            )}
            <div className="qc-ref-lightbox-img-wrap">
              <img src={refUrl} alt="QC Reject Reference" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shown whenever a shot is on Office Reject (`track.officeReject === true`).
 * In Sheet View, starts collapsed by default so rows stay compact.
 */
export function OfficeRejectDetailPanel({ row, side, variant = 'sheet' }: RejectDetailProps) {
  const track = trackOf(row, side);
  const setField = useTrackerStore((s) => s.setField);
  const [expanded, setExpanded] = useState<boolean>(variant !== 'sheet');

  if (!track.officeReject) return null;

  const stamp = row.fieldTimes[trackPath(side, 'officeReject')];
  const isCollapsedSheet = variant === 'sheet' && !expanded;

  return (
    <div
      className={`reject-detail-box reject-detail-office reject-detail-${variant} ${
        isCollapsedSheet ? 'reject-detail-collapsed' : 'reject-detail-expanded'
      }`}
    >
      <div className="reject-detail-head">
        <div className="reject-detail-head-left">
          <span className="reject-detail-title">OFFICE REJECT</span>
          {isCollapsedSheet && track.officeRejectNotes.trim() && (
            <span className="reject-detail-snippet" title={track.officeRejectNotes}>
              {track.officeRejectNotes}
            </span>
          )}
          {!isCollapsedSheet && stamp?.u && stamp.t > 1 && (
            <span className="reject-detail-stamp">
              by {stamp.u} · {stampTime(stamp.t)}
            </span>
          )}
        </div>
        {variant === 'sheet' && (
          <div className="reject-detail-head-actions no-print">
            <button
              type="button"
              className="qc-collapse-toggle-btn"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
            >
              {expanded ? '▾ Hide Notes' : '▸ Notes'}
            </button>
          </div>
        )}
      </div>
      {!isCollapsedSheet && (
        <textarea
          className="reject-notes-input"
          rows={variant === 'inspector' ? 2 : 2}
          value={track.officeRejectNotes}
          placeholder="Write office reject notes here (optional — leave blank if none)…"
          onChange={(e) => setField(row.id, trackPath(side, 'officeRejectNotes'), e.target.value, { typing: true })}
        />
      )}
    </div>
  );
}

