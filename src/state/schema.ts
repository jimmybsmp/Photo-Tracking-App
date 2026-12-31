import { newId } from '@/lib/compat';

/**
 * Project document schema and the load-time migration path.
 *
 * The unit of work is a shot: one frame that may run in any of the project's
 * properties — the magazine, a press release, anything added — and often in
 * several. Each property is tracked on its own track, every stage, retouching
 * included, because a magazine image is printed far larger than anything
 * online and usually gets its own CMYK colour work and detail retouching.
 * Each track's `on` decides whether the shot runs there and the UI hides the
 * rest, but a hidden track's data is never discarded — taking a shot out of a
 * property and back must not lose work.
 *
 * Version 2 changes, all handled by `migrate()`:
 *   - Edit stamps carry the person's name, so every stage shows who marked it.
 *   - Each shot carries a comment thread: concerns (which stay open until
 *     someone resolves them) and notes, with replies.
 *   - Shots pulled from Elvis get a row id derived from the asset id, so every
 *     site that pulls the same asset agrees on which row it is.
 *
 * Version 3: Elvis stops scanning folders. A project is shared through one
 * tracking file whose path belongs to the project (`elvisFile`), and each
 * shot is linked to its Elvis asset by hand, by the retoucher, once it's in
 * Elvis. `elvisPreviews` remembers which version of each linked asset's
 * preview this copy holds, so a new version in Elvis is fetched once.
 * The v2 `elvisLinked` flag (a folder query linked to the project) has no
 * meaning any more and is dropped.
 */

/*
 * Version 4: properties are the project's own list (`doc.properties`) —
 * Magazine and Press release to start, and any others someone adds. A shot
 * has one track per property (`row.tracks`), each with its own `on` switch,
 * replacing the fixed `mag`/`pr` pair and the single `usage` field. Field
 * paths keep the v2 shape (`mag.position`, `mag.pipeline.qc`), so every
 * stored stamp stays valid; `usage` becomes `mag.on` / `pr.on`.
 */

/*
 * Version 5: each track can be on a QC reject and/or an office reject
 * (`qcReject`, `officeReject`). Additive — a v4 track reads as not rejected.
 */

/*
 * Version 6: each track can carry a `crop` — how its photo is framed on the
 * Layout page (a focus point and a zoom). Additive: no crop shows the whole
 * frame, centred. It frames the picture only; the stored photo is untouched.
 */

/*
 * Version 7: each track carries `qcMarkupItems` (numbered vector drawings/pins
 * on the photo linked to checkable reject notes) and `qcReadyForRecheck`
 * (flagged by the retoucher once all reject items are fixed and the new
 * version is uploaded for physical print recheck).
 */

/*
 * Version 8: `slotTemplates` stores an optional page/spread mockup background
 * image (`imageHash` into `doc.assets`) and user-defined replaceable photo box
 * (`box`: x, y, w, h percentages) per `(propertyId, position)` slot, stamped
 * with `t` so page previews merge across sites via deltas and Elvis.
 */

export const SCHEMA_VERSION = 8;

/* ------------------------------------------------------------------ *
 * Pipeline
 * ------------------------------------------------------------------ */

/** The five stages a placement moves through, in order. */
export const PIPELINE_STAGES = ['retouched', 'qc', 'assembled', 'submitted', 'approved'] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const STAGE_LABELS: Record<PipelineStage, string> = {
  retouched: 'Retouched',
  qc: 'QC OK',
  assembled: 'Assembled',
  submitted: 'Submitted',
  approved: 'Approved',
};

export type Pipeline = Record<PipelineStage, boolean>;

export function emptyPipeline(): Pipeline {
  return { retouched: false, qc: false, assembled: false, submitted: false, approved: false };
}

/** Read a stage value from anywhere — a boolean, a string from Elvis, or junk. */
export function normalizeStage(value: unknown): boolean {
  return value === true || value === 'true' || value === 'TRUE' || value === 'YES' || value === 'yes' || value === '1' || value === 1;
}

/**
 * Stages a longshot doesn't go through: a wide establishing frame runs as
 * itself and is never assembled, submitted or approved as a unit. For a
 * longshot these three are hidden and left out of every progress count —
 * hidden, not reset: a value stored before the shot type changed survives.
 */
export const LONGSHOT_EXEMPT_STAGES: PipelineStage[] = ['assembled', 'submitted', 'approved'];

export type ShotType = 'unassigned' | 'longshot' | 'closeup';
export type SelectType = 'main' | 'alt';
/** A property's id — `mag` and `pr` for the two every project starts with. */
export type Side = string;

export type QcMarkupTool = 'pin' | 'circle' | 'rect' | 'arrow' | 'pen';

export interface QcStroke {
  tool: QcMarkupTool;
  color: string;
  /** Stroke thickness in 1000x1000 SVG units (e.g. 1.2 = XS, 2.0 = S, 3.2 = M, 5.0 = L). */
  width?: number;
  /** Normalized [x, y] coordinates in 0..1 image space. */
  points: Array<[number, number]>;
}

export interface QcMarkupItem {
  id: string;
  /** 1-based callout number (#1, #2, #3...) shown on the photo and in the checklist. */
  number: number;
  /** Clear written instruction from QC for this numbered mark. */
  note: string;
  /** Vector strokes/pins drawn on the photo for this item. */
  strokes: QcStroke[];
  /** Normalized [x, y] in 0..1 where the #N badge sits on the photo. */
  anchor: [number, number];
  /** Point / badge scale multiplier (0.6 = XS, 0.8 = S, 1.0 = M, 1.25 = L). */
  scale?: number;
  /** Checked off by the retoucher once fixed. */
  fixed: boolean;
  fixedBy?: string;
  fixedAt?: number;
  createdAt: number;
  createdBy?: string;
}

const VALID_MARKUP_TOOLS: readonly QcMarkupTool[] = ['pin', 'circle', 'rect', 'arrow', 'pen'];

function clamp01(v: unknown, fallback = 0.5): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, Math.round(n * 10000) / 10000)) : fallback;
}

