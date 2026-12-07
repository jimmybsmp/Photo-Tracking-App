import {
  LONGSHOT_EXEMPT_STAGES,
  PIPELINE_STAGES,
  REJECT_KINDS,
  REJECT_LABELS,
  STAGE_LABELS,
  parseFieldPath,
  trackOf,
  type PipelineStage,
  type PropertyDef,
  type RejectKind,
  type ShotComment,
  type ShotRow,
  type Side,
  type TrackerDocument,
} from './schema';
import { propertyList } from './properties';
import { getIdentity } from '@/lib/identity';

/**
 * Pure read-only logic over a document — the one place that defines what
 * "complete", "waiting on", and "needs attention" mean, so the overview, the
 * grid, the inspector and the printed sheet can never disagree.
 */

export type { Side };

/** The properties a shot runs in, in the project's order. Hidden properties don't count. */
export function activeSides(row: ShotRow, properties: PropertyDef[]): Side[] {
  return properties.filter((p) => row.tracks[p.id]?.on).map((p) => p.id);
}

/** Runs in more than one property — the crossovers to keep in step. */
export const isShared = (row: ShotRow, properties: PropertyDef[]) => activeSides(row, properties).length > 1;

const ALL_STAGES: readonly PipelineStage[] = PIPELINE_STAGES;
const LONGSHOT_STAGES: readonly PipelineStage[] = PIPELINE_STAGES.filter((s) => !LONGSHOT_EXEMPT_STAGES.includes(s));

/** Stages that apply to this shot. A longshot skips assembled/submitted/approved. */
export function applicableStages(row: ShotRow): PipelineStage[] {
  return (row.shotType !== 'longshot' ? ALL_STAGES : LONGSHOT_STAGES) as PipelineStage[];
}

/** Every applicable stage done, and not sent back — a shot on a reject is never complete. */
export function isSideComplete(row: ShotRow, side: Side): boolean {
  return rejectsOf(row, side).length === 0 && applicableStages(row).every((stage) => trackOf(row, side).pipeline[stage]);
}

/** Complete when every applicable stage is done on every active property. */
export function isRowComplete(row: ShotRow, properties: PropertyDef[]): boolean {
  const sides = activeSides(row, properties);
  return sides.length > 0 && sides.every((side) => isSideComplete(row, side));
}

/** The first applicable stage not yet done on this property — what it's waiting on. */
export function nextStage(row: ShotRow, side: Side): PipelineStage | null {
  return applicableStages(row).find((stage) => !trackOf(row, side).pipeline[stage]) ?? null;
}

/** Checklist progress for numbered QC markup items on a property track. */
export function qcMarkupProgress(
  row: ShotRow,
  side: Side,
): { total: number; fixed: number; allFixed: boolean; readyForRecheck: boolean } {
  const t = trackOf(row, side);
  const total = t.qcMarkupItems.length;
  let fixed = 0;
  for (let i = 0; i < total; i++) {
    if (t.qcMarkupItems[i].fixed) fixed++;
  }
  return {
    total,
    fixed,
    allFixed: total > 0 && fixed === total,
    readyForRecheck: Boolean(t.qcReject && t.qcReadyForRecheck),
  };
}

/** Plain-language status for one property: "Waiting on QC", "Complete". */
export function sideStatusLabel(row: ShotRow, side: Side): string {
  const rejects = rejectsOf(row, side);
  if (rejects.length) {
    const t = trackOf(row, side);
    if (t.qcReject && t.qcReadyForRecheck && !t.officeReject) {
      return 'Ready for Re-QC';
    }
    return rejectLabel(rejects);
  }
  const next = nextStage(row, side);
  return next ? `Waiting on ${STAGE_LABELS[next]}` : 'Complete';
}

export type MilestoneId = 'waiting' | 'retouched' | 'qc' | 'assembled' | 'submitted' | 'approved' | 'reject';

export interface MilestoneInfo {
  id: MilestoneId;
  label: string;
  shortLabel: string;
  color: string;
  bg: string;
  border: string;
}

