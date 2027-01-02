import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { History, Layers, Search, Trash2, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { useProperties } from '@/components/ui/hooks';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { undo } from '@/state/history';
import { propertyStyle } from '@/state/properties';
import { effectiveImageHash, trackOf, type Side } from '@/state/schema';
import {
  analyzePropertyPhotos,
  detectImportBatches,
  matchCleanupRows,
  type CleanupScope,
  type ImportBatchGroup,
} from '@/lib/cleanup';
import { saveRestorePoint } from '@/lib/snapshots';
import { toast } from '@/lib/toast';

function formatBatchTime(startAt: number, endAt: number): string {
  if (!startAt) return 'Earlier / unstamped';
  try {
    const start = new Date(startAt).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    if (endAt - startAt < 60_000) return start;
    const end = new Date(endAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return `${start} – ${end}`;
  } catch {
    return '';
  }
}

export function BulkCleanupModal({
  onClose,
  onOpenRestorePoints,
  onOpenProperties,
}: {
  onClose: () => void;
  onOpenRestorePoints: () => void;
  onOpenProperties: () => void;
}) {
  const doc = useTrackerStore((s) => s.doc);
  const deleteRows = useTrackerStore((s) => s.deleteRows);
  const batchSetOn = useTrackerStore((s) => s.batchSetOn);
  const selectRows = useTrackerStore((s) => s.select);
  const activePropertyId = useUiStore((s) => s.activePropertyId);
  const properties = useProperties();

  const [scopeKey, setScopeKey] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const batches = useMemo(() => detectImportBatches(doc), [doc]);

  const propBreakdowns = useMemo(() => {
    const map: Record<string, ReturnType<typeof analyzePropertyPhotos>> = {};
    for (const p of properties) map[p.id] = analyzePropertyPhotos(doc, p.id);
    return map;
  }, [doc, properties]);

  const unassignedCount = useMemo(
    () => matchCleanupRows(doc, { kind: 'unassigned' }, '').length,
    [doc],
  );
  const unplacedCount = useMemo(
    () => matchCleanupRows(doc, { kind: 'unplaced' }, '').length,
    [doc],
  );

  // Resolve current CleanupScope from scopeKey
  const { scope, scopeLabel, activePropScopeId } = useMemo<{
    scope: CleanupScope;
    scopeLabel: string;
    activePropScopeId: Side | null;
  }>(() => {
    if (scopeKey === 'all') {
      return { scope: { kind: 'all' }, scopeLabel: 'All shots', activePropScopeId: null };
    }
    if (scopeKey === 'unassigned') {
      return { scope: { kind: 'unassigned' }, scopeLabel: 'Shots not in any property', activePropScopeId: null };
    }
    if (scopeKey === 'unplaced') {
      return { scope: { kind: 'unplaced' }, scopeLabel: 'Unplaced shots (no Slide / Spread #)', activePropScopeId: null };
    }
    if (scopeKey.startsWith('prop-only:')) {
      const propId = scopeKey.slice('prop-only:'.length);
      const p = properties.find((x) => x.id === propId);
      return {
        scope: { kind: 'prop-exclusive', propId },
        scopeLabel: p ? `Only in ${p.name}` : 'Selected property',
        activePropScopeId: propId,
      };
    }
    if (scopeKey.startsWith('prop-all:')) {
      const propId = scopeKey.slice('prop-all:'.length);
      const p = properties.find((x) => x.id === propId);
      return {
        scope: { kind: 'prop-all', propId },
        scopeLabel: p ? `All in ${p.name}` : 'Selected property',
        activePropScopeId: propId,
      };
    }
    if (scopeKey.startsWith('batch:')) {
      const batchId = scopeKey.slice('batch:'.length);
      const batch = batches.find((b) => b.id === batchId);
      if (batch) {
        return {
          scope: { kind: 'batch', batchRowIds: batch.rowIds },
          scopeLabel: `Wave: ${batch.user} (${formatBatchTime(batch.startAt, batch.endAt)})`,
          activePropScopeId: null,
        };
      }
    }
    return { scope: { kind: 'all' }, scopeLabel: 'All shots', activePropScopeId: null };
  }, [scopeKey, properties, batches]);

  const matchedIds = useMemo(() => matchCleanupRows(doc, scope, search), [doc, scope, search]);

  // Reset per-item exclusions whenever the scope or search changes
  useEffect(() => {
    setExcluded(new Set());
    setConfirmDelete(false);
  }, [scopeKey, search]);

  const checkedIds = useMemo(
    () => matchedIds.filter((id) => !excluded.has(id)),
    [matchedIds, excluded],
  );

  const toggleItem = (id: string) => {
    setConfirmDelete(false);
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCheckAll = () => {
    setConfirmDelete(false);
    setExcluded(new Set());
  };
  const handleUncheckAll = () => {
    setConfirmDelete(false);
    setExcluded(new Set(matchedIds));
  };

  const handleDeleteChecked = async () => {
    if (checkedIds.length === 0) return;
    setDeleting(true);
    setConfirmDelete(false);
    try {
      const currentDoc = useTrackerStore.getState().doc;
      await saveRestorePoint(currentDoc, {
        label: `Before bulk deleting ${checkedIds.length} shots (${scopeLabel})`,
        kind: 'bulk-delete',
      });
      deleteRows(checkedIds);
      toast(
        `Deleted ${checkedIds.length} shot${checkedIds.length === 1 ? '' : 's'}`,
        'good',
        9000,
        { label: 'Undo', onClick: () => undo() },
      );
      if (useTrackerStore.getState().doc.rowIds.length === 0) {
        onClose();
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleRemoveFromProp = () => {
    if (!activePropScopeId || checkedIds.length === 0) return;
    const p = properties.find((x) => x.id === activePropScopeId);
    batchSetOn(checkedIds, activePropScopeId, false);
    toast(
      `Removed ${checkedIds.length} shot${checkedIds.length === 1 ? '' : 's'} from ${p?.name ?? 'property'}`,
      'good',
      8000,
      { label: 'Undo', onClick: () => undo() },
    );
  };

  const handleSelectInLayout = () => {
    if (checkedIds.length === 0) return;
    selectRows(checkedIds);
    if (activePropScopeId) {
      useUiStore.getState().setActivePropertyId(activePropScopeId);
    }
    onClose();
  };

  const previewLimit = 180;
  const shownPreviewIds = matchedIds.slice(0, previewLimit);

  return (
    <Modal title="Bulk Clean Up Shots" onClose={onClose} wide>
      <p className="muted small" style={{ marginTop: 0 }}>
        Quickly isolate and remove large groups of photos — by <strong>import / sync wave</strong>,{' '}
        <strong>property</strong>, <strong>unplaced status</strong>, or <strong>shot # prefix</strong>. Every cleanup
        automatically saves a Restore Point and supports ⌘Z Undo.
      </p>

      <div className="bc-quick-links">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            onClose();
            onOpenRestorePoints();
          }}
        >
          <History size={13} />
          <span>Undo a sync via Restore Points…</span>
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            onClose();
            onOpenProperties();
          }}
        >
          <Layers size={13} />
          <span>Delete an entire Property + its photos…</span>
        </button>
      </div>

      <div className="bc-grid">
        {/* Left Rail: Target Filters */}
        <aside className="bc-sidebar">
          <div className="bc-section">
            <div className="bc-section-title">General</div>
            <button
              type="button"
              className={`bc-scope-btn ${scopeKey === 'all' ? 'is-active' : ''}`}
              onClick={() => setScopeKey('all')}
            >
              <span>All shots in project</span>
              <b>{doc.rowIds.length}</b>
            </button>
            <button
              type="button"
              className={`bc-scope-btn ${scopeKey === 'unplaced' ? 'is-active' : ''}`}
              onClick={() => setScopeKey('unplaced')}
              disabled={unplacedCount === 0}
            >
              <span>Unplaced (no Slide / Spread #)</span>
              <b>{unplacedCount}</b>
            </button>
            <button
              type="button"
              className={`bc-scope-btn ${scopeKey === 'unassigned' ? 'is-active' : ''}`}
              onClick={() => setScopeKey('unassigned')}
              disabled={unassignedCount === 0}
            >
              <span>Not in any property</span>
              <b>{unassignedCount}</b>
            </button>
          </div>

          <div className="bc-section">
            <div className="bc-section-title">By Property</div>
            {properties.map((p) => {
              const info = propBreakdowns[p.id];
              if (!info || info.total === 0) return null;
              return (
                <div key={p.id} className="bc-prop-group" style={propertyStyle(p.color) as CSSProperties}>
                  <button
                    type="button"
                    className={`bc-scope-btn ${scopeKey === `prop-only:${p.id}` ? 'is-active' : ''}`}
                    onClick={() => setScopeKey(`prop-only:${p.id}`)}
                    disabled={info.exclusiveIds.length === 0}
                    title={`Shots that ONLY belong to ${p.name} (safe — leaves shared shots intact)`}
                  >
                    <span>
                      <span className="bc-dot" />
                      Only in {p.name}
                    </span>
                    <b>{info.exclusiveIds.length}</b>
                  </button>
                  {info.sharedIds.length > 0 && (
                    <button
                      type="button"
                      className={`bc-scope-btn bc-scope-sub ${scopeKey === `prop-all:${p.id}` ? 'is-active' : ''}`}
                      onClick={() => setScopeKey(`prop-all:${p.id}`)}
                      title={`All shots in ${p.name}, including ${info.sharedIds.length} shared with other properties`}
                    >
                      <span>All in {p.name} (+{info.sharedIds.length} shared)</span>
                      <b>{info.total}</b>
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {batches.length > 1 && (
            <div className="bc-section">
              <div className="bc-section-title">By Import / Sync Wave</div>
              <p className="muted small" style={{ margin: '0 0 6px', fontSize: 11 }}>
                Grouped by when &amp; where shots were added — ideal for isolating an accidental <code>.ptdelta</code>{' '}
                merge:
              </p>
              {batches.map((b: ImportBatchGroup) => (
                <button
                  key={b.id}
                  type="button"
                  className={`bc-scope-btn bc-batch-btn ${scopeKey === `batch:${b.id}` ? 'is-active' : ''}`}
                  onClick={() => setScopeKey(`batch:${b.id}`)}
                >
                  <span className="bc-batch-meta">
                    <strong>{b.user}</strong>
                    <span className="muted small">{formatBatchTime(b.startAt, b.endAt)}</span>
                  </span>
                  <b>{b.rowIds.length}</b>
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Right Pane: Search + Checkable Thumbnail Preview */}
        <div className="bc-main">
          <div className="bc-search-bar">
            <div className="bc-search-wrap">
              <Search size={13} className="muted" />
              <input
                className="field field-sm"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Narrow by Shot # prefix, filename, notes, or retoucher…"
              />
              {search && (
                <button type="button" className="icon-btn" onClick={() => setSearch('')} title="Clear search">
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="bc-check-controls">
              <span className="small muted">
                <strong>{checkedIds.length}</strong> of {matchedIds.length} selected
              </span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={handleCheckAll} disabled={checkedIds.length === matchedIds.length}>
                All
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={handleUncheckAll} disabled={checkedIds.length === 0}>
                None
              </button>
            </div>
          </div>

          {matchedIds.length === 0 ? (
            <div className="bc-empty muted small">No shots match this filter.</div>
          ) : (
            <>
              <div className="bc-thumb-grid">
                {shownPreviewIds.map((id) => {
                  const row = doc.rows[id];
                  if (!row) return null;
                  const checked = !excluded.has(id);
                  const thumbSide = activePropScopeId ?? activePropertyId ?? properties[0]?.id ?? null;
                  const hash = effectiveImageHash(row, thumbSide);
                  const url = hash ? doc.assets[hash]?.thumbUrl : undefined;
                  const pos = thumbSide && row.tracks[thumbSide]?.on ? trackOf(row, thumbSide).position : '';
                  const label = row.shotNum || row.elvisName || 'Untitled';
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`bc-thumb-card ${checked ? 'is-checked' : ''}`}
                      onClick={() => toggleItem(id)}
                      title={`${label}${pos ? ` · #${pos}` : ''} — click to ${checked ? 'keep' : 'include in delete'}`}
                    >
                      <span className={`bc-thumb-check ${checked ? 'is-on' : ''}`}>{checked ? '✓' : ''}</span>
                      {url ? (
                        <img src={url} alt="" loading="lazy" decoding="async" />
                      ) : (
                        <span className="bc-thumb-empty">No photo</span>
                      )}
                      <span className="bc-thumb-label">
                        {label}
                        {pos ? ` · #${pos}` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
              {matchedIds.length > previewLimit && (
                <p className="muted small" style={{ margin: '6px 0 0' }}>
                  Showing first {previewLimit} previews — all <strong>{checkedIds.length}</strong> selected shots will be
                  affected.
                </p>
              )}
            </>
          )}

          <div className="bc-footer">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={checkedIds.length === 0}
              onClick={handleSelectInLayout}
            >
              Select in Layout ({checkedIds.length})
            </button>
            {activePropScopeId && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={checkedIds.length === 0}
                onClick={handleRemoveFromProp}
              >
                Remove from {properties.find((p) => p.id === activePropScopeId)?.short ?? 'property'} Only
              </button>
            )}
            <span className="spacer" />
            {confirmDelete ? (
              <>
                <button type="button" className="btn btn-sm btn-ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  disabled={checkedIds.length === 0 || deleting}
                  onClick={() => void handleDeleteChecked()}
                >
                  <Trash2 size={13} />
                  <span>
                    {deleting
                      ? 'Deleting…'
                      : `Confirm Delete ${checkedIds.length} Shot${checkedIds.length === 1 ? '' : 's'}`}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  disabled={checkedIds.length === 0 || deleting}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={13} />
                  <span>
                    Delete {checkedIds.length} Shot{checkedIds.length === 1 ? '' : 's'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
