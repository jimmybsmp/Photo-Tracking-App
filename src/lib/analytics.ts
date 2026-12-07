import { propertyList } from '@/state/properties';
import { activeSides, isSideComplete, sideStatusLabel } from '@/state/selectors';
import { trackOf, type RejectRoundEntry, type ShotRow, type Side, type TrackerDocument } from '@/state/schema';

/**
 * 100% Offline QC & Retouching Rejection Analytics Engine + Passphrase-Encrypted
 * `.ptanalytics` Export/Import (compatible from macOS 10.13 High Sierra to M1/latest macOS).
 */

export type RetouchCategoryId =
  | 'color-skin'
  | 'halo-masking'
  | 'cleanup-dust'
  | 'exposure-lighting'
  | 'sharpness-detail'
  | 'crop-framing'
  | 'background-env'
  | 'other';

export interface RetouchCategoryDef {
  id: RetouchCategoryId;
  label: string;
  shortLabel: string;
  color: string;
  /** Concrete pre-flight check instruction for retouchers when this category comes up often. */
  watchlistAdvice: string;
  keywords: readonly string[];
}

export const RETOUCH_CATEGORIES: readonly RetouchCategoryDef[] = [
  {
    id: 'color-skin',
    label: 'Color Cast & Skin Tone',
    shortLabel: 'Color / Skin',
    color: '#f472b6',
    watchlistAdvice:
      'Check skin tones, neutrals, and fabrics for magenta/yellow/cyan color casts and verify CMYK print density across frames in the same spread.',
    keywords: [
      'color',
      'colour',
      'cast',
      'magenta',
      'cyan',
      'yellow',
      'green',
      'red',
      'warm',
      'warmer',
      'cool',
      'cooler',
      'skin',
      'tone',
      'tones',
      'saturation',
      'desaturate',
      'saturated',
      'vibrance',
      'cmyk',
      'tint',
      'orange',
      'pale',
      'grey',
      'gray',
      'white balance',
      'temp',
      'temperature',
      'ruddy',
      'sallow',
    ],
  },
  {
    id: 'halo-masking',
    label: 'Halo, Masking & Edges',
    shortLabel: 'Halo / Mask',
    color: '#38bdf8',
    watchlistAdvice:
      'Inspect subject cutouts, hair edges, collars, andshoulders at 200% zoom for bright/dark masking halos, hard selection lines, or uneven feathering.',
    keywords: [
      'halo',
      'halos',
      'edge',
      'edges',
      'mask',
      'masking',
      'cutout',
      'cut-out',
      'fringe',
      'fringing',
      'hair',
      'feather',
      'feathering',
      'blend',
      'blending',
      'selection',
      'bleed',
      'outline',
      'ghost',
      'ghosting',
      'comp',
      'composite',
      'seam',
      'transition',
    ],
  },
  {
    id: 'cleanup-dust',
    label: 'Dust, Blemishes & Cleanup',
    shortLabel: 'Dust / Cleanup',
    color: '#fbbf24',
    watchlistAdvice:
      'Scan sensor dust spots, stray hairs, lint on dark jackets/lapels, collar wrinkles, eyeglass glare, and stray cords before marking Retouched.',
    keywords: [
      'dust',
      'speck',
      'specks',
      'spot',
      'spots',
      'blemish',
      'stray',
      'flyaway',
      'flyaways',
      'lint',
      'wrinkle',
      'wrinkles',
      'crease',
      'collar',
      'lapel',
      'shirt',
      'tie',
      'jacket',
      'button',
      'stain',
      'scratch',
      'wire',
      'cord',
      'cable',
      'trash',
      'reflection',
      'glare',
      'glasses',
      'eyeglass',
      'teeth',
      'eye',
      'eyes',
      'under-eye',
      'bags',
      'shine',
      'sweat',
      'clean',
      'cleanup',
      'remove',
    ],
  },
  {
    id: 'exposure-lighting',
    label: 'Exposure, Contrast & Dodge/Burn',
    shortLabel: 'Exposure / D&B',
    color: '#a78bfa',
    watchlistAdvice:
      'Balance face luminance and shadow detail; avoid muddy midtones, blown highlights, or uneven dodge-and-burn patches.',
    keywords: [
      'exposure',
      'dark',
      'darker',
      'bright',
      'brighter',
      'brighten',
      'darken',
      'shadow',
      'shadows',
      'highlight',
      'highlights',
      'contrast',
      'flat',
      'muddy',
      'dodge',
      'burn',
      'blown',
      'overexposed',
      'underexposed',
      'midtone',
      'midtones',
      'levels',
      'curves',
      'vignette',
      'hotspot',
      'falloff',
      'lighting',
      'light',
    ],
  },
  {
    id: 'sharpness-detail',
    label: 'Focus, Sharpness & Grain',
    shortLabel: 'Sharpness / Grain',
    color: '#34d399',
    watchlistAdvice:
      'Verify eye/badge sharpness, natural skin texture (no plastic over-smoothing), and consistent noise/grain across cloned areas.',
    keywords: [
      'sharp',
      'sharpen',
      'sharpness',
      'soft',
      'blur',
      'blurry',
      'focus',
      'motion',
      'noise',
      'noisy',
      'grain',
      'grainy',
      'artifact',
      'artifacts',
      'banding',
      'moire',
      'pixel',
      'pixelated',
      'resolution',
      'texture',
      'smooth',
      'plastic',
      'detail',
    ],
  },
  {
    id: 'crop-framing',
    label: 'Crop, Framing & Alignment',
    shortLabel: 'Crop / Align',
    color: '#fb923c',
    watchlistAdvice:
      'Check vertical/horizontal architectural lines, headroom, spread gutter safety, and crop consistency with adjacent slot selects.',
    keywords: [
      'crop',
      'cropping',
      'tight',
      'loose',
      'headroom',
      'cutoff',
      'cut off',
      'tilt',
      'tilted',
      'crooked',
      'horizon',
      'straighten',
      'level',
      'align',
      'alignment',
      'center',
      'centered',
      'centred',
      'margin',
      'gutter',
      'trim',
      'bleed',
      'aspect',
      'framing',
      'composition',
    ],
  },
  {
    id: 'background-env',
    label: 'Background & Distractions',
    shortLabel: 'Background',
    color: '#2dd4bf',
    watchlistAdvice:
      'Clean up distracting background elements, wall seams, exit signs, and clone-stamp repetition patterns.',
    keywords: [
      'background',
      'bg',
      'backdrop',
      'wall',
      'floor',
      'ceiling',
      'distracting',
      'distraction',
      'clutter',
      'exit sign',
      'vent',
      'outlet',
      'crowd',
      'chair',
      'table',
      'plant',
      'window',
      'extend',
      'clone',
      'patch',
    ],
  },
  {
    id: 'other',
    label: 'General / Art Direction',
    shortLabel: 'General / Notes',
    color: '#94a3b8',
    watchlistAdvice:
      'Review specific creative direction, expression notes, and layout placement instructions before submitting to QC.',
    keywords: [],
  },
];