export function normalizeQcMarkupItems(raw: unknown): QcMarkupItem[] {
  if (!Array.isArray(raw)) return [];
  const out: QcMarkupItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<QcMarkupItem>;
    const rawStrokes = Array.isArray(r.strokes) ? r.strokes : [];
    const strokes: QcStroke[] = [];
    for (const s of rawStrokes) {
      if (!s || typeof s !== 'object') continue;
      const st = s as Partial<QcStroke>;
      const tool: QcMarkupTool = VALID_MARKUP_TOOLS.includes(st.tool as QcMarkupTool)
        ? (st.tool as QcMarkupTool)
        : 'circle';
      const color = typeof st.color === 'string' && st.color.trim() ? st.color.trim() : '#ef4444';
      const rawW = Number(st.width);
      const width = Number.isFinite(rawW) && rawW > 0 ? Math.min(16, Math.max(0.5, Math.round(rawW * 100) / 100)) : undefined;
      const pts: Array<[number, number]> = [];
      if (Array.isArray(st.points)) {
        for (const pt of st.points) {
          if (Array.isArray(pt) && pt.length >= 2) {
            pts.push([clamp01(pt[0]), clamp01(pt[1])]);
          }
        }
      }
      if (pts.length > 0) strokes.push({ tool, color, ...(width !== undefined ? { width } : {}), points: pts });
    }
    const anchorRaw = Array.isArray(r.anchor) && r.anchor.length >= 2 ? r.anchor : strokes[0]?.points[0] ?? [0.5, 0.5];
    const anchor: [number, number] = [clamp01(anchorRaw[0]), clamp01(anchorRaw[1])];
    const rawScale = Number(r.scale);
    const scale =
      Number.isFinite(rawScale) && rawScale > 0
        ? Math.min(2.5, Math.max(0.35, Math.round(rawScale * 100) / 100))
        : undefined;
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : newId(),
      number: Number.isFinite(Number(r.number)) && Number(r.number) > 0 ? Math.round(Number(r.number)) : out.length + 1,
      note: String(r.note ?? ''),
      strokes,
      anchor,
      ...(scale !== undefined ? { scale } : {}),
      fixed: normalizeStage(r.fixed),
      fixedBy: typeof r.fixedBy === 'string' && r.fixedBy ? r.fixedBy : undefined,
      fixedAt: Number.isFinite(Number(r.fixedAt)) && Number(r.fixedAt) > 0 ? Number(r.fixedAt) : undefined,
      createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : 0,
      createdBy: typeof r.createdBy === 'string' && r.createdBy ? r.createdBy : undefined,
    });
  }
  return out;
}

export interface RejectRoundEntry {
  id: string;
  /** Epoch ms when this rejection round started. */
  at: number;
  /** Whether this round was triggered by QC reject or Office reject. */
  kind: 'qc' | 'office';
  /** Reviewer who triggered the reject (e.g. QC lead or Executive). */
  by: string;
  /** Retoucher assigned on the track at the time of this reject. */
  retoucher: string;
  /** Combined summary of reject notes / markup instructions in this round. */
  notes: string;
  /** Number of markup pins in this round (for QC rejects). */
  itemCount: number;
}

export function normalizeRejectHistory(raw: unknown): RejectRoundEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RejectRoundEntry[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<RejectRoundEntry>;
    const kind: 'qc' | 'office' = r.kind === 'office' ? 'office' : 'qc';
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : newId(),
      at: Number.isFinite(Number(r.at)) ? Number(r.at) : 0,
      kind,
      by: typeof r.by === 'string' ? r.by.trim() : '',
      retoucher: typeof r.retoucher === 'string' ? r.retoucher.trim() : '',
      notes: typeof r.notes === 'string' ? r.notes.trim() : '',
      itemCount: Number.isFinite(Number(r.itemCount)) && Number(r.itemCount) >= 0 ? Math.round(Number(r.itemCount)) : 0,
    });
  }
  return out;
}

export interface Placement {
  /** Spread # for a magazine, Slide # for a press release — see `positionLabel`. */
  position: string;
  selectType: SelectType;
  retoucher: string;
  pipeline: Pipeline;
}

/** A shot's track in one property. `on` says whether the shot runs there. */
export interface Track extends Placement {
  on: boolean;
  /** Sent back by QC. Flagged in bold red everywhere until someone clears it. */
  qcReject: boolean;
  /** Optional general reject notes written by QC when a shot is on QC reject. */
  qcRejectNotes: string;
  /** Optional asset hash in `doc.assets` for a JPEG reference image showing QC reject points. */
  qcRejectRefHash: string;
  /** Structured numbered drawings/pins on the photo linked to checkable reject notes. */
  qcMarkupItems: QcMarkupItem[];
  /** Flagged by the retoucher once all QC reject items are fixed and the new file is uploaded for print recheck. */
  qcReadyForRecheck: boolean;
  /** Sent back by the office. Same treatment, its own flag. */
  officeReject: boolean;
  /** Optional notes written when a shot is on Office reject. */
  officeRejectNotes: string;
  /** Append-only log of every QC or Office rejection round on this track, preserved even after approval. */
  rejectHistory: RejectRoundEntry[];
  /** How the photo is framed on the Layout page here; null shows the whole frame. */
  crop: Crop | null;
  /** Optional property-specific retouched image hash override (empty = use shared row.imageHash). */
  imageHash: string;
  /** Optional property-specific Elvis asset id override (empty = use shared row.elvisAssetId). */
  elvisAssetId: string;
  /** Optional property-specific Elvis filename override. */
  elvisName: string;
  /** Optional property-specific Elvis folder path override. */
  elvisPath: string;
}

/**
 * A framing: the point to keep in view, in percent of the photo's width and
 * height, and how far in to zoom (1 = the photo filling its box).
 */
export interface Crop {
  x: number;
  y: number;
  zoom: number;
}

export const MAX_CROP_ZOOM = 6;

/** A crop from anywhere, kept in range — or null for "no crop". */
export function normalizeCrop(raw: unknown): Crop | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Crop>;
  const num = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const crop = { x: num(r.x, 0, 100, 50), y: num(r.y, 0, 100, 50), zoom: num(r.zoom, 1, MAX_CROP_ZOOM, 1) };
  return crop.zoom === 1 && crop.x === 50 && crop.y === 50 ? null : crop;
}

/** The two ways a shot gets sent back, each its own flag on each track. */
export const REJECT_KINDS = ['qcReject', 'officeReject'] as const;
export type RejectKind = (typeof REJECT_KINDS)[number];
export const REJECT_LABELS: Record<RejectKind, string> = { qcReject: 'QC reject', officeReject: 'Office reject' };

export function emptyPlacement(): Placement {
  return { position: '', selectType: 'main', retoucher: '', pipeline: emptyPipeline() };
}

export const emptyTrack = (): Track => ({
  ...emptyPlacement(),
  on: false,
  qcReject: false,
  qcRejectNotes: '',
  qcRejectRefHash: '',
  qcMarkupItems: [],
  qcReadyForRecheck: false,
  officeReject: false,
  officeRejectNotes: '',
  rejectHistory: [],
  crop: null,
  imageHash: '',
  elvisAssetId: '',
  elvisName: '',
  elvisPath: '',
});

/* ------------------------------------------------------------------ *
 * Properties — where shots run
 * ------------------------------------------------------------------ */

/**
 * One property a shot can run in. Every property works the same way — its
 * own five stages, retoucher, position and select — and a shot can run in
 * any number of them. Removing one only hides it (`archived`): the tracks
 * shots have in it are kept, and come back if it's restored.
 */
export interface PropertyDef {
  id: string;
  name: string;
  /** Two-to-four letter tag for tiles and the sheet: MAG, PR, WEB. */
  short: string;
  color: string;
  /** What the position field is called here: Spread #, Slide #, Page #. */
  positionLabel: string;
  order: number;
  archived: boolean;
  /** Last change to this definition; null for the built-in defaults never edited. */
  t: FieldStamp | null;
}

