import {
  slotTemplateKey,
  trackOf,
  type Side,
  type TrackerDocument,
} from '@/state/schema';

/**
 * Pure position-number parsing, shifting, and gap-closing planner for a single
 * property (e.g. Press release slides or Magazine spreads).
 *
 * Handles:
 *   - Plain numbers:         "1" -> "2", "12" -> "13"
 *   - Zero-padded numbers:   "01" -> "02", "09" -> "10"
 *   - Lettered sub-slots:    "4A" -> "5A", "4B" -> "5B"
 *   - Page ranges:           "2-3" (+2) -> "4-5", "10–11" (+1) -> "11–12"
 *   - Prefixed labels:       "Slide 1" -> "Slide 2", "P04" -> "P05"
 *   - Non-numeric labels:    "Cover", "TOC", "" -> left untouched
 */

export interface ParsedPosition {
  primary: number;
  rangeEnd: number | null;
  prefix: string;
  sep: string;
  suffix: string;
  pad1: number;
  pad2: number;
}

const POS_RANGE_RE = /^([^\d]*?)(\d+)(\s*[-–—]\s*)(\d+)(.*)$/;
const POS_SINGLE_RE = /^([^\d]*?)(\d+)(.*)$/;

function padWidth(rawDigits: string): number {
  return rawDigits.length > 1 && rawDigits.startsWith('0') ? rawDigits.length : 0;
}

function formatNum(value: number, width: number): string {
  const s = String(value);
  return width > 0 ? s.padStart(width, '0') : s;
}

/** Parse a slot position label into its numeric component(s), or null if non-numeric (e.g. "Cover"). */
export function parsePositionNumber(position: string): ParsedPosition | null {
  const trimmed = position.trim();
  if (!trimmed) return null;

  const rangeMatch = POS_RANGE_RE.exec(trimmed);
  if (rangeMatch) {
    const [, prefix, d1, sep, d2, suffix] = rangeMatch;
    const primary = Number.parseInt(d1, 10);
    const rangeEnd = Number.parseInt(d2, 10);
    if (!Number.isFinite(primary) || !Number.isFinite(rangeEnd)) return null;
    return {
      primary,
      rangeEnd,
      prefix,
      sep,
      suffix,
      pad1: padWidth(d1),
      pad2: padWidth(d2),
    };
  }

  const singleMatch = POS_SINGLE_RE.exec(trimmed);
  if (singleMatch) {
    const [, prefix, d1, suffix] = singleMatch;
    const primary = Number.parseInt(d1, 10);
    if (!Number.isFinite(primary)) return null;
    return {
      primary,
      rangeEnd: null,
      prefix,
      sep: '',
      suffix,
      pad1: padWidth(d1),
      pad2: 0,
    };
  }

  return null;
}

/** Shift a position string by `delta` while preserving prefixes, sub-letters, zero-padding, and ranges. */
export function shiftPositionString(position: string, delta: number, minNumber = 1): string | null {
  const parsed = parsePositionNumber(position);
  if (!parsed) return null;
  const nextPrimary = parsed.primary + delta;
  if (nextPrimary < minNumber) return null;

  if (parsed.rangeEnd !== null) {
    const nextEnd = parsed.rangeEnd + delta;
    if (nextEnd < minNumber) return null;
    return `${parsed.prefix}${formatNum(nextPrimary, parsed.pad1)}${parsed.sep}${formatNum(nextEnd, parsed.pad2)}${parsed.suffix}`;
  }
  return `${parsed.prefix}${formatNum(nextPrimary, parsed.pad1)}${parsed.suffix}`;
}

/** Replace the primary number of a position string (preserving any range span, prefix, suffix, and padding). */
export function setPositionPrimary(position: string, newPrimary: number, minNumber = 1): string | null {
  const parsed = parsePositionNumber(position);
  if (!parsed || newPrimary < minNumber) return null;
  return shiftPositionString(position, newPrimary - parsed.primary, minNumber);
}

