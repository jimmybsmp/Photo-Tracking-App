import { useMemo, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import {
  activeSides,
  attentionItems,
  computeStats,
  defaultFilters,
  recentActivity,
  retoucherWorkload,
  type AttentionItem,
  type SideStats,
} from '@/state/selectors';
import { PIPELINE_STAGES, STAGE_LABELS, effectiveImageHash, type PipelineStage, type PropertyDef, type TrackerDocument } from '@/state/schema';
import { propertyStyle } from '@/state/properties';
import { useUiStore } from '@/state/ui';
import { useSyncStore } from '@/lib/elvis/autoSync';
import { pct, timeAgo } from '@/lib/format';
import { StageTrack } from '@/components/ui/StageTrack';
import { useIdentity, useNow, useProperties } from '@/components/ui/hooks';
import { useSortedNotifications } from '@/components/shell/ExecutiveNotifications';

/**
 * The executive view: where the whole shoot stands, per property, and what
 * needs someone's attention right now. Every number is a way in — clicking
 * a stage, a shot, or a concern opens that property in Layout (or Sheet for Admins).
 */
export function Overview({
  onImportOpticPlan,
  onOpenElvis,
}: {
  onImportOpticPlan?: () => void;
  onOpenElvis?: () => void;
}) {
  const doc = useTrackerStore((s) => s.doc);
  const setFilters = useTrackerStore((s) => s.setFilters);
  const setView = useTrackerStore((s) => s.setView);
  const openRow = useTrackerStore((s) => s.openRow);
  const properties = useProperties();
  const identity = useIdentity();
  const openProperties = useUiStore((s) => s.openProperties);

  const stats = useMemo(() => computeStats(doc), [doc]);
  const attention = useMemo(() => attentionItems(doc), [doc]);
  const workload = useMemo(() => retoucherWorkload(doc), [doc]);
  const activity = useMemo(() => recentActivity(doc, 14), [doc]);
  const shared = useMemo(() => doc.rowIds.filter((id) => doc.rows[id] && activeSides(doc.rows[id], properties).length > 1), [doc, properties]);
  const { open: openNotifications } = useSortedNotifications();
  const acknowledgeNotification = useTrackerStore((s) => s.acknowledgeNotification);
  const setNotificationDrawerOpen = useUiStore((s) => s.setNotificationDrawerOpen);

  const isAdmin = identity?.role === 'admin';

  const jumpToShot = (rowId: string, preferredSide?: string | null) => {
    const row = doc.rows[rowId];
    const side =
      preferredSide ??
      (row ? activeSides(row, properties)[0] : undefined) ??
      properties[0]?.id ??
      null;
    if (side) {
      useUiStore.getState().setActivePropertyId(side);
      useUiStore.getState().setFocusedShot({ rowId, side });
    }
    openRow(rowId);
  };

  const showShots = (patch: Partial<typeof defaultFilters>) => {
    setFilters({ ...defaultFilters, ...patch });
    if (patch.property && properties.some((p) => p.id === patch.property)) {
      useUiStore.getState().setActivePropertyId(patch.property);
      setView('layout');
      return;
    }
    if (isAdmin && (patch.property === 'shared' || patch.property === 'none' || patch.waitingOn || patch.attention)) {
      setView('sheet');
      return;
    }
    setView('layout');
  };

  if (stats.total === 0) {
    return (
      <div className="overview overview-empty">
        <h1>No shots yet</h1>
        <p className="muted">
          Drop photos onto the window, click <strong>+ New Shot</strong> / <strong>Photos</strong> in the top bar,
          import a Press Release &amp; Magazine layout from OpticPlan, or connect to WoodWing Elvis.
        </p>
        <div className="row-gap">
          {onImportOpticPlan && (
            <button className="btn btn-primary" onClick={onImportOpticPlan}>
              Import OpticPlan layout…
            </button>
          )}
          {onOpenElvis && (
            <button className="btn" onClick={onOpenElvis}>
              Pull from Elvis…
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => setView('layout')}>
            Go to Layout
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="overview">
      <SyncLine />

      {openNotifications.length > 0 && (
        <section className="overview-exec-alerts">
          <div className="overview-exec-alerts-head">
            <div className="overview-exec-alerts-title">
              <span className="exec-popup-live-dot" />
              <h2>Ready for Executive Review</h2>
              <span className="count">{openNotifications.length}</span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setNotificationDrawerOpen(true)}
            >
              Open Review Queue ({openNotifications.length})
            </button>
          </div>
          <div className="overview-exec-alerts-grid">
            {openNotifications.slice(0, 4).map((n) => {
              const row = doc.rows[n.rowId];
              const prop = properties.find((p) => p.id === n.side);
              return (
                <div key={n.id} className="overview-exec-alert-item" onClick={() => jumpToShot(n.rowId, n.side)}>
                  <Thumb doc={doc} hash={row ? effectiveImageHash(row, n.side) : null} />
                  <div className="overview-exec-alert-body">
                    <div className="overview-exec-alert-top">
                      <strong>{row?.shotNum || row?.elvisName || 'Shot'}</strong>
                      {prop && (
                        <span className="prop-pill" style={propertyStyle(prop.color) as CSSProperties}>
                          {prop.short}
                        </span>
                      )}
                      <span className="muted small">by {n.sender}</span>
                    </div>
                    <div className="overview-exec-alert-msg">{n.message || n.title}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      acknowledgeNotification(n.id, true);
                    }}
                    title="Dismiss alert"
                  >
                    ✓
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="kpis">
        <Kpi label="Shots" value={stats.total} onClick={() => showShots({})} />
        <Kpi label="Complete" value={`${stats.complete}`} sub={`${pct(stats.complete, stats.total)}%`} tone="good" onClick={() => showShots({ waitingOn: 'complete' })} />
        <Kpi label="On reject" value={stats.rejected} tone={stats.rejected ? 'bad' : undefined} onClick={() => showShots({ attention: 'rejected' })} />
        <Kpi label="Open concerns" value={stats.openConcerns} tone={stats.openConcerns ? 'warn' : undefined} onClick={() => showShots({ attention: 'concerns' })} />
        <Kpi label="In more than one property" value={stats.shared} onClick={() => showShots({ property: 'shared' })} />
        <Kpi label="Not assigned yet" value={stats.unassignedUsage} tone={stats.unassignedUsage ? 'warn' : undefined} onClick={() => showShots({ property: 'none' })} />
      </section>

      <section className="property-cards">
        {properties.map((p) => (
          <PropertyCard
            key={p.id}
            prop={p}
            stats={stats.sides[p.id]}
            onStage={(stage) => showShots({ property: p.id, waitingOn: stage })}
            onAll={() => showShots({ property: p.id })}
            onSelectRole={(role) => showShots({ property: p.id, select: role })}
          />
        ))}
      </section>
      <div className="property-cards-foot">
        <button className="link-btn small" onClick={openProperties}>
          Add or change properties…
        </button>
      </div>

      <div className="overview-columns">
        <section className="panel">
          <h2>
            Needs attention <span className="count">{attention.length}</span>
          </h2>
          {attention.length === 0 ? (
            <p className="muted">Nothing waiting on anyone.</p>
          ) : (
            <ul className="attention-list">
              {attention.slice(0, 40).map((item, i) => (
                <AttentionRow key={`${item.rowId}-${item.kind}-${i}`} item={item} doc={doc} onOpen={() => jumpToShot(item.rowId, item.side)} />
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <h2>
            Running in more than one property <span className="count">{shared.length}</span>
          </h2>
          {shared.length === 0 ? (
            <p className="muted">No shot runs in more than one property yet.</p>
          ) : (
            <table className="shared-table">
              <tbody>
                {shared.slice(0, 40).map((id) => {
                  const row = doc.rows[id];
                  return (
                    <tr key={id} onClick={() => jumpToShot(id)}>
                      <td className="shared-thumb">
                        <Thumb doc={doc} hash={row.imageHash} />
                      </td>
                      <td className="shared-name">
                        <div>{row.shotNum || row.elvisName || '—'}</div>
                        {row.notes && <div className="shared-notes muted small">{row.notes}</div>}
                      </td>
                      <td>
                        <div className="shared-tracks">
                          {properties
                            .filter((p) => row.tracks[p.id]?.on)
                            .map((p) => (
                              <StageTrack key={p.id} row={row} prop={p} />
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <div className="overview-columns">
        <section className="panel">
          <h2>Retouching workload</h2>
          {workload.length === 0 ? (
            <p className="muted">No retouchers assigned yet.</p>
          ) : (
            <ul className="workload">
              {workload.map((w) => (
                <li key={w.retoucher} onClick={() => showShots({ retoucher: w.retoucher })}>
                  <span className="workload-name">{w.retoucher}</span>
                  <span className="bar">
                    <span className="bar-fill" style={{ width: `${pct(w.assigned - w.remaining, w.assigned)}%` }} />
                  </span>
                  <span className="workload-count">
                    {w.remaining} to do / {w.assigned}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <h2>Recent activity</h2>
          <ActivityList activity={activity} onOpen={jumpToShot} />
        </section>
      </div>
    </div>
  );
}

function ActivityList({ activity, onOpen }: { activity: ReturnType<typeof recentActivity>; onOpen: (rowId: string) => void }) {
  const now = useNow(30_000);
  if (activity.length === 0) {
    return <p className="muted">Changes appear here with who made them.</p>;
  }
  return (
    <ul className="activity">
      {activity.map((a, i) => (
        <li key={i} onClick={() => onOpen(a.rowId)}>
          <strong>{a.who}</strong> {a.text}
          <span className="muted small"> · {timeAgo(a.at, now)}</span>
        </li>
      ))}
    </ul>
  );
}

function SyncLine() {
  const status = useSyncStore((s) => s.status);
  const lastSyncAt = useSyncStore((s) => s.lastSyncAt);
  const shared = useTrackerStore((s) => Boolean(s.doc.elvisFile));
  const header = useTrackerStore((s) => s.doc.header);
  const setHeader = useTrackerStore((s) => s.setHeader);
  useNow(20_000);
  const syncText =
    status === 'idle' && lastSyncAt
      ? `${shared ? 'Shared through Elvis' : 'Elvis pictures current'} · synced ${timeAgo(lastSyncAt)}`
      : status === 'syncing'
        ? 'Syncing with Elvis…'
        : status === 'error'
          ? 'Not synced with Elvis — changes are kept here and sent when the connection returns'
          : '';
  return (
    <div className="sync-line">
      <input
        className="title-input"
        value={header.event}
        placeholder="Name this shoot"
        onChange={(e) => setHeader({ event: e.target.value })}
        aria-label="Shoot name"
      />
      <span className="muted">
        {[header.date, header.name && `Lead: ${header.name}`].filter(Boolean).join(' · ')}
      </span>
      {syncText && <span className={`sync-line-status ${status === 'error' ? 'bad' : ''}`}>{syncText}</span>}
    </div>
  );
}

function Kpi({ label, value, sub, tone, onClick }: { label: string; value: number | string; sub?: string; tone?: 'good' | 'warn' | 'bad'; onClick: () => void }) {
  return (
    <button className={`kpi ${tone ? `kpi-${tone}` : ''}`} onClick={onClick}>
      <span className="kpi-value">
        {value}
        {sub && <span className="kpi-sub"> {sub}</span>}
      </span>
      <span className="kpi-label">{label}</span>
    </button>
  );
}

function PropertyCard({
  prop,
  stats,
  onStage,
  onAll,
  onSelectRole,
}: {
  prop: PropertyDef;
  stats: SideStats;
  onStage: (stage: PipelineStage) => void;
  onAll: () => void;
  onSelectRole: (role: 'main' | 'alt') => void;
}) {
  const percent = pct(stats.complete, stats.shots);
  return (
    <div className="property-card" style={propertyStyle(prop.color) as CSSProperties}>
      <button className="property-head" onClick={onAll}>
        <span className="property-name">{prop.name}</span>
        <span className="property-percent">{stats.shots ? `${percent}%` : '—'}</span>
      </button>
      <div className="bar bar-lg">
        <span className="bar-fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="property-meta-row">
        <p className="muted small">
          {stats.complete} of {stats.shots} shots complete
          {stats.stalled ? ` · ${stats.stalled} retouched, waiting on QC` : ''}
        </p>
        <div className="property-role-pills">
          <button
            type="button"
            className="prop-role-pill prop-role-pill-main"
            onClick={() => onSelectRole('main')}
            title={`Show ${prop.name} Main Selects`}
          >
            {stats.mains} Select{stats.mains === 1 ? '' : 's'}
          </button>
          <button
            type="button"
            className="prop-role-pill prop-role-pill-alt"
            onClick={() => onSelectRole('alt')}
            title={`Show ${prop.name} Alt Shots`}
          >
            {stats.alts} Alt{stats.alts === 1 ? '' : 's'}
          </button>
        </div>
      </div>
      {stats.rejected > 0 && <p className="reject-text">{stats.rejected} on reject</p>}
      <ul className="stage-funnel">
        {PIPELINE_STAGES.map((stage) => {
          const c = stats.stages[stage];
          const waiting = stats.waiting[stage];
          return (
            <li key={stage} onClick={() => onStage(stage)} title={`Show ${prop.name} shots waiting on ${STAGE_LABELS[stage]}`}>
              <span className="funnel-name">{STAGE_LABELS[stage]}</span>
              <span className="bar">
                <span className="bar-fill" style={{ width: `${pct(c.done, c.eligible)}%` }} />
              </span>
              <span className="funnel-count">
                {c.done}/{c.eligible}
              </span>
              <span className={`funnel-waiting ${waiting ? '' : 'muted'}`}>{waiting ? `${waiting} waiting` : ''}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const KIND_LABEL: Record<AttentionItem['kind'], string> = {
  reject: 'Reject',
  concern: 'Concern',
  stalled: 'Stalled',
  'no-usage': 'No property',
  'no-retoucher': 'Unassigned',
};

function AttentionRow({ item, doc, onOpen }: { item: AttentionItem; doc: TrackerDocument; onOpen: () => void }) {
  const row = doc.rows[item.rowId];
  return (
    <li className={`attention attention-${item.kind}`} onClick={onOpen}>
      <Thumb doc={doc} hash={row ? effectiveImageHash(row, item.side) : null} />
      <div className="attention-body">
        <span className="attention-shot">
          {row?.shotNum || row?.elvisName || 'Shot'}
          {row?.notes && <span className="attention-desc"> — {row.notes}</span>}
          <span className={`kind-badge kind-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
        </span>
        <span className="attention-text">{item.text}</span>
      </div>
    </li>
  );
}

function Thumb({ doc, hash }: { doc: TrackerDocument; hash: string | null }) {
  const url = hash ? doc.assets[hash]?.thumbUrl : undefined;
  return url ? <img className="mini-thumb" src={url} alt="" loading="lazy" decoding="async" /> : <span className="mini-thumb mini-thumb-empty" />;
}