export const DEFAULT_PROPERTIES: PropertyDef[] = [
  { id: 'mag', name: 'Magazine', short: 'MAG', color: '#60a5fa', positionLabel: 'Spread #', order: 0, archived: false, t: null },
  { id: 'pr', name: 'Press release', short: 'PR', color: '#34d399', positionLabel: 'Slide #', order: 1, archived: false, t: null },
];

/** Colours offered for new properties, in the order they're handed out. */
export const PROPERTY_COLORS = ['#f59e0b', '#a78bfa', '#f472b6', '#22d3ee', '#fb923c', '#a3e635', '#e879f9', '#94a3b8', '#60a5fa', '#34d399'];

export const defaultProperties = (): Record<string, PropertyDef> =>
  Object.fromEntries(DEFAULT_PROPERTIES.map((p) => [p.id, { ...p }]));

/** A property id is a single path segment: letters, digits, `_` and `-`. */
export const isPropertyId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id) && !(TOP_FIELD_PATHS as readonly string[]).includes(id);

function normalizeProperty(raw: unknown, id: string, order: number): PropertyDef | null {
  if (!isPropertyId(id)) return null;
  const r = (raw ?? {}) as Partial<PropertyDef>;
  const fallback = DEFAULT_PROPERTIES.find((p) => p.id === id);
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : fallback?.name ?? id;
  const color = typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : fallback?.color ?? PROPERTY_COLORS[order % PROPERTY_COLORS.length];
  const t = r.t && typeof r.t === 'object' && typeof r.t.t === 'number' ? (r.t as FieldStamp) : null;
  return {
    id,
    name,
    short: (typeof r.short === 'string' && r.short.trim() ? r.short.trim() : fallback?.short ?? name.slice(0, 3)).toUpperCase().slice(0, 6),
    color,
    positionLabel: typeof r.positionLabel === 'string' && r.positionLabel.trim() ? r.positionLabel.trim() : fallback?.positionLabel ?? 'Position',
    order: Number.isFinite(Number(r.order)) ? Number(r.order) : order,
    archived: r.archived === true,
    t,
  };
}

/** Coerce a property list from a file or a delta. */
export function normalizeProperties(raw: unknown): Record<string, PropertyDef> {
  const out: Record<string, PropertyDef> = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.entries(raw as Record<string, unknown>).forEach(([id, v], i) => {
    const p = normalizeProperty(v, id, i);
    if (p) out[id] = p;
  });
  return out;
}

/* ------------------------------------------------------------------ *
 * Edit stamps — what makes merging between sites possible
 * ------------------------------------------------------------------ */

/** One field's last edit: when, on which installation, and by whom. */
export interface FieldStamp {
  t: number;
  d: string;
  /** The person's name, when known. Shown as "Retouched · by Jo, 14:02". */
  u?: string;
}

export type FieldTimes = Record<string, FieldStamp>;

/** True when stamp `a` should win over `b`. Newer wins; ties break on device id. */
export function isNewerStamp(a: FieldStamp, b: FieldStamp | null | undefined): boolean {
  if (!b) return true;
  if (a.t !== b.t) return a.t > b.t;
  return a.d > b.d;
}

/** Fields of the shot itself. */
export const TOP_FIELD_PATHS = ['shotNum', 'shotType', 'notes', 'elvisAssetId', 'elvisName', 'elvisPath', 'imageHash'] as const;
export type TopFieldPath = (typeof TOP_FIELD_PATHS)[number];

/** Fields of each track, after the property id: `mag.position`, `web.pipeline.qc`. */
export const TRACK_FIELD_PATHS = [
  'on',
  'position',
  'selectType',
  'retoucher',
  'qcReject',
  'qcRejectNotes',
  'qcRejectRefHash',
  'qcMarkupItems',
  'qcReadyForRecheck',
  'officeReject',
  'officeRejectNotes',
  'rejectHistory',
  'crop',
  'imageHash',
  'elvisAssetId',
  'elvisName',
  'elvisPath',
  ...PIPELINE_STAGES.map((stage) => `pipeline.${stage}` as const),
] as const;
export type TrackFieldPath = (typeof TRACK_FIELD_PATHS)[number];

export type RowFieldPath = TopFieldPath | `${string}.${TrackFieldPath}`;

export const trackPath = (side: Side, field: TrackFieldPath) => `${side}.${field}` as RowFieldPath;
export const stagePath = (side: Side, stage: PipelineStage) => `${side}.pipeline.${stage}` as RowFieldPath;

/** Split a path into the shot field, or the property and track field it names. */
export function parseFieldPath(path: string): { top: TopFieldPath } | { side: Side; field: TrackFieldPath } | null {
  if ((TOP_FIELD_PATHS as readonly string[]).includes(path)) return { top: path as TopFieldPath };
  const dot = path.indexOf('.');
  if (dot < 1) return null;
  const side = path.slice(0, dot);
  const field = path.slice(dot + 1);
  if (!isPropertyId(side) || !(TRACK_FIELD_PATHS as readonly string[]).includes(field)) return null;
  return { side, field: field as TrackFieldPath };
}

export const isRowFieldPath = (path: string): path is RowFieldPath => parseFieldPath(path) !== null;

/** Every field path a row holds: its own fields and those of each track it has. */
export function rowFieldPaths(row: ShotRow): RowFieldPath[] {
  const paths: RowFieldPath[] = [...TOP_FIELD_PATHS];
  for (const side of Object.keys(row.tracks)) for (const field of TRACK_FIELD_PATHS) paths.push(trackPath(side, field));
  return paths;
}

/* ------------------------------------------------------------------ *
 * Comments — how an executive's concerns reach the people doing the work
 * ------------------------------------------------------------------ */

export type Role = 'executive' | 'staff' | 'admin';
export type CommentKind = 'concern' | 'note';

/**
 * One comment on a shot. Text is written once and never edited, which is
 * what lets two sites merge threads by simple union. The only thing that
 * changes afterwards is whether it's resolved, and that carries its own
 * stamp (`resolvedAt` + `resolvedDevice`) so the most recent decision wins.
 */
export interface ShotComment {
  id: string;
  kind: CommentKind;
  text: string;
  author: string;
  role: Role;
  at: number;
  /** Which property (id) the comment is about, or null for the shot as a whole. */
  side: Side | null;
  /** Parent comment id for a reply; null for a top-level comment. */
  replyTo: string | null;
  resolved: boolean;
  resolvedBy: string;
  /** When `resolved` last changed. 0 = never. */
  resolvedAt: number;
  resolvedDevice: string;
}

/** Merge two copies of one comment: same text, newest resolution decision. */
export function mergeComment(a: ShotComment, b: ShotComment): ShotComment {
  const aStamp = { t: a.resolvedAt, d: a.resolvedDevice };
  const bStamp = { t: b.resolvedAt, d: b.resolvedDevice };
  return isNewerStamp(bStamp, aStamp)
    ? { ...a, resolved: b.resolved, resolvedBy: b.resolvedBy, resolvedAt: b.resolvedAt, resolvedDevice: b.resolvedDevice }
    : a;
}

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

