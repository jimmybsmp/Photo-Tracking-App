import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { useShallow } from 'zustand/react/shallow';
import {
  MILESTONE_META,
  MILESTONE_ORDER,
  activeSides,
  computeStats,
  currentMilestone,
  filterRowIds,
  type MilestoneId,
} from '@/state/selectors';
import { propertyStyle } from '@/state/properties';
import {
  PIPELINE_STAGES,
  STAGE_LABELS,
  trackOf,
  type PropertyDef,
  type ShotRow,
} from '@/state/schema';
import { FilterBar } from '@/components/shell/FilterBar';
import { BatchBar } from '@/components/grid/BatchBar';
import { useProperties } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { pct } from '@/lib/format';
import { TrackerRow, type SlotOption } from './TrackerRow';

type SortKey = 'order' | 'shotNum' | 'position' | 'retoucher';

const TAB_ALL = '__all__';
const TAB_UNASSIGNED = '__unassigned__';

/** Sort by a shot's own value, or its focused/first property's that has one. */
const SORT_VALUE: Record<
  Exclude<SortKey, 'order'>,
  (r: ShotRow, props: PropertyDef[], focusedProp: PropertyDef | null) => string
> = {
  shotNum: (r) => r.shotNum || r.elvisName,
  position: (r, props, focusedProp) =>
    focusedProp
      ? trackOf(r, focusedProp.id).position
      : (activeSides(r, props)
          .map((side) => trackOf(r, side).position)
          .find(Boolean) ?? ''),
  retoucher: (r, props, focusedProp) =>
    focusedProp
      ? trackOf(r, focusedProp.id).retoucher
      : (activeSides(r, props)
          .map((side) => trackOf(r, side).retoucher)
          .find(Boolean) ?? ''),
};

interface SheetSlotGroup {
  position: string;
  mains: string[];
  alts: string[];
}

/**
 * The tabloid sheet: organized by Property Focus Tabs, Slot-Grouped hierarchy
 * (★ Main Select on top with connected Alts indented below), Cross-Property
 * "Also On" badges, and color-coded progress step squares.
 */
