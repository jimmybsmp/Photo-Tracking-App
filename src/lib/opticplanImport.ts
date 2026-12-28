import {
  PROPERTY_COLORS,
  makeRow,
  pruneUnusedAssets,
  stagePath,
  touchRowField,
  trackOf,
  trackPath,
  type AssetMeta,
  type FieldStamp,
  type PropertyDef,
  type ShotRow,
  type Side,
  type TrackerDocument,
} from '@/state/schema';
import { propertyList, shortFor } from '@/state/properties';
import { activeSides, isSideComplete } from '@/state/selectors';
import { stampNow } from '@/lib/identity';
import { importImageDataUrl } from '@/lib/images';

/**
 * OpticPlan (`Camera-app`) handoff & live-sync importer + status exporter.
 *
 * Accepts every JSON file OpticPlan writes to Elvis or exports offline:
 *   1. `phototrack-manifest.json` / `*.phototrack.json` (`phototrack-handoff.v1`)
 *   2. `opticplan-live.json` / `*-update-*.json` (`opticplan-elvis-sync.v1`),
 *      using its bundled `phototrack` package or falling back to its raw
 *      `document.outlets` + `document.selectSlots`.
 *   3. Raw OpticPlan project JSON (`selectSlots` + `header`).
 *
 * Re-importing an updated OpticPlan layout is idempotent: each OpticPlan place
 * gets a deterministic row ID (`op_<slug>`), so updated slide titles, positions,
 * or newly added slides merge into the existing shoot without duplicating rows
 * or overwriting retouching progress, QC marks, or Elvis asset links.
 */

export interface OpticPlanAssignment {
  role?: string;
  rank?: number;
  photographerId?: string | null;
  photographerName?: string;
  cameraLabel?: string;
  cameraModel?: string;
  lensModel?: string;
  cueNumber?: number;
  cueTime?: string;
  cueTitle?: string;
  cueLine?: string;
  subject?: string;
  runnerName?: string;
  labArrival?: string;
  arrivalSummary?: string;
}

export interface OpticPlanExamplePhoto {
  imageId?: string;
  dataUrl?: string;
  caption?: string;
  source?: string;
  suggestedFilename?: string;
}

export interface OpticPlanPlaceItem {
  placeId?: string;
  tagKey?: string;
  displayTag?: string;
  letter?: string;
  note?: string;
  status?: string;
  examplePhoto?: OpticPlanExamplePhoto | null;
  mainAssignment?: OpticPlanAssignment | null;
  backupAssignments?: OpticPlanAssignment[];
}

export interface OpticPlanSlideItem {
  slotId?: string;
  outletId?: string;
  outletTag?: string;
  outletName?: string;
  unit?: string;
  number?: string;
  title?: string;
  brief?: string;
  places?: OpticPlanPlaceItem[];
}

export interface OpticPlanOutletGroup {
  id?: string;
  name?: string;
  tag?: string;
  color?: string;
  unit?: string;
  slides?: OpticPlanSlideItem[];
}

export interface OpticPlanPackage {
  schemaVersion: 'phototrack-handoff.v1';
  app?: string;
  exportedAt?: string;
  event?: {
    name?: string;
    venue?: string;
    date?: string;
    client?: string;
    leadPhotographer?: string;
  };
  outlets: OpticPlanOutletGroup[];
}

export interface OpticPlanImportSummary {
  eventName: string;
  outletsMatched: string[];
  propertiesCreated: number;
  rowsAdded: number;
  rowsUpdated: number;
  photosImported: number;
  totalPlaces: number;
}

/** Quick filename check for drag-and-drop and file pickers. */
export function isOpticPlanJsonFileName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return (
    n === 'phototrack-manifest.json' ||
    n.endsWith('.phototrack.json') ||
    n.endsWith('-live.json') ||
    (n.includes('opticplan') && n.endsWith('.json'))
  );
}