export const MILESTONE_ORDER: readonly MilestoneId[] = [
  'waiting',
  'retouched',
  'qc',
  'assembled',
  'submitted',
  'approved',
  'reject',
];

export const MILESTONE_META: Record<MilestoneId, MilestoneInfo> = {
  waiting: {
    id: 'waiting',
    label: 'Waiting on Retouch',
    shortLabel: 'Waiting',
    color: '#94a3b8',
    bg: '#181c22',
    border: '#2d3542',
  },
  retouched: {
    id: 'retouched',
    label: 'Retouched',
    shortLabel: 'Retouched',
    color: '#38bdf8',
    bg: '#112233',
    border: '#1e4263',
  },
  qc: {
    id: 'qc',
    label: 'QC OK',
    shortLabel: 'QC OK',
    color: '#a78bfa',
    bg: '#1d1833',
    border: '#3b2f66',
  },
  assembled: {
    id: 'assembled',
    label: 'Assembled',
    shortLabel: 'Assembled',
    color: '#2dd4bf',
    bg: '#0f2928',
    border: '#1d524e',
  },
  submitted: {
    id: 'submitted',
    label: 'Submitted',
    shortLabel: 'Submitted',
    color: '#fb923c',
    bg: '#2a1c12',
    border: '#57361c',
  },
  approved: {
    id: 'approved',
    label: 'Approved',
    shortLabel: 'Approved',
    color: '#4ade80',
    bg: '#11281b',
    border: '#1f5135',
  },
  reject: {
    id: 'reject',
    label: 'On Reject',
    shortLabel: 'Reject',
    color: '#f87171',
    bg: '#2c1518',
    border: '#5c262c',
  },
};

/**
 * The current progress step color-code for a shot on a property:
 * - If on QC or Office reject -> 'reject' (with specific shortLabel: 'QC Reject', 'Ready Re-QC', or 'Off. Reject')
 * - Otherwise the highest applicable pipeline stage marked done ('approved' -> 'submitted' -> 'assembled' -> 'qc' -> 'retouched')
 * - If none marked done -> 'waiting'
 */
export function currentMilestone(row: ShotRow, side: Side): MilestoneInfo {
  const rejects = rejectsOf(row, side);
  if (rejects.length > 0) {
    const t = trackOf(row, side);
    if (t.qcReject && t.qcReadyForRecheck && !t.officeReject) {
      return {
        id: 'reject',
        label: 'Fixes Ready for Print Re-QC',
        shortLabel: 'Ready Re-QC',
        color: '#fbbf24',
        bg: '#292011',
        border: '#5c4519',
      };
    }
    const { total, fixed } = qcMarkupProgress(row, side);
    const shortLabel =
      t.qcReject && t.officeReject
        ? 'QC + Off Rej'
        : t.qcReject
          ? total > 0
            ? `QC Rej (${fixed}/${total})`
            : 'QC Reject'
          : 'Off. Reject';
    return {
      ...MILESTONE_META.reject,
      label: rejectLabel(rejects),
      shortLabel,
    };
  }
  const stages = applicableStages(row);
  const pipeline = trackOf(row, side).pipeline;
  for (let i = stages.length - 1; i >= 0; i--) {
    const st = stages[i];
    if (pipeline[st]) {
      return MILESTONE_META[st];
    }
  }
  return MILESTONE_META.waiting;
}

/* ------------------------------------------------------------------ *
 * Rejects
 * ------------------------------------------------------------------ */

/** The rejects a property's track is on — QC, office, both, or none. */
export function rejectsOf(row: ShotRow, side: Side): RejectKind[] {
  const track = trackOf(row, side);
  return REJECT_KINDS.filter((kind) => track[kind]);
}

/** "QC reject", "Office reject", or "QC + office reject". */
export const rejectLabel = (kinds: RejectKind[]) =>
  kinds.length > 1 ? 'QC + office reject' : kinds.length ? REJECT_LABELS[kinds[0]] : '';

/** On a reject in any property it runs in. */
export const isRejected = (row: ShotRow, properties: PropertyDef[]) =>
  activeSides(row, properties).some((side) => rejectsOf(row, side).length > 0);

