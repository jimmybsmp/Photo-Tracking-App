import { useCallback, useMemo, useRef, useState } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { useShallow } from 'zustand/react/shallow';
import { activeSides, filterRowIds } from '@/state/selectors';
import { trackOf, type ShotRow } from '@/state/schema';
import { FilterBar } from '@/components/shell/FilterBar';
import { useProperties } from '@/components/ui/hooks';
import { PhotoTile } from './PhotoTile';
import { BatchBar } from './BatchBar';
import { useFileImport } from './useFileImport';

type GroupMode = 'none' | 'select' | 'position';

/**
 * The Shots view: every shot as a tile, each showing where its magazine and
 * press-release tracks stand. Can be viewed flat, grouped by Main Selects vs
 * Alts, or grouped by Position (Spread / Slide).
 */
export function ContactSheet() {
  const rowIds = useTrackerStore(useShallow((s) => s.doc.rowIds));
  const rows = useTrackerStore((s) => s.doc.rows);
  const filters = useTrackerStore(useShallow((s) => s.filters));
  const pinnedRowIds = useTrackerStore(useShallow((s) => s.pinnedRowIds));
  const zoom = useTrackerStore((s) => s.gridZoom);
  const setGridZoom = useTrackerStore((s) => s.setGridZoom);
  const clearSelection = useTrackerStore((s) => s.clearSelection);
  const addRow = useTrackerStore((s) => s.addRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const activePropertyId = useUiStore((s) => s.activePropertyId);
  const { promptAndImportFiles, importInto, progress } = useFileImport();
  const [dragOver, setDragOver] = useState(false);
  const [groupBy, setGroupBy] = useState<GroupMode>('none');
  const inputRef = useRef<HTMLInputElement>(null);

  // Stable, so a memoised tile re-renders only when its own shot changes —
  // a fresh arrow here made every edit redraw every tile on the sheet.
  const dropInto = useCallback((rowId: string, files: FileList) => void importInto(rowId, files[0]), [importInto]);

  const properties = useProperties();

  const focusedPropId =
    !['all', 'shared', 'none'].includes(filters.property) && properties.some((p) => p.id === filters.property)
      ? filters.property
      : null;

  // Resolve the default property for new shots: the filtered property, the last active property, or the first property.
  const defaultNewShotPropId =
    focusedPropId ??
    (activePropertyId && properties.some((p) => p.id === activePropertyId) ? activePropertyId : null) ??
    properties[0]?.id ??
    null;

  // Keep rows whose property was just changed visible in the current list until the user leaves or changes filters
  const visible = useMemo(() => {
    const filtered = filterRowIds(rowIds, rows, filters, properties);
    if (pinnedRowIds.length === 0) return filtered;
    const set = new Set(filtered);
    for (const id of pinnedRowIds) {
      if (rows[id]) set.add(id);
    }
    return rowIds.filter((id) => set.has(id));
  }, [rowIds, rows, filters, properties, pinnedRowIds]);

  const groups = useMemo(() => {
    if (groupBy === 'none') return null;

    if (groupBy === 'select') {
      const mains: string[] = [];
      const alts: string[] = [];
      const unassigned: string[] = [];
      for (const id of visible) {
        const row = rows[id];
        if (!row) continue;
        const sides = focusedPropId ? (row.tracks[focusedPropId]?.on ? [focusedPropId] : []) : activeSides(row, properties);
        if (sides.length === 0) {
          unassigned.push(id);
        } else if (sides.some((s) => trackOf(row, s).selectType !== 'alt')) {
          mains.push(id);
        } else {
          alts.push(id);
        }
      }
      const out: Array<{ key: string; title: string; subtitle: string; badge?: 'main' | 'alt'; ids: string[] }> = [];
      if (mains.length > 0 || alts.length > 0) {
        out.push({ key: 'mains', title: 'Main Selects', subtitle: 'Primary frames chosen for publication', badge: 'main', ids: mains });
        out.push({ key: 'alts', title: 'Alt Shots', subtitle: 'Alternate frames & backups', badge: 'alt', ids: alts });
      }
      if (unassigned.length > 0) {
        out.push({ key: 'unassigned', title: 'Not Assigned to a Property', subtitle: 'Choose where these shots run to set Select or Alt', ids: unassigned });
      }
      return out;
    }

    // Group by position (Spread / Slide)
    const map = new Map<string, { pos: string; ids: string[] }>();
    const unplaced: string[] = [];
    const getPos = (row: ShotRow): string => {
      if (focusedPropId) return trackOf(row, focusedPropId).position.trim();
      for (const side of activeSides(row, properties)) {
        const p = trackOf(row, side).position.trim();
        if (p) return `${properties.find((pr) => pr.id === side)?.short ?? side}: ${p}`;
      }
      return '';
    };

    for (const id of visible) {
      const row = rows[id];
      if (!row) continue;
      const pos = getPos(row);
      if (!pos) {
        unplaced.push(id);
        continue;
      }
      const key = pos.toLowerCase();
      let g = map.get(key);
      if (!g) map.set(key, (g = { pos, ids: [] }));
      g.ids.push(id);
    }

    const sorted = [...map.values()].sort((a, b) => a.pos.localeCompare(b.pos, undefined, { numeric: true, sensitivity: 'base' }));
    const posLabel = focusedPropId ? (properties.find((p) => p.id === focusedPropId)?.positionLabel.replace(/\s*#$/, '') ?? 'Position') : '';
    const out: Array<{ key: string; title: string; subtitle: string; badge?: 'main' | 'alt'; ids: string[] }> = sorted.map((g) => ({
      key: g.pos,
      title: posLabel ? `${posLabel} ${g.pos}` : g.pos,
      subtitle: `${g.ids.length} shot${g.ids.length === 1 ? '' : 's'}`,
      ids: g.ids,
    }));
    if (unplaced.length > 0) {
      out.push({
        key: '__unplaced__',
        title: 'No Position Assigned',
        subtitle: `${unplaced.length} shot${unplaced.length === 1 ? '' : 's'}`,
        ids: unplaced,
      });
    }
    return out;
  }, [groupBy, visible, rows, focusedPropId, properties]);

  const handleAddNewShot = () => {
    const id = addRow(defaultNewShotPropId ? { propIds: [defaultNewShotPropId] } : undefined);
    openRow(id);
  };

  return (
    <div className="view-col">
      <FilterBar shown={visible.length} total={rowIds.length}>
        <div className="segmented segmented-sm" title="Group shots">
          <button type="button" className={groupBy === 'none' ? 'seg-active' : ''} onClick={() => setGroupBy('none')}>
            All
          </button>
          <button type="button" className={groupBy === 'select' ? 'seg-active' : ''} onClick={() => setGroupBy('select')}>
            Selects / Alts
          </button>
          <button type="button" className={groupBy === 'position' ? 'seg-active' : ''} onClick={() => setGroupBy('position')}>
            By Position
          </button>
        </div>
        <input
          type="range"
          className="zoom"
          min={0.6}
          max={1.8}
          step={0.1}
          value={zoom}
          onChange={(e) => setGridZoom(Number(e.target.value))}
          title="Tile size"
        />
        {rowIds.length > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => useUiStore.getState().openCompare()}
            title="Open Side-by-Side Cull & Compare (Space)"
          >
            Cull &amp; Compare
          </button>
        )}
        <button className="btn" onClick={handleAddNewShot} title="Add a new shot entry to the active property (N)">
          + New shot
        </button>
        <button className="btn btn-primary" onClick={() => inputRef.current?.click()}>
          Add photos…
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              promptAndImportFiles(
                e.target.files,
                defaultNewShotPropId ? { propIds: [defaultNewShotPropId] } : undefined,
              );
            }
            e.target.value = '';
          }}
        />
      </FilterBar>
      <BatchBar />

      <div
        className={`grid-scroll ${dragOver ? 'grid-scroll-drop' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer.types.includes('Files')) setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          if (e.dataTransfer.files.length > 0) {
            promptAndImportFiles(
              e.dataTransfer.files,
              defaultNewShotPropId ? { propIds: [defaultNewShotPropId] } : undefined,
            );
          }
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) clearSelection();
        }}
      >
        {rowIds.length === 0 ? (
          <div className="empty-state">
            <h2>Drop photos here</h2>
            <p className="muted">A whole folder at once is fine. Each photo becomes a shot, numbered from its filename.</p>
            <div className="row-gap">
              <button className="btn btn-primary" onClick={() => inputRef.current?.click()}>
                Choose photos…
              </button>
              <button className="btn" onClick={handleAddNewShot}>
                + Add shot without photo
              </button>
            </div>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty-state">
            <p className="muted">No shots match these filters.</p>
          </div>
        ) : groups ? (
          <div className="grid-groups" onClick={(e) => e.target === e.currentTarget && clearSelection()}>
            {groups.map((g) => (
              <section key={g.key} className="grid-group-section">
                <header className="grid-group-head">
                  {g.badge && (
                    <span className={`select-badge ${g.badge === 'main' ? 'select-badge-main' : 'select-badge-alt'}`}>
                      {g.badge === 'main' ? 'SELECT' : 'ALT'}
                    </span>
                  )}
                  <h3>{g.title}</h3>
                  <span className="count">{g.ids.length}</span>
                  <span className="muted small">{g.subtitle}</span>
                </header>
                {g.ids.length === 0 ? (
                  <p className="muted small grid-group-empty">None in this view.</p>
                ) : (
                  <div className="grid grid-in-group">
                    {g.ids.map((id) => (
                      <PhotoTile key={id} rowId={id} onDropFiles={dropInto} />
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        ) : (
          <div className="grid" onClick={(e) => e.target === e.currentTarget && clearSelection()}>
            {visible.map((id) => (
              <PhotoTile key={id} rowId={id} onDropFiles={dropInto} />
            ))}
          </div>
        )}
        {dragOver && <div className="drop-veil">Drop photos to add shots</div>}
      </div>

      {progress && (
        <div className="import-progress">
          Importing {progress.done} of {progress.total}…
          <span className="bar">
            <span className="bar-fill" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
          </span>
        </div>
      )}
    </div>
  );
}
