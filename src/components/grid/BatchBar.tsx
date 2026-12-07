import { useState } from 'react';
import { useTrackerStore, type SideTarget } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { useShallow } from 'zustand/react/shallow';
import { PIPELINE_STAGES, STAGE_LABELS, type PipelineStage } from '@/state/schema';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';

/**
 * Changes to many shots at once. Always aimed at one property, or on purpose
 * at every property each shot runs in: the properties are separate tracks,
 * so "mark these retouched" has to say which.
 */
export function BatchBar() {
  const selected = useTrackerStore(useShallow((s) => s.selectedRowIds));
  const batchSetStage = useTrackerStore((s) => s.batchSetStage);
  const batchSetRetoucher = useTrackerStore((s) => s.batchSetRetoucher);
  const batchSetSelectType = useTrackerStore((s) => s.batchSetSelectType);
  const batchSetOn = useTrackerStore((s) => s.batchSetOn);
  const deleteRows = useTrackerStore((s) => s.deleteRows);
  const clearSelection = useTrackerStore((s) => s.clearSelection);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  const [chosen, setSide] = useState<SideTarget>('active');
  const [stage, setStage] = useState<PipelineStage>('retouched');
  const [retoucher, setRetoucher] = useState('');
  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';

  if (selected.length === 0) return null;
  // A property hidden since it was picked falls back to "where each runs".
  const side = chosen === 'active' || properties.some((p) => p.id === chosen) ? chosen : 'active';

  return (
    <div className="batchbar no-print">
      <span className="batch-count">{selected.length} selected</span>

      {selected.length >= 2 && (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => useUiStore.getState().openCompare({ rowIds: selected, propId: side === 'active' ? undefined : side })}
          title="Compare selected shots side-by-side (Space)"
        >
          Compare ({selected.length})
        </button>
      )}

      <select className="field field-select" value={side} onChange={(e) => setSide(e.target.value)} title="Which property these changes apply to">
        <option value="active">In every property it runs in</option>
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            In {p.name}
          </option>
        ))}
      </select>

      <div className="segmented segmented-sm" title="Set Select or Alt for selected shots">
        <button type="button" onClick={() => batchSetSelectType(selected, side, 'main')}>
          Make Select
        </button>
        <button type="button" onClick={() => batchSetSelectType(selected, side, 'alt')}>
          Make Alt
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
      <button className="btn" onClick={() => batchSetStage(selected, side, stage, true)}>
        Mark done
      </button>
      <button className="btn btn-ghost" onClick={() => batchSetStage(selected, side, stage, false)}>
        Mark not done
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
          <option value="">Assign retoucher…</option>
          {myStaffName && <option value={myStaffName}>Assign to me ({myStaffName})</option>}
          {retouchers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          <option value="__clear__">— Clear retoucher —</option>
        </select>
      )}
      <input
        className="field field-sm"
        list="phototrack-retoucher-list"
        placeholder="Or type retoucher…"
        value={retoucher}
        onChange={(e) => setRetoucher(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && retoucher.trim()) batchSetRetoucher(selected, side, retoucher.trim());
        }}
      />
      <button className="btn" disabled={!retoucher.trim()} onClick={() => batchSetRetoucher(selected, side, retoucher.trim())}>
        Assign
      </button>

      <span className="batch-sep" />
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
      <button
        className="btn btn-danger"
        onClick={() => {
          if (confirm(`Delete ${selected.length} shot(s)? Undo with ⌘Z.`)) deleteRows(selected);
        }}
      >
        Delete
      </button>
      <button className="btn btn-ghost" onClick={clearSelection}>
        Done
      </button>
    </div>
  );
}