export type RenumberOptions =
  | {
      mode: 'shift';
      /** First slide/spread number to shift (inclusive). */
      from: number;
      /** Optional upper bound (inclusive). Null/undefined shifts all slides from `from` through the end. */
      through?: number | null;
      /** Signed offset, e.g. +1 when inserting a slide, -1 when removing a slide, +2 for a spread. */
      delta: number;
    }
  | {
      mode: 'compact';
      /** Number to assign to the first numeric slot (default 1). */
      startAt: number;
      /** Increment between consecutive distinct slot numbers (default 1, or 2 for magazine spreads). */
      step: number;
    };

export interface RenumberSlotPreview {
  oldPos: string;
  newPos: string;
  mains: number;
  alts: number;
  hasTemplate: boolean;
}

export interface RenumberTemplateMove {
  oldKey: string;
  newKey: string;
  oldPos: string;
  newPos: string;
}

export interface RenumberCollision {
  targetPos: string;
  sources: string[];
}

export interface RenumberPlan {
  rowUpdates: Array<{ rowId: string; oldPos: string; newPos: string }>;
  templateMoves: RenumberTemplateMove[];
  slotPreviews: RenumberSlotPreview[];
  belowMinErrors: string[];
  collisions: RenumberCollision[];
  firstNumericPos: number | null;
  lastNumericPos: number | null;
  numericSlotCount: number;
}

/**
 * Compute an exact, collision-checked preview & execution plan for shifting or
 * compacting slide/spread numbers on a single property — including all Main
 * Selects, Alt shots, and slot Page Layout templates (`doc.slotTemplates`).
 */