export interface ShotRow {
  id: string;
  shotNum: string;
  shotType: ShotType;
  /** Key into `assets`, or null before a frame is attached. */
  imageHash: string | null;
  /** One track per property the shot has ever been in, keyed by property id. */
  tracks: Record<Side, Track>;
  /** WoodWing Elvis asset id, once this row is linked to an asset. */
  elvisAssetId: string;
  /** The asset's filename in Elvis, for display. */
  elvisName: string;
  /** The folder the asset lives in, in Elvis. */
  elvisPath: string;
  /** Free-text description of the shot. Discussion goes in `comments`. */
  notes: string;
  comments: Record<string, ShotComment>;
  /** Per-field provenance, consulted when merging another site's changes. */
  fieldTimes: FieldTimes;
}

/** Row id for a shot that came from Elvis — identical at every site. */
export const elvisRowId = (assetId: string) => `elvis-${assetId}`;

export function makeRow(id: string = newId()): ShotRow {
  return {
    id,
    shotNum: '',
    shotType: 'unassigned',
    imageHash: null,
    tracks: {},
    elvisAssetId: '',
    elvisName: '',
    elvisPath: '',
    notes: '',
    comments: {},
    fieldTimes: {},
  };
}

/** A row's track in one property — an empty, off track if it has none yet. */
export const trackOf = (row: ShotRow, side: Side): Track => row.tracks[side] ?? EMPTY_TRACK;
const EMPTY_TRACK: Track = Object.freeze({
  ...emptyTrack(),
  pipeline: Object.freeze(emptyPipeline()),
  qcMarkupItems: Object.freeze([]) as unknown as QcMarkupItem[],
  rejectHistory: Object.freeze([]) as unknown as RejectRoundEntry[],
}) as Track;

/** Read a row field by its path, for generic merge/sort code. */
export function getRowField(row: ShotRow, path: RowFieldPath): unknown {
  const parsed = parseFieldPath(path);
  if (!parsed) return undefined;
  if ('top' in parsed) return row[parsed.top];
  const track = trackOf(row, parsed.side);
  if (parsed.field.startsWith('pipeline.')) return track.pipeline[parsed.field.slice(9) as PipelineStage];
  return track[parsed.field as Exclude<TrackFieldPath, `pipeline.${string}`>];
}

/** Set a row field by its path, returning a new row (rows are never mutated). */
export function setRowField(row: ShotRow, path: RowFieldPath, value: unknown): ShotRow {
  const parsed = parseFieldPath(path);
  if (!parsed) return row;
  if ('top' in parsed) return { ...row, [parsed.top]: value } as ShotRow;
  const track = row.tracks[parsed.side] ?? emptyTrack();
  let next: Track;
  if (parsed.field.startsWith('pipeline.')) {
    next = { ...track, pipeline: { ...track.pipeline, [parsed.field.slice(9)]: normalizeStage(value) } };
  } else if (
    parsed.field === 'on' ||
    parsed.field === 'qcReject' ||
    parsed.field === 'qcReadyForRecheck' ||
    parsed.field === 'officeReject'
  ) {
    next = { ...track, [parsed.field]: normalizeStage(value) };
  } else if (parsed.field === 'qcMarkupItems') {
    next = { ...track, qcMarkupItems: normalizeQcMarkupItems(value) };
  } else if (parsed.field === 'rejectHistory') {
    next = { ...track, rejectHistory: normalizeRejectHistory(value) };
  } else if (parsed.field === 'crop') {
    next = { ...track, crop: normalizeCrop(value) };
  } else if (parsed.field === 'selectType') {
    next = { ...track, selectType: value === 'alt' ? 'alt' : 'main' };
  } else {
    next = { ...track, [parsed.field]: String(value ?? '') };
  }
  return { ...row, tracks: { ...row.tracks, [parsed.side]: next } };
}

/** Set a field and record who changed it, in one step. */
export function touchRowField(row: ShotRow, path: RowFieldPath, value: unknown, stamp: FieldStamp): ShotRow {
  const next = setRowField(row, path, value);
  return { ...next, fieldTimes: { ...next.fieldTimes, [path]: stamp } };
}

/**
 * Coerce a row from anywhere — an older file, a delta, an Elvis record — into
 * the current shape. Everything coming from outside passes through here, so
 * no other code has to guess at missing fields.
 */
export function normalizeRow(raw: unknown, fallbackId?: string): ShotRow {
  const r = (raw ?? {}) as Partial<ShotRow> & Record<string, unknown>;
  const base = makeRow(String(r.id ?? fallbackId ?? newId()));
  const track = (p: unknown, on: boolean): Track => {
    const src = (p ?? {}) as Partial<Track> & { pipeline?: Record<string, unknown> };
    const pipeline = emptyPipeline();
    for (const stage of PIPELINE_STAGES) pipeline[stage] = normalizeStage(src.pipeline?.[stage]);
    return {
      on,
      qcReject: normalizeStage(src.qcReject),
      qcRejectNotes: String(src.qcRejectNotes ?? ''),
      qcRejectRefHash: String(src.qcRejectRefHash ?? ''),
      qcMarkupItems: normalizeQcMarkupItems(src.qcMarkupItems),
      qcReadyForRecheck: normalizeStage(src.qcReadyForRecheck),
      officeReject: normalizeStage(src.officeReject),
      officeRejectNotes: String(src.officeRejectNotes ?? ''),
      rejectHistory: normalizeRejectHistory(src.rejectHistory),
      crop: normalizeCrop(src.crop),
      imageHash: typeof src.imageHash === 'string' ? src.imageHash.trim() : '',
      elvisAssetId: String(src.elvisAssetId ?? ''),
      elvisName: String(src.elvisName ?? ''),
      elvisPath: String(src.elvisPath ?? ''),
      position: String(src.position ?? ''),
      selectType: src.selectType === 'alt' ? 'alt' : 'main',
      retoucher: String(src.retoucher ?? ''),
      pipeline,
    };
  };

  const fieldTimes: FieldTimes = {};
  for (const [path, stamp] of Object.entries((r.fieldTimes && typeof r.fieldTimes === 'object' ? r.fieldTimes : {}) as FieldTimes)) {
    if (stamp && typeof stamp.t === 'number' && (path === 'usage' || isRowFieldPath(path))) fieldTimes[path] = stamp;
  }

  const tracks: Record<Side, Track> = {};
  if (r.tracks && typeof r.tracks === 'object') {
    for (const [side, t] of Object.entries(r.tracks as Record<string, unknown>)) {
      if (isPropertyId(side)) tracks[side] = track(t, normalizeStage((t as Partial<Track> | null)?.on));
    }
  } else {
    // v1–v3: a fixed magazine and press-release pair and one `usage` field,
    // which becomes each track's own `on` — with the same stamp, so a usage
    // change merges against a newer site's per-property switch correctly.
    const usage = r.usage;
    tracks.mag = track(r.mag, usage === 'mag' || usage === 'both');
    tracks.pr = track(r.pr, usage === 'pr' || usage === 'both');
  }
  // A v3 row's usage stamp is when its usage last changed: it dates both
  // switches unless one carries a newer stamp of its own. A row written by
  // 0.4 can hold an older `mag.on` stamp it received earlier and kept, so
  // the usage stamp has to win over it, not just fill a gap.
  if (fieldTimes.usage && !(r.tracks && typeof r.tracks === 'object')) {
    for (const side of ['mag', 'pr']) {
      if (tracks[side] && isNewerStamp(fieldTimes.usage, fieldTimes[`${side}.on`])) fieldTimes[`${side}.on`] = fieldTimes.usage;
    }
  }
  delete fieldTimes.usage;

  const comments: Record<string, ShotComment> = {};
  for (const [id, c] of Object.entries((r.comments ?? {}) as Record<string, Partial<ShotComment>>)) {
    if (!c || typeof c.text !== 'string') continue;
    comments[id] = {
      id,
      kind: c.kind === 'concern' ? 'concern' : 'note',
      text: c.text,
      author: String(c.author ?? ''),
      role: c.role === 'executive' ? 'executive' : c.role === 'admin' ? 'admin' : 'staff',
      at: Number(c.at ?? 0),
      side: isPropertyId(c.side) ? c.side : null,
      replyTo: typeof c.replyTo === 'string' ? c.replyTo : null,
      resolved: Boolean(c.resolved),
      resolvedBy: String(c.resolvedBy ?? ''),
      resolvedAt: Number(c.resolvedAt ?? 0),
      resolvedDevice: String(c.resolvedDevice ?? ''),
    };
  }
  return {
    ...base,
    shotNum: String(r.shotNum ?? ''),
    shotType: isShotType(r.shotType) ? r.shotType : 'unassigned',
    imageHash: typeof r.imageHash === 'string' && r.imageHash ? r.imageHash : null,
    tracks,
    elvisAssetId: String(r.elvisAssetId ?? ''),
    elvisName: String(r.elvisName ?? ''),
    elvisPath: String(r.elvisPath ?? ''),
    notes: String(r.notes ?? ''),
    comments,
    fieldTimes,
  };
}