/** How many applicable stages are done, for a small progress bar. */
export function sideProgress(row: ShotRow, side: Side): { done: number; total: number } {
  const stages = applicableStages(row);
  const pipeline = trackOf(row, side).pipeline;
  let done = 0;
  for (let i = 0; i < stages.length; i++) {
    if (pipeline[stages[i]]) done++;
  }
  return { done, total: stages.length };
}

/** Retouched but not yet QC'd — the bottleneck worth flagging. */
export function isStalled(row: ShotRow, side: Side): boolean {
  const t = trackOf(row, side);
  return t.pipeline.retouched && !t.pipeline.qc;
}

/* ------------------------------------------------------------------ *
 * Comments
 * ------------------------------------------------------------------ */

/** Top-level comments, oldest first, each with its replies (O(C) single pass). */
export function commentThreads(row: ShotRow): Array<{ comment: ShotComment; replies: ShotComment[] }> {
  const all = Object.values(row.comments).sort((a, b) => a.at - b.at);
  const tops: Array<{ comment: ShotComment; replies: ShotComment[] }> = [];
  const byParent = new Map<string, ShotComment[]>();

  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    if (!c.replyTo || !row.comments[c.replyTo]) {
      const replies: ShotComment[] = [];
      byParent.set(c.id, replies);
      tops.push({ comment: c, replies });
    }
  }
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    if (c.replyTo && row.comments[c.replyTo]) {
      byParent.get(c.replyTo)?.push(c);
    }
  }
  return tops;
}