export function planPositionRenumber(
  doc: TrackerDocument,
  side: Side,
  options: RenumberOptions,
): RenumberPlan {
  // Collect all distinct non-empty positions present on this property (rows + non-empty templates)
  const posMeta = new Map<
    string,
    { canonical: string; parsed: ParsedPosition | null; mains: number; alts: number; hasTemplate: boolean }
  >();

  const ensurePos = (rawPos: string) => {
    const trimmed = rawPos.trim();
    if (!trimmed) return null;
    const norm = trimmed.toLowerCase();
    let entry = posMeta.get(norm);
    if (!entry) {
      entry = {
        canonical: trimmed,
        parsed: parsePositionNumber(trimmed),
        mains: 0,
        alts: 0,
        hasTemplate: false,
      };
      posMeta.set(norm, entry);
    }
    return entry;
  };

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row || !row.tracks[side]?.on) continue;
    const tr = trackOf(row, side);
    const entry = ensurePos(tr.position);
    if (!entry) continue;
    if (tr.selectType === 'alt') entry.alts++;
    else entry.mains++;
  }

  const keyPrefix = `${side}::`;
  for (const [tplKey, tpl] of Object.entries(doc.slotTemplates ?? {})) {
    if (!tplKey.startsWith(keyPrefix)) continue;
    if (!tpl || (!tpl.imageHash && !tpl.box)) continue;
    const rawPos = tplKey.slice(keyPrefix.length);
    const entry = ensurePos(rawPos);
    if (entry) entry.hasTemplate = true;
  }

  // Track numeric bounds across this property
  let firstNumericPos: number | null = null;
  let lastNumericPos: number | null = null;
  let numericSlotCount = 0;
  for (const entry of posMeta.values()) {
    if (entry.parsed) {
      numericSlotCount++;
      if (firstNumericPos === null || entry.parsed.primary < firstNumericPos) {
        firstNumericPos = entry.parsed.primary;
      }
      if (lastNumericPos === null || entry.parsed.primary > lastNumericPos) {
        lastNumericPos = entry.parsed.primary;
      }
    }
  }

  // Build mapping from normalized old position -> new position string
  const posMap = new Map<string, string>();
  const belowMinErrors: string[] = [];

  if (options.mode === 'shift') {
    const from = Number.isFinite(options.from) ? Math.trunc(options.from) : 1;
    const through =
      options.through !== null && options.through !== undefined && Number.isFinite(options.through)
        ? Math.trunc(options.through)
        : null;
    const delta = Number.isFinite(options.delta) ? Math.trunc(options.delta) : 0;

    if (delta !== 0) {
      for (const [norm, entry] of posMeta.entries()) {
        if (!entry.parsed) continue;
        const p = entry.parsed.primary;
        if (p < from) continue;
        if (through !== null && p > through) continue;
        const next = shiftPositionString(entry.canonical, delta, 1);
        if (next === null) {
          belowMinErrors.push(`"${entry.canonical}" shifted by ${delta} would drop below 1.`);
        } else if (next !== entry.canonical) {
          posMap.set(norm, next);
        }
      }
    }
  } else {
    // Compact / Close Gaps mode: group distinct primary numbers in ascending order
    const startAt = Math.max(1, Number.isFinite(options.startAt) ? Math.trunc(options.startAt) : 1);
    const step = Math.max(1, Number.isFinite(options.step) ? Math.trunc(options.step) : 1);
    const uniquePrimaries = [...new Set([...posMeta.values()].filter((e) => e.parsed).map((e) => e.parsed!.primary))].sort(
      (a, b) => a - b,
    );
    const primaryTarget = new Map<number, number>();
    uniquePrimaries.forEach((p, idx) => {
      primaryTarget.set(p, startAt + idx * step);
    });

    for (const [norm, entry] of posMeta.entries()) {
      if (!entry.parsed) continue;
      const targetPrimary = primaryTarget.get(entry.parsed.primary);
      if (targetPrimary === undefined) continue;
      const next = setPositionPrimary(entry.canonical, targetPrimary, 1);
      if (next && next !== entry.canonical) {
        posMap.set(norm, next);
      }
    }
  }

  // Detect collisions where two distinct slots end up at the same target position
  const targetBuckets = new Map<string, { display: string; sources: string[] }>();
  for (const [norm, entry] of posMeta.entries()) {
    const finalPos = posMap.get(norm) ?? entry.canonical;
    const finalNorm = finalPos.toLowerCase();
    let bucket = targetBuckets.get(finalNorm);
    if (!bucket) {
      bucket = { display: finalPos, sources: [] };
      targetBuckets.set(finalNorm, bucket);
    }
    bucket.sources.push(entry.canonical);
  }
  const collisions: RenumberCollision[] = [];
  for (const bucket of targetBuckets.values()) {
    if (bucket.sources.length > 1) {
      collisions.push({
        targetPos: bucket.display,
        sources: bucket.sources.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })),
      });
    }
  }

  // Compute concrete row updates
  const rowUpdates: Array<{ rowId: string; oldPos: string; newPos: string }> = [];
  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row || !row.tracks[side]?.on) continue;
    const oldPos = trackOf(row, side).position.trim();
    if (!oldPos) continue;
    const mapped = posMap.get(oldPos.toLowerCase());
    if (mapped && mapped !== oldPos) {
      rowUpdates.push({ rowId: id, oldPos, newPos: mapped });
    }
  }

  // Compute concrete slotTemplate moves
  const templateMoves: RenumberTemplateMove[] = [];
  for (const [tplKey, tpl] of Object.entries(doc.slotTemplates ?? {})) {
    if (!tplKey.startsWith(keyPrefix)) continue;
    if (!tpl || (!tpl.imageHash && !tpl.box)) continue;
    const oldNorm = tplKey.slice(keyPrefix.length);
    const mapped = posMap.get(oldNorm);
    if (!mapped) continue;
    const newKey = slotTemplateKey(side, mapped);
    if (newKey !== tplKey) {
      const oldPos = posMeta.get(oldNorm)?.canonical ?? oldNorm;
      templateMoves.push({ oldKey: tplKey, newKey, oldPos, newPos: mapped });
    }
  }

  // Build ordered slot previews (natural numeric order)
  const slotPreviews: RenumberSlotPreview[] = [];
  for (const [norm, newPos] of posMap.entries()) {
    const entry = posMeta.get(norm);
    if (!entry) continue;
    slotPreviews.push({
      oldPos: entry.canonical,
      newPos,
      mains: entry.mains,
      alts: entry.alts,
      hasTemplate: entry.hasTemplate,
    });
  }
  slotPreviews.sort((a, b) => a.oldPos.localeCompare(b.oldPos, undefined, { numeric: true, sensitivity: 'base' }));

  return {
    rowUpdates,
    templateMoves,
    slotPreviews,
    belowMinErrors,
    collisions,
    firstNumericPos,
    lastNumericPos,
    numericSlotCount,
  };
}