/**
 * A row as written to a file or a delta: the v4 tracks, plus the v3 fields
 * (`mag`, `pr`, `usage` and its stamp) for the two built-in properties. A
 * site still on 0.4 reads only those — without them it would see the
 * magazine and press-release values as blank, under the newer stamps, and
 * merge the blanks over its own. Reading ignores them whenever `tracks` is
 * present.
 */
export function withLegacyFields(row: ShotRow): ShotRow & Record<string, unknown> {
  const mag = trackOf(row, 'mag');
  const pr = trackOf(row, 'pr');
  const usage = mag.on && pr.on ? 'both' : mag.on ? 'mag' : pr.on ? 'pr' : 'none';
  const a = row.fieldTimes['mag.on'];
  const b = row.fieldTimes['pr.on'];
  const usageStamp = a && b ? (isNewerStamp(a, b) ? a : b) : a ?? b;
  const { on: _m, ...magPlacement } = mag;
  const { on: _p, ...prPlacement } = pr;
  return {
    ...row,
    usage,
    mag: magPlacement,
    pr: prPlacement,
    fieldTimes: usageStamp ? { ...row.fieldTimes, usage: usageStamp } : row.fieldTimes,
  };
}

/* ------------------------------------------------------------------ *
 * Assets — one entry per distinct image, referenced by hash
 * ------------------------------------------------------------------ */

export interface AssetMeta {
  hash: string;
  /** ~360px longest edge, what the grid renders. */
  thumbUrl: string;
  /** ~1600px longest edge, what the inspector and the printed sheet use. */
  reviewUrl: string;
  width: number;
  height: number;
  /** Original filename, kept for the shot-number extractor and provenance. */
  fileName: string;
  /** Approximate bytes of the stored data URLs, for the project-size readout. */
  bytes: number;
}

/* ------------------------------------------------------------------ *
 * Document
 * ------------------------------------------------------------------ */

export interface Header {
  name: string;
  event: string;
  date: string;
}

export interface SheetConfig {
  paper: 'tabloid' | 'letter' | 'a4';
  orientation: 'portrait' | 'landscape';
  showThumbnails: boolean;
}

export const defaultSheetConfig: SheetConfig = {
  paper: 'tabloid',
  orientation: 'landscape',
  showThumbnails: true,
};

export interface ElvisPreviewState {
  /** Elvis's own version marker for the asset (version number / file date). */
  version: string;
  /** The picture key the preview was imported under. */
  hash: string;
}

/** Deduplicate and clean a list of production staff / retoucher names. */
export function normalizeStaffRoster(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Union-merge two staff rosters (preserving existing casing). */
export function mergeStaffRoster(a: readonly string[], b: readonly string[] | undefined): { roster: string[]; added: number } {
  const base = normalizeStaffRoster(a);
  if (!b || b.length === 0) return { roster: base, added: 0 };
  const seen = new Set(base.map((n) => n.toLowerCase()));
  const out = [...base];
  let added = 0;
  for (const item of normalizeStaffRoster(b)) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
      added++;
    }
  }
  return { roster: out, added };
}

export type ReviewNotificationKind = 'shot-ready' | 'fix-ready' | 'submitted' | 'custom';

/**
 * A review notification sent when a retoucher finishes a shot, completes a
 * QC/Office reject fix, or explicitly pings the Executive council that a shot
 * is ready for review. Travels in deltas and the Elvis shared file so remote
 * Executive consoles receive a live popup alert.
 */
export interface ReviewNotification {
  id: string;
  rowId: string;
  side: Side;
  kind: ReviewNotificationKind;
  title: string;
  message: string;
  sender: string;
  senderDevice: string;
  at: number;
  acknowledged: boolean;
  acknowledgedBy: string;
  acknowledgedAt: number;
  acknowledgedDevice: string;
}

export function normalizeNotification(raw: unknown, fallbackId?: string): ReviewNotification | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ReviewNotification>;
  const id = typeof r.id === 'string' && r.id ? r.id : fallbackId || '';
  const rowId = typeof r.rowId === 'string' ? r.rowId : '';
  if (!id || !rowId) return null;
  const kind: ReviewNotificationKind =
    r.kind === 'shot-ready' || r.kind === 'fix-ready' || r.kind === 'submitted' || r.kind === 'custom'
      ? r.kind
      : 'shot-ready';
  return {
    id,
    rowId,
    side: typeof r.side === 'string' && r.side ? r.side : 'mag',
    kind,
    title: typeof r.title === 'string' ? r.title : 'Shot ready for review',
    message: typeof r.message === 'string' ? r.message : '',
    sender: typeof r.sender === 'string' ? r.sender : 'Production staff',
    senderDevice: typeof r.senderDevice === 'string' ? r.senderDevice : '',
    at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0,
    acknowledged: Boolean(r.acknowledged),
    acknowledgedBy: typeof r.acknowledgedBy === 'string' ? r.acknowledgedBy : '',
    acknowledgedAt: typeof r.acknowledgedAt === 'number' && Number.isFinite(r.acknowledgedAt) ? r.acknowledgedAt : 0,
    acknowledgedDevice: typeof r.acknowledgedDevice === 'string' ? r.acknowledgedDevice : '',
  };
}