/** Concerns still waiting on someone. */
export function openConcerns(row: ShotRow): ShotComment[] {
  const out: ShotComment[] = [];
  for (const id in row.comments) {
    const c = row.comments[id];
    if (c.kind === 'concern' && !c.replyTo && !c.resolved) out.push(c);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Dashboard numbers
 * ------------------------------------------------------------------ */

export interface StageCount {
  done: number;
  eligible: number;
}

export interface SideStats {
  shots: number;
  complete: number;
  stalled: number;
  /** Shots on a QC or office reject here. */
  rejected: number;
  /** Main selects vs alt shots in this property. */
  mains: number;
  alts: number;
  stages: Record<PipelineStage, StageCount>;
  /** How many shots are currently waiting on each stage. */
  waiting: Record<PipelineStage, number>;
}

export interface DocStats {
  total: number;
  complete: number;
  /** Shots running in more than one property. */
  shared: number;
  unassignedUsage: number;
  openConcerns: number;
  /** Shots on a reject in any property they run in. */
  rejected: number;
  /** Per property id, for every property in use. */
  sides: Record<Side, SideStats>;
}

function emptySideStats(): SideStats {
  const stages = {} as Record<PipelineStage, StageCount>;
  const waiting = {} as Record<PipelineStage, number>;
  for (const s of PIPELINE_STAGES) {
    stages[s] = { done: 0, eligible: 0 };
    waiting[s] = 0;
  }
  return { shots: 0, complete: 0, stalled: 0, rejected: 0, mains: 0, alts: 0, stages, waiting };
}

export function computeStats(doc: TrackerDocument): DocStats {
  const properties = propertyList(doc.properties);
  const stats: DocStats = {
    total: 0,
    complete: 0,
    shared: 0,
    unassignedUsage: 0,
    openConcerns: 0,
    rejected: 0,
    sides: Object.fromEntries(properties.map((p) => [p.id, emptySideStats()])),
  };

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    stats.total++;
    const sides = activeSides(row, properties);
    if (sides.length > 1) stats.shared++;
    if (sides.length === 0) stats.unassignedUsage++;
    stats.openConcerns += openConcerns(row).length;

    const applicable = applicableStages(row);
    let rowComplete = sides.length > 0;
    let rowRejected = false;

    for (const side of sides) {
      const s = stats.sides[side];
      const track = trackOf(row, side);
      s.shots++;
      if (track.selectType === 'alt') s.alts++;
      else s.mains++;

      let next: PipelineStage | null = null;
      for (const stage of applicable) {
        s.stages[stage].eligible++;
        if (track.pipeline[stage]) {
          s.stages[stage].done++;
        } else if (!next) {
          next = stage;
        }
      }
      if (next) s.waiting[next]++;
      const sideRejected = track.qcReject || track.officeReject;
      const sideComplete = !sideRejected && next === null;
      if (sideComplete) s.complete++;
      else rowComplete = false;
      if (track.pipeline.retouched && !track.pipeline.qc) s.stalled++;
      if (sideRejected) {
        s.rejected++;
        rowRejected = true;
      }
    }
    if (rowComplete) stats.complete++;
    if (rowRejected) stats.rejected++;
  }
  return stats;
}

/** Something on a shot that someone should act on. */
export interface AttentionItem {
  rowId: string;
  kind: 'reject' | 'concern' | 'stalled' | 'no-usage' | 'no-retoucher';
  side: Side | null;
  text: string;
  /** For sorting: concerns first, then oldest. */
  at: number;
}

export function attentionItems(doc: TrackerDocument): AttentionItem[] {
  const properties = propertyList(doc.properties);
  const items: AttentionItem[] = [];
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    for (const c of openConcerns(row)) {
      items.push({ rowId: id, kind: 'concern', side: c.side, text: `${c.author || 'Someone'}: ${c.text}`, at: c.at });
    }
    const sides = activeSides(row, properties);
    if (sides.length === 0) {
      items.push({ rowId: id, kind: 'no-usage', side: null, text: 'Not assigned to any property', at: 0 });
    }
    for (const side of sides) {
      const name = doc.properties[side]?.name ?? side;
      const rejects = rejectsOf(row, side);
      if (rejects.length) {
        const t = trackOf(row, side);
        const { total, fixed, readyForRecheck } = qcMarkupProgress(row, side);
        const markupTag = readyForRecheck
          ? `Ready for Print Re-QC (${fixed}/${total} fixed)`
          : total > 0
            ? `${fixed}/${total} points fixed`
            : '';
        const notes = [
          markupTag,
          t.qcReject && t.qcRejectNotes.trim(),
          t.officeReject && t.officeRejectNotes.trim(),
        ]
          .filter(Boolean)
          .join(' · ');
        const at = Math.max(...rejects.map((kind) => row.fieldTimes[`${side}.${kind}`]?.t ?? 0));
        items.push({
          rowId: id,
          kind: 'reject',
          side,
          text: `${name}: ${rejectLabel(rejects)}${notes ? ` — ${notes}` : ''}`,
          at,
        });
      }
      if (isStalled(row, side)) {
        items.push({ rowId: id, kind: 'stalled', side, text: `${name}: retouched, waiting on QC`, at: 0 });
      }
      if (!trackOf(row, side).retoucher.trim() && nextStage(row, side) === 'retouched') {
        items.push({ rowId: id, kind: 'no-retoucher', side, text: `${name}: no retoucher assigned`, at: 0 });
      }
    }
  }
  const order = { reject: 0, concern: 1, stalled: 2, 'no-retoucher': 3, 'no-usage': 4 };
  return items.sort((a, b) => order[a.kind] - order[b.kind] || a.at - b.at);
}

export interface Workload {
  retoucher: string;
  assigned: number;
  remaining: number;
}

/** Per retoucher: placements assigned, and how many still aren't retouched. */
export function retoucherWorkload(doc: TrackerDocument): Workload[] {
  const properties = propertyList(doc.properties);
  const map = new Map<string, Workload>();
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    for (const side of activeSides(row, properties)) {
      const name = trackOf(row, side).retoucher.trim();
      if (!name) continue;
      const key = name.toUpperCase();
      const w = map.get(key) ?? { retoucher: name, assigned: 0, remaining: 0 };
      w.assigned++;
      if (!trackOf(row, side).pipeline.retouched) w.remaining++;
      map.set(key, w);
    }
  }
  return [...map.values()].sort((a, b) => b.remaining - a.remaining || a.retoucher.localeCompare(b.retoucher));
}

export interface ActivityEntry {
  rowId: string;
  at: number;
  who: string;
  text: string;
}

