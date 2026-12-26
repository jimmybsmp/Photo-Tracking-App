import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { propertyStyle } from '@/state/properties';
import { effectiveImageHash, trackOf, type ReviewNotification, type ReviewNotificationKind } from '@/state/schema';
import { timeAgo } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useIdentity, useNow, useProperties } from '@/components/ui/hooks';

/** Play a subtle two-tone studio chime when an Executive alert pops up. */
function playNotificationChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(587.33, now); // D5
    osc1.frequency.setValueAtTime(880, now + 0.11); // A5
    osc2.frequency.setValueAtTime(293.66, now); // D4
    osc2.frequency.setValueAtTime(440, now + 0.11); // A4

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.44);
    osc2.stop(now + 0.44);
    setTimeout(() => void ctx.close().catch(() => {}), 600);
  } catch {
    // Ignore audio context restrictions if user hasn't interacted yet
  }
}

const KIND_META: Record<
  ReviewNotificationKind,
  { badge: string; toneClass: string; defaultLabel: string }
> = {
  'shot-ready': {
    badge: 'SHOT FINISHED · READY FOR REVIEW',
    toneClass: 'notif-tone-shot',
    defaultLabel: 'Shot Finished — Ready for Review',
  },
  'fix-ready': {
    badge: 'FIX FINISHED · READY FOR RE-QC',
    toneClass: 'notif-tone-fix',
    defaultLabel: 'Fix Finished — Ready for Re-QC',
  },
  submitted: {
    badge: 'SUBMITTED FOR EXEC APPROVAL',
    toneClass: 'notif-tone-submitted',
    defaultLabel: 'Submitted for Executive Approval',
  },
  custom: {
    badge: 'RETOUCHER MESSAGE · REVIEW',
    toneClass: 'notif-tone-custom',
    defaultLabel: 'Custom Message to Executive',
  },
};

export function useSortedNotifications() {
  const raw = useTrackerStore((s) => s.doc.notifications);
  const rows = useTrackerStore((s) => s.doc.rows);
  return useMemo(() => {
    const list = Object.values(raw ?? {}).filter((n) => Boolean(rows[n.rowId]));
    list.sort((a, b) => b.at - a.at);
    const open = list.filter((n) => !n.acknowledged);
    const reviewed = list.filter((n) => n.acknowledged);
    return { all: list, open, reviewed };
  }, [raw, rows]);
}

/** TopBar button showing unread review count and opening the Review Queue drawer. */
export function NotificationBellButton() {
  const { open } = useSortedNotifications();
  const drawerOpen = useUiStore((s) => s.notificationDrawerOpen);
  const setDrawerOpen = useUiStore((s) => s.setNotificationDrawerOpen);
  const identity = useIdentity();
  const isExec = identity?.role === 'executive';

  return (
    <button
      type="button"
      className={`notif-bell-btn ${open.length > 0 ? (isExec ? 'notif-bell-exec-alert' : 'notif-bell-has-open') : ''} ${drawerOpen ? 'active' : ''}`}
      onClick={() => setDrawerOpen(!drawerOpen)}
      title={
        open.length > 0
          ? `${open.length} shot${open.length === 1 ? '' : 's'} ready for Executive review`
          : 'Executive review notifications'
      }
    >
      <span className="notif-bell-icon" aria-hidden="true">
        🔔
      </span>
      <span className="notif-bell-label">{isExec ? 'Review Queue' : 'Exec Alerts'}</span>
      {open.length > 0 && <span className="notif-bell-badge">{open.length}</span>}
    </button>
  );
}

/**
 * Floating popup on the Executive's console whenever a retoucher finishes a
 * shot or completes a fix. Also allows opening the full Review Queue drawer
 * or sending a new notification via the NotifyExecutiveModal.
 */