/** Normalize a raw OpticPlan JSON object (handoff package, live sync envelope, or raw document). */
export function parseOpticPlanPayload(rawText: string): OpticPlanPackage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('This file does not contain an OpticPlan export.');
  }
  const obj = parsed as Record<string, unknown>;

  // 1. Direct PhotoTrackPackage (`phototrack-handoff.v1`)
  if (obj.schemaVersion === 'phototrack-handoff.v1' && Array.isArray(obj.outlets)) {
    return obj as unknown as OpticPlanPackage;
  }

  // 2. ElvisPlanSyncEnvelope (`opticplan-elvis-sync.v1`) with bundled `phototrack`
  if (obj.phototrack && typeof obj.phototrack === 'object') {
    const pt = obj.phototrack as Record<string, unknown>;
    if (Array.isArray(pt.outlets)) {
      return {
        schemaVersion: 'phototrack-handoff.v1',
        app: 'OpticPlan',
        exportedAt: typeof pt.exportedAt === 'string' ? pt.exportedAt : typeof obj.savedAt === 'string' ? obj.savedAt : undefined,
        event: (pt.event && typeof pt.event === 'object' ? pt.event : undefined) as OpticPlanPackage['event'],
        outlets: pt.outlets as OpticPlanOutletGroup[],
      };
    }
  }

  // 3. ElvisPlanSyncEnvelope without bundled `phototrack`, OR raw OpticPlan ProjectDocument
  const docCandidate =
    obj.schemaVersion === 'opticplan-elvis-sync.v1' && obj.document && typeof obj.document === 'object'
      ? (obj.document as Record<string, unknown>)
      : obj;

  if (Array.isArray(docCandidate.selectSlots)) {
    return packageFromRawOpticPlanDoc(docCandidate);
  }

  // 4. Fallback: generic object with `outlets` array containing `slides`
  if (Array.isArray(obj.outlets) && obj.outlets.some((o) => o && typeof o === 'object' && Array.isArray((o as Record<string, unknown>).slides))) {
    return {
      schemaVersion: 'phototrack-handoff.v1',
      app: 'OpticPlan',
      event: (obj.event && typeof obj.event === 'object' ? obj.event : undefined) as OpticPlanPackage['event'],
      outlets: obj.outlets as OpticPlanOutletGroup[],
    };
  }

  throw new Error('Unrecognized file format — expected an OpticPlan handoff (`phototrack-manifest.json`, `.phototrack.json`, or `opticplan-live.json`).');
}

function packageFromRawOpticPlanDoc(doc: Record<string, unknown>): OpticPlanPackage {
  const rawOutlets = Array.isArray(doc.outlets) && doc.outlets.length > 0
    ? (doc.outlets as Array<Record<string, unknown>>)
    : [
        { id: 'press', name: 'Press release', tag: 'PRESS', color: '#1f6fd1', unit: 'Slide' },
        { id: 'mag', name: 'Magazine', tag: 'MAG', color: '#c2419a', unit: 'Page' },
      ];
  const rawSlots = Array.isArray(doc.selectSlots) ? (doc.selectSlots as Array<Record<string, unknown>>) : [];
  const images = (doc.images && typeof doc.images === 'object' ? doc.images : {}) as Record<string, string>;
  const header = (doc.header && typeof doc.header === 'object' ? doc.header : {}) as Record<string, unknown>;

  const outlets: OpticPlanOutletGroup[] = rawOutlets.map((o) => {
    const id = String(o.id ?? '');
    const name = String(o.name ?? id);
    const tag = String(o.tag ?? shortFor(name)).toUpperCase();
    const unit = String(o.unit ?? 'Slide');
    const color = typeof o.color === 'string' ? o.color : '#60a5fa';

    const matchingSlots = rawSlots
      .filter((s) => String(s.outletId ?? '') === id)
      .sort((a, b) => String(a.number ?? '').localeCompare(String(b.number ?? ''), undefined, { numeric: true, sensitivity: 'base' }));

    const slides: OpticPlanSlideItem[] = matchingSlots.map((s, sIdx) => {
      const rawNum = String(s.number ?? '').trim();
      const num = (/\d/.test(rawNum) ? rawNum.replace(/^[^\d]+/, '') : rawNum) || String(sIdx + 1);
      const rawPlaces = Array.isArray(s.places) ? (s.places as Array<Record<string, unknown>>) : [];
      const places: OpticPlanPlaceItem[] = (rawPlaces.length > 0 ? rawPlaces : [{ id: `${String(s.id ?? sIdx)}_0`, note: '' }]).map((pl, pIdx) => {
        const letter = rawPlaces.length > 1 ? String.fromCharCode(65 + pIdx) : '';
        const exampleImageId = typeof pl.exampleImageId === 'string' ? pl.exampleImageId : '';
        const dataUrl = exampleImageId && typeof images[exampleImageId] === 'string' ? images[exampleImageId] : '';
        return {
          placeId: String(pl.id ?? `${String(s.id ?? sIdx)}_${pIdx}`),
          tagKey: `${tag}:${num}${letter}`.toUpperCase(),
          displayTag: `${tag} ${unit} ${num}${letter}`,
          letter,
          note: String(pl.note ?? ''),
          status: typeof pl.status === 'string' ? pl.status : 'planned',
          examplePhoto: dataUrl
            ? {
                imageId: exampleImageId,
                dataUrl,
                caption: String(pl.exampleCaption ?? pl.note ?? ''),
                suggestedFilename: `${tag}_${unit}-${num}${letter}.jpg`,
              }
            : null,
          mainAssignment: null,
          backupAssignments: [],
        };
      });

      return {
        slotId: String(s.id ?? ''),
        outletId: id,
        outletTag: tag,
        outletName: name,
        unit,
        number: num,
        title: String(s.title ?? ''),
        brief: String(s.brief ?? ''),
        places,
      };
    });

    return { id, name, tag, color, unit, slides };
  });

  return {
    schemaVersion: 'phototrack-handoff.v1',
    app: 'OpticPlan',
    event: {
      name: typeof header.event === 'string' ? header.event : '',
      venue: typeof header.venue === 'string' ? header.venue : '',
      date: typeof header.date === 'string' ? header.date : '',
      client: typeof header.client === 'string' ? header.client : '',
      leadPhotographer: typeof header.leadPhotographer === 'string' ? header.leadPhotographer : '',
    },
    outlets,
  };
}