export function normalizeNotifications(raw: unknown): Record<string, ReviewNotification> {
  const out: Record<string, ReviewNotification> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
    const n = normalizeNotification(val, id);
    if (n) out[n.id] = n;
  }
  return out;
}

/** Merge two copies of a review notification across sites. */
export function mergeNotification(a: ReviewNotification, b: ReviewNotification): ReviewNotification {
  const newerSend = b.at > a.at || (b.at === a.at && b.senderDevice > a.senderDevice) ? b : a;
  const aAckStamp = { t: a.acknowledgedAt, d: a.acknowledgedDevice };
  const bAckStamp = { t: b.acknowledgedAt, d: b.acknowledgedDevice };
  const newerAck = isNewerStamp(bAckStamp, aAckStamp) ? b : a;

  // If the notification was re-triggered after it was previously acknowledged, it becomes unacknowledged again.
  const isReTriggered = newerSend.at > newerAck.acknowledgedAt;
  const acknowledged = isReTriggered ? false : newerAck.acknowledged;

  if (
    newerSend.title === a.title &&
    newerSend.message === a.message &&
    newerSend.sender === a.sender &&
    newerSend.at === a.at &&
    acknowledged === a.acknowledged &&
    newerAck.acknowledgedBy === a.acknowledgedBy &&
    newerAck.acknowledgedAt === a.acknowledgedAt &&
    newerAck.acknowledgedDevice === a.acknowledgedDevice
  ) {
    return a;
  }

  return {
    ...a,
    kind: newerSend.kind,
    title: newerSend.title,
    message: newerSend.message,
    sender: newerSend.sender,
    senderDevice: newerSend.senderDevice,
    at: newerSend.at,
    acknowledged,
    acknowledgedBy: isReTriggered ? '' : newerAck.acknowledgedBy,
    acknowledgedAt: newerAck.acknowledgedAt,
    acknowledgedDevice: newerAck.acknowledgedDevice,
  };
}

export function mergeNotifications(
  local: Record<string, ReviewNotification>,
  incoming: Record<string, ReviewNotification> | undefined,
): { notifications: Record<string, ReviewNotification>; changed: number } {
  if (!incoming || Object.keys(incoming).length === 0) {
    return { notifications: local, changed: 0 };
  }
  let out: Record<string, ReviewNotification> | null = null;
  let changed = 0;
  for (const [id, theirs] of Object.entries(incoming)) {
    const ours = local[id];
    const merged = ours ? mergeNotification(ours, theirs) : theirs;
    if (merged === ours) continue;
    out = out ?? { ...local };
    out[id] = merged;
    changed++;
  }
  return { notifications: out ?? local, changed };
}

/* ------------------------------------------------------------------ *
 * Slot Page Layout Templates — background spread/slide + replaceable box
 * ------------------------------------------------------------------ */

/** Normalized 0..100% rectangle inside a slot's page background image. */
export interface SlotBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Layer order for a slot's page layout template:
 * - 'background': template image sits behind the shot (photo placed on top in the box).
 * - 'overlay': transparent PNG template sits on top of the shot (alpha cutout / text over photo).
 */
export type SlotTemplateLayerMode = 'background' | 'overlay';

export interface SlotTemplate {
  /** Asset hash in `doc.assets` for the page/spread background or PNG overlay ('' = cleared). */
  imageHash: string;
  /** Replaceable photo box inside the page frame (0..100%). Null = not set yet. */
  box: SlotBox | null;
  /** Whether the photo sits on top ('background') or the PNG alpha channel sits on top ('overlay'). */
  layerMode: SlotTemplateLayerMode;
  /** Last edit stamp so slot templates merge across sites by newest edit. */
  t: FieldStamp | null;
}

/** Canonical key for a slot template: `<propertyId>::<lowercased position>`. */
export function slotTemplateKey(side: Side, position: string): string {
  return `${side}::${position.trim().toLowerCase()}`;
}

function clampPct(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : fallback;
}

export function normalizeSlotBox(raw: unknown): SlotBox | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<SlotBox>;
  const x = clampPct(r.x, 0, 98, NaN);
  const y = clampPct(r.y, 0, 98, NaN);
  const w = clampPct(r.w, 2, 100, NaN);
  const h = clampPct(r.h, 2, 100, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return null;
  return {
    x,
    y,
    w: Math.min(w, Math.round((100 - x) * 100) / 100),
    h: Math.min(h, Math.round((100 - y) * 100) / 100),
  };
}

export function normalizeSlotTemplates(raw: unknown): Record<string, SlotTemplate> {
  const out: Record<string, SlotTemplate> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !key.includes('::') || !val || typeof val !== 'object') continue;
    const r = val as Partial<SlotTemplate>;
    const imageHash = typeof r.imageHash === 'string' ? r.imageHash.trim() : '';
    const box = normalizeSlotBox(r.box);
    const layerMode: SlotTemplateLayerMode = r.layerMode === 'overlay' ? 'overlay' : 'background';
    const t = r.t && typeof r.t === 'object' && typeof r.t.t === 'number' ? (r.t as FieldStamp) : null;
    if (!imageHash && !t) continue;
    out[key] = { imageHash, box, layerMode, t };
  }
  return out;
}

export function mergeSlotTemplates(
  local: Record<string, SlotTemplate> | undefined,
  incoming: Record<string, SlotTemplate> | undefined,
): { slotTemplates: Record<string, SlotTemplate>; changed: number } {
  const base = local ?? {};
  if (!incoming || Object.keys(incoming).length === 0) {
    return { slotTemplates: base, changed: 0 };
  }
  let out: Record<string, SlotTemplate> | null = null;
  let changed = 0;
  for (const [key, theirs] of Object.entries(incoming)) {
    const ours = base[key];
    const wins = !ours || (theirs.t !== null && isNewerStamp(theirs.t, ours.t));
    if (!wins) continue;
    const theirMode: SlotTemplateLayerMode = theirs.layerMode === 'overlay' ? 'overlay' : 'background';
    const ourMode: SlotTemplateLayerMode = ours?.layerMode === 'overlay' ? 'overlay' : 'background';
    if (
      ours &&
      ours.imageHash === theirs.imageHash &&
      ourMode === theirMode &&
      JSON.stringify(ours.box) === JSON.stringify(theirs.box) &&
      ours.t?.t === theirs.t?.t &&
      ours.t?.d === theirs.t?.d
    ) {
      continue;
    }
    out = out ?? { ...base };
    out[key] = { ...theirs, layerMode: theirMode };
    changed++;
  }
  return { slotTemplates: out ?? base, changed };
}