const FIELD_LABELS: Partial<Record<string, string>> = {
  shotNum: 'shot number',
  shotType: 'shot type',
  notes: 'description',
  imageHash: 'photo',
};

/**
 * The most recent change to each field, newest first — what each person last
 * did, derived from the edit stamps rather than a separate log, so it is
 * exactly as current as the data and travels between sites with it.
 *
 * Iterates only `row.fieldTimes` keys rather than generating every possible
 * track field path per row.
 */
export function recentActivity(doc: TrackerDocument, limit = 25): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  const nameOf = (side: Side) => doc.properties[side]?.short ?? side.toUpperCase();
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    const shot = row.shotNum || row.elvisName || 'a shot';
    for (const path in row.fieldTimes) {
      const stamp = row.fieldTimes[path];
      if (!stamp || !stamp.u) continue;
      const parsed = parseFieldPath(path);
      if (!parsed) continue;
      const track = 'side' in parsed ? trackOf(row, parsed.side) : null;
      let text: string;
      if ('side' in parsed && track) {
        const tag = nameOf(parsed.side);
        if (parsed.field.startsWith('pipeline.')) {
          const stage = parsed.field.slice(9) as PipelineStage;
          text = `${track.pipeline[stage] ? 'marked' : 'unmarked'} ${STAGE_LABELS[stage]} on ${shot} (${tag})`;
        } else if (parsed.field === 'retoucher') {
          text = `assigned ${track.retoucher || 'no one'} to retouch ${shot} (${tag})`;
        } else if (parsed.field === 'qcReject' || parsed.field === 'officeReject') {
          text = `${track[parsed.field] ? 'put' : 'cleared'} ${shot} ${track[parsed.field] ? 'on' : 'from'} ${REJECT_LABELS[parsed.field]} (${tag})`;
        } else if (parsed.field === 'qcRejectNotes' && track.qcRejectNotes.trim()) {
          text = `added QC reject points on ${shot} (${tag})`;
        } else if (parsed.field === 'qcMarkupItems' && track.qcMarkupItems.length > 0) {
          const fixedCount = track.qcMarkupItems.filter((item) => item.fixed).length;
          text = `updated QC markup (${fixedCount}/${track.qcMarkupItems.length} fixed) on ${shot} (${tag})`;
        } else if (parsed.field === 'qcReadyForRecheck' && track.qcReadyForRecheck) {
          text = `marked fixes ready for print Re-QC on ${shot} (${tag})`;
        } else if (parsed.field === 'qcRejectRefHash' && track.qcRejectRefHash) {
          text = `uploaded QC reject reference JPEG on ${shot} (${tag})`;
        } else if (parsed.field === 'officeRejectNotes' && track.officeRejectNotes.trim()) {
          text = `added office reject notes on ${shot} (${tag})`;
        } else if (parsed.field === 'on') {
          text = `${track.on ? 'added' : 'took'} ${shot} ${track.on ? 'to' : 'out of'} ${doc.properties[parsed.side]?.name ?? tag}`;
        } else continue;
      } else if (path === 'elvisAssetId') {
        text = row.elvisAssetId ? `linked ${shot} to ${row.elvisName || 'its asset'} in Elvis` : `unlinked ${shot} from Elvis`;
      } else if (path === 'imageHash' && stamp.d === 'elvis') {
        text = `has a new version of ${shot}`;
      } else if (FIELD_LABELS[path]) {
        text = `changed the ${FIELD_LABELS[path]} of ${shot}`;
      } else continue;
      entries.push({ rowId: id, at: stamp.t, who: stamp.u, text });
    }
    for (const cid in row.comments) {
      const c = row.comments[cid];
      entries.push({
        rowId: id,
        at: c.at,
        who: c.author,
        text: `${c.replyTo ? 'replied on' : c.kind === 'concern' ? 'raised a concern on' : 'commented on'} ${shot}`,
      });
      if (c.resolvedAt && c.resolvedBy) {
        entries.push({ rowId: id, at: c.resolvedAt, who: c.resolvedBy, text: `${c.resolved ? 'resolved' : 'reopened'} a concern on ${shot}` });
      }
    }
  }
  return entries.sort((a, b) => b.at - a.at).slice(0, limit);
}