/** Resolve an OpticPlan outlet to an existing or newly created PhotoTrack property ID. */
function resolvePropertyForOutlet(
  properties: Record<Side, PropertyDef>,
  outlet: OpticPlanOutletGroup,
  stamp: FieldStamp,
): { propId: Side; properties: Record<Side, PropertyDef>; created: boolean } {
  const rawId = String(outlet.id ?? '').trim().toLowerCase();
  const rawTag = String(outlet.tag ?? '').trim().toUpperCase();
  const rawName = String(outlet.name ?? '').trim();
  const lowerName = rawName.toLowerCase();

  // Map OpticPlan's built-in outlets cleanly to PhotoTrack's built-in `pr` and `mag`
  if (rawId === 'press' || rawId === 'pr' || rawTag === 'PRESS' || rawTag === 'PR' || lowerName.includes('press')) {
    if (properties.pr) {
      const nextProps = properties.pr.archived
        ? { ...properties, pr: { ...properties.pr, archived: false, t: stamp } }
        : properties;
      return { propId: 'pr', properties: nextProps, created: false };
    }
  }
  if (rawId === 'mag' || rawId === 'magazine' || rawTag === 'MAG' || lowerName.includes('magazine')) {
    if (properties.mag) {
      const nextProps = properties.mag.archived
        ? { ...properties, mag: { ...properties.mag, archived: false, t: stamp } }
        : properties;
      return { propId: 'mag', properties: nextProps, created: false };
    }
  }

  // Match an existing property by id, short tag, or name
  const existing = Object.values(properties).find(
    (p) =>
      p.id.toLowerCase() === rawId ||
      (rawTag && p.short.toUpperCase() === rawTag) ||
      (lowerName && p.name.toLowerCase() === lowerName),
  );
  if (existing) {
    const nextProps = existing.archived
      ? { ...properties, [existing.id]: { ...existing, archived: false, t: stamp } }
      : properties;
    return { propId: existing.id, properties: nextProps, created: false };
  }

  // Create a new PhotoTrack property for this custom OpticPlan outlet
  const cleanId = `op_${(rawId || rawTag || rawName).replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase().slice(0, 20) || 'outlet'}`;
  let uniqueId = cleanId;
  let suffix = 2;
  while (properties[uniqueId]) uniqueId = `${cleanId}_${suffix++}`;

  const all = Object.values(properties);
  const usedColors = new Set(all.map((p) => p.color.toLowerCase()));
  const validColor = typeof outlet.color === 'string' && /^#[0-9a-f]{6}$/i.test(outlet.color)
    ? outlet.color
    : PROPERTY_COLORS.find((c) => !usedColors.has(c.toLowerCase())) ?? PROPERTY_COLORS[all.length % PROPERTY_COLORS.length];

  const name = rawName || rawTag || 'OpticPlan Outlet';
  const unit = String(outlet.unit ?? '').trim();
  const positionLabel = unit ? (unit.endsWith('#') ? unit : `${unit} #`) : 'Position';

  const createdProp: PropertyDef = {
    id: uniqueId,
    name,
    short: (rawTag || shortFor(name)).toUpperCase().slice(0, 6),
    color: validColor,
    positionLabel,
    order: all.reduce((max, p) => Math.max(max, p.order), -1) + 1,
    archived: false,
    t: stamp,
  };

  return {
    propId: uniqueId,
    properties: { ...properties, [uniqueId]: createdProp },
    created: true,
  };
}