export interface TrackerDocument {
  schemaVersion: number;
  header: Header;
  /** Provenance for `header` as a whole — it has no per-field breakdown. */
  headerTime: FieldStamp | null;
  rows: Record<string, ShotRow>;
  rowIds: string[];
  assets: Record<string, AssetMeta>;
  /** Tombstones so a delta import can carry deletions, not just edits. */
  deletedRowIds: Record<string, FieldStamp>;
  sheet: SheetConfig;
  /**
   * Path of the shared tracking file in Elvis this project syncs through,
   * e.g. `/PhotoTrack/Gala 2026.ptdelta`; empty when not shared. Kept per
   * project, so opening another shoot never syncs it into the wrong file.
   */
  elvisFile: string;
  /**
   * For each linked Elvis asset, which version's preview this copy holds.
   * Local bookkeeping: every site fetches previews from Elvis itself, so
   * this never travels in a delta or the shared file.
   */
  elvisPreviews: Record<string, ElvisPreviewState>;
  /** Where shots can run — see `PropertyDef`. Merged between sites like rows. */
  properties: Record<Side, PropertyDef>;
  /** Shared roster of signed-in production staff / retouchers across sites. */
  staffRoster: string[];
  /** Review notifications from retouchers/staff to the Executive council. */
  notifications: Record<string, ReviewNotification>;
  /** Custom team rules added to the Pre-QC Retoucher Watchlist. */
  watchlistCustom?: string[];
  /** Per-slot page/spread layout background mockups with replaceable photo boxes. */
  slotTemplates: Record<string, SlotTemplate>;
}

export function emptyDocument(): TrackerDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    header: { name: '', event: '', date: '' },
    headerTime: null,
    rows: {},
    rowIds: [],
    assets: {},
    deletedRowIds: {},
    sheet: { ...defaultSheetConfig },
    elvisFile: '',
    elvisPreviews: {},
    properties: defaultProperties(),
    staffRoster: [],
    notifications: {},
    watchlistCustom: [],
    slotTemplates: {},
  };
}

/* ------------------------------------------------------------------ *
 * Loading and migration
 * ------------------------------------------------------------------ */

/**
 * A legacy row still carrying its raw embedded image, waiting to go through
 * the resize + hash pipeline in `lib/images.ts`. `migrate` is synchronous, so
 * turning a data URL into a deduped asset happens one layer up, in
 * `lib/projectFiles.ts`.
 */
export interface PendingImage {
  rowId: string;
  dataUrl: string;
  fileName: string;
}

export interface MigrationResult {
  doc: TrackerDocument;
  pending: PendingImage[];
}

/**
 * Bring a loaded file up to the current schema.
 *
 * Steps are additive and chained — a file enters at its own version and walks
 * forward: the original HTML tool's export (a `rows` array, no version) →
 * v1 → v2. Never edit an existing step; add a new one.
 */
export function migrate(raw: unknown): MigrationResult {
  const input = (raw ?? {}) as Record<string, unknown>;

  if (typeof input.schemaVersion === 'number') {
    return { doc: hydrate(input), pending: [] };
  }

  if (Array.isArray(input.rows)) {
    const legacy = migrateLegacyHtmlTool(input);
    return { doc: hydrate({ ...legacy.doc, schemaVersion: 1 }), pending: legacy.pending };
  }

  return { doc: emptyDocument(), pending: [] };
}

/**
 * Fill in anything a native file is missing. v1 rows become v2 by gaining
 * the new fields (`comments`, `elvisName`, `elvisPath`) with empty values,
 * which `normalizeRow` supplies — no stored value changes meaning. v2 → v3
 * gains `elvisFile` (unshared) and `elvisPreviews` (empty: linked previews
 * are fetched again on the first sync) and drops `elvisLinked`. v3 → v4
 * gains `properties` (Magazine and Press release, or whatever a v4 file
 * lists) and `normalizeRow` turns `mag`/`pr`/`usage` into tracks.
 */
function hydrate(raw: Record<string, unknown>): TrackerDocument {
  const base = emptyDocument();
  const rawRows = (raw.rows ?? {}) as Record<string, unknown>;
  const rows: Record<string, ShotRow> = {};
  for (const [id, r] of Object.entries(rawRows)) rows[id] = normalizeRow(r, id);
  const rowIds = (Array.isArray(raw.rowIds) ? (raw.rowIds as string[]) : Object.keys(rows)).filter((id) => rows[id]);
  return {
    schemaVersion: SCHEMA_VERSION,
    header: { ...base.header, ...((raw.header as Partial<Header>) ?? {}) },
    headerTime: (raw.headerTime as FieldStamp | null | undefined) ?? null,
    rows,
    rowIds,
    assets: (raw.assets as TrackerDocument['assets']) ?? {},
    deletedRowIds: (raw.deletedRowIds as TrackerDocument['deletedRowIds']) ?? {},
    sheet: { ...defaultSheetConfig, ...((raw.sheet as Partial<SheetConfig>) ?? {}) },
    elvisFile: typeof raw.elvisFile === 'string' ? raw.elvisFile : '',
    elvisPreviews: normalizePreviews(raw.elvisPreviews),
    properties: withRowProperties(raw.properties ? normalizeProperties(raw.properties) : defaultProperties(), rows),
    staffRoster: normalizeStaffRoster(raw.staffRoster),
    notifications: normalizeNotifications(raw.notifications),
    watchlistCustom: normalizeStaffRoster(raw.watchlistCustom),
    slotTemplates: normalizeSlotTemplates(raw.slotTemplates),
  };
}

/**
 * Make sure every property a row has a track in is defined — a delta or an
 * older copy can carry a track whose definition hasn't arrived yet. A stand-in
 * is named after its id until the real definition merges in (any stamp wins
 * over the stand-in's null).
 */
export function withRowProperties(properties: Record<Side, PropertyDef>, rows: Record<string, ShotRow>): Record<Side, PropertyDef> {
  let out = properties;
  for (const row of Object.values(rows)) {
    for (const side of Object.keys(row.tracks)) {
      if (out[side]) continue;
      out = out === properties ? { ...properties } : out;
      out[side] = normalizeProperty({}, side, Object.keys(out).length) as PropertyDef;
    }
  }
  return out;
}

function normalizePreviews(raw: unknown): Record<string, ElvisPreviewState> {
  const out: Record<string, ElvisPreviewState> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [assetId, v] of Object.entries(raw as Record<string, unknown>)) {
    const p = v as Partial<ElvisPreviewState> | null;
    if (p && typeof p.version === 'string' && typeof p.hash === 'string') out[assetId] = { version: p.version, hash: p.hash };
  }
  return out;
}

/* --- original HTML tool (no schemaVersion) → v1 ----------------------- */

interface V1Pipeline {
  retouched: boolean;
  qc: boolean;
  assembled: boolean;
  submitted: boolean;
  approved: boolean;
}

/** v1–v3's single usage field, before properties were a list. */
type V1Usage = 'none' | 'mag' | 'pr' | 'both';

