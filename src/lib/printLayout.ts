import { layoutSlots, type LayoutSlot } from '@/state/selectors';
import { type Side, type TrackerDocument } from '@/state/schema';

/**
 * Pure pagination, paper geometry, and preference helpers for the Print Layout
 * Composer (`PrintLayoutModal.tsx`).
 */

export type PaperSizeId = 'letter' | 'tabloid' | 'legal' | 'a4';
export type PageOrientation = 'landscape' | 'portrait';
export type PrintLayoutMode = 'grid' | 'rows';
export type PhotoFitMode = 'contain' | 'cover';

export interface PaperSpec {
  id: PaperSizeId;
  label: string;
  /** Portrait width in millimeters. */
  wMm: number;
  /** Portrait height in millimeters. */
  hMm: number;
}

export const PAPER_SIZES: Record<PaperSizeId, PaperSpec> = {
  letter: { id: 'letter', label: 'Letter (8.5 × 11")', wMm: 215.9, hMm: 279.4 },
  tabloid: { id: 'tabloid', label: 'Tabloid (11 × 17")', wMm: 279.4, hMm: 431.8 },
  legal: { id: 'legal', label: 'Legal (8.5 × 14")', wMm: 215.9, hMm: 355.6 },
  a4: { id: 'a4', label: 'A4 (210 × 297 mm)', wMm: 210, hMm: 297 },
};

export interface GridPreset {
  label: string;
  cols: number;
  rows: number;
}

export const GRID_PRESETS: GridPreset[] = [
  { label: '2 / pg', cols: 2, rows: 1 },
  { label: '4 / pg', cols: 2, rows: 2 },
  { label: '6 / pg', cols: 3, rows: 2 },
  { label: '9 / pg', cols: 3, rows: 3 },
  { label: '12 / pg', cols: 4, rows: 3 },
  { label: '16 / pg', cols: 4, rows: 4 },
  { label: '20 / pg', cols: 5, rows: 4 },
  { label: '30 / pg', cols: 6, rows: 5 },
];

export interface PrintLayoutSettings {
  mode: PrintLayoutMode;
  paper: PaperSizeId;
  orientation: PageOrientation;
  cols: number;
  rows: number;
  slidesPerPage: number;
  includeAlts: boolean;
  includeUnplaced: boolean;
  usePageTemplates: boolean;
  showStatus: boolean;
  showNotes: boolean;
  showRetoucher: boolean;
  photoFit: PhotoFitMode;
}

export const DEFAULT_PRINT_SETTINGS: PrintLayoutSettings = {
  mode: 'grid',
  paper: 'letter',
  orientation: 'landscape',
  cols: 4,
  rows: 3,
  slidesPerPage: 4,
  includeAlts: true,
  includeUnplaced: false,
  usePageTemplates: false,
  showStatus: true,
  showNotes: true,
  showRetoucher: false,
  photoFit: 'contain',
};

const PREFS_KEY = 'phototrack.printLayout.v1';

export function loadPrintSettings(): PrintLayoutSettings {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PRINT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PrintLayoutSettings>;
    return {
      mode: parsed.mode === 'rows' ? 'rows' : 'grid',
      paper: parsed.paper && parsed.paper in PAPER_SIZES ? parsed.paper : DEFAULT_PRINT_SETTINGS.paper,
      orientation: parsed.orientation === 'portrait' ? 'portrait' : 'landscape',
      cols: clampInt(parsed.cols, 1, 6, DEFAULT_PRINT_SETTINGS.cols),
      rows: clampInt(parsed.rows, 1, 6, DEFAULT_PRINT_SETTINGS.rows),
      slidesPerPage: clampInt(parsed.slidesPerPage, 1, 10, DEFAULT_PRINT_SETTINGS.slidesPerPage),
      includeAlts: typeof parsed.includeAlts === 'boolean' ? parsed.includeAlts : DEFAULT_PRINT_SETTINGS.includeAlts,
      includeUnplaced:
        typeof parsed.includeUnplaced === 'boolean' ? parsed.includeUnplaced : DEFAULT_PRINT_SETTINGS.includeUnplaced,
      usePageTemplates:
        typeof parsed.usePageTemplates === 'boolean'
          ? parsed.usePageTemplates
          : DEFAULT_PRINT_SETTINGS.usePageTemplates,
      showStatus: typeof parsed.showStatus === 'boolean' ? parsed.showStatus : DEFAULT_PRINT_SETTINGS.showStatus,
      showNotes: typeof parsed.showNotes === 'boolean' ? parsed.showNotes : DEFAULT_PRINT_SETTINGS.showNotes,
      showRetoucher:
        typeof parsed.showRetoucher === 'boolean' ? parsed.showRetoucher : DEFAULT_PRINT_SETTINGS.showRetoucher,
      photoFit: parsed.photoFit === 'cover' ? 'cover' : 'contain',
    };
  } catch {
    return { ...DEFAULT_PRINT_SETTINGS };
  }
}