function deterministicRowId(outlet: OpticPlanOutletGroup, slide: OpticPlanSlideItem, place: OpticPlanPlaceItem, fallbackIdx: number): string {
  const key = String(place.placeId || place.tagKey || `${outlet.id || outlet.tag}_${slide.number}_${place.letter || fallbackIdx}`).trim();
  const slug = key.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return `op_${slug || fallbackIdx}`;
}

function buildPlaceDescription(slide: OpticPlanSlideItem, place: OpticPlanPlaceItem): string {
  const parts: string[] = [];
  const title = String(slide.title ?? '').trim();
  const note = String(place.note ?? '').trim();
  const brief = String(slide.brief ?? '').trim();

  if (title) parts.push(title);
  if (note && note.toLowerCase() !== title.toLowerCase()) parts.push(note);
  if (brief && brief.toLowerCase() !== title.toLowerCase() && brief.toLowerCase() !== note.toLowerCase()) {
    parts.push(brief);
  }

  const main = place.mainAssignment;
  if (main && (main.photographerName || main.cameraLabel || main.cueLine)) {
    const who = main.photographerName && main.photographerName !== 'Unassigned' ? main.photographerName : '';
    const cam = main.cameraLabel && main.cameraLabel !== '—' ? main.cameraLabel : '';
    const cue = main.cueLine || main.cueTitle || '';
    const assignBits = [who, cam, cue].filter(Boolean).join(' · ');
    if (assignBits) parts.push(`[${assignBits}]`);
  }

  return parts.join(' — ');
}

function buildSlotPosition(slide: OpticPlanSlideItem, place: OpticPlanPlaceItem): string {
  const num = String(slide.number ?? '').trim();
  const letter = String(place.letter ?? '').trim();
  if (!num) return letter;
  return letter && !num.toUpperCase().endsWith(letter.toUpperCase()) ? `${num}${letter}` : num;
}

function buildSeedShotNum(outlet: OpticPlanOutletGroup, slide: OpticPlanSlideItem, place: OpticPlanPlaceItem): string {
  const pos = buildSlotPosition(slide, place);
  const tag = String(outlet.tag || slide.outletTag || '').trim().toUpperCase();
  if (tag && pos) return `${tag} ${pos}`;
  if (place.displayTag) return place.displayTag.trim();
  if (place.tagKey) return place.tagKey.trim();
  return pos || 'SLOT';
}

export interface OpticPlanImportOptions {
  stamp?: FieldStamp;
  /** Injectable image importer for Node tests (defaults to browser `importImageDataUrl`). */
  importDataUrl?: (dataUrl: string, fileName: string) => Promise<AssetMeta>;
}

/**
 * Merge an OpticPlan package into a PhotoTrack document.
 *
 * Creates/updates Press release, Magazine, and any custom OpticPlan outlet
 * layouts slot-by-slot without overwriting existing retoucher work, stages,
 * QC markup, or linked Elvis photos.
 */
