import { useMemo, useState, type CSSProperties } from 'react';
import { Trash2 } from 'lucide-react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { undo } from '@/state/history';
import { allProperties, propertyStyle } from '@/state/properties';
import { PROPERTY_COLORS, type PropertyDef } from '@/state/schema';
import { analyzePropertyPhotos, type PropertyPhotoBreakdown } from '@/lib/cleanup';
import { saveRestorePoint } from '@/lib/snapshots';
import { toast } from '@/lib/toast';
import { Modal } from '@/components/ui/Modal';

/**
 * The project's properties — where shots can run. Every property works the
 * same way: its own five stages, retoucher, position and select, and a shot
 * can run in any number of them. Changes here reach every site through the
 * shared file like any other edit.
 *
 * - "Hide" takes a property out of every view and count without deleting shots.
 * - "Delete…" removes the property AND deletes its connected shots (exclusive
 *   only or all connected shots) + page templates in one atomic, undoable step.
 */
export function PropertiesDialog({ onClose }: { onClose: () => void }) {
  const doc = useTrackerStore((s) => s.doc);
  const addProperty = useTrackerStore((s) => s.addProperty);
  const [name, setName] = useState('');

  const list = useMemo(() => allProperties(doc.properties), [doc.properties]);
  const visible = list.filter((p) => !p.archived);
  const hidden = list.filter((p) => p.archived);

  const breakdowns = useMemo(() => {
    const out: Record<string, PropertyPhotoBreakdown> = {};
    for (const p of list) out[p.id] = analyzePropertyPhotos(doc, p.id);
    return out;
  }, [doc, list]);

  const add = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const newId = addProperty(trimmed);
    setName('');
    if (newId) {
      useUiStore.getState().setActivePropertyId(newId);
    }
  };

  return (
    <Modal title="Properties" onClose={onClose} wide>
      <p className="muted small" style={{ marginTop: 0 }}>
        Where shots run — e.g. Magazine, Press release, Photo Drill, or a second Magazine. Use <strong>Hide</strong> to
        temporarily hide a tab without deleting photos, or <strong>Delete</strong> to remove a property and its
        connected photos in one step.
      </p>

      <ul className="prop-list">
        {visible.map((p, i) => (
          <PropertyEditor
            key={p.id}
            prop={p}
            breakdown={breakdowns[p.id]}
            first={i === 0}
            last={i === visible.length - 1}
          />
        ))}
      </ul>

      <div className="row-gap prop-add">
        <input
          className="field"
          autoFocus
          value={name}
          placeholder="New property, e.g. Photo Drill, Impact Magazine, Website"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={add}>
          + Add property
        </button>
      </div>

      {hidden.length > 0 && (
        <section className="prop-hidden">
          <h4>Hidden / Removed</h4>
          <ul className="prop-list">
            {hidden.map((p) => (
              <PropertyEditor key={p.id} prop={p} breakdown={breakdowns[p.id]} first last />
            ))}
          </ul>
        </section>
      )}
    </Modal>
  );
}