export const CATEGORY_BY_ID: Record<RetouchCategoryId, RetouchCategoryDef> = Object.fromEntries(
  RETOUCH_CATEGORIES.map((c) => [c.id, c]),
) as Record<RetouchCategoryId, RetouchCategoryDef>;

/** Classify a piece of feedback text into one or more retouching categories. */
export function classifyFeedbackText(text: string): RetouchCategoryId[] {
  const lower = text.toLowerCase();
  const matched: RetouchCategoryId[] = [];
  for (const cat of RETOUCH_CATEGORIES) {
    if (cat.id === 'other') continue;
    for (const kw of cat.keywords) {
      const regex = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (regex.test(lower)) {
        matched.push(cat.id);
        break;
      }
    }
  }
  return matched.length > 0 ? matched : ['other'];
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'from',
  'have',
  'has',
  'was',
  'were',
  'are',
  'is',
  'be',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'it',
  'its',
  'as',
  'or',
  'an',
  'a',
  'too',
  'very',
  'bit',
  'little',
  'slightly',
  'more',
  'less',
  'please',
  'need',
  'needs',
  'make',
  'try',
  'look',
  'looks',
  'still',
  'some',
  'all',
  'can',
  'we',
  'you',
  'shot',
  'image',
  'photo',
  'frame',
  'side',
  'left',
  'right',
  'top',
  'bottom',
  'area',
  'part',
  'fix',
  'check',
]);