export async function mergeOpticPlanPackage(
  doc: TrackerDocument,
  pkg: OpticPlanPackage,
  options?: OpticPlanImportOptions,
): Promise<{ doc: TrackerDocument; summary: OpticPlanImportSummary }> {
  const stamp = options?.stamp ?? stampNow();
  const weakStamp: FieldStamp = { t: 1, d: stamp.d, u: 'OpticPlan' };
  const decodeImage = options?.importDataUrl ?? importImageDataUrl;

  let properties = doc.properties;
  let rows = { ...doc.rows };
  const rowIds = [...doc.rowIds];
  let assets = { ...doc.assets };
  const deletedRowIds = { ...doc.deletedRowIds };
  let header = doc.header;
  let headerTime = doc.headerTime;

  // Fill blank header fields from OpticPlan event info without overwriting existing edits
  if (pkg.event) {
    const nextEvent = header.event.trim() || String(pkg.event.name ?? '').trim();
    const nextDate = header.date.trim() || String(pkg.event.date ?? '').trim();
    const nextLead = header.name.trim() || String(pkg.event.leadPhotographer ?? '').trim();
    if (nextEvent !== header.event || nextDate !== header.date || nextLead !== header.name) {
      header = { event: nextEvent, date: nextDate, name: nextLead };
      headerTime = stamp;
    }
  }

  let propertiesCreated = 0;
  let rowsAdded = 0;
  let rowsUpdated = 0;
  let photosImported = 0;
  let totalPlaces = 0;
  const outletsMatched: string[] = [];

  for (const outlet of pkg.outlets ?? []) {
    const slides = Array.isArray(outlet.slides) ? outlet.slides : [];
    if (slides.length === 0) continue;

    const resolved = resolvePropertyForOutlet(properties, outlet, stamp);
    properties = resolved.properties;
    if (resolved.created) propertiesCreated++;
    const propId = resolved.propId;
    const propName = properties[propId]?.name ?? outlet.name ?? propId;
    if (!outletsMatched.includes(propName)) outletsMatched.push(propName);

    let placeCounter = 0;
    for (const slide of slides) {
      const places = Array.isArray(slide.places) && slide.places.length > 0
        ? slide.places
        : [{ placeId: `${slide.slotId || slide.number}_0`, letter: '', note: '' }];

      for (const place of places) {
        placeCounter++;
        totalPlaces++;
        const rowId = deterministicRowId(outlet, slide, place, placeCounter);
        const existing = rows[rowId];
        const isNew = !existing;
        let row: ShotRow = existing ?? makeRow(rowId);
        let changed = false;

        // If previously deleted locally, resurrect on explicit OpticPlan re-import
        if (deletedRowIds[rowId]) {
          delete deletedRowIds[rowId];
        }

        const position = buildSlotPosition(slide, place);
        const description = buildPlaceDescription(slide, place);
        const seedShotNum = buildSeedShotNum(outlet, slide, place);

        // Turn this property's track ON and set its position & Main select role
        const curTrack = trackOf(row, propId);
        if (!curTrack.on) {
          row = touchRowField(row, trackPath(propId, 'on'), true, stamp);
          changed = true;
        }
        if (position && curTrack.position !== position) {
          // Only update position if blank or previously set by OpticPlan / new row
          const posStamp = row.fieldTimes[trackPath(propId, 'position')];
          if (isNew || !curTrack.position.trim() || posStamp?.u === 'OpticPlan') {
            row = touchRowField(row, trackPath(propId, 'position'), position, stamp);
            changed = true;
          }
        }
        if (isNew) {
          row = touchRowField(row, trackPath(propId, 'selectType'), 'main', stamp);
          changed = true;
        }

        // Seed shotNum only if empty (or still an OpticPlan placeholder), never clobber a real camera frame number
        const shotStamp = row.fieldTimes.shotNum;
        if (!row.shotNum.trim() || shotStamp?.u === 'OpticPlan') {
          if (row.shotNum !== seedShotNum) {
            row = touchRowField(row, 'shotNum', seedShotNum, weakStamp);
            changed = true;
          }
        }

        // Populate description if empty or previously written by OpticPlan
        const notesStamp = row.fieldTimes.notes;
        if (description && (!row.notes.trim() || notesStamp?.u === 'OpticPlan')) {
          if (row.notes !== description) {
            row = touchRowField(row, 'notes', description, weakStamp);
            changed = true;
          }
        }

        // Seed initial stage only for brand-new rows if OpticPlan already marked retouched/published
        if (isNew) {
          const st = String(place.status ?? '').toLowerCase();
          if (st === 'retouched' || st === 'published') {
            row = touchRowField(row, stagePath(propId, 'retouched'), true, weakStamp);
            changed = true;
          }
        }

        // Import OpticPlan reference/example photo when the shot has no photo yet and isn't linked to Elvis
        const exampleDataUrl = place.examplePhoto?.dataUrl;
        if (exampleDataUrl && exampleDataUrl.startsWith('data:') && !row.imageHash && !row.elvisAssetId) {
          try {
            const asset = await decodeImage(
              exampleDataUrl,
              place.examplePhoto?.suggestedFilename || `${seedShotNum}.jpg`,
            );
            if (!assets[asset.hash]) assets[asset.hash] = asset;
            row = touchRowField(row, 'imageHash', asset.hash, weakStamp);
            photosImported++;
            changed = true;
          } catch {
            // Skip undecodable example photo; slot metadata still imports cleanly
          }
        }

        if (isNew) {
          rows[rowId] = row;
          if (!rowIds.includes(rowId)) rowIds.push(rowId);
          rowsAdded++;
        } else if (changed) {
          rows[rowId] = row;
          rowsUpdated++;
        }
      }
    }
  }

  const nextDoc = pruneUnusedAssets({
    ...doc,
    header,
    headerTime,
    properties,
    rows,
    rowIds,
    deletedRowIds,
    assets,
  });

  return {
    doc: nextDoc,
    summary: {
      eventName: String(pkg.event?.name ?? '').trim(),
      outletsMatched,
      propertiesCreated,
      rowsAdded,
      rowsUpdated,
      photosImported,
      totalPlaces,
    },
  };
}