/**
 * All known production staff / retouchers in the project:
 * 1. Anyone who signed in as Production Staff (`doc.staffRoster` + local identity if `role === 'staff'`)
 * 2. Any retoucher name already assigned on any shot track
 * Deduplicated case-insensitively and sorted naturally.
 */
export function knownRetouchers(
  doc: TrackerDocument,
  currentIdentity: { name: string; role: string } | null = getIdentity(),
): string[] {
  const byKey = new Map<string, string>();
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, trimmed);
  };

  if (currentIdentity?.role === 'staff') {
    add(currentIdentity.name);
  }
  if (Array.isArray(doc.staffRoster)) {
    for (const name of doc.staffRoster) add(name);
  }
  const properties = propertyList(doc.properties);
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    for (const side of activeSides(row, properties)) {
      add(trackOf(row, side).retoucher);
    }
    for (const c of Object.values(row.comments)) {
      if (c.role === 'staff') add(c.author);
    }
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/** Check whether a track's retoucher matches a retoucher filter ('all', 'mine', 'unassigned', or a specific name). */
export function trackMatchesRetoucher(
  retoucherValue: string,
  filterValue: string,
  myName: string = getIdentity()?.name ?? '',
): boolean {
  if (!filterValue || filterValue === 'all') return true;
  const trimmed = retoucherValue.trim();
  if (filterValue === 'unassigned') return trimmed.length === 0;
  if (filterValue === 'mine') {
    const me = myName.trim().toLowerCase();
    if (!me) return false;
    return trimmed.toLowerCase() === me;
  }
  return trimmed.toLowerCase() === filterValue.trim().toLowerCase();
}

/* ------------------------------------------------------------------ *
 * Filters
 * ------------------------------------------------------------------ */

export interface Filters {
  /** A property id, or every shot, shots in more than one, or shots in none. */
  property: 'all' | 'shared' | 'none' | Side;
  shotType: 'all' | 'longshot' | 'closeup' | 'unassigned';
  select: 'all' | 'main' | 'alt';
  /** Show only shots waiting on this stage (on whichever property is filtered). */
  waitingOn: 'all' | PipelineStage | 'complete';
  attention: 'all' | 'rejected' | 'concerns' | 'any';
  /** Filter by assigned retoucher: 'all', 'mine' (signed-in staff), 'unassigned', or a specific retoucher name. */
  retoucher: 'all' | 'mine' | 'unassigned' | string;
  search: string;
}

export const defaultFilters: Filters = {
  property: 'all',
  shotType: 'all',
  select: 'all',
  waitingOn: 'all',
  attention: 'all',
  retoucher: 'all',
  search: '',
};

export function filtersActive(f: Filters): boolean {
  return (Object.keys(defaultFilters) as Array<keyof Filters>).some((k) => f[k] !== defaultFilters[k]);
}

const GROUP_FILTERS = ['all', 'shared', 'none'];