interface V1Row {
  id: string;
  shotNum: string;
  shotType: ShotType;
  usage: V1Usage;
  imageHash: string | null;
  mag: { position: string; selectType: SelectType; retoucher: string; pipeline: V1Pipeline };
  pr: { position: string; selectType: SelectType; retoucher: string; pipeline: V1Pipeline };
  elvisAssetId: string;
  notes: string;
  fieldTimes: FieldTimes;
}

function makeV1Row(): V1Row {
  const pipeline = (): V1Pipeline => ({ retouched: false, qc: false, assembled: false, submitted: false, approved: false });
  return {
    id: newId(),
    shotNum: '',
    shotType: 'unassigned',
    usage: 'none',
    imageHash: null,
    mag: { position: '', selectType: 'main', retoucher: '', pipeline: pipeline() },
    pr: { position: '', selectType: 'main', retoucher: '', pipeline: pipeline() },
    elvisAssetId: '',
    notes: '',
    fieldTimes: {},
  };
}

/** Legacy toggle order: the ten pipeline buttons in the DOM order the old tool built them. */
const LEGACY_TOGGLE_ORDER: Array<[side: 'mag' | 'pr', stage: PipelineStage]> = [
  ['mag', 'retouched'], ['pr', 'retouched'],
  ['mag', 'qc'], ['pr', 'qc'],
  ['mag', 'assembled'], ['pr', 'assembled'],
  ['mag', 'submitted'], ['pr', 'submitted'],
  ['mag', 'approved'], ['pr', 'approved'],
];

interface LegacyRow {
  shotNum?: string;
  shotType?: string;
  usage?: string;
  posMag?: string;
  posPr?: string;
  selMag?: string;
  selPr?: string;
  retMag?: string;
  retPr?: string;
  elvisAssetId?: string;
  imageSrc?: string;
  toggles?: boolean[];
}

function migrateLegacyHtmlTool(input: Record<string, unknown>): {
  doc: Omit<TrackerDocument, 'rows'> & { rows: Record<string, V1Row> };
  pending: PendingImage[];
} {
  const doc = { ...emptyDocument(), rows: {} as Record<string, V1Row> };
  doc.header.name = String(input.headerName ?? '');
  doc.header.event = String(input.headerEvent ?? '');
  doc.header.date = String(input.headerDate ?? '');

  const pending: PendingImage[] = [];
  const legacyRows = input.rows as LegacyRow[];

  for (const legacy of legacyRows) {
    const row = makeV1Row();
    row.shotNum = legacy.shotNum ?? '';
    row.shotType = isShotType(legacy.shotType) ? legacy.shotType : 'unassigned';
    row.usage = isUsage(legacy.usage) ? legacy.usage : 'none';
    row.mag = {
      ...row.mag,
      position: legacy.posMag ?? '',
      selectType: legacy.selMag === 'alt' ? 'alt' : 'main',
      retoucher: legacy.retMag ?? '',
    };
    row.pr = {
      ...row.pr,
      position: legacy.posPr ?? '',
      selectType: legacy.selPr === 'alt' ? 'alt' : 'main',
      retoucher: legacy.retPr ?? '',
    };
    row.elvisAssetId = legacy.elvisAssetId ?? '';

    const toggles = legacy.toggles ?? [];
    for (let i = 0; i < LEGACY_TOGGLE_ORDER.length; i++) {
      const [side, stage] = LEGACY_TOGGLE_ORDER[i];
      if (toggles[i]) row[side].pipeline[stage] = true;
    }

    // The legacy tool reset assembled/submitted/approved on longshots on
    // every load (a bug this migration deliberately does not repeat) — but a
    // longshot that never had those stages touched should still come across
    // clean, so this only fixes shape, not history.
    doc.rows[row.id] = row;
    doc.rowIds.push(row.id);

    if (legacy.imageSrc) {
      pending.push({ rowId: row.id, dataUrl: legacy.imageSrc, fileName: `${row.shotNum || row.id}.jpg` });
    }
  }

  return { doc, pending };
}

function isShotType(v: unknown): v is ShotType {
  return v === 'unassigned' || v === 'longshot' || v === 'closeup';
}
function isUsage(v: unknown): v is V1Usage {
  return v === 'none' || v === 'mag' || v === 'pr' || v === 'both';
}

/**
 * Drop assets no row references any more — after a delete, or after opening
 * a project that was hand-edited. Content addressing means this never removes
 * something a visible row still needs, even if two rows share the same frame.
 */
export function pruneUnusedAssets(doc: TrackerDocument): TrackerDocument {
  const used = new Set<string>();
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    if (row.imageHash) used.add(row.imageHash);
    for (const side in row.tracks) {
      const t = row.tracks[side];
      if (!t) continue;
      if (t.imageHash) used.add(t.imageHash);
      if (t.qcRejectRefHash) used.add(t.qcRejectRefHash);
    }
  }
  for (const tpl of Object.values(doc.slotTemplates ?? {})) {
    if (tpl?.imageHash) used.add(tpl.imageHash);
  }
  const keys = Object.keys(doc.assets);
  if (keys.every((k) => used.has(k))) return doc;
  const assets: TrackerDocument['assets'] = {};
  for (const k of keys) if (used.has(k)) assets[k] = doc.assets[k];
  return { ...doc, assets };
}

/** Resolve the effective image hash for a shot on a specific property (falling back to shared row.imageHash). */
export function effectiveImageHash(row: ShotRow, side?: Side | null): string | null {
  if (side) {
    const override = trackOf(row, side).imageHash;
    if (override) return override;
  }
  return row.imageHash;
}

/** Resolve the effective WoodWing Elvis asset link for a shot on a specific property (falling back to shared row link). */
export function effectiveElvisAsset(
  row: ShotRow,
  side?: Side | null,
): { assetId: string; name: string; path: string; isOverride: boolean } {
  if (side) {
    const t = trackOf(row, side);
    if (t.elvisAssetId) {
      return { assetId: t.elvisAssetId, name: t.elvisName, path: t.elvisPath, isOverride: true };
    }
    if (t.imageHash) {
      return { assetId: '', name: '', path: '', isOverride: true };
    }
  }
  return { assetId: row.elvisAssetId, name: row.elvisName, path: row.elvisPath, isOverride: false };
}

/** True when this property track holds its own separate retouched photo or Elvis link override. */
export function hasCustomPropertyAsset(row: ShotRow, side: Side): boolean {
  const t = trackOf(row, side);
  return Boolean(t.imageHash || t.elvisAssetId);
}

/** True when a shot running in 2+ properties has different image/Elvis versions across those properties. */
export function hasDistinctPropertyAssets(row: ShotRow, sides: Side[]): boolean {
  if (sides.length < 2) return false;
  const sigs = new Set<string>();
  for (const s of sides) {
    const h = effectiveImageHash(row, s) ?? '';
    const elvis = effectiveElvisAsset(row, s).assetId;
    sigs.add(`${h}|${elvis}`);
  }
  return sigs.size > 1;
}

/** Rough total bytes of everything the document is currently holding. */
export function documentBytes(doc: TrackerDocument): number {
  let total = 0;
  for (const hash in doc.assets) total += doc.assets[hash].bytes;
  return total;
}
