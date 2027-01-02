import { useCallback, useEffect, useState } from 'react';
import { History, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useTrackerStore } from '@/state/useTrackerStore';
import { restoreDocumentSnapshot, undo } from '@/state/history';
import {
  deleteRestorePoint,
  listRestorePoints,
  loadRestorePoint,
  onRestorePointsChange,
  saveRestorePoint,
  type RestorePointKind,
  type RestorePointMeta,
} from '@/lib/snapshots';
import { toast } from '@/lib/toast';

const KIND_LABELS: Record<RestorePointKind, string> = {
  'elvis-join': 'Before Elvis Join',
  'elvis-sync': 'Before Elvis Sync',
  'delta-import': 'Before .ptdelta Import',
  'opticplan-import': 'Before OpticPlan Import',
  'bulk-delete': 'Before Bulk Delete',
  'property-delete': 'Before Property Removal',
  'before-restore': 'Before Restore',
  manual: 'Manual Backup',
};

function formatRelative(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const min = Math.round(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.round(hr / 24);
  return `${days}d ago`;
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function RestorePointsModal({
  onClose,
  onOpenBulkCleanup,
}: {
  onClose: () => void;
  onOpenBulkCleanup?: () => void;
}) {
  const currentShotCount = useTrackerStore((s) => s.doc.rowIds.length);
  const currentElvisFile = useTrackerStore((s) => s.doc.elvisFile.trim());
  const [points, setPoints] = useState<RestorePointMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; disconnectElvis: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    const list = await listRestorePoints();
    setPoints(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
    return onRestorePointsChange(() => void refresh());
  }, [refresh]);

  const handleSaveManual = async () => {
    setSaving(true);
    try {
      const doc = useTrackerStore.getState().doc;
      const shoot = doc.header.event.trim();
      await saveRestorePoint(doc, {
        label: shoot ? `Manual backup — ${shoot}` : 'Manual backup',
        kind: 'manual',
      });
      toast('Saved Restore Point', 'good', 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (meta: RestorePointMeta, disconnectElvis = false) => {
    setBusyId(meta.id);
    setConfirmTarget(null);
    try {
      const loaded = await loadRestorePoint(meta.id);
      if (!loaded) {
        toast('That restore point could not be loaded.', 'bad');
        return;
      }
      const currentDoc = useTrackerStore.getState().doc;
      await saveRestorePoint(currentDoc, {
        label: `Before restoring “${meta.label}”`,
        kind: 'before-restore',
      });
      restoreDocumentSnapshot(loaded.doc, { disconnectElvis });
      toast(
        `Restored “${meta.label}” (${loaded.doc.rowIds.length} shots)`,
        'good',
        8000,
        { label: 'Undo', onClick: () => undo() },
      );
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (meta: RestorePointMeta) => {
    setBusyId(meta.id);
    try {
      await deleteRestorePoint(meta.id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal title="Restore Points & Sync Undo" onClose={onClose} wide>
      <p className="muted small" style={{ marginTop: 0 }}>
        PhotoTrack automatically saves a Restore Point before every <code>.ptdelta</code> import, Elvis join/large sync,
        OpticPlan import, bulk photo deletion, and property removal. Restore Points survive app restarts.
      </p>

      <div className="rp-toolbar">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSaveManual()} disabled={saving}>
          <Plus size={13} />
          <span>{saving ? 'Saving…' : 'Save Restore Point Now'}</span>
        </button>
        {onOpenBulkCleanup && currentShotCount > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onClose();
              onOpenBulkCleanup();
            }}
          >
            Need to clean up an earlier merge? Open Bulk Clean Up…
          </button>
        )}
        <span className="spacer" />
        <span className="muted small">
          Current project: <strong>{currentShotCount}</strong> shot{currentShotCount === 1 ? '' : 's'}
        </span>
      </div>

      {loading ? (
        <p className="muted small">Loading restore points…</p>
      ) : points.length === 0 ? (
        <div className="rp-empty">
          <History size={24} className="muted" />
          <p>
            <strong>No Restore Points saved yet.</strong>
          </p>
          <p className="muted small">
            Restore Points are created automatically whenever you import a <code>.ptdelta</code> file, join an Elvis
            project, or bulk-delete shots — or click <strong>Save Restore Point Now</strong> above anytime.
          </p>
          {onOpenBulkCleanup && currentShotCount > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                onClose();
                onOpenBulkCleanup();
              }}
            >
              Open Bulk Clean Up to remove unwanted shots…
            </button>
          )}
        </div>
      ) : (
        <ul className="rp-list">
          {points.map((meta) => {
            const busy = busyId === meta.id;
            const sameElvis = Boolean(currentElvisFile) && currentElvisFile === meta.elvisFile.trim();
            const diffElvis = Boolean(currentElvisFile) && currentElvisFile !== meta.elvisFile.trim();
            return (
              <li key={meta.id} className="rp-item">
                <div className="rp-item-main">
                  <div className="rp-item-title-row">
                    <span className={`rp-kind-pill rp-kind-${meta.kind}`}>{KIND_LABELS[meta.kind]}</span>
                    <strong className="rp-item-label">{meta.label}</strong>
                  </div>
                  <div className="rp-item-meta muted small">
                    <span>
                      {formatClock(meta.at)} ({formatRelative(meta.at)})
                    </span>
                    <span>·</span>
                    <span>
                      <strong>{meta.shotCount}</strong> shot{meta.shotCount === 1 ? '' : 's'}
                    </span>
                    <span>·</span>
                    <span>
                      {meta.propertyCount} propert{meta.propertyCount === 1 ? 'y' : 'ies'}
                    </span>
                    {meta.elvisFile && (
                      <>
                        <span>·</span>
                        <code>{meta.elvisFile.split('/').pop()}</code>
                      </>
                    )}
                    {diffElvis && (
                      <>
                        <span>·</span>
                        <span className="rp-safe-note">Disconnects from {currentElvisFile.split('/').pop()}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="rp-item-actions">
                  {confirmTarget?.id === meta.id ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() => setConfirmTarget(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => void handleRestore(meta, confirmTarget.disconnectElvis)}
                      >
                        <RotateCcw size={12} />
                        <span>{confirmTarget.disconnectElvis ? 'Confirm Offline Restore' : 'Confirm Restore'}</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => setConfirmTarget({ id: meta.id, disconnectElvis: false })}
                      >
                        <RotateCcw size={12} />
                        <span>{busy ? 'Restoring…' : 'Restore'}</span>
                      </button>
                      {sameElvis && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={busy}
                          onClick={() => setConfirmTarget({ id: meta.id, disconnectElvis: true })}
                          title="Restore this snapshot offline without syncing changes to Elvis"
                        >
                          Restore Offline
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={busy}
                        onClick={() => void handleDelete(meta)}
                        title="Delete this restore point"
                      >
                        <Trash2 size={13} />
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
