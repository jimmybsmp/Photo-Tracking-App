import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useTrackerStore, type SideTarget } from '@/state/useTrackerStore';
import { undo } from '@/state/history';
import { useShallow } from 'zustand/react/shallow';
import { PIPELINE_STAGES, STAGE_LABELS, type PipelineStage, type PropertyDef } from '@/state/schema';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';
import { saveRestorePoint } from '@/lib/snapshots';
import { toast } from '@/lib/toast';

export interface BatchBarProps {
  /** Currently focused property tab (Layout or Sheet), when viewing a single property. */
  activeProp?: PropertyDef | null;
  /** All currently visible row IDs on screen for one-click "Select all shown". */
  visibleIds?: string[];
  /** Keep the bar visible even with 0 selected while the user is in Layout Select Mode. */
  selectMode?: boolean;
  /** Exit Select Mode when clicking Done. */
  onExitSelectMode?: () => void;
  /** Open the Bulk Clean Up modal for wave/property/prefix wiping. */
  onOpenCleanup?: () => void;
}

/**
 * Changes to many shots at once — works in both Layout View and Sheet View.
 */
export function BatchBar({
  activeProp = null,
  visibleIds = [],
  selectMode = false,
  onExitSelectMode,
  onOpenCleanup,
}: BatchBarProps) {
  const selected = useTrackerStore(useShallow((s) => s.selectedRowIds));
  const batchSetStage = useTrackerStore((s) => s.batchSetStage);
  const batchSetRetoucher = useTrackerStore((s) => s.batchSetRetoucher);
  const batchSetSelectType = useTrackerStore((s) => s.batchSetSelectType);
  const batchSetOn = useTrackerStore((s) => s.batchSetOn);
  const deleteRows = useTrackerStore((s) => s.deleteRows);
  const selectRows = useTrackerStore((s) => s.select);
  const clearSelection = useTrackerStore((s) => s.clearSelection);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const [chosen, setSide] = useState<SideTarget>(() => activeProp?.id ?? 'active');
  const [stage, setStage] = useState<PipelineStage>('retouched');
  const [retoucher, setRetoucher] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';

  if (selected.length === 0 && !selectMode) return null;

  const side =
    chosen === 'active' || properties.some((p) => p.id === chosen)
      ? chosen
      : (activeProp?.id ?? 'active');

  const selectedSet = new Set(selected);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));

  const handleSelectAllVisible = () => {
    setConfirmingDelete(false);
    if (allVisibleSelected) clearSelection();
    else selectRows(visibleIds);
  };

  const handleDone = () => {
    setConfirmingDelete(false);
    clearSelection();
    onExitSelectMode?.();
  };

  const handleRemoveFromActiveProp = () => {
    if (!activeProp || selected.length === 0) return;
    setConfirmingDelete(false);
    const count = selected.length;
    batchSetOn(selected, activeProp.id, false);
    clearSelection();
    toast(
      `Removed ${count} shot${count === 1 ? '' : 's'} from ${activeProp.name}`,
      'good',
      8000,
      { label: 'Undo', onClick: () => undo() },
    );
  };

  const handleDeleteSelected = async () => {
    if (selected.length === 0) return;
    setConfirmingDelete(false);
    const count = selected.length;
    if (count >= 5) {
      await saveRestorePoint(useTrackerStore.getState().doc, {
        label: `Before deleting ${count} selected shots`,
        kind: 'bulk-delete',
      });
    }
    deleteRows(selected);
    toast(
      `Deleted ${count} shot${count === 1 ? '' : 's'}`,
      'good',
      9000,
      { label: 'Undo', onClick: () => undo() },
    );
  };

  if (selected.length === 0) {
    return (
      <div className="batchbar batchbar-idle no-print">
        <span className="batch-count">Select Mode</span>
        <span className="muted small">
          Click any photo to select · <kbd>Shift</kbd>+Click for a range · or use <strong>Select slot</strong>
        </span>
        {visibleIds.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={handleSelectAllVisible}>
            Select all shown ({visibleIds.length})
          </button>
        )}
        {onOpenCleanup && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenCleanup}>
            Bulk Clean Up…
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="btn btn-sm btn-primary" onClick={handleDone}>
          Done
        </button>
      </div>
    );
  }

  return (
    <div className="batchbar no-print">
      <span className="batch-count">{selected.length} selected</span>

      {visibleIds.length > 0 && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={handleSelectAllVisible}>
          {allVisibleSelected ? 'Deselect all' : `Select all shown (${visibleIds.length})`}
        </button>
      )}

      <span className="batch-sep" />

      <select
        className="field field-select"
        value={side}
        onChange={(e) => setSide(e.target.value)}
        title="Which property these changes apply to"
      >
        <option value="active">All active properties</option>
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            In {p.name}
          </option>
        ))}
      </select>

      <div className="segmented segmented-sm" title="Set Select or Alt for selected shots">
        <button type="button" onClick={() => batchSetSelectType(selected, side, 'main')}>
          Select
        </button>
        <button type="button" onClick={() => batchSetSelectType(selected, side, 'alt')}>
          Alt
        </button>
      </div>

      <span className="batch-sep" />

      <select className="field field-select" value={stage} onChange={(e) => setStage(e.target.value as PipelineStage)}>
        {PIPELINE_STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABELS[s]}
          </option>
        ))}
      </select>
      <button type="button" className="btn btn-sm" onClick={() => batchSetStage(selected, side, stage, true)}>
        Done
      </button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => batchSetStage(selected, side, stage, false)}>
        Undo
      </button>

      <span className="batch-sep" />
      {retouchers.length > 0 && (
        <select
          className="field field-select"
          value=""
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            const targetName = val === '__clear__' ? '' : val;
            setRetoucher(targetName);
            batchSetRetoucher(selected, side, targetName);
          }}
          title="Assign retoucher from production staff list"
        >
          <option value="">Retoucher…</option>
          {myStaffName && <option value={myStaffName}>Me ({myStaffName})</option>}
          {retouchers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          <option value="__clear__">— Clear —</option>
        </select>
      )}
      <input
        className="field field-sm batch-retoucher-input"
        list="phototrack-retoucher-list"
        placeholder="Retoucher…"
        value={retoucher}
        onChange={(e) => setRetoucher(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && retoucher.trim()) batchSetRetoucher(selected, side, retoucher.trim());
        }}
      />

      <select
        className="field field-select"
        value=""
        onChange={(e) => {
          const [action, id] = e.target.value.split(':');
          if (id) batchSetOn(selected, id, action === 'add');
        }}
      >
        <option value="">Runs in…</option>
        <optgroup label="Add to">
          {properties.map((p) => (
            <option key={p.id} value={`add:${p.id}`}>
              {p.name}
            </option>
          ))}
        </optgroup>
        <optgroup label="Take out of">
          {properties.map((p) => (
            <option key={p.id} value={`remove:${p.id}`}>
              {p.name}
            </option>
          ))}
        </optgroup>
      </select>

      <span className="spacer" />

      {activeProp && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={handleRemoveFromActiveProp}
          title={`Remove selected shots from ${activeProp.name} (keeps them if they also run in another property)`}
        >
          Remove from {activeProp.short}
        </button>
      )}

      {confirmingDelete ? (
        <>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => void handleDeleteSelected()}
          >
            <Trash2 size={12} />
            <span>Confirm Delete {selected.length}</span>
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmingDelete(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-sm btn-danger"
          onClick={() => setConfirmingDelete(true)}
          title="Permanently delete all selected shots (saves a Restore Point & undoable with ⌘Z)"
        >
          <Trash2 size={12} />
          <span>Delete {selected.length}</span>
        </button>
      )}

      <button type="button" className="btn btn-sm btn-ghost" onClick={handleDone}>
        Done
      </button>
    </div>
  );
}