function rowMatchesSearch(row: ShotRow, needle: string): boolean {
  if (
    row.shotNum.toLowerCase().includes(needle) ||
    row.elvisName.toLowerCase().includes(needle) ||
    row.elvisPath.toLowerCase().includes(needle) ||
    row.notes.toLowerCase().includes(needle)
  ) {
    return true;
  }
  for (const side in row.tracks) {
    const t = row.tracks[side];
    if (
      t.retoucher.toLowerCase().includes(needle) ||
      t.position.toLowerCase().includes(needle) ||
      t.qcRejectNotes.toLowerCase().includes(needle) ||
      t.officeRejectNotes.toLowerCase().includes(needle) ||
      t.qcMarkupItems.some((item) => item.note.toLowerCase().includes(needle))
    ) {
      return true;
    }
  }
  for (const cid in row.comments) {
    if (row.comments[cid].text.toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function matchesFilters(row: ShotRow, f: Filters, properties: PropertyDef[], precomputedNeedle?: string): boolean {
  const active = activeSides(row, properties);
  // A filter on a property that has since been hidden filters nothing.
  const one = !GROUP_FILTERS.includes(f.property) && properties.some((p) => p.id === f.property) ? f.property : null;
  if (one && !active.includes(one)) return false;
  if (f.property === 'shared' && active.length < 2) return false;
  if (f.property === 'none' && active.length > 0) return false;
  if (f.shotType !== 'all' && row.shotType !== f.shotType) return false;

  // Stage, select, and retoucher filters look at the property being filtered on,
  // or at any live property when none is chosen.
  const sides = one ? [one] : active;

  if (f.select !== 'all' && !sides.some((side) => trackOf(row, side).selectType === f.select)) return false;

  if (f.retoucher && f.retoucher !== 'all') {
    const myName = getIdentity()?.name ?? '';
    if (sides.length === 0) {
      if (f.retoucher !== 'unassigned') return false;
    } else if (!sides.some((side) => trackMatchesRetoucher(trackOf(row, side).retoucher, f.retoucher, myName))) {
      return false;
    }
  }

  if (f.waitingOn !== 'all') {
    if (sides.length === 0) return false;
    const match =
      f.waitingOn === 'complete'
        ? sides.every((side) => isSideComplete(row, side))
        : sides.some((side) => nextStage(row, side) === f.waitingOn);
    if (!match) return false;
  }

  if (f.attention === 'concerns' && openConcerns(row).length === 0) return false;
  if (f.attention === 'rejected' && !sides.some((side) => rejectsOf(row, side).length > 0)) return false;
  if (f.attention === 'any') {
    const flagged =
      openConcerns(row).length > 0 ||
      active.length === 0 ||
      isRejected(row, properties) ||
      active.some((side) => isStalled(row, side) || (!trackOf(row, side).retoucher.trim() && !trackOf(row, side).pipeline.retouched));
    if (!flagged) return false;
  }

  const needle = precomputedNeedle !== undefined ? precomputedNeedle : f.search.trim().toLowerCase();
  if (needle && !rowMatchesSearch(row, needle)) return false;

  return true;
}

/** Filter a list of rowIds in one pass with pre-lowercased search needle. */
export function filterRowIds(rowIds: string[], rows: Record<string, ShotRow>, f: Filters, properties: PropertyDef[]): string[] {
  const needle = f.search.trim().toLowerCase();
  const out: string[] = [];
  for (let i = 0; i < rowIds.length; i++) {
    const id = rowIds[i];
    const row = rows[id];
    if (row && matchesFilters(row, f, properties, needle)) out.push(id);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Layout — selects and alts, slot by slot
 * ------------------------------------------------------------------ */

export interface LayoutSlot {
  /** The spread / slide / page as typed; '' for shots not placed yet. */
  position: string;
  /** Main selects for this slot, in shot order. */
  mains: string[];
  /** Alts for this slot, in shot order. */
  alts: string[];
}

/**
 * One property's layout: every shot running in it, grouped by its position
 * there — spread 1, 2, 3… in natural order ("2" before "10"), each with its
 * main selects and its alts — and shots without a position last.
 * Optionally filtered by retoucher ('all', 'mine', 'unassigned', or a staff name).
 */
export function layoutSlots(doc: TrackerDocument, side: Side, retoucherFilter: string = 'all'): LayoutSlot[] {
  const slots = new Map<string, LayoutSlot>();
  const myName = getIdentity()?.name ?? '';
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    const track = row?.tracks[side];
    if (!track?.on) continue;
    if (retoucherFilter && retoucherFilter !== 'all') {
      if (!trackMatchesRetoucher(track.retoucher, retoucherFilter, myName)) continue;
    }
    const position = track.position.trim();
    const key = position.toLowerCase();
    let slot = slots.get(key);
    if (!slot) slots.set(key, (slot = { position, mains: [], alts: [] }));
    (track.selectType === 'alt' ? slot.alts : slot.mains).push(id);
  }
  return [...slots.values()].sort((a, b) => {
    if (!a.position !== !b.position) return a.position ? -1 : 1;
    return a.position.localeCompare(b.position, undefined, { numeric: true, sensitivity: 'base' });
  });
}