/** Extract normalized clauses and meaningful 2-3 word technical phrases from a feedback note. */
export function extractPhrasesFromNote(note: string): string[] {
  const cleaned = note
    .replace(/^#\d+\s*:\s*/g, '')
    .trim();
  if (!cleaned) return [];

  const results = new Set<string>();
  const clauses = cleaned
    .split(/[.;•·\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const normClause = clause
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const words = normClause.split(' ').filter(Boolean);
    if (words.length >= 2 && words.length <= 6) {
      results.add(normClause);
    }
    const contentWords = words.filter((w) => w.length > 2 && !STOP_WORDS.has(w));
    for (let i = 0; i < contentWords.length - 1; i++) {
      results.add(`${contentWords[i]} ${contentWords[i + 1]}`);
      if (i < contentWords.length - 2) {
        results.add(`${contentWords[i]} ${contentWords[i + 1]} ${contentWords[i + 2]}`);
      }
    }
  }
  return [...results];
}

export type FeedbackSourceKind = 'qc-markup' | 'qc-note' | 'office-note' | 'concern' | 'reject-round';

export interface FeedbackPoint {
  id: string;
  rowId: string;
  shotNum: string;
  side: Side;
  propName: string;
  propShort: string;
  position: string;
  retoucher: string;
  source: FeedbackSourceKind;
  text: string;
  categories: RetouchCategoryId[];
  at: number;
  author: string;
  fixed: boolean;
}

export interface CategoryStat {
  id: RetouchCategoryId;
  label: string;
  shortLabel: string;
  color: string;
  watchlistAdvice: string;
  count: number;
  /** Percentage of total feedback points (0..100). */
  sharePct: number;
  shotCount: number;
  sampleNotes: string[];
  shotRefs: Array<{ rowId: string; shotNum: string; side: Side; propShort: string }>;
}

export interface PhraseStat {
  phrase: string;
  count: number;
  category: RetouchCategoryId;
  shotRefs: Array<{ rowId: string; shotNum: string; side: Side; propShort: string; retoucher: string }>;
}

export interface ShotBounceRecord {
  rowId: string;
  shotNum: string;
  side: Side;
  propName: string;
  propShort: string;
  propColor: string;
  position: string;
  retoucher: string;
  statusLabel: string;
  isCurrentlyRejected: boolean;
  isComplete: boolean;
  /** Total back-and-forth rejection rounds (QC + Office). */
  rounds: number;
  qcRounds: number;
  officeRounds: number;
  markupPinCount: number;
  concernCount: number;
  categories: RetouchCategoryId[];
  roundHistory: RejectRoundEntry[];
  feedbackNotes: string[];
}

export interface RetoucherQualityStat {
  retoucher: string;
  assigned: number;
  /** Placements that have reached QC (either passed QC or been rejected at least once). */
  evaluated: number;
  /** Placements that passed QC with 0 rejection rounds. */
  firstPassCount: number;
  /** 0..100 percentage of evaluated placements approved on the first pass. */
  firstPassRate: number;
  /** Placements with >= 1 rejection round. */
  rejectedPlacements: number;
  /** Placements with >= 2 back-and-forth rejection rounds. */
  multiBouncePlacements: number;
  /** Total rejection rounds across all placements assigned to this retoucher. */
  totalRejectRounds: number;
  /** Average rejection rounds per rejected placement (e.g. 1.8x). */
  avgBouncesWhenRejected: number;
  /** Total individual QC markup pins + reject notes on their placements. */
  totalFeedbackPoints: number;
  topCategories: Array<{ id: RetouchCategoryId; label: string; shortLabel: string; color: string; count: number }>;
  topPhrases: Array<{ phrase: string; count: number }>;
}

export interface WatchlistItem {
  id: string;
  kind: 'auto-category' | 'auto-phrase' | 'custom';
  title: string;
  detail: string;
  category?: RetouchCategoryId;
  occurrences: number;
  affectedShots: number;
}

export interface AnalyticsFilter {
  property?: 'all' | Side;
  retoucher?: 'all' | string;
  source?: 'all' | 'qc' | 'office' | 'concern';
  category?: 'all' | RetouchCategoryId;
}

export interface AnalyticsSnapshot {
  kind: 'phototrack-analytics-snapshot';
  version: 1;
  id: string;
  exportedAt: number;
  shootName: string;
  shootLead: string;
  shootDate: string;
  totalShots: number;
  totalPlacements: number;
  evaluatedPlacements: number;
  firstPassCount: number;
  firstPassRate: number;
  rejectedPlacements: number;
  rejectRate: number;
  multiBouncePlacements: number;
  multiBounceRate: number;
  totalRejectRounds: number;
  avgRoundsPerRejected: number;
  totalFeedbackPoints: number;
  totalMarkupPins: number;
  categories: CategoryStat[];
  phrases: PhraseStat[];
  shotBounces: ShotBounceRecord[];
  retouchers: RetoucherQualityStat[];
  watchlist: WatchlistItem[];
  feedbackPoints: FeedbackPoint[];
}

/**
 * Reconstruct the effective rejection rounds for a (row, side) track.
 * Uses `track.rejectHistory` when present, and back-fills from current flags,
 * `qcMarkupItems`, `qcRejectNotes`, and `officeRejectNotes` for legacy files
 * or shots where notes were added before `rejectHistory` existed.
 */
export function effectiveRejectRounds(row: ShotRow, side: Side): {
  rounds: RejectRoundEntry[];
  qcRounds: number;
  officeRounds: number;
} {
  const t = trackOf(row, side);
  const rounds: RejectRoundEntry[] = [...t.rejectHistory];

  const hasQcHistory = rounds.some((r) => r.kind === 'qc');
  const hasOfficeHistory = rounds.some((r) => r.kind === 'office');

  // If the shot has QC reject flags, QC reject notes, or QC markup items, ensure at least 1 QC round is represented.
  if (!hasQcHistory && (t.qcReject || t.qcRejectNotes.trim() || t.qcMarkupItems.length > 0)) {
    const parts: string[] = [];
    if (t.qcRejectNotes.trim()) parts.push(t.qcRejectNotes.trim());
    for (const item of t.qcMarkupItems) {
      if (item.note.trim()) parts.push(`#${item.number}: ${item.note.trim()}`);
    }
    const stamp = row.fieldTimes[`${side}.qcReject`] ?? row.fieldTimes[`${side}.qcMarkupItems`] ?? row.fieldTimes[`${side}.qcRejectNotes`];
    rounds.push({
      id: `synth-qc-${row.id}-${side}`,
      at: stamp?.t ?? t.qcMarkupItems[0]?.createdAt ?? 0,
      kind: 'qc',
      by: stamp?.u ?? t.qcMarkupItems[0]?.createdBy ?? 'QC',
      retoucher: t.retoucher.trim(),
      notes: parts.join(' · ') || 'Placed on QC reject',
      itemCount: t.qcMarkupItems.length,
    });
  }

  // Similarly, if the shot has Office reject or Office reject notes, ensure at least 1 Office round is represented.
  if (!hasOfficeHistory && (t.officeReject || t.officeRejectNotes.trim())) {
    const stamp = row.fieldTimes[`${side}.officeReject`] ?? row.fieldTimes[`${side}.officeRejectNotes`];
    rounds.push({
      id: `synth-off-${row.id}-${side}`,
      at: stamp?.t ?? 0,
      kind: 'office',
      by: stamp?.u ?? 'Office',
      retoucher: t.retoucher.trim(),
      notes: t.officeRejectNotes.trim() || 'Placed on Office reject',
      itemCount: 0,
    });
  }

  rounds.sort((a, b) => a.at - b.at);
  const qcRounds = rounds.filter((r) => r.kind === 'qc').length;
  const officeRounds = rounds.filter((r) => r.kind === 'office').length;
  return { rounds, qcRounds, officeRounds };
}

/**
 * Run the full offline QC & Retouching Rejection Analysis over a `TrackerDocument`.
 */
export function analyzeDocument(doc: TrackerDocument, filter: AnalyticsFilter = {}): AnalyticsSnapshot {
  const props = propertyList(doc.properties);
  const propFilter = filter.property && filter.property !== 'all' ? filter.property : null;
  const retoucherFilter =
    filter.retoucher && filter.retoucher !== 'all' ? filter.retoucher.trim().toLowerCase() : null;
  const sourceFilter = filter.source && filter.source !== 'all' ? filter.source : null;
  const categoryFilter = filter.category && filter.category !== 'all' ? filter.category : null;

  let totalPlacements = 0;
  let evaluatedPlacements = 0;
  let firstPassCount = 0;
  let rejectedPlacements = 0;
  let multiBouncePlacements = 0;
  let totalRejectRounds = 0;
  let totalMarkupPins = 0;

  const feedbackPoints: FeedbackPoint[] = [];
  const shotBounces: ShotBounceRecord[] = [];
  const retoucherMap = new Map<
    string,
    {
      name: string;
      assigned: number;
      evaluated: number;
      firstPassCount: number;
      rejectedPlacements: number;
      multiBouncePlacements: number;
      totalRejectRounds: number;
      totalFeedbackPoints: number;
      catCounts: Map<RetouchCategoryId, number>;
      phraseCounts: Map<string, number>;
    }
  >();

  const ensureRetoucher = (rawName: string) => {
    const clean = rawName.trim() || 'Unassigned';
    const key = clean.toLowerCase();
    let entry = retoucherMap.get(key);
    if (!entry) {
      entry = {
        name: clean,
        assigned: 0,
        evaluated: 0,
        firstPassCount: 0,
        rejectedPlacements: 0,
        multiBouncePlacements: 0,
        totalRejectRounds: 0,
        totalFeedbackPoints: 0,
        catCounts: new Map(),
        phraseCounts: new Map(),
      };
      retoucherMap.set(key, entry);
    }
    return entry;
  };

  for (const rowId of doc.rowIds) {
    const row = doc.rows[rowId];
    if (!row) continue;
    const shotNum = row.shotNum || row.elvisName || 'Untitled';
    const sides = activeSides(row, props);

    for (const side of sides) {
      if (propFilter && side !== propFilter) continue;
      const prop = doc.properties[side];
      const propName = prop?.name ?? side;
      const propShort = prop?.short ?? side.toUpperCase();
      const propColor = prop?.color ?? '#60a5fa';
      const t = trackOf(row, side);
      const retoucherName = t.retoucher.trim() || 'Unassigned';

      if (retoucherFilter) {
        if (retoucherFilter === 'unassigned') {
          if (t.retoucher.trim() !== '') continue;
        } else if (retoucherName.toLowerCase() !== retoucherFilter) {
          continue;
        }
      }

      totalPlacements++;
      const rStat = ensureRetoucher(retoucherName);
      rStat.assigned++;

      const { rounds, qcRounds, officeRounds } = effectiveRejectRounds(row, side);
      const sideConcerns = Object.values(row.comments).filter(
        (c) => c.kind === 'concern' && !c.replyTo && (c.side === side || c.side === null),
      );

      // Collect all granular feedback points for this (row, side)
      const placementPoints: FeedbackPoint[] = [];
      const seenNotesInPlacement = new Set<string>();

      const addPoint = (source: FeedbackSourceKind, text: string, at: number, author: string, fixed: boolean) => {
        const trimmed = text.trim();
        if (!trimmed) return;
        if (sourceFilter === 'qc' && source !== 'qc-markup' && source !== 'qc-note' && source !== 'reject-round') return;
        if (sourceFilter === 'office' && source !== 'office-note') return;
        if (sourceFilter === 'concern' && source !== 'concern') return;

        const cats = classifyFeedbackText(trimmed);
        if (categoryFilter && !cats.includes(categoryFilter)) return;

        const dedupeKey = `${source}:${trimmed.toLowerCase()}`;
        if (seenNotesInPlacement.has(dedupeKey)) return;
        seenNotesInPlacement.add(dedupeKey);

        const pt: FeedbackPoint = {
          id: `${rowId}-${side}-${placementPoints.length}`,
          rowId,
          shotNum,
          side,
          propName,
          propShort,
          position: t.position,
          retoucher: retoucherName,
          source,
          text: trimmed,
          categories: cats,
          at,
          author,
          fixed,
        };
        placementPoints.push(pt);
        feedbackPoints.push(pt);

        rStat.totalFeedbackPoints++;
        for (const cId of cats) {
          rStat.catCounts.set(cId, (rStat.catCounts.get(cId) ?? 0) + 1);
        }
        for (const phrase of extractPhrasesFromNote(trimmed)) {
          rStat.phraseCounts.set(phrase, (rStat.phraseCounts.get(phrase) ?? 0) + 1);
        }
      };

      // 1. Numbered QC Markup Pins
      totalMarkupPins += t.qcMarkupItems.length;
      for (const item of t.qcMarkupItems) {
        if (item.note.trim()) {
          addPoint(
            'qc-markup',
            `#${item.number}: ${item.note.trim()}`,
            item.createdAt,
            item.createdBy || 'QC',
            item.fixed,
          );
        }
      }

      // 2. General QC Reject Notes
      if (t.qcRejectNotes.trim()) {
        const stamp = row.fieldTimes[`${side}.qcRejectNotes`];
        addPoint('qc-note', t.qcRejectNotes.trim(), stamp?.t ?? 0, stamp?.u || 'QC', !t.qcReject);
      }

      // 3. Office Reject Notes
      if (t.officeRejectNotes.trim()) {
        const stamp = row.fieldTimes[`${side}.officeRejectNotes`];
        addPoint('office-note', t.officeRejectNotes.trim(), stamp?.t ?? 0, stamp?.u || 'Office', !t.officeReject);
      }

      // 4. Historical round notes from previous rejection rounds that may have been overwritten in current fields
      for (const r of rounds) {
        if (!r.notes.trim()) continue;
        const segments = r.notes.split(' · ').map((s) => s.trim()).filter(Boolean);
        for (const seg of segments) {
          const isMarkup = /^#\d+:/.test(seg);
          const source: FeedbackSourceKind =
            r.kind === 'office' ? 'office-note' : isMarkup ? 'qc-markup' : 'qc-note';
          addPoint(source, seg, r.at, r.by || (r.kind === 'office' ? 'Office' : 'QC'), !t.qcReject && !t.officeReject);
        }
      }

      // 5. Executive Concerns
      for (const c of sideConcerns) {
        addPoint('concern', c.text, c.at, c.author || 'Executive', c.resolved);
      }

      const totalRoundsForSide = rounds.length;
      const hasReachedQcOrReject =
        t.pipeline.qc ||
        t.pipeline.assembled ||
        t.pipeline.submitted ||
        t.pipeline.approved ||
        totalRoundsForSide > 0 ||
        t.qcReject ||
        t.officeReject;

      if (hasReachedQcOrReject) {
        evaluatedPlacements++;
        rStat.evaluated++;
        if (totalRoundsForSide === 0 && !t.qcReject && !t.officeReject) {
          firstPassCount++;
          rStat.firstPassCount++;
        }
      }

      if (totalRoundsForSide > 0) {
        rejectedPlacements++;
        totalRejectRounds += totalRoundsForSide;
        rStat.rejectedPlacements++;
        rStat.totalRejectRounds += totalRoundsForSide;
        if (totalRoundsForSide >= 2) {
          multiBouncePlacements++;
          rStat.multiBouncePlacements++;
        }
      }

      if (totalRoundsForSide > 0 || placementPoints.length > 0) {
        const catSet = new Set<RetouchCategoryId>();
        for (const pt of placementPoints) {
          for (const cId of pt.categories) catSet.add(cId);
        }
        if (catSet.size === 0) catSet.add('other');
        if (!categoryFilter || catSet.has(categoryFilter)) {
          shotBounces.push({
            rowId,
            shotNum,
            side,
            propName,
            propShort,
            propColor,
            position: t.position,
            retoucher: retoucherName,
            statusLabel: sideStatusLabel(row, side),
            isCurrentlyRejected: t.qcReject || t.officeReject,
            isComplete: isSideComplete(row, side),
            rounds: totalRoundsForSide,
            qcRounds,
            officeRounds,
            markupPinCount: t.qcMarkupItems.length,
            concernCount: sideConcerns.length,
            categories: [...catSet],
            roundHistory: rounds,
            feedbackNotes: placementPoints.map((p) => p.text),
          });
        }
      }
    }
  }

  // Sort high-bounce shots: highest rounds first, then markup pin count, then currently rejected
  shotBounces.sort(
    (a, b) =>
      b.rounds - a.rounds ||
      b.markupPinCount + b.concernCount - (a.markupPinCount + a.concernCount) ||
      Number(b.isCurrentlyRejected) - Number(a.isCurrentlyRejected) ||
      a.shotNum.localeCompare(b.shotNum, undefined, { numeric: true }),
  );

  // Aggregate Category Stats
  const catMap = new Map<
    RetouchCategoryId,
    {
      count: number;
      shots: Map<string, { rowId: string; shotNum: string; side: Side; propShort: string }>;
      samples: string[];
    }
  >();
  for (const cat of RETOUCH_CATEGORIES) {
    catMap.set(cat.id, { count: 0, shots: new Map(), samples: [] });
  }

  for (const pt of feedbackPoints) {
    for (const cId of pt.categories) {
      const entry = catMap.get(cId)!;
      entry.count++;
      entry.shots.set(`${pt.rowId}:${pt.side}`, {
        rowId: pt.rowId,
        shotNum: pt.shotNum,
        side: pt.side,
        propShort: pt.propShort,
      });
      const cleanSample = pt.text.replace(/^#\d+\s*:\s*/, '').trim();
      if (cleanSample && entry.samples.length < 4 && !entry.samples.includes(cleanSample)) {
        entry.samples.push(cleanSample);
      }
    }
  }

  const totalFeedbackPoints = feedbackPoints.length;
  const categories: CategoryStat[] = RETOUCH_CATEGORIES.map((def) => {
    const data = catMap.get(def.id)!;
    return {
      id: def.id,
      label: def.label,
      shortLabel: def.shortLabel,
      color: def.color,
      watchlistAdvice: def.watchlistAdvice,
      count: data.count,
      sharePct: totalFeedbackPoints > 0 ? Math.round((data.count / totalFeedbackPoints) * 100) : 0,
      shotCount: data.shots.size,
      sampleNotes: data.samples,
      shotRefs: [...data.shots.values()],
    };
  })
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count);

  // Aggregate Exact Phrases & Callouts
  const phraseMap = new Map<
    string,
    {
      count: number;
      category: RetouchCategoryId;
      shots: Map<string, { rowId: string; shotNum: string; side: Side; propShort: string; retoucher: string }>;
    }
  >();

  for (const pt of feedbackPoints) {
    const extracted = extractPhrasesFromNote(pt.text);
    const primaryCat = pt.categories[0] ?? 'other';
    for (const phrase of extracted) {
      let pEntry = phraseMap.get(phrase);
      if (!pEntry) {
        pEntry = { count: 0, category: primaryCat, shots: new Map() };
        phraseMap.set(phrase, pEntry);
      }
      pEntry.count++;
      pEntry.shots.set(`${pt.rowId}:${pt.side}`, {
        rowId: pt.rowId,
        shotNum: pt.shotNum,
        side: pt.side,
        propShort: pt.propShort,
        retoucher: pt.retoucher,
      });
    }
  }

  // Deduplicate sub-phrases when a longer phrase has the exact same count
  const rawPhrases = [...phraseMap.entries()]
    .map(([phrase, data]) => ({
      phrase,
      count: data.count,
      category: data.category,
      shotRefs: [...data.shots.values()],
    }))
    .sort((a, b) => b.count - a.count || b.phrase.length - a.phrase.length);

  const phrases: PhraseStat[] = [];
  for (const cand of rawPhrases) {
    if (
       phrases.some(
        (existing) =>
          existing.count === cand.count &&
          (existing.phrase.includes(cand.phrase) || cand.phrase.includes(existing.phrase)),
      )
    ) {
      continue;
    }
    phrases.push(cand);
    if (phrases.length >= 16) break;
  }

  // Aggregate Retoucher Stats
  const retouchers: RetoucherQualityStat[] = [...retoucherMap.values()]
    .map((r) => {
      const topCategories = [...r.catCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([id, count]) => {
          const def = CATEGORY_BY_ID[id];
          return { id, label: def.label, shortLabel: def.shortLabel, color: def.color, count };
        });
      const topPhrases = [...r.phraseCounts.entries()]
        .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
        .slice(0, 3)
        .map(([phrase, count]) => ({ phrase, count }));

      return {
        retoucher: r.name,
        assigned: r.assigned,
        evaluated: r.evaluated,
        firstPassCount: r.firstPassCount,
        firstPassRate: r.evaluated > 0 ? Math.round((r.firstPassCount / r.evaluated) * 100) : 100,
        rejectedPlacements: r.rejectedPlacements,
        multiBouncePlacements: r.multiBouncePlacements,
        totalRejectRounds: r.totalRejectRounds,
        avgBouncesWhenRejected:
          r.rejectedPlacements > 0 ? Math.round((r.totalRejectRounds / r.rejectedPlacements) * 10) / 10 : 0,
        totalFeedbackPoints: r.totalFeedbackPoints,
        topCategories,
        topPhrases,
      };
    })
    .sort(
      (a, b) =>
        b.totalRejectRounds - a.totalRejectRounds ||
        b.totalFeedbackPoints - a.totalFeedbackPoints ||
        b.assigned - a.assigned,
    );

  // Build Actionable Pre-QC Retoucher Watchlist
  const watchlist: WatchlistItem[] = [];

  for (const customRule of doc.watchlistCustom ?? []) {
    if (!customRule.trim()) continue;
    watchlist.push({
      id: `custom-${customRule}`,
      kind: 'custom',
      title: customRule.trim(),
      detail: 'Team standard Pre-QC rule pinned for all retouchers.',
      occurrences: 0,
      affectedShots: 0,
    });
  }

  for (const cat of categories.slice(0, 4)) {
    const sampleText =
      cat.sampleNotes.length > 0 ? ` Common callouts: "${cat.sampleNotes.slice(0, 2).join('", "')}".` : '';
    watchlist.push({
      id: `cat-${cat.id}`,
      kind: 'auto-category',
      title: `${cat.label} (${cat.count} ${cat.count === 1 ? 'point' : 'points'} across ${cat.shotCount} ${cat.shotCount === 1 ? 'shot' : 'shots'})`,
      detail: `${cat.watchlistAdvice}${sampleText}`,
      category: cat.id,
      occurrences: cat.count,
      affectedShots: cat.shotCount,
    });
  }

  for (const p of phrases.filter((ph) => ph.count >= 2).slice(0, 4)) {
    watchlist.push({
      id: `phrase-${p.phrase}`,
      kind: 'auto-phrase',
      title: `Watch out for "${p.phrase}"`,
      detail: `Flagged ${p.count} times across ${p.shotRefs.length} ${p.shotRefs.length === 1 ? 'placement' : 'placements'} (${p.shotRefs
        .slice(0, 4)
        .map((s) => `${s.shotNum} [${s.propShort}]`)
        .join(', ')}).`,
      category: p.category,
      occurrences: p.count,
      affectedShots: p.shotRefs.length,
    });
  }

  const firstPassRate = evaluatedPlacements > 0 ? Math.round((firstPassCount / evaluatedPlacements) * 100) : 100;
  const rejectRate = totalPlacements > 0 ? Math.round((rejectedPlacements / totalPlacements) * 100) : 0;
  const multiBounceRate = totalPlacements > 0 ? Math.round((multiBouncePlacements / totalPlacements) * 100) : 0;
  const avgRoundsPerRejected =
    rejectedPlacements > 0 ? Math.round((totalRejectRounds / rejectedPlacements) * 10) / 10 : 0;

  return {
    kind: 'phototrack-analytics-snapshot',
    version: 1,
    id: `${doc.header.event || 'shoot'}-${Date.now()}`,
    exportedAt: Date.now(),
    shootName: doc.header.event.trim() || 'Untitled shoot',
    shootLead: doc.header.name.trim() || '',
    shootDate: doc.header.date.trim() || '',
    totalShots: doc.rowIds.length,
    totalPlacements,
    evaluatedPlacements,
    firstPassCount,
    firstPassRate,
    rejectedPlacements,
    rejectRate,
    multiBouncePlacements,
    multiBounceRate,
    totalRejectRounds,
    avgRoundsPerRejected,
    totalFeedbackPoints,
    totalMarkupPins,
    categories,
    phrases,
    shotBounces,
    retouchers,
    watchlist,
    feedbackPoints,
  };
}

/* ------------------------------------------------------------------ *
 * Passphrase-Encrypted `.ptanalytics` Format
 * Supports Web Crypto AES-256-GCM + Pure-TS SHA-256 CTR/HMAC fallback
 * so macOS 10.13 High Sierra (`file://` Safari) and M1 Macs interoperate
 * 100% offline with zero external dependencies.
 * ------------------------------------------------------------------ */

export const ENCRYPTED_ANALYTICS_KIND = 'phototrack-encrypted-analytics';

export interface EncryptedAnalyticsEnvelope {
  kind: typeof ENCRYPTED_ANALYTICS_KIND;
  version: 1;
  cipher: 'sha256-ctr-hmac-v1';
  iterations: number;
  /** Hex-encoded 16-byte random salt. */
  salt: string;
  /** Hex-encoded 16-byte random IV / nonce. */
  iv: string;
  /** Hex-encoded ciphertext bytes. */
  ciphertext: string;
  /** Hex-encoded 32-byte HMAC-SHA256 authentication tag over (salt || iv || ciphertext). */
  mac: string;
  /** Hint for UI before unlocking (never contains sensitive notes or names). */
  createdAt: number;
}

export function isEncryptedAnalyticsEnvelope(raw: unknown): raw is EncryptedAnalyticsEnvelope {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as Record<string, unknown>).kind === ENCRYPTED_ANALYTICS_KIND &&
    typeof (raw as Record<string, unknown>).ciphertext === 'string' &&
    typeof (raw as Record<string, unknown>).mac === 'string'
  );
}