function PropertyEditor({
  prop,
  breakdown,
  first,
  last,
}: {
  prop: PropertyDef;
  breakdown: PropertyPhotoBreakdown;
  first: boolean;
  last: boolean;
}) {
  const update = useTrackerStore((s) => s.updateProperty);
  const move = useTrackerStore((s) => s.moveProperty);
  const setArchived = useTrackerStore((s) => s.setPropertyArchived);
  const removePropertyAndShots = useTrackerStore((s) => s.removePropertyAndShots);
  const [picking, setPicking] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteMode, setDeleteMode] = useState<'exclusive' | 'all'>('exclusive');
  const [busy, setBusy] = useState(false);

  const total = breakdown?.total ?? 0;
  const exclusive = breakdown?.exclusiveIds.length ?? 0;
  const shared = breakdown?.sharedIds.length ?? 0;
  const templates = breakdown?.templateCount ?? 0;

  const handleConfirmDelete = async () => {
    setBusy(true);
    try {
      const currentDoc = useTrackerStore.getState().doc;
      const toDelete = deleteMode === 'all' ? total : exclusive;
      await saveRestorePoint(currentDoc, {
        label: `Before removing ${prop.name} (${toDelete} shot${toDelete === 1 ? '' : 's'})`,
        kind: 'property-delete',
      });
      const res = removePropertyAndShots(prop.id, deleteMode);
      setConfirmingDelete(false);
      const parts: string[] = [];
      if (res.deletedCount > 0) parts.push(`deleted ${res.deletedCount} shot${res.deletedCount === 1 ? '' : 's'}`);
      if (res.unlinkedCount > 0) parts.push(`unlinked ${res.unlinkedCount} shared`);
      if (res.templatesCleared > 0) parts.push(`cleared ${res.templatesCleared} layout${res.templatesCleared === 1 ? '' : 's'}`);
      toast(
        `Removed ${prop.name}${parts.length ? ` — ${parts.join(', ')}` : ''}`,
        'good',
        9000,
        { label: 'Undo', onClick: () => undo() },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`prop-item-wrap ${prop.archived ? 'prop-item-hidden' : ''}`} style={propertyStyle(prop.color) as CSSProperties}>
      <div className="prop-item">
        <div className="prop-swatch-wrap">
          <button type="button" className="prop-swatch" title="Colour" onClick={() => setPicking((v) => !v)} />
          {picking && (
            <div className="prop-palette">
              {PROPERTY_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`prop-swatch ${c.toLowerCase() === prop.color.toLowerCase() ? 'prop-swatch-on' : ''}`}
                  style={{ background: c }}
                  onClick={() => {
                    update(prop.id, { color: c });
                    setPicking(false);
                  }}
                />
              ))}
            </div>
          )}
        </div>
        <label className="field-label prop-name">
          <span>Name</span>
          <input className="field" value={prop.name} onChange={(e) => update(prop.id, { name: e.target.value })} />
        </label>
        <label className="field-label prop-short">
          <span>Tag</span>
          <input className="field" value={prop.short} maxLength={6} onChange={(e) => update(prop.id, { short: e.target.value })} />
        </label>
        <label className="field-label prop-pos">
          <span>Position is called</span>
          <input className="field" value={prop.positionLabel} placeholder="Page #" onChange={(e) => update(prop.id, { positionLabel: e.target.value })} />
        </label>
        <span className="muted small prop-count">
          {total} shot{total === 1 ? '' : 's'}
        </span>
        <div className="prop-actions">
          {!prop.archived && (
            <>
              <button type="button" className="icon-btn" disabled={first} title="Move up" onClick={() => move(prop.id, -1)}>
                ↑
              </button>
              <button type="button" className="icon-btn" disabled={last} title="Move down" onClick={() => move(prop.id, 1)}>
                ↓
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              if (prop.archived || confirm(`Hide ${prop.name}? It leaves every view and count. Nothing is deleted — show it again any time.`)) {
                setArchived(prop.id, !prop.archived);
                setConfirmingDelete(false);
              }
            }}
          >
            {prop.archived ? 'Show' : 'Hide'}
          </button>
          {(!prop.archived || total > 0 || templates > 0) && (
            <button
              type="button"
              className={`btn btn-sm ${confirmingDelete ? 'btn-danger' : 'btn-ghost prop-delete-trigger'}`}
              onClick={() => {
                setDeleteMode('exclusive');
                setConfirmingDelete((v) => !v);
              }}
              title={`Remove ${prop.name} and delete its connected photos`}
            >
              <Trash2 size={12} />
              <span>{prop.archived ? 'Purge Shots…' : 'Delete…'}</span>
            </button>
          )}
        </div>
      </div>

      {confirmingDelete && (
        <div className="prop-delete-panel">
          <div className="prop-delete-head">
            <strong>
              Remove {prop.name}
              {total > 0 ? ` (${total} connected shot${total === 1 ? '' : 's'})` : ''}
            </strong>
            <span className="muted small">Saves a Restore Point automatically · Undoable with ⌘Z</span>
          </div>

          {total === 0 ? (
            <p className="small muted" style={{ margin: '4px 0 8px' }}>
              No shots are connected to {prop.name}. Removing it will hide the tab
              {templates > 0 ? ` and clear ${templates} page layout template${templates === 1 ? '' : 's'}` : ''}.
            </p>
          ) : shared > 0 ? (
            <div className="prop-delete-options">
              <label className={`prop-delete-opt ${deleteMode === 'exclusive' ? 'is-selected' : ''}`}>
                <input
                  type="radio"
                  name={`del-mode-${prop.id}`}
                  checked={deleteMode === 'exclusive'}
                  onChange={() => setDeleteMode('exclusive')}
                />
                <span>
                  <strong>
                    Delete {exclusive} exclusive photo{exclusive === 1 ? '' : 's'} &amp; unlink {shared} shared
                  </strong>{' '}
                  <span className="muted">(Recommended — keeps shared shots on your other properties)</span>
                </span>
              </label>
              <label className={`prop-delete-opt ${deleteMode === 'all' ? 'is-selected' : ''}`}>
                <input
                  type="radio"
                  name={`del-mode-${prop.id}`}
                  checked={deleteMode === 'all'}
                  onChange={() => setDeleteMode('all')}
                />
                <span>
                  <strong>
                    Delete ALL {total} connected photo{total === 1 ? '' : 's'}
                  </strong>{' '}
                  <span className="muted">
                    (also deletes the {shared} shot{shared === 1 ? '' : 's'} shared with other properties)
                  </span>
                </span>
              </label>
            </div>
          ) : (
            <p className="small" style={{ margin: '4px 0 8px' }}>
              Removes <strong>{prop.name}</strong> and permanently deletes all <strong>{exclusive}</strong> connected
              photo{exclusive === 1 ? '' : 's'}
              {templates > 0 ? ` and ${templates} page layout template${templates === 1 ? '' : 's'}` : ''}.
            </p>
          )}

          <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setConfirmingDelete(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void handleConfirmDelete()}>
              <Trash2 size={12} />
              <span>
                {busy
                  ? 'Removing…'
                  : total === 0
                    ? `Remove ${prop.name}`
                    : deleteMode === 'all'
                      ? `Delete ${prop.name} & All ${total} Photos`
                      : `Delete ${prop.name} & ${exclusive} Photo${exclusive === 1 ? '' : 's'}`}
              </span>
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