export function savePrintSettings(settings: PrintLayoutSettings): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode */
  }
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function getPaperDimensionsMm(
  paper: PaperSizeId,
  orientation: PageOrientation,
): { widthMm: number; heightMm: number } {
  const spec = PAPER_SIZES[paper] ?? PAPER_SIZES.letter;
  return orientation === 'landscape'
    ? { widthMm: spec.hMm, heightMm: spec.wMm }
    : { widthMm: spec.wMm, heightMm: spec.hMm };
}

export interface PrintCardItem {
  rowId: string;
  position: string;
  role: 'main' | 'alt';
  roleIndex: number;
  siblingCount: number;
}

/** Collect ordered slots for printing (filtering out unplaced and/or alts as requested). */
export function buildPrintSlots(
  doc: TrackerDocument,
  propId: Side,
  options: {
    includeAlts: boolean;
    includeUnplaced: boolean;
    retoucherFilter?: string;
    onlyRowIds?: Set<string> | null;
  },
): LayoutSlot[] {
  const rawSlots = layoutSlots(doc, propId, options.retoucherFilter ?? 'all');
  const out: LayoutSlot[] = [];

  for (const slot of rawSlots) {
    if (!slot.position && !options.includeUnplaced) continue;
    const mains = options.onlyRowIds ? slot.mains.filter((id) => options.onlyRowIds!.has(id)) : slot.mains;
    const alts = options.includeAlts
      ? options.onlyRowIds
        ? slot.alts.filter((id) => options.onlyRowIds!.has(id))
        : slot.alts
      : [];
    if (mains.length === 0 && alts.length === 0) continue;
    out.push({ position: slot.position, mains, alts });
  }

  return out;
}

/** Flatten ordered slots into a linear sequence of Select + Alt cards for Contact Grid pagination. */
export function buildPrintCardItems(slots: LayoutSlot[]): PrintCardItem[] {
  const items: PrintCardItem[] = [];
  for (const slot of slots) {
    slot.mains.forEach((rowId, idx) => {
      items.push({
        rowId,
        position: slot.position,
        role: 'main',
        roleIndex: idx + 1,
        siblingCount: slot.mains.length,
      });
    });
    slot.alts.forEach((rowId, idx) => {
      items.push({
        rowId,
        position: slot.position,
        role: 'alt',
        roleIndex: idx + 1,
        siblingCount: slot.alts.length,
      });
    });
  }
  return items;
}

/** Split an array into fixed-size pages (`perPage >= 1`). */
export function paginate<T>(items: T[], perPage: number): T[][] {
  const size = Math.max(1, Math.round(perPage));
  if (items.length === 0) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    pages.push(items.slice(i, i + size));
  }
  return pages;
}

/** Determine whether cards should render in compact density mode (smaller labels for 16–36/page). */
export function printCardDensity(perPage: number): 'spacious' | 'normal' | 'compact' | 'micro' {
  if (perPage <= 4) return 'spacious';
  if (perPage <= 12) return 'normal';
  if (perPage <= 20) return 'compact';
  return 'micro';
}