export function isAnalyticsSnapshot(raw: unknown): raw is AnalyticsSnapshot {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as Record<string, unknown>).kind === 'phototrack-analytics-snapshot'
  );
}

/* --- Pure TypeScript SHA-256, HMAC-SHA256, PBKDF2-SHA256 & CTR Cipher --- */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(msg: Uint8Array): Uint8Array {
  const bitLen = msg.length * 8;
  const padLen = ((msg.length + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  let k = key;
  if (k.length > blockSize) k = sha256Bytes(k);
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    const b = i < k.length ? k[i] : 0;
    ipad[i] = b ^ 0x36;
    opad[i] = b ^ 0x5c;
  }
  const inner = new Uint8Array(blockSize + data.length);
  inner.set(ipad);
  inner.set(data, blockSize);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(blockSize + 32);
  outer.set(opad);
  outer.set(innerHash, blockSize);
  return sha256Bytes(outer);
}

/** Derive 64 bytes (32-byte encryption key + 32-byte MAC key) via PBKDF2-HMAC-SHA256. */
function deriveKeyMaterial(passphrase: string, salt: Uint8Array, iterations: number): { encKey: Uint8Array; macKey: Uint8Array } {
  const passBytes = new TextEncoder().encode(passphrase);
  const deriveBlock = (blockNum: number): Uint8Array => {
    const saltBlock = new Uint8Array(salt.length + 4);
    saltBlock.set(salt);
    new DataView(saltBlock.buffer).setUint32(salt.length, blockNum, false);
    let u = hmacSha256(passBytes, saltBlock);
    const out = new Uint8Array(u);
    for (let i = 1; i < iterations; i++) {
      u = hmacSha256(passBytes, u);
      for (let j = 0; j < 32; j++) out[j] ^= u[j];
    }
    return out;
  };
  return {
    encKey: deriveBlock(1),
    macKey: deriveBlock(2),
  };
}

function cryptSha256Ctr(encKey: Uint8Array, iv: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const counterBlock = new Uint8Array(iv.length + 4);
  counterBlock.set(iv);
  const view = new DataView(counterBlock.buffer);

  let blockIndex = 0;
  for (let offset = 0; offset < input.length; offset += 32) {
    view.setUint32(iv.length, blockIndex++, false);
    const keystream = hmacSha256(encKey, counterBlock);
    const chunk = Math.min(32, input.length - offset);
    for (let i = 0; i < chunk; i++) {
      out[offset + i] = input[offset + i] ^ keystream[i];
    }
  }
  return out;
}

function randomBytes(len: number): Uint8Array {
  const buf = new Uint8Array(len);
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(buf);
  } else {
    for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return buf;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function concatBytes(a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length + c.length);
  out.set(a, 0);
  out.set(b, a.length);
  out.set(c, a.length + b.length);
  return out;
}

/**
 * Encrypt an `AnalyticsSnapshot` with a user passphrase into a portable,
 * authenticated `.ptanalytics` JSON string.
 */
export function encryptAnalyticsSnapshot(snapshot: AnalyticsSnapshot, passphrase: string, iterations = 4000): string {
  if (!passphrase) throw new Error('A passphrase is required to encrypt the analytics file.');
  const salt = randomBytes(16);
  const iv = randomBytes(16);
  const { encKey, macKey } = deriveKeyMaterial(passphrase, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(snapshot));
  const ciphertext = cryptSha256Ctr(encKey, iv, plaintext);
  const mac = hmacSha256(macKey, concatBytes(salt, iv, ciphertext));

  const envelope: EncryptedAnalyticsEnvelope = {
    kind: ENCRYPTED_ANALYTICS_KIND,
    version: 1,
    cipher: 'sha256-ctr-hmac-v1',
    iterations,
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    ciphertext: bytesToHex(ciphertext),
    mac: bytesToHex(mac),
    createdAt: Date.now(),
  };
  return JSON.stringify(envelope, null, 2);
}

/**
 * Verify the HMAC authentication tag and decrypt an `EncryptedAnalyticsEnvelope`
 * using the user's passphrase. Throws a clear error if the passphrase is wrong.
 */
export function decryptAnalyticsSnapshot(envelope: EncryptedAnalyticsEnvelope, passphrase: string): AnalyticsSnapshot {
  if (!passphrase) throw new Error('Enter the passphrase to unlock this analytics report.');
  const salt = hexToBytes(envelope.salt);
  const iv = hexToBytes(envelope.iv);
  const ciphertext = hexToBytes(envelope.ciphertext);
  const expectedMac = hexToBytes(envelope.mac);
  const iterations = Number.isFinite(envelope.iterations) && envelope.iterations > 0 ? envelope.iterations : 4000;

  const { encKey, macKey } = deriveKeyMaterial(passphrase, salt, iterations);
  const computedMac = hmacSha256(macKey, concatBytes(salt, iv, ciphertext));

  if (computedMac.length !== expectedMac.length) {
    throw new Error('Incorrect passphrase or corrupted analytics file.');
  }
  let diff = 0;
  for (let i = 0; i < computedMac.length; i++) {
    diff |= computedMac[i] ^ expectedMac[i];
  }
  if (diff !== 0) {
    throw new Error('Incorrect passphrase — could not unlock this analytics report.');
  }

  const plaintextBytes = cryptSha256Ctr(encKey, iv, ciphertext);
  const jsonText = new TextDecoder().decode(plaintextBytes);
  const parsed = JSON.parse(jsonText) as unknown;
  if (!isAnalyticsSnapshot(parsed)) {
    throw new Error('Decrypted file is not a valid PhotoTrack analytics snapshot.');
  }
  return parsed;
}