export function TrackerSheet() {
  const rowIds = useTrackerStore(useShallow((s) => s.doc.rowIds));
  const doc = useTrackerStore((s) => s.doc);
  const filters = useTrackerStore(useShallow((s) => s.filters));
  const pinnedRowIds = useTrackerStore(useShallow((s) => s.pinnedRowIds));
  const clearPinnedRows = useTrackerStore((s) => s.clearPinnedRows);
  const header = useTrackerStore(useShallow((s) => s.doc.header));
  const setHeader = useTrackerStore((s) => s.setHeader);
  const openRow = useTrackerStore((s) => s.openRow);
  const selectedRowIds = useTrackerStore(useShallow((s) => s.selectedRowIds));
  const selectRows = useTrackerStore((s) => s.select);
  const toggleSelect = useTrackerStore((s) => s.toggleSelect);
  const clearSelection = useTrackerStore((s) => s.clearSelection);
  const properties = useProperties();
  const { duplicateAndPickPhoto } = useFileImport();

  const [activeTab, setActiveTab] = useState<string>(() => properties[0]?.id ?? TAB_ALL);
  const [groupBySlot, setGroupBySlot] = useState<boolean>(true);
  const [collapseAllAlts, setCollapseAllAlts] = useState<boolean>(false);
  const [collapsedSlots, setCollapsedSlots] = useState<Record<string, boolean>>({});
  const [milestoneFilter, setMilestoneFilter] = useState<MilestoneId | 'all'>('all');
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'order', asc: true });
  const lastSelectedRef = useRef<string | null>(null);
  const selectedSet = useMemo(() => new Set(selectedRowIds), [selectedRowIds]);

  const switchTab = (tab: string) => {
    clearPinnedRows();
    setActiveTab(tab);
  };

  // Sync with FilterBar's property filter if user changes it from the top FilterBar
  useEffect(() => {
    if (filters.property === 'none') {
      setActiveTab(TAB_UNASSIGNED);
    } else if (filters.property === 'shared') {
      setActiveTab(TAB_ALL);
    } else if (filters.property !== 'all' && properties.some((p) => p.id === filters.property)) {
      setActiveTab(filters.property);
    }
  }, [filters.property, properties]);

  // Ensure activeTab remains valid if a property is hidden/removed
  useEffect(() => {
    if (
      activeTab !== TAB_ALL &&
      activeTab !== TAB_UNASSIGNED &&
      !properties.some((p) => p.id === activeTab)
    ) {
      setActiveTab(properties[0]?.id ?? TAB_ALL);
    }
  }, [activeTab, properties]);

  const focusedProp = useMemo(
    () => properties.find((p) => p.id === activeTab) ?? null,
    [properties, activeTab],
  );

  useEffect(() => {
    useUiStore.getState().setActivePropertyId(focusedProp?.id ?? properties[0]?.id ?? null);
  }, [focusedProp?.id, properties]);

  // Base filtered rows from global search/stage/concern filters (plus sticky pinned rows)
  const baseVisible = useMemo(() => {
    const filtered = filterRowIds(rowIds, doc.rows, { ...filters, property: 'all' }, properties);
    if (pinnedRowIds.length === 0) return filtered;
    const set = new Set(filtered);
    for (const id of pinnedRowIds) {
      if (doc.rows[id]) set.add(id);
    }
    return rowIds.filter((id) => set.has(id));
  }, [rowIds, doc.rows, filters, properties, pinnedRowIds]);

  // Counts per property tab (within base search/filter)
  const tabCounts = useMemo(() => {
    const byProp: Record<string, { total: number; mains: number; alts: number; crossCount: number }> = {};
    for (const p of properties) {
      byProp[p.id] = { total: 0, mains: 0, alts: 0, crossCount: 0 };
    }
    let unassigned = 0;
    for (const id of baseVisible) {
      const r = doc.rows[id];
      if (!r) continue;
      const sides = activeSides(r, properties);
      if (sides.length === 0) {
        unassigned++;
      }
      for (const s of sides) {
        if (!byProp[s]) continue;
        byProp[s].total++;
        if (trackOf(r, s).selectType === 'main') byProp[s].mains++;
        else byProp[s].alts++;
        if (sides.length > 1) byProp[s].crossCount++;
      }
    }
    return { byProp, unassigned, all: baseVisible.length };
  }, [baseVisible, doc.rows, properties]);

  // Rows belonging to the active Property Tab (retaining pinnedRowIds so edited rows don't vanish mid-edit)
  const tabRowIds = useMemo(() => {
    const pinnedSet = new Set(pinnedRowIds);
    if (activeTab === TAB_ALL) return baseVisible;
    if (activeTab === TAB_UNASSIGNED) {
      return baseVisible.filter((id) => {
        if (pinnedSet.has(id)) return true;
        const r = doc.rows[id];
        return r && activeSides(r, properties).length === 0;
      });
    }
    return baseVisible.filter((id) => {
      if (pinnedSet.has(id)) return true;
      const r = doc.rows[id];
      return r && Boolean(r.tracks[activeTab]?.on);
    });
  }, [baseVisible, activeTab, doc.rows, properties, pinnedRowIds]);

  // Helper to get a row's milestone on the current tab
  const rowMilestoneOnTab = useMemo(() => {
    const map: Record<string, MilestoneId> = {};
    for (const id of tabRowIds) {
      const r = doc.rows[id];
      if (!r) continue;
      if (focusedProp) {
        map[id] = currentMilestone(r, focusedProp.id).id;
      } else {
        const sides = activeSides(r, properties);
        if (sides.length === 0) {
          map[id] = 'waiting';
        } else {
          // Pick the primary/first active side's milestone
          const milestones = sides.map((s) => currentMilestone(r, s).id);
          if (milestones.includes('reject')) map[id] = 'reject';
          else map[id] = milestones[0];
        }
      }
    }
    return map;
  }, [tabRowIds, doc.rows, focusedProp, properties]);

  // Milestone counts for the interactive Stage Color Legend Bar
  const milestoneCounts = useMemo(() => {
    const counts: Record<MilestoneId, number> = {
      waiting: 0,
      retouched: 0,
      qc: 0,
      assembled: 0,
      submitted: 0,
      approved: 0,
      reject: 0,
    };
    for (const id of tabRowIds) {
      const m = rowMilestoneOnTab[id] ?? 'waiting';
      counts[m] = (counts[m] ?? 0) + 1;
    }
    return counts;
  }, [tabRowIds, rowMilestoneOnTab]);

  // Apply milestone filter + column sort
  const visible = useMemo(() => {
    const filtered =
      milestoneFilter === 'all'
        ? tabRowIds
        : tabRowIds.filter((id) => rowMilestoneOnTab[id] === milestoneFilter);

    if (sort.key === 'order') return filtered;
    const value = SORT_VALUE[sort.key];
    return [...filtered].sort((a, b) => {
      const va = value(doc.rows[a], properties, focusedProp).trim();
      const vb = value(doc.rows[b], properties, focusedProp).trim();
      if (!va !== !vb) return va ? -1 : 1;
      const cmp = va.localeCompare(vb, undefined, { numeric: true });
      return sort.asc ? cmp : -cmp;
    });
  }, [tabRowIds, milestoneFilter, rowMilestoneOnTab, sort, doc.rows, properties, focusedProp]);

  // Compute all existing slots in the focused property so any row can link to a slot in 1 click
  const slotOptions = useMemo<SlotOption[]>(() => {
    if (!focusedProp) return [];
    const byPos = new Map<string, { mainRowId: string | null; mainLabel: string }>();
    for (const id of doc.rowIds) {
      const r = doc.rows[id];
      if (!r || !r.tracks[focusedProp.id]?.on) continue;
      const t = trackOf(r, focusedProp.id);
      const pos = t.position.trim();
      if (!pos) continue;
      const existing = byPos.get(pos);
      const label = r.shotNum || r.elvisName || 'Shot';
      if (!existing) {
        byPos.set(pos, {
          mainRowId: t.selectType === 'main' ? id : null,
          mainLabel: t.selectType === 'main' ? `Select: ${label}` : label,
        });
      } else if (t.selectType === 'main' && !existing.mainRowId) {
        existing.mainRowId = id;
        existing.mainLabel = `Select: ${label}`;
      }
    }
    return [...byPos.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
      .map(([position, info]) => ({
        position,
        mainRowId: info.mainRowId,
        mainLabel: info.mainLabel,
      }));
  }, [focusedProp, doc.rowIds, doc.rows]);

  // Group visible rows into Spread/Slide slots when on a focused property tab
  const slotGroups = useMemo<SheetSlotGroup[]>(() => {
    if (!focusedProp) return [];
    const byPos = new Map<string, SheetSlotGroup>();
    for (const id of visible) {
      const r = doc.rows[id];
      if (!r) continue;
      const t = trackOf(r, focusedProp.id);
      const pos = t.position.trim();
      let slot = byPos.get(pos);
      if (!slot) {
        slot = { position: pos, mains: [], alts: [] };
        byPos.set(pos, slot);
      }
      if (t.selectType === 'main') {
        slot.mains.push(id);
      } else {
        slot.alts.push(id);
      }
    }
    return [...byPos.values()].sort((a, b) => {
      if (!a.position !== !b.position) return a.position ? -1 : 1;
      return a.position.localeCompare(b.position, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [focusedProp, visible, doc.rows]);

  const stats = useMemo(() => computeStats(doc), [doc]);
  const by = (key: SortKey) => () => setSort((s) => ({ key, asc: s.key === key ? !s.asc : true }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : '');

  // Jump to another property tab when clicking a Cross-Property ("Also On") badge
  const handleJumpToProperty = (targetPropId: string, targetRowId: string) => {
    setActiveTab(targetPropId);
    setMilestoneFilter('all');
    const targetRow = doc.rows[targetRowId];
    if (targetRow) {
      const targetPos = trackOf(targetRow, targetPropId).position.trim();
      setCollapsedSlots((prev) => ({ ...prev, [targetPos]: false }));
      if (trackOf(targetRow, targetPropId).selectType === 'alt') {
        setCollapseAllAlts(false);
      }
    }
    openRow(targetRowId);
    setTimeout(() => {
      const el = document.getElementById(`sheet-row-${targetRowId}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const toggleSlotAlts = (posKey: string) => {
    setCollapsedSlots((prev) => ({ ...prev, [posKey]: !prev[posKey] }));
  };

  // Exact visual row order so Shift+Click range select matches what the user sees on screen.
  const orderedVisible = useMemo(() => {
    if (focusedProp && groupBySlot) {
      return slotGroups.flatMap((slot) => {
        const slotKey = slot.position || '__unplaced__';
        const altsHidden = collapseAllAlts || Boolean(collapsedSlots[slotKey]);
        return altsHidden ? slot.mains : [...slot.mains, ...slot.alts];
      });
    }
    return visible;
  }, [focusedProp, groupBySlot, slotGroups, collapseAllAlts, collapsedSlots, visible]);

  const allVisibleSelected =
    orderedVisible.length > 0 && orderedVisible.every((id) => selectedSet.has(id));

  const handleToggleAllVisible = () => {
    if (allVisibleSelected) clearSelection();
    else selectRows(orderedVisible);
  };

  const handleToggleRowSelect = (rowId: string, shiftKey: boolean) => {
    if (shiftKey && lastSelectedRef.current && lastSelectedRef.current !== rowId) {
      const a = orderedVisible.indexOf(lastSelectedRef.current);
      const b = orderedVisible.indexOf(rowId);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const merged = new Set(selectedRowIds);
        for (let i = lo; i <= hi; i++) merged.add(orderedVisible[i]);
        selectRows([...merged]);
        lastSelectedRef.current = rowId;
        return;
      }
    }
    toggleSelect(rowId);
    lastSelectedRef.current = rowId;
  };

  const toggleSlotSelection = (slotRowIds: string[]) => {
    if (slotRowIds.length === 0) return;
    const allIn = slotRowIds.every((id) => selectedSet.has(id));
    if (allIn) {
      const remove = new Set(slotRowIds);
      selectRows(selectedRowIds.filter((id) => !remove.has(id)));
    } else {
      selectRows([...new Set([...selectedRowIds, ...slotRowIds])]);
    }
  };

  const posLabelSingular = focusedProp
    ? focusedProp.positionLabel.replace(/\s*#$/, '')
    : positionHeading(properties);

  const totalCols = doc.sheet.showThumbnails ? 12 : 11;

  return (
    <div className="view-col">
      <FilterBar shown={visible.length} total={rowIds.length}>
        {rowIds.length > 0 && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => useUiStore.getState().openBulkCleanup()}
            title="Bulk remove shots by import wave, property, unplaced status, or shot # prefix"
          >
            Bulk Clean Up…
          </button>
        )}
        {focusedProp && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => useUiStore.getState().openRenumber({ side: focusedProp.id })}
            title={`Shift ${posLabelSingular.toLowerCase()} numbers (+1, -1, etc.) or close gaps in ${focusedProp.name}`}
          >
            ↕ Shift / Renumber…
          </button>
        )}
        {sort.key !== 'order' && (
          <button className="btn btn-ghost" onClick={() => setSort({ key: 'order', asc: true })}>
            Original order
          </button>
        )}
      </FilterBar>

      {/* Property Focus Tabs + Slot Hierarchy Controls */}
      <div className="sheet-focus-bar no-print">
        <div className="sheet-prop-tabs" role="tablist" aria-label="Property Sheet Tabs">
          {properties.map((prop) => {
            const c = tabCounts.byProp[prop.id] ?? { total: 0, mains: 0, alts: 0, crossCount: 0 };
            const isActive = activeTab === prop.id;
            return (
              <button
                key={prop.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`sheet-prop-tab sheet-prop-tab-2line ${isActive ? 'active' : ''}`}
                style={propertyStyle(prop.color) as CSSProperties}
                onClick={() => switchTab(prop.id)}
              >
                <span className="sheet-tab-top">
                  <span className="sheet-tab-dot" />
                  <span className="sheet-tab-name">{prop.name}</span>
                  <span className="sheet-tab-count">{c.total}</span>
                </span>
                <span className="sheet-tab-roles" title={`${c.mains} Main Selects, ${c.alts} Alts`}>
                  {c.mains} sel · {c.alts} alt{c.alts === 1 ? '' : 's'}
                </span>
              </button>
            );
          })}
          {tabCounts.unassigned > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === TAB_UNASSIGNED}
              className={`sheet-prop-tab sheet-prop-tab-neutral ${activeTab === TAB_UNASSIGNED ? 'active' : ''}`}
              onClick={() => switchTab(TAB_UNASSIGNED)}
            >
              <span className="sheet-tab-name">Unassigned</span>
              <span className="sheet-tab-count">{tabCounts.unassigned}</span>
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === TAB_ALL}
            className={`sheet-prop-tab sheet-prop-tab-neutral ${activeTab === TAB_ALL ? 'active' : ''}`}
            onClick={() => switchTab(TAB_ALL)}
            title="Show all properties stacked in a master list"
          >
            <span className="sheet-tab-name">All / Master List</span>
            <span className="sheet-tab-count">{tabCounts.all}</span>
          </button>
        </div>

        {focusedProp && (
          <div className="sheet-hierarchy-controls">
            <div className="segmented" role="group" aria-label="Sheet grouping">
              <button
                type="button"
                className={groupBySlot ? 'active' : ''}
                onClick={() => setGroupBySlot(true)}
                title={`Group shots by ${posLabelSingular} with Main Select on top and Alts indented below`}
              >
                Group by {posLabelSingular}
              </button>
              <button
                type="button"
                className={!groupBySlot ? 'active' : ''}
                onClick={() => setGroupBySlot(false)}
                title="Show flat list without slot grouping"
              >
                Flat List
              </button>
            </div>
            {groupBySlot && (
              <button
                type="button"
                className={`btn btn-sm ${collapseAllAlts ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setCollapseAllAlts((v) => !v)}
                title="Hide or show all indented Alt rows so you can scan only Main Selects"
              >
                {collapseAllAlts ? 'Show Alts' : 'Selects Only'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Interactive Stage Progress Color Legend Bar */}
      <div className="milestone-legend-bar no-print" role="toolbar" aria-label="Filter by progress step">
        <span className="milestone-legend-label">Status:</span>
        <button
          type="button"
          className={`milestone-filter-chip ${milestoneFilter === 'all' ? 'active' : ''}`}
          onClick={() => setMilestoneFilter('all')}
        >
          All ({tabRowIds.length})
        </button>
        {MILESTONE_ORDER.map((mId) => {
          const meta = MILESTONE_META[mId];
          const count = milestoneCounts[mId] ?? 0;
          const isActive = milestoneFilter === mId;
          return (
            <button
              key={mId}
              type="button"
              className={`milestone-filter-chip ${isActive ? 'active' : ''} ${count === 0 ? 'is-zero' : ''}`}
              style={
                {
                  '--ms-color': meta.color,
                  '--ms-bg': meta.bg,
                  '--ms-text': meta.color,
                  '--ms-border': meta.border,
                } as CSSProperties
              }
              onClick={() => setMilestoneFilter((cur) => (cur === mId ? 'all' : mId))}
              title={`Filter sheet to shots currently at "${meta.label}" (${count})`}
            >
              <span className={`milestone-sq ${mId === 'waiting' ? 'milestone-sq-hollow' : ''}`} />
              <span className="milestone-chip-name">{meta.label}</span>
              <span className="milestone-chip-count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="sheet-scroll">
        <div
          className="sheet-page"
          style={focusedProp ? (propertyStyle(focusedProp.color) as CSSProperties) : undefined}
        >
          <div className="sheet-header">
            <div className="sheet-header-main">
              <div className="sheet-title-row">
                <h1>
                  {focusedProp ? focusedProp.name : 'Production Sheet'}
                </h1>
                {stats.openConcerns > 0 && (
                  <div className="sheet-summary-concerns">{stats.openConcerns} concern{stats.openConcerns === 1 ? '' : 's'}</div>
                )}
              </div>
              <div className="sheet-header-fields">
                <label className="sheet-header-field">
                  <span>Shoot</span>
                  <input
                    value={header.event}
                    placeholder="Title / client"
                    onChange={(e) => setHeader({ event: e.target.value })}
                  />
                </label>
                <label className="sheet-header-field">
                  <span>Lead</span>
                  <input
                    value={header.name}
                    placeholder="Manager / lead"
                    onChange={(e) => setHeader({ name: e.target.value })}
                  />
                </label>
                <label className="sheet-header-field">
                  <span>Date</span>
                  <input
                    value={header.date}
                    placeholder="Date"
                    onChange={(e) => setHeader({ date: e.target.value })}
                  />
                </label>
              </div>
            </div>
            <div className="sheet-summary">
              {(focusedProp ? [focusedProp] : properties).map((prop) => {
                const s = stats.sides[prop.id];
                if (!s) return null;
                return (
                  <div key={prop.id} className="sheet-summary-side">
                    <div className="sheet-summary-top">
                      <strong>{prop.name}</strong>
                      <span className="sheet-summary-pct">
                        {s.complete}/{s.shots} ({pct(s.complete, s.shots)}%)
                      </span>
                      <span className="sheet-summary-roles">
                        {s.mains} sel · {s.alts} alt
                      </span>
                      {s.rejected > 0 && <span className="reject-text">{s.rejected} reject</span>}
                      <span className="sheet-summary-stages">
                        {PIPELINE_STAGES.map((stage) => (
                          <span key={stage} className="sheet-stage-stat">
                            <span
                              className="milestone-sq-inline"
                              style={{ '--ms-color': MILESTONE_META[stage].color } as CSSProperties}
                            />
                            {STAGE_LABELS[stage]} <b>{s.stages[stage].done}/{s.stages[stage].eligible}</b>
                          </span>
                        ))}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <table className="sheet-table">
            <thead>
              <tr>
                <th className="col-check sticky-col sticky-col-1 no-print center">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={orderedVisible.length === 0}
                    onChange={handleToggleAllVisible}
                    title={allVisibleSelected ? 'Deselect all visible shots' : `Select all ${orderedVisible.length} visible shots`}
                    aria-label="Select all visible shots"
                  />
                </th>
                <th className="col-drag sticky-col sticky-col-2 no-print" />
                {doc.sheet.showThumbnails && (
                  <th className="col-photo sticky-col sticky-col-3">Photo</th>
                )}
                <th
                  className={`col-shot sticky-col ${doc.sheet.showThumbnails ? 'sticky-col-4' : 'sticky-col-3-nothumb'} sortable`}
                  onClick={by('shotNum')}
                >
                  Shot #{arrow('shotNum')}
                </th>
                <th className="col-notes">Description</th>
                <th className="col-select">Role</th>
                <th className="col-pos sortable" onClick={by('position')}>
                  {posLabelSingular} #{arrow('position')}
                </th>
                <th className="col-cross-prop">
                  {focusedProp ? 'Also On' : 'Runs in'}
                </th>
                <th className="col-retoucher sortable" onClick={by('retoucher')}>
                  Retoucher{arrow('retoucher')}
                </th>
                <th className="col-pipeline">
                  Status &amp; Pipeline
                </th>
                <th className="col-reject reject-head">Office</th>
                <th className="col-open no-print" />
              </tr>
            </thead>
            <tbody>
              {(() => {
                let runningIndex = 0;
                if (focusedProp && groupBySlot) {
                  return slotGroups.map((slot) => {
                    const slotKey = slot.position || '__unplaced__';
                    const isUnplaced = !slot.position;
                    const altsHidden = collapseAllAlts || Boolean(collapsedSlots[slotKey]);
                    const primaryMainRow = slot.mains[0] ? doc.rows[slot.mains[0]] : null;
                    const slotIds = [...slot.mains, ...slot.alts];
                    const allSlotSelected = slotIds.length > 0 && slotIds.every((id) => selectedSet.has(id));

                    return (
                      <Fragment key={slotKey}>
                        <tr
                          className={`slot-group-row ${isUnplaced ? 'slot-group-row-unplaced' : ''}`}
                        >
                          <td colSpan={totalCols}>
                            <div className="slot-group-bar">
                              <div className="slot-group-left">
                                <span className="slot-group-title">
                                  {isUnplaced
                                    ? `Unplaced Shots — No ${posLabelSingular} # Assigned Yet`
                                    : `${posLabelSingular} ${slot.position}`}
                                </span>
                                <span className="slot-group-badges">
                                  <span
                                    className={`slot-count-pill ${slot.mains.length === 0 ? 'slot-count-warn' : 'slot-count-main'}`}
                                  >
                                    {slot.mains.length} Select{slot.mains.length === 1 ? '' : 's'}
                                  </span>
                                  {slot.alts.length > 0 && (
                                    <span className="slot-count-pill slot-count-alt">
                                      {slot.alts.length} Alt{slot.alts.length === 1 ? '' : 's'}
                                    </span>
                                  )}
                                </span>
                                {primaryMainRow && !isUnplaced && (
                                  <span className="slot-lead-summary">
                                    Lead: <strong>{primaryMainRow.shotNum || primaryMainRow.elvisName}</strong>
                                    {primaryMainRow.notes ? ` — ${primaryMainRow.notes}` : ''}
                                  </span>
                                )}
                              </div>
                              <div className="slot-group-actions no-print">
                                {slotIds.length > 0 && (
                                  <button
                                    type="button"
                                    className={`btn btn-sm slot-bar-btn ${allSlotSelected ? 'btn-primary' : 'btn-ghost'}`}
                                    onClick={() => toggleSlotSelection(slotIds)}
                                    title={`Select or deselect all ${slotIds.length} shot(s) in this slot`}
                                  >
                                    {allSlotSelected ? `✓ Selected (${slotIds.length})` : `Select slot (${slotIds.length})`}
                                  </button>
                                )}
                                {(primaryMainRow || slot.alts[0]) && (
                                  <button
                                    type="button"
                                    className="btn btn-sm slot-bar-btn"
                                    onClick={() =>
                                      duplicateAndPickPhoto(primaryMainRow?.id ?? slot.alts[0], focusedProp.id)
                                    }
                                    title={`Duplicate ${posLabelSingular} ${slot.position || 'shot'} general data as an Alt and choose a replacement photo`}
                                  >
                                    + Add Alt
                                  </button>
                                )}
                                {slot.alts.length > 0 && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-ghost slot-bar-btn"
                                    onClick={() => {
                                      if (collapseAllAlts) {
                                        setCollapseAllAlts(false);
                                      } else {
                                        toggleSlotAlts(slotKey);
                                      }
                                    }}
                                  >
                                    {altsHidden
                                      ? `▸ Show ${slot.alts.length} Alt${slot.alts.length === 1 ? '' : 's'}`
                                      : `▾ Hide ${slot.alts.length} Alt${slot.alts.length === 1 ? '' : 's'}`}
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>

                        {/* Main Selects at the top of the slot */}
                        {slot.mains.map((id) => (
                          <TrackerRow
                            key={id}
                            rowId={id}
                            rowIndex={runningIndex++}
                            focusedProp={focusedProp}
                            roleVariant={isUnplaced ? 'unplaced' : 'main'}
                            slotOptions={slotOptions}
                            onJumpToProperty={handleJumpToProperty}
                            onToggleSelect={handleToggleRowSelect}
                          />
                        ))}

                        {/* Connected Alts indented directly below the Main Select */}
                        {!altsHidden &&
                          slot.alts.map((id) => (
                            <TrackerRow
                              key={id}
                              rowId={id}
                              rowIndex={runningIndex++}
                              focusedProp={focusedProp}
                              roleVariant={isUnplaced ? 'unplaced' : 'alt'}
                              connectedMainRow={primaryMainRow}
                              slotOptions={slotOptions}
                              onJumpToProperty={handleJumpToProperty}
                              onToggleSelect={handleToggleRowSelect}
                            />
                          ))}
                      </Fragment>
                    );
                  });
                }

                return visible.map((id) => {
                  const r = doc.rows[id];
                  const variant =
                    focusedProp && r?.tracks[focusedProp.id]?.on
                      ? trackOf(r, focusedProp.id).selectType === 'main'
                        ? 'main'
                        : 'alt'
                      : undefined;
                  return (
                    <TrackerRow
                      key={id}
                      rowId={id}
                      rowIndex={runningIndex++}
                      focusedProp={focusedProp}
                      roleVariant={variant}
                      slotOptions={slotOptions}
                      onJumpToProperty={handleJumpToProperty}
                      onToggleSelect={handleToggleRowSelect}
                    />
                  );
                });
              })()}
            </tbody>
          </table>
          {visible.length === 0 && (
            <p className="muted center sheet-empty">
              {milestoneFilter !== 'all'
                ? `No shots on this tab are currently at "${MILESTONE_META[milestoneFilter].label}".`
                : 'No shots to show.'}
            </p>
          )}
        </div>
      </div>

      <BatchBar
        activeProp={focusedProp}
        visibleIds={orderedVisible}
        onOpenCleanup={() => useUiStore.getState().openBulkCleanup()}
      />
    </div>
  );
}

/** "Spread # / Slide #" — the position names in use, each once. */
function positionHeading(properties: PropertyDef[]): string {
  const names = [...new Set(properties.map((p) => p.positionLabel.replace(/\s*#$/, '')))];
  return names.length > 3 ? 'Position' : names.join(' / ') || 'Position';
}
