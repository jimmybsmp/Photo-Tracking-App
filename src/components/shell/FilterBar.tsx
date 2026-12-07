import type { ReactNode } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useShallow } from 'zustand/react/shallow';
import { filtersActive, type Filters } from '@/state/selectors';
import { PIPELINE_STAGES, STAGE_LABELS } from '@/state/schema';
import { useIdentity, useProperties, useRetouchers } from '@/components/ui/hooks';

/**
 * Filters shared by the Shots grid and the Sheet. Stage, select, and retoucher
 * filters follow the property filter: "Magazine + waiting on QC" means shots whose
 * *magazine* track is at QC, whatever their other properties are doing.
 */
export function FilterBar({ shown, total, children }: { shown: number; total: number; children?: ReactNode }) {
  const filters = useTrackerStore(useShallow((s) => s.filters));
  const setFilters = useTrackerStore((s) => s.setFilters);
  const resetFilters = useTrackerStore((s) => s.resetFilters);
  const properties = useProperties();
  const identity = useIdentity();
  const retouchers = useRetouchers();
  // A filter on a property since hidden shows as "All properties" rather than nothing.
  const propertyValue = ['all', 'shared', 'none'].includes(filters.property) || properties.some((p) => p.id === filters.property) ? filters.property : 'all';

  const myStaffName = identity?.role === 'staff' ? identity.name.trim() : '';
  const isMyShotsActive =
    Boolean(myStaffName) &&
    (filters.retoucher === 'mine' || filters.retoucher.trim().toLowerCase() === myStaffName.toLowerCase());

  const select = <K extends keyof Filters>(key: K, options: Array<[Filters[K], string]>) => (
    <select
      className={`field field-select ${filters[key] !== options[0][0] ? 'field-active' : ''}`}
      value={String(filters[key])}
      onChange={(e) => setFilters({ [key]: e.target.value } as Partial<Filters>)}
    >
      {options.map(([value, label]) => (
        <option key={String(value)} value={String(value)}>
          {label}
        </option>
      ))}
    </select>
  );

  return (
    <div className="filterbar no-print">
      <select
        className={`field field-select ${propertyValue !== 'all' ? 'field-active' : ''}`}
        value={propertyValue}
        onChange={(e) => setFilters({ property: e.target.value })}
      >
        <option value="all">All properties</option>
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="shared">In more than one</option>
        <option value="none">Not assigned yet</option>
      </select>
      {select('waitingOn', [
        ['all', 'Any stage'],
        ...PIPELINE_STAGES.map((s) => [s, `Waiting on ${STAGE_LABELS[s]}`] as [Filters['waitingOn'], string]),
        ['complete', 'Complete'],
      ])}
      {select('attention', [
        ['all', 'Everything'],
        ['rejected', 'On a reject'],
        ['concerns', 'Open concerns'],
        ['any', 'Needs attention'],
      ])}
      <select
        className={`field field-select ${filters.retoucher !== 'all' ? 'field-active' : ''}`}
        value={filters.retoucher}
        onChange={(e) => setFilters({ retoucher: e.target.value })}
        title="Filter by assigned retoucher"
      >
        <option value="all">All retouchers</option>
        {myStaffName && <option value="mine">My shots ({myStaffName})</option>}
        <option value="unassigned">Unassigned retoucher</option>
        {retouchers.length > 0 && (
          <optgroup label="Production staff">
            {retouchers.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {myStaffName && (
        <button
          type="button"
          className={`btn btn-sm ${isMyShotsActive ? 'btn-primary' : ''}`}
          onClick={() => setFilters({ retoucher: isMyShotsActive ? 'all' : 'mine' })}
          title={`Show only shots assigned to ${myStaffName}`}
        >
          My Shots
        </button>
      )}
      {select('shotType', [
        ['all', 'Any shot type'],
        ['closeup', 'Close-ups'],
        ['longshot', 'Longshots'],
        ['unassigned', 'Type not set'],
      ])}
      <div className="segmented segmented-sm" title="Filter by Main Select or Alt">
        <button type="button" className={filters.select === 'all' ? 'seg-active' : ''} onClick={() => setFilters({ select: 'all' })}>
          All
        </button>
        <button type="button" className={filters.select === 'main' ? 'seg-active' : ''} onClick={() => setFilters({ select: 'main' })}>
          Selects
        </button>
        <button type="button" className={filters.select === 'alt' ? 'seg-active' : ''} onClick={() => setFilters({ select: 'alt' })}>
          Alts
        </button>
      </div>
      <input
        className="field filter-search"
        placeholder="Search shot #, description, retoucher…"
        value={filters.search}
        onChange={(e) => setFilters({ search: e.target.value })}
      />
      {filtersActive(filters) && (
        <button className="btn btn-ghost" onClick={resetFilters}>
          Clear filters
        </button>
      )}
      <span className="filter-count">{shown === total ? `${total} shots` : `${shown} of ${total} shots`}</span>
      {children}
    </div>
  );
}