/**
 * Export PhotoTrack's current per-slot progress in the status JSON format that
 * OpticPlan's `parsePhotoTrackStatusPayload` reads natively (`planned | shot |
 * selected | retouched | published`), closing the loop back to the camera plan.
 */
export function buildOpticPlanStatusExport(doc: TrackerDocument): {
  schemaVersion: 'phototrack-status.v1';
  app: 'PhotoTrack';
  exportedAt: string;
  event: string;
  statuses: Record<string, 'planned' | 'shot' | 'selected' | 'retouched' | 'published'>;
} {
  const props = propertyList(doc.properties);
  const statuses: Record<string, 'planned' | 'shot' | 'selected' | 'retouched' | 'published'> = {};
  const rank = { planned: 0, shot: 1, selected: 2, retouched: 3, published: 4 };

  const put = (key: string, status: 'planned' | 'shot' | 'selected' | 'retouched' | 'published') => {
    const k = key.toUpperCase();
    const cur = statuses[k];
    if (!cur || rank[status] > rank[cur]) statuses[k] = status;
  };

  for (const id of doc.rowIds) {
    const row = doc.rows[id];
    if (!row) continue;
    const sides = activeSides(row, props);
    for (const side of sides) {
      const prop = doc.properties[side];
      if (!prop) continue;
      const t = trackOf(row, side);
      const pos = t.position.trim();
      if (!pos) continue;

      let status: 'planned' | 'shot' | 'selected' | 'retouched' | 'published' = 'planned';
      if (isSideComplete(row, side)) status = 'published';
      else if (t.pipeline.retouched || t.pipeline.qc || t.pipeline.assembled || t.pipeline.submitted) status = 'retouched';
      else if (row.elvisAssetId || row.imageHash) status = t.selectType === 'main' ? 'selected' : 'shot';

      // Emit both PhotoTrack's short tag (PR / MAG) and OpticPlan's default tag (PRESS / MAG)
      const tags = new Set<string>([prop.short.toUpperCase()]);
      if (side === 'pr') tags.add('PRESS');
      if (side === 'mag') tags.add('MAG');
      for (const tag of tags) {
        put(`${tag}:${pos}`, status);
      }
    }
  }

  return {
    schemaVersion: 'phototrack-status.v1',
    app: 'PhotoTrack',
    exportedAt: new Date().toISOString(),
    event: doc.header.event || 'Untitled shoot',
    statuses,
  };
}