export function ExecutiveNotificationsHost() {
  const { all, open, reviewed } = useSortedNotifications();
  const doc = useTrackerStore((s) => s.doc);
  const openRow = useTrackerStore((s) => s.openRow);
  const setView = useTrackerStore((s) => s.setView);
  const setFilters = useTrackerStore((s) => s.setFilters);
  const setStage = useTrackerStore((s) => s.setStage);
  const setQcDecision = useTrackerStore((s) => s.setQcDecision);
  const acknowledgeNotification = useTrackerStore((s) => s.acknowledgeNotification);
  const acknowledgeAllNotifications = useTrackerStore((s) => s.acknowledgeAllNotifications);

  const drawerOpen = useUiStore((s) => s.notificationDrawerOpen);
  const setDrawerOpen = useUiStore((s) => s.setNotificationDrawerOpen);
  const notifyTarget = useUiStore((s) => s.notifyExecTarget);
  const closeNotifyExec = useUiStore((s) => s.closeNotifyExec);
  const openQcMarkup = useUiStore((s) => s.openQcMarkup);

  const identity = useIdentity();
  const properties = useProperties();
  const now = useNow(15_000);

  // Track which notification timestamps have already been snoozed locally on this console
  const [snoozedMap, setSnoozedMap] = useState<Record<string, number>>({});
  const seenSignatureRef = useRef<Map<string, number>>(new Map());
  const initializedRef = useRef(false);

  const isExec = identity?.role === 'executive';

  // Chime when a new or re-triggered notification arrives on an Executive console
  useEffect(() => {
    const prev = seenSignatureRef.current;
    let hasNew = false;
    for (const n of open) {
      const lastSeenAt = prev.get(n.id);
      if (lastSeenAt === undefined || n.at > lastSeenAt) {
        if (initializedRef.current && isExec) {
          hasNew = true;
        }
        prev.set(n.id, n.at);
      }
    }
    initializedRef.current = true;
    if (hasNew) {
      playNotificationChime();
    }
  }, [open, isExec]);

  // Visible popup items for the Executive console (unacknowledged and not snoozed for their current `at` timestamp)
  const popupItems = useMemo(() => {
    if (!isExec) return [];
    return open.filter((n) => (snoozedMap[n.id] ?? 0) < n.at);
  }, [isExec, open, snoozedMap]);

  const [activeIndex, setActiveIndex] = useState(0);
  useEffect(() => {
    if (activeIndex >= popupItems.length) {
      setActiveIndex(Math.max(0, popupItems.length - 1));
    }
  }, [popupItems.length, activeIndex]);

  const activePopup = popupItems[activeIndex] ?? popupItems[0] ?? null;

  const handleInspect = (n: ReviewNotification, targetView?: 'layout' | 'sheet') => {
    const ui = useUiStore.getState();
    ui.setActivePropertyId(n.side);
    ui.setFocusedShot({ rowId: n.rowId, side: n.side });
    if (targetView) {
      setFilters({ property: n.side });
      setView(targetView);
      openRow(n.rowId);
    } else {
      ui.openFullScreen(n.rowId, n.side);
    }
    setSnoozedMap((m) => ({ ...m, [n.id]: n.at }));
    setDrawerOpen(false);
  };

  const handleOpenMarkup = (n: ReviewNotification) => {
    openQcMarkup(n.rowId, n.side);
    setSnoozedMap((m) => ({ ...m, [n.id]: n.at }));
    setDrawerOpen(false);
  };

  const handleApproveAndDismiss = (n: ReviewNotification) => {
    const row = doc.rows[n.rowId];
    if (!row) return;
    const t = trackOf(row, n.side);
    if (n.kind === 'fix-ready' && (t.qcReject || t.qcReadyForRecheck)) {
      setQcDecision(n.rowId, n.side, 'ok');
      acknowledgeNotification(n.id, true);
      toast(`Marked QC OK on Shot ${row.shotNum || 'shot'}`, 'good', 2500);
    } else {
      setStage(n.rowId, n.side, 'approved', true);
      acknowledgeNotification(n.id, true);
      toast(`Approved Shot ${row.shotNum || 'shot'}`, 'good', 2500);
    }
  };

  const handleSnoozeAllPopup = () => {
    const next: Record<string, number> = { ...snoozedMap };
    for (const n of popupItems) next[n.id] = n.at;
    setSnoozedMap(next);
  };

  return (
    <>
      {/* Live Executive Console Popup Alert */}
      {activePopup && !drawerOpen && (
        <aside className="exec-popup-card no-print" role="alertdialog" aria-label="Shot ready for Executive review">
          <div className="exec-popup-topbar">
            <div className="exec-popup-topbar-left">
              <span className="exec-popup-live-dot" />
              <span className="exec-popup-council-title">EXECUTIVE REVIEW ALERT</span>
              {popupItems.length > 1 && (
                <div className="exec-popup-pager">
                  <button
                    type="button"
                    className="exec-pager-btn"
                    disabled={activeIndex <= 0}
                    onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                    title="Previous alert"
                  >
                    ←
                  </button>
                  <span>
                    {activeIndex + 1} of {popupItems.length}
                  </span>
                  <button
                    type="button"
                    className="exec-pager-btn"
                    disabled={activeIndex >= popupItems.length - 1}
                    onClick={() => setActiveIndex((i) => Math.min(popupItems.length - 1, i + 1))}
                    title="Next alert"
                  >
                    →
                  </button>
                </div>
              )}
            </div>
            <div className="exec-popup-topbar-actions">
              {popupItems.length > 1 && (
                <button
                  type="button"
                  className="exec-popup-queue-link"
                  onClick={() => setDrawerOpen(true)}
                >
                  All ({popupItems.length})
                </button>
              )}
              <button
                type="button"
                className="exec-popup-close"
                onClick={handleSnoozeAllPopup}
                title="Hide popup (stays in Review Queue bell)"
              >
                ✕
              </button>
            </div>
          </div>

          <NotificationCardBody
            notif={activePopup}
            doc={doc}
            properties={properties}
            now={now}
            isExec={isExec}
            onInspect={(view) => handleInspect(activePopup, view)}
            onOpenMarkup={() => handleOpenMarkup(activePopup)}
            onApprove={() => handleApproveAndDismiss(activePopup)}
            onAcknowledge={() => acknowledgeNotification(activePopup.id, true)}
          />
        </aside>
      )}

      {/* Full Notification Center / Executive Review Queue Drawer */}
      {drawerOpen && (
        <div className="modal-backdrop no-print" onClick={() => setDrawerOpen(false)}>
          <div className="modal notif-drawer-modal" onClick={(e) => e.stopPropagation()}>
            <div className="notif-drawer-head">
              <div>
                <h2>Executive Review Notifications</h2>
                <p className="muted small">
                  {isExec
                    ? 'Shots and fixes marked ready for your review by retouchers.'
                    : 'Alerts sent to the Executive council when shots or fixes are finished.'}
                </p>
              </div>
              <div className="notif-drawer-head-actions">
                {open.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      acknowledgeAllNotifications();
                      toast('Marked all notifications as reviewed', 'good', 2200);
                    }}
                  >
                    ✓ Mark all reviewed ({open.length})
                  </button>
                )}
                <button type="button" className="icon-btn" onClick={() => setDrawerOpen(false)} title="Close">
                  ✕
                </button>
              </div>
            </div>

            <div className="notif-drawer-scroll">
              <section className="notif-drawer-section">
                <h3 className="notif-section-heading">
                  Waiting on Executive Review <span className="count">{open.length}</span>
                </h3>
                {open.length === 0 ? (
                  <p className="muted small notif-empty">No shots are currently waiting for Executive review.</p>
                ) : (
                  <div className="notif-card-list">
                    {open.map((n) => (
                      <div key={n.id} className="notif-drawer-item">
                        <NotificationCardBody
                          notif={n}
                          doc={doc}
                          properties={properties}
                          now={now}
                          isExec={isExec}
                          onInspect={(view) => handleInspect(n, view)}
                          onOpenMarkup={() => handleOpenMarkup(n)}
                          onApprove={() => handleApproveAndDismiss(n)}
                          onAcknowledge={() => acknowledgeNotification(n.id, true)}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {reviewed.length > 0 && (
                <section className="notif-drawer-section">
                  <h3 className="notif-section-heading">
                    Recently Reviewed <span className="count">{reviewed.length}</span>
                  </h3>
                  <div className="notif-card-list">
                    {reviewed.slice(0, 25).map((n) => {
                      const row = doc.rows[n.rowId];
                      const prop = properties.find((p) => p.id === n.side);
                      return (
                        <div key={n.id} className="notif-reviewed-row" onClick={() => handleInspect(n)}>
                          <div className="notif-reviewed-left">
                            <span className="notif-reviewed-check">✓</span>
                            <div>
                              <div className="notif-reviewed-title">{n.title}</div>
                              <div className="muted small">
                                Sent by {n.sender} · Reviewed by {n.acknowledgedBy || 'Executive'} {timeAgo(n.acknowledgedAt, now)}
                              </div>
                            </div>
                          </div>
                          <div className="notif-reviewed-right">
                            {prop && (
                              <span className="prop-pill" style={propertyStyle(prop.color) as CSSProperties}>
                                {prop.short}
                              </span>
                            )}
                            {row && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  acknowledgeNotification(n.id, false);
                                }}
                                title="Move back to Waiting on Review"
                              >
                                Re-open
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {all.length === 0 && (
                <p className="muted small">
                  When a retoucher finishes a shot, marks fixes Ready for Re-QC, or clicks <strong>🔔 Notify Exec</strong>, a popup alert will appear on the Executive console.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Composer Modal when a Retoucher clicks "🔔 Notify Exec" */}
      {notifyTarget && (
        <NotifyExecutiveModal
          rowId={notifyTarget.rowId}
          initialSide={notifyTarget.side}
          defaultKind={notifyTarget.defaultKind}
          onClose={closeNotifyExec}
        />
      )}
    </>
  );
}

function NotificationCardBody({
  notif,
  doc,
  properties,
  now,
  isExec,
  onInspect,
  onOpenMarkup,
  onApprove,
  onAcknowledge,
}: {
  notif: ReviewNotification;
  doc: ReturnType<typeof useTrackerStore.getState>['doc'];
  properties: ReturnType<typeof useProperties>;
  now: number;
  isExec: boolean;
  onInspect: (view?: 'layout' | 'sheet') => void;
  onOpenMarkup: () => void;
  onApprove: () => void;
  onAcknowledge: () => void;
}) {
  const row = doc.rows[notif.rowId];
  if (!row) return null;
  const prop = properties.find((p) => p.id === notif.side) ?? properties[0];
  const track = trackOf(row, notif.side);
  const imgHash = effectiveImageHash(row, notif.side);
  const asset = imgHash ? doc.assets[imgHash] : undefined;
  const thumbUrl = asset?.thumbUrl || asset?.reviewUrl;
  const meta = KIND_META[notif.kind] ?? KIND_META['shot-ready'];
  const hasMarkup = track.qcMarkupItems.length > 0 || track.qcReject;

  return (
    <div className={`exec-notif-body ${meta.toneClass}`}>
      <div className="exec-notif-main">
        <div
          className="exec-notif-thumb"
          onClick={() => onInspect()}
          title="Click to inspect shot"
        >
          {thumbUrl ? (
            <img src={thumbUrl} alt="" />
          ) : (
            <span className="exec-notif-no-photo">No photo</span>
          )}
          <span className={`select-badge exec-notif-role ${track.selectType === 'main' ? 'select-badge-main' : 'select-badge-alt'}`}>
            {track.selectType === 'main' ? 'SELECT' : 'ALT'}
          </span>
        </div>

        <div className="exec-notif-info">
          <div className="exec-notif-badges">
            <span className={`exec-kind-tag ${meta.toneClass}`}>{meta.badge}</span>
            {prop && (
              <span className="prop-pill" style={propertyStyle(prop.color) as CSSProperties}>
                {prop.name}
                {track.position ? ` · ${prop.positionLabel} ${track.position}` : ''}
              </span>
            )}
          </div>

          <div className="exec-notif-headline">
            <strong className="exec-notif-shot">{row.shotNum || row.elvisName || 'Shot'}</strong>
            {row.notes && <span className="exec-notif-desc"> — {row.notes}</span>}
          </div>

          {notif.message && <p className="exec-notif-message">{notif.message}</p>}

          <div className="exec-notif-meta">
            <span>
              From <strong>{notif.sender}</strong>
            </span>
            <span>·</span>
            <span>{timeAgo(notif.at, now)}</span>
          </div>
        </div>
      </div>

      <div className="exec-notif-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={() => onInspect()}>
          Inspect Shot
        </button>
        <button type="button" className="btn btn-sm" onClick={() => onInspect('layout')}>
          Open in Layout
        </button>
        {hasMarkup && (
          <button type="button" className="btn btn-sm" onClick={onOpenMarkup}>
            Open Markup ({track.qcMarkupItems.length})
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm exec-approve-btn"
          onClick={onApprove}
          title={
            notif.kind === 'fix-ready' && (track.qcReject || track.qcReadyForRecheck)
              ? 'Approve Re-QC (Mark 2 QC OK) & dismiss alert'
              : 'Approve Shot (Mark 5 Approved) & dismiss alert'
          }
        >
          {notif.kind === 'fix-ready' && (track.qcReject || track.qcReadyForRecheck)
            ? '✓ Approve Re-QC'
            : '✓ Approve Shot'}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onAcknowledge}
          title="Mark as reviewed and clear from queue"
        >
          {isExec ? 'Dismiss' : 'Mark Reviewed'}
        </button>
      </div>
    </div>
  );
}

function NotifyExecutiveModal({
  rowId,
  initialSide,
  defaultKind,
  onClose,
}: {
  rowId: string;
  initialSide: string;
  defaultKind?: ReviewNotificationKind;
  onClose: () => void;
}) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const sendNotification = useTrackerStore((s) => s.sendNotification);
  const setStage = useTrackerStore((s) => s.setStage);
  const setQcReadyForRecheck = useTrackerStore((s) => s.setQcReadyForRecheck);
  const properties = useProperties();

  const [side, setSide] = useState(initialSide || properties[0]?.id || 'mag');
  const track = row ? trackOf(row, side) : null;

  const inferredKind: ReviewNotificationKind =
    defaultKind ??
    (track?.qcReject || track?.officeReject || track?.qcReadyForRecheck
      ? 'fix-ready'
      : 'shot-ready');

  const [kind, setKind] = useState<ReviewNotificationKind>(inferredKind);
  const [message, setMessage] = useState('');
  const [alsoMarkStep, setAlsoMarkStep] = useState(true);

  if (!row || !track) return null;
  const shotLabel = row.shotNum || row.elvisName || 'Untitled shot';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (alsoMarkStep) {
      if (kind === 'shot-ready' && !track.pipeline.retouched) {
        setStage(rowId, side, 'retouched', true);
      } else if (kind === 'fix-ready' && track.qcReject && !track.qcReadyForRecheck) {
        setQcReadyForRecheck(rowId, side, true);
      } else if (kind === 'submitted' && !track.pipeline.submitted) {
        setStage(rowId, side, 'submitted', true);
      }
    }
    sendNotification({
      rowId,
      side,
      kind,
      message: message.trim() || undefined,
    });
    toast(`Executive notified — Shot ${shotLabel} is ready for review`, 'good', 3200);
    onClose();
  };

  return (
    <div className="modal-backdrop no-print" onClick={onClose}>
      <form className="modal notify-exec-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="notify-exec-head">
          <h2>🔔 Notify Executive Council</h2>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="muted small">
          Send a popup alert to the Executive console for <strong>Shot {shotLabel}</strong>.
        </p>

        <div className="form-grid">
          <label className="field-label">
            <span>Property</span>
            <select className="field field-select" value={side} onChange={(e) => setSide(e.target.value)}>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label">
            <span>Alert Type</span>
            <select
              className="field field-select"
              value={kind}
              onChange={(e) => setKind(e.target.value as ReviewNotificationKind)}
            >
              <option value="shot-ready">Shot Finished — Ready for Review</option>
              <option value="fix-ready">Fix Finished — Ready for Re-QC</option>
              <option value="submitted">Submitted for Executive Approval</option>
              <option value="custom">Custom Note to Executive</option>
            </select>
          </label>
        </div>

        <label className="field-label">
          <span>Message for Executive (optional)</span>
          <textarea
            className="field"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={
              kind === 'fix-ready'
                ? 'e.g. Fixed collar halo & warmed skin tones — ready for re-review…'
                : 'e.g. Retouching complete on Main Select — ready for your look…'
            }
            autoFocus
          />
        </label>

        {kind !== 'custom' && (
          <label className="checkbox-row small">
            <input
              type="checkbox"
              checked={alsoMarkStep}
              onChange={(e) => setAlsoMarkStep(e.target.checked)}
            />
            <span>
              {kind === 'fix-ready'
                ? 'Also mark all QC points fixed & Ready for Re-QC'
                : kind === 'submitted'
                  ? 'Also mark Step 4 (Submitted)'
                  : 'Also mark Step 1 (Retouched)'}
            </span>
          </label>
        )}

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            🔔 Send Executive Alert
          </button>
        </div>
      </form>
    </div>
  );
}
