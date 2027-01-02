/**
 * Logic tests — schema migration, the store's rules, comment threads, delta
 * merge, and a simulated multi-site Elvis sync. No UI, no network: the "Elvis
 * server" here is a map of asset id → metadata that pushes write into and
 * pulls read from, which is all the sync rules ever see of it.
 *
 * Run with `npm run test:logic` (bundled by scripts/test-logic.mjs).
 */
import {
  MAX_CROP_ZOOM,
  SCHEMA_VERSION,
  defaultProperties,
  effectiveElvisAsset,
  effectiveImageHash,
  emptyDocument,
  hasCustomPropertyAsset,
  hasDistinctPropertyAssets,
  migrate,
  pruneUnusedAssets,
  slotTemplateKey,
  touchRowField,
  trackOf,
  withLegacyFields,
  type AssetMeta,
  type ShotRow,
  type TrackerDocument,
} from '@/state/schema';
import { propertyList } from '@/state/properties';
import {
  activeSides,
  attentionItems,
  computeStats,
  currentMilestone,
  defaultFilters,
  isRejected,
  isRowComplete,
  isShared,
  isSideComplete,
  knownRetouchers,
  layoutSlots,
  matchesFilters,
  nextStage,
  openConcerns,
  qcMarkupProgress,
  rejectsOf,
  sideStatusLabel,
} from '@/state/selectors';
import { createHash } from 'node:crypto';
import { useTrackerStore } from '@/state/useTrackerStore';
import { redo, restoreDocumentSnapshot, startHistory, undo } from '@/state/history';
import {
  clearRestorePoints,
  deleteRestorePoint,
  listRestorePoints,
  loadRestorePoint,
  saveRestorePoint,
} from '@/lib/snapshots';
import { analyzePropertyPhotos, detectImportBatches, matchCleanupRows } from '@/lib/cleanup';
import {
  buildPrintCardItems,
  buildPrintSlots,
  getPaperDimensionsMm,
  paginate,
  printCardDensity,
} from '@/lib/printLayout';
import { getIdentity, setIdentity } from '@/lib/identity';
import { buildDelta, mergeDelta } from '@/lib/delta';
import { normalizeElvisConfig, type ElvisConfig } from '@/lib/elvis/types';
import {
  applyPreviews,
  highResPreviewCandidates,
  linkRow,
  linkedAssetIds,
  unlinkRow,
} from '@/lib/elvis/link';
import {
  buildOpticPlanStatusExport,
  mergeOpticPlanPackage,
  parseOpticPlanPayload,
} from '@/lib/opticplanImport';
import { io, linkShot, lookupAsset, shareProject, syncNow, unlinkShot, useSyncStore } from '@/lib/elvis/autoSync';
import { fileNeedsUpdate, mergePhotos, mergeShared, photosPayload, sharedPayload } from '@/lib/elvis/sharedFile';
import { placement, shotOutlineStatus } from '@/components/layout/SlotPagePreview';
import { matchesLayoutSearch } from '@/components/layout/LayoutView';
import { planPositionRenumber, shiftPositionString } from '@/lib/renumber';
import { packDelta, unpackDelta } from '@/lib/projectFiles';
import {
  analyzeDocument,
  decryptAnalyticsSnapshot,
  encryptAnalyticsSnapshot,
  isEncryptedAnalyticsEnvelope,
} from '@/lib/analytics';
import type { DesktopBridge } from '@/lib/desktop';
// The real Elvis client against the strict mock server, over plain Node HTTP.
import { createElvisClient } from '../electron/elvisClient.cjs';
import { startMockElvis, USER, PASSWORD } from '../scripts/mock-elvis-server.mjs';
import { nodeTransport } from '../scripts/node-transport.mjs';

let failures = 0;
function check(label: string, cond: boolean, extra?: unknown) {
  console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && extra !== undefined ? `\n      got: ${JSON.stringify(extra)}` : ''}`);
  if (!cond) failures++;
}
const tick = () => new Promise((r) => setTimeout(r, 3));

/** Key-order-independent JSON, to compare two copies of a row. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** A picture as the app would hold it, without needing a DOM to decode one. */
function fakeAsset(fileName: string, bytes: Uint8Array): AssetMeta {
  const url = `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
  return { hash: createHash('sha256').update(bytes).digest('hex').slice(0, 32), thumbUrl: url, reviewUrl: url, width: 1, height: 1, fileName, bytes: bytes.length };
}
const store = () => useTrackerStore.getState();

/** Run store actions against a given document — one "site" at a time. */
async function onSite(doc: TrackerDocument, who: string, fn: () => void | Promise<void>): Promise<TrackerDocument> {
  setIdentity({ name: who, role: who === 'Exec' ? 'executive' : 'staff' });
  useTrackerStore.setState({ doc });
  await tick();
  await fn();
  await tick();
  return store().doc;
}

async function main() {
  startHistory();

  /* ---------------------------------------------------------------- */
  console.log('migration');
  {
    const v1 = {
      schemaVersion: 1,
      header: { name: 'Lead', event: 'Gala', date: '' },
      rows: {
        r1: {
          id: 'r1',
          shotNum: '4821',
          shotType: 'longshot',
          usage: 'both',
          imageHash: null,
          mag: { position: '12', selectType: 'main', retoucher: 'JM', pipeline: { retouched: true, qc: true, assembled: false, submitted: false, approved: false } },
          pr: { position: '3', selectType: 'alt', retoucher: 'AB', pipeline: { retouched: true, qc: false, assembled: false, submitted: false, approved: false } },
          elvisAssetId: '',
          notes: 'hero',
          fieldTimes: { shotNum: { t: 5, d: 'x' } },
        },
      },
      rowIds: ['r1'],
      assets: {},
      deletedRowIds: {},
    };
    const { doc } = migrate(v1);
    const r = doc.rows.r1;
    check('v1 file opens at the current version', doc.schemaVersion === SCHEMA_VERSION);
    check('v1 values survive unchanged', r.tracks.mag.position === '12' && r.tracks.pr.retoucher === 'AB' && r.notes === 'hero' && r.tracks.mag.pipeline.qc === true && r.tracks.pr.pipeline.qc === false);
    check('v1 rows gain an empty comment thread', r.comments && Object.keys(r.comments).length === 0);
    check('v1 edit stamps are kept', r.fieldTimes.shotNum?.t === 5);
    const defaults = propertyList(defaultProperties());
    check('a v1 shot in both runs in both properties', activeSides(r, defaults).join() === 'mag,pr');
    check('longshot complete on mag without assembled/submitted/approved', isRowComplete({ ...r, tracks: { ...r.tracks, pr: { ...r.tracks.pr, on: false } } }, defaults));

    const v2 = migrate({ ...v1, schemaVersion: 2, elvisLinked: true }).doc;
    check('a v2 file opens as v3, unshared, its folder link dropped', v2.schemaVersion === SCHEMA_VERSION && v2.elvisFile === '' && Object.keys(v2.elvisPreviews).length === 0 && !('elvisLinked' in v2));
    const v3 = migrate({ ...v1, schemaVersion: 3, elvisFile: '/PhotoTrack/G.ptdelta', elvisPreviews: { A1: { version: '2', hash: 'h' }, bad: 4 } }).doc;
    check('a v3 file keeps its shared file and preview versions', v3.elvisFile === '/PhotoTrack/G.ptdelta' && v3.elvisPreviews.A1?.hash === 'h' && !('bad' in v3.elvisPreviews));

    const legacy = {
      headerEvent: 'Old tool',
      rows: [{ shotNum: '9', usage: 'both', shotType: 'closeup', toggles: [true, false, false, true, false, false, false, false, false, false] }],
    };
    const old = migrate(legacy).doc;
    const lr = old.rows[old.rowIds[0]];
    check('original HTML tool export still imports', old.header.event === 'Old tool' && lr.shotNum === '9');
    check('…with its toggles mapped to the right property', lr.tracks.mag.pipeline.retouched && !lr.tracks.pr.pipeline.retouched && lr.tracks.pr.pipeline.qc && !lr.tracks.mag.pipeline.qc, { mag: lr.tracks.mag.pipeline, pr: lr.tracks.pr.pipeline });
  }

  /* ---------------------------------------------------------------- */
  console.log('\nlongshot rule');
  {
    store().newProject();
    const id = store().addRow();
    store().setField(id, 'pr.on', true);
    store().setField(id, 'shotType', 'longshot');
    store().setStage(id, 'pr', 'assembled', true);
    check('a longshot cannot be marked assembled', store().doc.rows[id].tracks.pr.pipeline.assembled === false);
    store().setStage(id, 'pr', 'retouched', true);
    store().setStage(id, 'pr', 'qc', true);
    check('a longshot is complete after retouch + QC', isRowComplete(store().doc.rows[id], propertyList(store().doc.properties)));
    const stats = computeStats(store().doc);
    check('exempt stages are left out of the counts', stats.sides.pr.stages.assembled.eligible === 0 && stats.sides.pr.complete === 1, stats.sides.pr);

    store().setField(id, 'shotType', 'closeup');
    store().setStage(id, 'pr', 'assembled', true);
    store().setField(id, 'shotType', 'longshot');
    store().setField(id, 'shotType', 'closeup');
    check('switching shot type back and forth keeps the stored stage', store().doc.rows[id].tracks.pr.pipeline.assembled === true);
    check('a close-up waits on the next stage', nextStage(store().doc.rows[id], 'pr') === 'submitted');
  }

  /* ---------------------------------------------------------------- */
  console.log('\nundo');
  {
    store().newProject();
    const id = store().addRow();
    for (const text of ['1', '12', '123', '1234']) {
      store().setField(id, 'shotNum', text, { typing: true });
      await tick();
    }
    store().setStage(id, 'mag', 'retouched', true);
    undo();
    check('undo reverts the last click on its own', trackOf(store().doc.rows[id], 'mag').pipeline.retouched === false && store().doc.rows[id].shotNum === '1234');
    undo();
    check('a burst of typing undoes as one step', store().doc.rows[id].shotNum === '', store().doc.rows[id]?.shotNum);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nwho / when');
  {
    store().newProject();
    setIdentity({ name: 'Jo', role: 'staff' });
    const id = store().addRow();
    store().setStage(id, 'mag', 'retouched', true);
    const stamp = store().doc.rows[id].fieldTimes['mag.pipeline.retouched'];
    check('a stage records who marked it', stamp?.u === 'Jo' && stamp.t > 0, stamp);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nconcerns');
  {
    store().newProject();
    setIdentity({ name: 'Exec', role: 'executive' });
    const id = store().addRow();
    store().addComment(id, { kind: 'concern', text: 'Skin tones too warm', side: 'mag' });
    const [concern] = openConcerns(store().doc.rows[id]);
    check('an executive concern is open, attributed, and on the right property', concern?.author === 'Exec' && concern.role === 'executive' && concern.side === 'mag');
    setIdentity({ name: 'Jo', role: 'staff' });
    store().addComment(id, { kind: 'note', text: 'Cooled them down', side: 'mag', replyTo: concern.id });
    store().setCommentResolved(id, concern.id, true);
    const row = store().doc.rows[id];
    check('staff can reply and resolve it', openConcerns(row).length === 0 && row.comments[concern.id].resolvedBy === 'Jo');
    check('the stats bar counts no open concerns', computeStats(store().doc).openConcerns === 0);
  }

  /* ---------------------------------------------------------------- */
  console.log('\ndelta files');
  {
    store().newProject();
    setIdentity({ name: 'A', role: 'staff' });
    const id = store().addRow();
    store().setField(id, 'mag.on', true);
    store().setField(id, 'pr.on', true);
    const base = store().doc;

    let siteA = await onSite(base, 'A', () => store().setStage(id, 'mag', 'retouched', true));
    let siteB = await onSite(base, 'B', () => {
      store().setStage(id, 'pr', 'qc', true);
      store().addComment(id, { kind: 'concern', text: 'Crop is tight', side: 'pr' });
    });
    const intoA = mergeDelta(siteA, buildDelta(siteB, 0));
    const intoB = mergeDelta(siteB, buildDelta(siteA, 0));
    siteA = intoA.doc;
    siteB = intoB.doc;
    check('edits to different properties of one shot both survive', siteA.rows[id].tracks.mag.pipeline.retouched && siteA.rows[id].tracks.pr.pipeline.qc);
    check('a concern travels in a delta file', Object.keys(siteA.rows[id].comments).length === 1);
    check('both sites end up identical', canonical(siteA.rows[id]) === canonical(siteB.rows[id]));

    // Same Elvis asset, different row ids at two sites → merged, not duplicated.
    const a = { ...siteA.rows[id], id: 'local-1', elvisAssetId: 'X9' };
    const b = { ...siteB.rows[id], id: 'local-2', elvisAssetId: 'X9', notes: 'b' , fieldTimes: { ...siteB.rows[id].fieldTimes, notes: { t: Date.now() + 5, d: 'b' } } };
    const docA = { ...siteA, rows: { 'local-1': a }, rowIds: ['local-1'] };
    const docB = { ...siteB, rows: { 'local-2': b }, rowIds: ['local-2'] };
    const merged = mergeDelta(docA, buildDelta(docB, 0)).doc;
    check('the same Elvis asset under two row ids merges into one shot', merged.rowIds.length === 1 && merged.rows['local-1'].notes === 'b', merged.rowIds);
  }

  /* ---------------------------------------------------------------- */
  console.log('\ncustom properties');
  {
    store().newProject();
    setIdentity({ name: 'Producer', role: 'staff' });
    check('a new project starts with Magazine and Press release', propertyList(store().doc.properties).map((p) => p.name).join() === 'Magazine,Press release');
    const id = store().addRow();
    store().setField(id, 'mag.on', true);
    const web = store().addProperty('Website');
    const webDef = store().doc.properties[web];
    check('an added property gets a tag, a colour of its own, and goes last', webDef.short === 'WEB' && webDef.color !== '#60a5fa' && webDef.color !== '#34d399' && propertyList(store().doc.properties).at(-1)?.id === web, webDef);

    store().setField(id, `${web}.on`, true);
    let props = propertyList(store().doc.properties);
    let row = store().doc.rows[id];
    check('a shot can run in the new property alongside the magazine', activeSides(row, props).join() === `mag,${web}` && isShared(row, props));
    store().setStage(id, web, 'retouched', true);
    store().setField(id, `${web}.retoucher`, 'Ana', { typing: false });
    row = store().doc.rows[id];
    check('its stages and retoucher are its own', row.tracks[web].pipeline.retouched && !row.tracks.mag.pipeline.retouched && row.tracks[web].retoucher === 'Ana');
    let stats = computeStats(store().doc);
    check('the overview counts it like any property', stats.sides[web].shots === 1 && stats.sides[web].stages.retouched.done === 1 && stats.shared === 1, stats.sides[web]);
    check('filters find it', matchesFilters(row, { ...defaultFilters, property: web }, props) && matchesFilters(row, { ...defaultFilters, property: 'shared' }, props));

    store().batchSetStage([id], 'active', 'qc', true);
    row = store().doc.rows[id];
    check('a batch change aimed at "every property it runs in" reaches the new one too', row.tracks[web].pipeline.qc && row.tracks.mag.pipeline.qc);

    store().setPropertyArchived(web, true);
    props = propertyList(store().doc.properties);
    row = store().doc.rows[id];
    stats = computeStats(store().doc);
    check('hiding a property takes it out of views and counts', activeSides(row, props).join() === 'mag' && !(web in stats.sides) && stats.shared === 0);
    check('…without discarding anything in it', row.tracks[web].on && row.tracks[web].retoucher === 'Ana' && row.tracks[web].pipeline.retouched);
    store().setPropertyArchived(web, false);
    check('showing it again brings the shot back in it, as it was', activeSides(store().doc.rows[id], propertyList(store().doc.properties)).includes(web));

    store().moveProperty(web, -1);
    check('properties can be reordered', propertyList(store().doc.properties).map((p) => p.id).join() === `mag,${web},pr`);
    store().updateProperty(web, { name: 'Web', positionLabel: 'Page #' });
    check('…and renamed', store().doc.properties[web].name === 'Web' && store().doc.properties[web].positionLabel === 'Page #');

    // Two sites each add a property and use it; a delta each way.
    const base = store().doc;
    let siteA = await onSite(base, 'A', () => {
      const social = store().addProperty('Social');
      store().setField(id, `${social}.on`, true);
    });
    let siteB = await onSite(base, 'B', () => {
      const book = store().addProperty('Annual report');
      store().setField(id, `${book}.on`, true);
      store().updateProperty(web, { color: '#f472b6' });
    });
    siteA = mergeDelta(siteA, buildDelta(siteB, 0)).doc;
    siteB = mergeDelta(siteB, buildDelta(siteA, 0)).doc;
    const names = (d: TrackerDocument) => propertyList(d.properties).map((p) => p.name).sort().join();
    check('properties added at two sites both arrive at both', names(siteA) === names(siteB) && names(siteA).includes('Social') && names(siteA).includes('Annual report'), [names(siteA), names(siteB)]);
    // Magazine, Web, and the two new ones.
    check('…with the shot in both new ones at both sites', activeSides(siteA.rows[id], propertyList(siteA.properties)).length === 4 && activeSides(siteB.rows[id], propertyList(siteB.properties)).length === 4);
    check('a property edit at one site reaches the other', siteA.properties[web].color === '#f472b6');

    // A site still on 0.4 (v3 rows: mag/pr/usage) in the same exchange.
    const out = buildDelta(siteA, 0).rows[id] as unknown as Record<string, unknown> & { usage: string; mag: { retoucher: string } };
    check('rows going out still carry v3 fields for a site on 0.4', out.usage === 'mag' && typeof out.mag === 'object' && out.mag.retoucher === '');
    const old = withLegacyFields(siteA.rows[id]) as unknown as Record<string, unknown>;
    const fromOld = { ...old, tracks: undefined, usage: 'pr', fieldTimes: { ...siteA.rows[id].fieldTimes, usage: { t: Date.now() + 1000, d: 'old', u: 'Old site' } } };
    const legacyDelta = { ...buildDelta(siteA, 0), rows: { [id]: fromOld as unknown as ShotRow }, properties: undefined };
    const afterOld = mergeDelta(siteA, legacyDelta).doc;
    check('a newer usage change from a 0.4 site lands as magazine off, press release on', afterOld.rows[id].tracks.mag.on === false && afterOld.rows[id].tracks.pr.on === true);
    check('…and leaves the added properties alone', afterOld.rows[id].tracks[web].on === true && Object.keys(afterOld.properties).length === 5);

    // A v3 file opens with its usage turned into tracks, stamps kept.
    const v3 = migrate({
      schemaVersion: 3,
      rows: { r: { id: 'r', usage: 'both', mag: { position: '7' }, pr: {}, fieldTimes: { usage: { t: 50, d: 'x', u: 'Jo' } } } },
      rowIds: ['r'],
    }).doc;
    check('a v3 file opens with both tracks on and the usage stamp on each', v3.rows.r.tracks.mag.on && v3.rows.r.tracks.pr.on && v3.rows.r.tracks.mag.position === '7' && v3.rows.r.fieldTimes['pr.on']?.u === 'Jo' && !('usage' in v3.rows.r.fieldTimes));
  }

  /* ---------------------------------------------------------------- */
  console.log('\nrejects');
  {
    store().newProject();
    setIdentity({ name: 'QC desk', role: 'staff' });
    const id = store().addRow();
    store().setField(id, 'mag.on', true);
    store().setField(id, 'pr.on', true);
    for (const stage of ['retouched', 'qc', 'assembled', 'submitted', 'approved'] as const) store().setStage(id, 'mag', stage, true);
    let props = propertyList(store().doc.properties);
    check('a finished track with no reject is complete', isSideComplete(store().doc.rows[id], 'mag'));

    store().setField(id, 'mag.qcReject', true);
    let row = store().doc.rows[id];
    check('a QC reject is its own flag on that property only', row.tracks.mag.qcReject && !row.tracks.pr.qcReject && !row.tracks.mag.officeReject);
    check('…shown as the status', sideStatusLabel(row, 'mag') === 'QC reject' && rejectsOf(row, 'pr').length === 0);
    check('…and a shot on a reject is never complete, whatever is ticked', !isSideComplete(row, 'mag') && row.tracks.mag.pipeline.approved);
    store().setField(id, 'mag.officeReject', true);
    row = store().doc.rows[id];
    check('both rejects at once', sideStatusLabel(row, 'mag') === 'QC + office reject');
    const stats = computeStats(store().doc);
    check('the overview counts it', stats.rejected === 1 && stats.sides.mag.rejected === 1 && stats.sides.mag.complete === 0 && stats.sides.pr.rejected === 0);
    check('rejects head the needs-attention list', attentionItems(store().doc)[0]?.kind === 'reject');
    check('the "on a reject" filter finds it, per property', matchesFilters(row, { ...defaultFilters, attention: 'rejected' }, props) && !matchesFilters(row, { ...defaultFilters, attention: 'rejected', property: 'pr' }, props));
    check('who set it is recorded', row.fieldTimes['mag.qcReject']?.u === 'QC desk');

    // Clearing at one site while the other site sets the office reject on PR.
    const base = store().doc;
    let siteA = await onSite(base, 'A', () => store().setField(id, 'mag.qcReject', false));
    let siteB = await onSite(base, 'B', () => store().setField(id, 'pr.officeReject', true));
    siteA = mergeDelta(siteA, buildDelta(siteB, 0)).doc;
    siteB = mergeDelta(siteB, buildDelta(siteA, 0)).doc;
    check('rejects set and cleared at two sites merge', canonical(siteA.rows[id].tracks) === canonical(siteB.rows[id].tracks) && !siteA.rows[id].tracks.mag.qcReject && siteA.rows[id].tracks.mag.officeReject && siteA.rows[id].tracks.pr.officeReject);

    const v4 = migrate({ schemaVersion: 4, rows: { r: { id: 'r', tracks: { mag: { on: true } } } }, rowIds: ['r'] }).doc;
    props = propertyList(v4.properties);
    check('a v4 file opens with nothing on reject', v4.schemaVersion === SCHEMA_VERSION && !v4.rows.r.tracks.mag.qcReject && !isRejected(v4.rows.r, props));

    // 2-step QC OK vs QC Reject, reject notes, and reference JPEG
    store().setQcDecision(id, 'mag', 'reject');
    store().setField(id, 'mag.qcRejectNotes', 'Fix halo around collar');
    const refAsset = fakeAsset('qc-markup.jpg', new Uint8Array([10, 20, 30, 40]));
    store().assignQcRejectRef(id, 'mag', refAsset);
    store().setField(id, 'mag.officeRejectNotes', 'Try warmer expression');
    row = store().doc.rows[id];
    check('QC Reject clears QC OK and stores reject points + reference JPEG', row.tracks.mag.qcReject && !row.tracks.mag.pipeline.qc && row.tracks.mag.qcRejectNotes === 'Fix halo around collar' && row.tracks.mag.qcRejectRefHash === refAsset.hash && Boolean(store().doc.assets[refAsset.hash]));
    check('search finds shots by QC reject points and office reject notes', matchesFilters(row, { ...defaultFilters, search: 'collar' }, props) && matchesFilters(row, { ...defaultFilters, search: 'warmer expression' }, props));
    const deltaWithRef = buildDelta(store().doc, 0);
    check('delta export carries QC reject reference JPEG asset', Boolean(deltaWithRef.assets[refAsset.hash]));
    store().setQcDecision(id, 'mag', 'ok');
    row = store().doc.rows[id];
    check('switching to QC OK marks pipeline.qc true and clears qcReject', row.tracks.mag.pipeline.qc && !row.tracks.mag.qcReject);

    // In-App QC Light-Booth Markup & Retoucher Fix Checklist
    store().setField(id, 'mag.officeReject', false);
    const item1 = store().addQcMarkupItem(id, 'mag', {
      note: 'Remove dust speck top right',
      strokes: [{ tool: 'circle', color: '#ef4444', points: [[0.7, 0.2], [0.8, 0.3]] }],
      anchor: [0.75, 0.2],
    });
    const item2 = store().addQcMarkupItem(id, 'mag', {
      note: 'Fix magenta cast on lapel',
      strokes: [{ tool: 'arrow', color: '#facc15', points: [[0.4, 0.5], [0.5, 0.6]] }],
      anchor: [0.4, 0.5],
    });
    row = store().doc.rows[id];
    check('drawing a QC markup item automatically activates QC Reject and numbers items #1, #2', row.tracks.mag.qcReject && !row.tracks.mag.pipeline.qc && row.tracks.mag.qcMarkupItems.length === 2 && row.tracks.mag.qcMarkupItems[0].number === 1 && row.tracks.mag.qcMarkupItems[1].number === 2);
    check('search matches inside numbered QC markup notes', matchesFilters(row, { ...defaultFilters, search: 'magenta cast' }, props));

    setIdentity({ name: 'Retoucher Sam', role: 'staff' });
    store().toggleQcMarkupFixed(id, 'mag', item1, true);
    row = store().doc.rows[id];
    let prog = qcMarkupProgress(row, 'mag');
    check('retoucher checking off item #1 updates progress to 1/2 fixed', prog.fixed === 1 && prog.total === 2 && !prog.allFixed && row.tracks.mag.qcMarkupItems[0].fixedBy === 'Retoucher Sam');
    check('milestone badge shows QC Rej (1/2)', currentMilestone(row, 'mag').shortLabel === 'QC Rej (1/2)');

    store().setQcReadyForRecheck(id, 'mag', true);
    row = store().doc.rows[id];
    prog = qcMarkupProgress(row, 'mag');
    check('marking Ready for Re-QC checks off remaining items and sets qcReadyForRecheck', prog.allFixed && prog.readyForRecheck && sideStatusLabel(row, 'mag') === 'Ready for Re-QC' && currentMilestone(row, 'mag').shortLabel === 'Ready Re-QC');

    // Moving, resizing, redrawing, and scaling line width & point size
    store().updateQcMarkupItemGeometry(id, 'mag', item1, {
      anchor: [0.82, 0.18],
      scale: 0.6,
      strokes: [{ tool: 'circle', color: '#22d3ee', width: 1.2, points: [[0.72, 0.15], [0.85, 0.28]] }],
    });
    row = store().doc.rows[id];
    check(
      'moving/resizing a QC markup item updates its anchor, stroke points, line width, and point scale',
      row.tracks.mag.qcMarkupItems[0].anchor[0] === 0.82 &&
        row.tracks.mag.qcMarkupItems[0].scale === 0.6 &&
        row.tracks.mag.qcMarkupItems[0].strokes[0].width === 1.2 &&
        row.tracks.mag.qcMarkupItems[0].strokes[0].color === '#22d3ee',
    );

    store().replaceQcMarkupItemStrokes(
      id,
      'mag',
      item2,
      [{ tool: 'rect', color: '#4ade80', width: 2.0, points: [[0.35, 0.45], [0.55, 0.65]] }],
      [0.35, 0.45],
    );
    row = store().doc.rows[id];
    check(
      'redrawing a QC markup item replaces its drawing while keeping its note text and # number intact',
      row.tracks.mag.qcMarkupItems[1].number === 2 &&
        row.tracks.mag.qcMarkupItems[1].note === 'Fix magenta cast on lapel' &&
        row.tracks.mag.qcMarkupItems[1].strokes[0].tool === 'rect',
    );

    store().applyQcMarkupStyleToAll(id, 'mag', { width: 1.2, scale: 0.6 });
    row = store().doc.rows[id];
    check(
      'applyQcMarkupStyleToAll sets fine line width and small point scale across all marks',
      row.tracks.mag.qcMarkupItems.every((i) => i.scale === 0.6 && i.strokes.every((s) => s.width === 1.2)),
    );

    const deltaMarkup = buildDelta(store().doc, 0);
    const mergedMarkup = mergeDelta(emptyDocument(), deltaMarkup).doc;
    check(
      'delta export/merge preserves numbered QC markup items, custom line width, point scale, and Ready for Re-QC status',
      mergedMarkup.rows[id].tracks.mag.qcMarkupItems.length === 2 &&
        mergedMarkup.rows[id].tracks.mag.qcMarkupItems[0].scale === 0.6 &&
        mergedMarkup.rows[id].tracks.mag.qcMarkupItems[0].strokes[0].width === 1.2 &&
        mergedMarkup.rows[id].tracks.mag.qcReadyForRecheck === true,
    );

    store().deleteQcMarkupItem(id, 'mag', item1);
    row = store().doc.rows[id];
    check('deleting item #1 renumbers remaining item to #1', row.tracks.mag.qcMarkupItems.length === 1 && row.tracks.mag.qcMarkupItems[0].id === item2 && row.tracks.mag.qcMarkupItems[0].number === 1);

    store().setQcDecision(id, 'mag', 'ok');
    row = store().doc.rows[id];
    check('approving 2 QC OK after print recheck clears qcReject and qcReadyForRecheck', row.tracks.mag.pipeline.qc && !row.tracks.mag.qcReject && !row.tracks.mag.qcReadyForRecheck);
  }

  /* ---------------------------------------------------------------- */
  console.log('\nlayout');
  {
    store().newProject();
    setIdentity({ name: 'Designer', role: 'staff' });
    const mk = (shot: string, side: string, position: string, select: 'main' | 'alt') => {
      const id = store().addRow();
      store().setField(id, 'shotNum', shot);
      store().setField(id, `${side}.on`, true);
      store().setField(id, `${side}.position`, position);
      store().setField(id, `${side}.selectType`, select);
      return id;
    };
    const a = mk('A', 'mag', '10', 'main');
    const b = mk('B', 'mag', '2', 'alt');
    const c = mk('C', 'mag', '2', 'main');
    const d = mk('D', 'mag', '', 'main');
    mk('E', 'pr', '1', 'main');
    const e2 = mk('F', 'mag', '2', 'alt');
    const slots = layoutSlots(store().doc, 'mag');
    check('slots run in natural order, unplaced last', slots.map((s) => s.position).join() === '2,10,', slots.map((s) => s.position));
    check('each slot has its select on one side and its alts on the other', slots[0].mains.join() === c && slots[0].alts.join() === [b, e2].join() && slots[1].mains.join() === a);
    check('shots not placed yet are kept, in their own group', slots[2].mains.join() === d);
    check('another property’s shots stay on its own layout', layoutSlots(store().doc, 'pr').length === 1 && !slots.some((s) => [...s.mains, ...s.alts].some((id) => store().doc.rows[id].shotNum === 'E')));

    store().setField(c, 'mag.crop', { x: 30, y: 40, zoom: 2.5 });
    check('a crop is kept on that property’s track', canonical(store().doc.rows[c].tracks.mag.crop) === canonical({ x: 30, y: 40, zoom: 2.5 }) && store().doc.rows[c].tracks.pr?.crop == null);
    store().setField(c, 'mag.crop', { x: 500, y: -3, zoom: 99 });
    check('…kept in range', canonical(store().doc.rows[c].tracks.mag.crop) === canonical({ x: 100, y: 0, zoom: MAX_CROP_ZOOM }));
    store().setField(c, 'mag.crop', { x: 50, y: 50, zoom: 1 });
    check('…and resetting it means no crop', store().doc.rows[c].tracks.mag.crop === null);

    const base = store().doc;
    const siteA = await onSite(base, 'A', () => store().setField(c, 'mag.crop', { x: 20, y: 20, zoom: 2 }));
    const siteB = mergeDelta(base, buildDelta(siteA, 0)).doc;
    check('a crop made at one site reaches the others', siteB.rows[c].tracks.mag.crop?.zoom === 2 && siteB.rows[c].fieldTimes['mag.crop']?.u === 'A');
    const v5 = migrate({ schemaVersion: 5, rows: { r: { id: 'r', tracks: { mag: { on: true } } } }, rowIds: ['r'] }).doc;
    check('a v5 file opens uncropped', v5.schemaVersion === SCHEMA_VERSION && v5.rows.r.tracks.mag.crop === null);

    // Alt reordering within a slot (moveRowAmongSiblings)
    const slot2Before = layoutSlots(store().doc, 'mag')[0];
    check('slot 2 starts with alts [B, F]', slot2Before.alts.join() === [b, e2].join());
    store().moveRowAmongSiblings(e2, slot2Before.alts, -1);
    const slot2After = layoutSlots(store().doc, 'mag')[0];
    check('moveRowAmongSiblings reorders Alt F ahead of Alt B in slot 2', slot2After.alts.join() === [e2, b].join(), slot2After.alts);

    // Production staff roster & retoucher filtering across Sheet, Grid, and Layout views
    store().registerStaffMember('Maya Lin');
    store().registerStaffMember('Carlos Vega');
    store().setField(c, 'mag.retoucher', 'Maya Lin', { typing: false });
    store().setField(b, 'mag.retoucher', 'Carlos Vega', { typing: false });
    const rosterList = knownRetouchers(store().doc, { name: 'Elena Rostova', role: 'staff' });
    check(
      'knownRetouchers combines signed-in staff, registered staffRoster, and assigned retouchers',
      rosterList.includes('Maya Lin') && rosterList.includes('Carlos Vega') && rosterList.includes('Elena Rostova'),
      rosterList,
    );
    const props = propertyList(store().doc.properties);
    setIdentity({ name: 'Maya Lin', role: 'staff' });
    check(
      'retoucher filter "mine" matches only shots assigned to the signed-in production staff member',
      matchesFilters(store().doc.rows[c], { ...defaultFilters, retoucher: 'mine' }, props) &&
        !matchesFilters(store().doc.rows[b], { ...defaultFilters, retoucher: 'mine' }, props),
    );
    check(
      'retoucher filter by name matches only shots assigned to that retoucher',
      matchesFilters(store().doc.rows[b], { ...defaultFilters, retoucher: 'Carlos Vega' }, props) &&
        !matchesFilters(store().doc.rows[c], { ...defaultFilters, retoucher: 'Carlos Vega' }, props),
    );
    check(
      'retoucher filter "unassigned" matches shots without a retoucher',
      matchesFilters(store().doc.rows[a], { ...defaultFilters, retoucher: 'unassigned' }, props) &&
        !matchesFilters(store().doc.rows[c], { ...defaultFilters, retoucher: 'unassigned' }, props),
    );
    const mayaSlots = layoutSlots(store().doc, 'mag', 'Maya Lin');
    check(
      'layoutSlots filtered by retoucher keeps only slots and cards assigned to that retoucher',
      mayaSlots.length === 1 && mayaSlots[0].position === '2' && mayaSlots[0].mains.join() === c && mayaSlots[0].alts.length === 0,
      mayaSlots,
    );
    const deltaRoster = buildDelta(store().doc, 0);
    const mergedRosterDoc = mergeDelta(emptyDocument(), deltaRoster).doc;
    check(
      'delta sync carries and union-merges staffRoster across sites',
      mergedRosterDoc.staffRoster.includes('Maya Lin') && mergedRosterDoc.staffRoster.includes('Carlos Vega'),
      mergedRosterDoc.staffRoster,
    );

    // Executive Review Notifications (shot finished, fix finished, custom message, and executive acknowledgment)
    setIdentity({ name: 'Maya Lin', role: 'staff' });
    store().setStage(c, 'mag', 'retouched', true);
    const notifsAfterRetouch = Object.values(store().doc.notifications).filter((n) => n.rowId === c && n.side === 'mag' && !n.acknowledged);
    check(
      'marking a shot Retouched automatically creates an unacknowledged shot-ready notification for the Executive console',
      notifsAfterRetouch.length === 1 && notifsAfterRetouch[0].kind === 'shot-ready' && notifsAfterRetouch[0].sender === 'Maya Lin',
      notifsAfterRetouch,
    );

    store().setQcDecision(c, 'mag', 'reject');
    store().addQcMarkupItem(c, 'mag', {
      note: 'Brighten eyes slightly',
      strokes: [{ tool: 'pin', color: '#ef4444', points: [[0.5, 0.4]] }],
      anchor: [0.5, 0.4],
    });
    store().setQcReadyForRecheck(c, 'mag', true);
    const fixNotif = Object.values(store().doc.notifications).find((n) => n.rowId === c && n.side === 'mag' && n.kind === 'fix-ready' && !n.acknowledged);
    check(
      'marking Ready for Re-QC automatically creates an unacknowledged fix-ready notification for the Executive console',
      Boolean(fixNotif) && fixNotif!.sender === 'Maya Lin' && /1 QC markup point/.test(fixNotif!.message),
      fixNotif,
    );

    const customId = store().sendNotification({
      rowId: c,
      side: 'mag',
      kind: 'custom',
      message: 'Color grade matched to cover spread — ready for your look',
    });
    const deltaNotif = buildDelta(store().doc, 0);
    const execSiteDoc = mergeDelta(emptyDocument(), deltaNotif).doc;
    check(
      'notifications travel in delta sync to the Executive console with message and sender intact',
      execSiteDoc.notifications[customId]?.message === 'Color grade matched to cover spread — ready for your look' &&
        !execSiteDoc.notifications[customId]?.acknowledged,
      execSiteDoc.notifications[customId],
    );

    setIdentity({ name: 'Exec', role: 'executive' });
    store().acknowledgeNotification(customId, true);
    const deltaAck = buildDelta(store().doc, 0);
    const afterAckMerge = mergeDelta(execSiteDoc, deltaAck).doc;
    check(
      'acknowledging a notification on the Executive console syncs back as acknowledged',
      afterAckMerge.notifications[customId]?.acknowledged === true &&
        afterAckMerge.notifications[customId]?.acknowledgedBy === 'Exec',
      afterAckMerge.notifications[customId],
    );

    // Streamlined Shot Creation, Slide Duplication as Alt, and Pinned Row Retention
    setIdentity({ name: 'Designer', role: 'staff' });
    const preAssignedId = store().addRow({
      propIds: ['mag'],
      position: 'Slide 4',
      selectType: 'main',
      notes: 'Opening hero spread',
      shotType: 'longshot',
    });
    const preAssignedRow = store().doc.rows[preAssignedId];
    check(
      'addRow with options pre-assigns the selected property, position, selectType, description, and shotType',
      preAssignedRow.tracks.mag.on === true &&
        preAssignedRow.tracks.mag.position === 'Slide 4' &&
        preAssignedRow.tracks.mag.selectType === 'main' &&
        preAssignedRow.notes === 'Opening hero spread' &&
        preAssignedRow.shotType === 'longshot',
      preAssignedRow,
    );

    const dupAltId = store().duplicateRowAsAlt(preAssignedId, 'mag');
    const dupAltRow = dupAltId ? store().doc.rows[dupAltId] : null;
    check(
      'duplicateRowAsAlt copies property, slot position, description, and shotType into a new Alt shot with empty photo ready for replacement',
      Boolean(dupAltRow) &&
        dupAltRow!.tracks.mag.on === true &&
        dupAltRow!.tracks.mag.position === 'Slide 4' &&
        dupAltRow!.tracks.mag.selectType === 'alt' &&
        dupAltRow!.notes === 'Opening hero spread' &&
        dupAltRow!.shotType === 'longshot' &&
        dupAltRow!.imageHash === null,
      dupAltRow,
    );

    const importedAltIds = store().addRowsFromAssets(
      [fakeAsset('IMG_9001.jpg', new Uint8Array([1, 2, 3]))],
      { propIds: ['pr'], position: '2', selectType: 'alt', notes: 'Press kit alternate', shotType: 'closeup' },
    );
    const importedAltRow = store().doc.rows[importedAltIds[0]];
    check(
      'addRowsFromAssets with options assigns dropped photos directly to the chosen property, slot, and role',
      importedAltRow.tracks.pr.on === true &&
        importedAltRow.tracks.pr.position === '2' &&
        importedAltRow.tracks.pr.selectType === 'alt' &&
        importedAltRow.notes === 'Press kit alternate' &&
        importedAltRow.shotType === 'closeup',
      importedAltRow,
    );

    store().clearPinnedRows();
    const unassignedId = store().addRow();
    store().clearPinnedRows();
    store().setField(unassignedId, 'mag.on', true);
    check(
      'changing a shot’s property assignment pins its row ID so it stays visible on screen until the user switches views or refreshes filters',
      store().pinnedRowIds.includes(unassignedId),
      store().pinnedRowIds,
    );
    store().setFilters({ property: 'mag' });
    check(
      'changing filters clears pinnedRowIds',
      store().pinnedRowIds.length === 0,
      store().pinnedRowIds,
    );

    // Offline QC & Retouching Rejection Analytics Engine + Encrypted .ptanalytics
    setIdentity({ name: 'Exec', role: 'exec' });
    const bounceRowId = store().addRow({ propIds: ['mag'], position: 'Cover', selectType: 'main' });
    store().setField(bounceRowId, 'mag.retoucher', 'Alex');
    // Round 1 reject: halo & skin tone
    store().setQcDecision(bounceRowId, 'mag', 'reject');
    store().setField(bounceRowId, 'mag.qcRejectNotes', 'Visible halo around hair cutout and magenta cast on skin');
    store().addQcMarkupItem(bounceRowId, 'mag', {
      anchor: [0.42, 0.28],
      strokes: [],
      note: 'Sensor dust spot in upper sky and fringing on hair edge',
    });
    const afterRound1 = store().doc.rows[bounceRowId].tracks.mag;
    check(
      'Round 1 QC rejection creates a persistent rejectHistory entry and updates it when markup pins and notes are added in the same round',
      afterRound1.rejectHistory.length === 1 &&
        afterRound1.rejectHistory[0].kind === 'qc' &&
        afterRound1.rejectHistory[0].retoucher === 'Alex' &&
        afterRound1.rejectHistory[0].itemCount === 1 &&
        afterRound1.rejectHistory[0].notes.includes('Sensor dust spot') &&
        afterRound1.rejectHistory[0].notes.includes('Visible halo'),
      afterRound1.rejectHistory,
    );

    // Retoucher marks ready for re-check, then Exec rejects again (Round 2 back-and-forth bounce)
    setIdentity({ name: 'Alex', role: 'retoucher' });
    store().setQcReadyForRecheck(bounceRowId, 'mag', true);
    setIdentity({ name: 'Exec', role: 'exec' });
    store().setQcDecision(bounceRowId, 'mag', 'reject');
    store().setField(bounceRowId, 'mag.qcRejectNotes', 'Still has halo around hair edge and magenta cast on skin');
    const afterRound2 = store().doc.rows[bounceRowId].tracks.mag;
    check(
      'Rejecting again after Ready for Re-check appends Round 2 to rejectHistory',
      afterRound2.rejectHistory.length === 2 &&
        afterRound2.rejectHistory[1].notes.includes('Still has halo'),
      afterRound2.rejectHistory,
    );

    // Even after final QC OK approval, the 2-round bounce history remains intact for post-mortem analytics
    store().setQcDecision(bounceRowId, 'mag', 'ok');
    const afterFinalOk = store().doc.rows[bounceRowId].tracks.mag;
    check(
      'Approving a previously bounced shot preserves its rejectHistory for analytics',
      afterFinalOk.pipeline.qc === true &&
        afterFinalOk.qcReject === false &&
        afterFinalOk.rejectHistory.length === 2,
      afterFinalOk,
    );

    // Custom team watchlist rule + analyzeDocument
    store().addWatchlistRule('Check hair cutout halos at 200% zoom before submitting');
    const snapshot = analyzeDocument(store().doc);
    const bounceSummary = snapshot.shotBounces.find((b) => b.rowId === bounceRowId && b.side === 'mag');
    const alexStats = snapshot.retouchers.find((r) => r.retoucher === 'Alex');
    const haloCat = snapshot.categories.find((c) => c.id === 'halo-masking');
    const colorCat = snapshot.categories.find((c) => c.id === 'color-skin');
    check(
      'analyzeDocument computes bounce counts, recurring issue categories, retoucher stats, and Pre-QC watchlist items',
      Boolean(bounceSummary) &&
        bounceSummary!.rounds === 2 &&
        bounceSummary!.isCurrentlyRejected === false &&
        Boolean(alexStats) &&
        alexStats!.multiBouncePlacements >= 1 &&
        Boolean(haloCat && haloCat.count >= 2) &&
        Boolean(colorCat && colorCat.count >= 2) &&
        snapshot.watchlist.some((w) => w.kind === 'custom' && w.title.includes('200% zoom')),
      { bounceSummary, alexStats, haloCat, colorCat, watchlist: snapshot.watchlist },
    );

    // Passphrase-encrypted .ptanalytics round-trip
    const encryptedJson = encryptAnalyticsSnapshot(snapshot, 'studio-secret-2026');
    const encryptedEnvelope = JSON.parse(encryptedJson);
    check(
      'encryptAnalyticsSnapshot produces a valid encrypted .ptanalytics envelope with no plaintext notes exposed',
      isEncryptedAnalyticsEnvelope(encryptedEnvelope) &&
        !encryptedJson.includes('magenta cast on skin'),
      encryptedEnvelope.kind,
    );
    const decryptedSnapshot = decryptAnalyticsSnapshot(encryptedEnvelope, 'studio-secret-2026');
    check(
      'decryptAnalyticsSnapshot restores the exact AnalyticsSnapshot when given the correct passphrase',
      decryptedSnapshot.shootName === snapshot.shootName &&
        decryptedSnapshot.totalRejectRounds === snapshot.totalRejectRounds &&
        decryptedSnapshot.shotBounces.length === snapshot.shotBounces.length,
      decryptedSnapshot.shootName,
    );
    let wrongPassRejected = false;
    try {
      decryptAnalyticsSnapshot(encryptedEnvelope, 'wrong-passphrase');
    } catch {
      wrongPassRejected = true;
    }
    check(
      'decryptAnalyticsSnapshot rejects an invalid passphrase via HMAC authentication',
      wrongPassRejected,
    );
  }

  /* ---------------------------------------------------------------- */
  console.log('\nElvis: dropped JPEGs, a shared file, shots linked by hand (real client, mock server)');
  {
    // 30 assets in the Elvis folder — test frames; only the ones a retoucher links matter.
    const server = await startMockElvis({ assetCount: 30 });
    const client = createElvisClient(nodeTransport());
    const bridge = {
      elvisTest: (c: ElvisConfig) => client.test(c),
      elvisLookup: (c: ElvisConfig, text: string) => client.lookup(c, text),
      elvisAssetsById: (c: ElvisConfig, ids: string[]) => client.assetsById(c, ids),
      elvisListFiles: (c: ElvisConfig, folder: string) => client.listFiles(c, folder),
      elvisFetchImage: (c: ElvisConfig, url: string) => client.fetchImage(c, url),
      elvisFindFile: (c: ElvisConfig, path: string) => client.findFile(c, path),
      elvisFindRelayFiles: (c: ElvisConfig, path: string) => client.findRelayFiles(c, path),
      elvisRemoveFiles: (c: ElvisConfig, ids: string[]) => client.removeFiles(c, ids),
      elvisDownload: (c: ElvisConfig, url: string) => client.download(c, url),
      elvisUpload: (c: ElvisConfig, file: Parameters<DesktopBridge['elvisUpload']>[1]) => client.upload(c, file),
    } as unknown as DesktopBridge;
    (globalThis as unknown as { window: unknown }).window = { phototrack: bridge };
    // Decoding a picture needs a DOM; a stand-in keyed on the bytes is enough here.
    io.importImageBytes = async (bytes: Uint8Array, _mime: string, fileName: string) => fakeAsset(fileName, bytes);

    const PATH = '/PhotoTrack/Gala 2026.ptdelta';
    const PHOTOS = '/PhotoTrack/Gala 2026.photos.ptdelta';
    const config = normalizeElvisConfig({ endpoint: server.origin, username: USER, password: PASSWORD, query: '*', recordField: 'cf_x' });
    check('an old setup’s folder query and record field are dropped', !('query' in config) && !('recordField' in config), config);
    useSyncStore.setState({ config });

    const run = async (doc: TrackerDocument, who: string, fn?: () => unknown) => {
      setIdentity({ name: who, role: who === 'Exec' ? 'executive' : 'staff' });
      useTrackerStore.setState({ doc });
      await tick();
      if (fn) await fn();
      await syncNow();
      return store().doc;
    };
    const fresh = () => (store().newProject(), store().doc);
    const filesAt = (path: string) => server.state.assets.filter((a: { metadata: { assetPath?: string } }) => a.metadata.assetPath === path);
    const relayFiles = () => server.state.assets.filter((a: { metadata: { folderPath?: string } }) => a.metadata.folderPath === '/PhotoTrack/_relay');
    const fileContent = (path: string) => unpackDelta(new Uint8Array(server.state.files.get(filesAt(path)[0].id)));
    const byShot = (doc: TrackerDocument, shot: string): ShotRow => doc.rows[doc.rowIds.find((id) => doc.rows[id].shotNum === shot) as string];
    const uploads = () => server.state.uploads.length;
    const queriesFrom = server.state.queries.length;

    // The selector drops three JPEGs and starts sharing.
    let london = fresh();
    london = await onSite(london, 'Selector', () => {
      store().addRowsFromAssets(['IMG_4821.jpg', 'IMG_4822.jpg', 'IMG_4823.jpg'].map((n) => fakeAsset(n, new TextEncoder().encode(n))));
      store().setField(store().doc.rowIds[0], 'mag.on', true);
      store().setField(store().doc.rowIds[0], 'pr.on', true);
    });
    london = await run(london, 'Selector', () => shareProject(PATH));
    check('sharing creates the shared file and its photos file', filesAt(PATH).length === 1 && filesAt(PHOTOS).length === 1, server.state.uploads);
    check('…the shared file holds the shots, no pixels', Object.keys(fileContent(PATH).rows).length === 3 && Object.keys(fileContent(PATH).assets).length === 0);
    check('…the photos file holds a thumbnail of each, no full size', Object.values(fileContent(PHOTOS).assets).length === 3 && Object.values(fileContent(PHOTOS).assets).every((a) => a.thumbUrl && !a.reviewUrl));
    check('the project remembers its shared file', london.elvisFile === PATH);

    // Another site joins.
    let exec = await run(fresh(), 'Exec', () => shareProject(PATH));
    const e4821 = byShot(exec, 'IMG_4821');
    check('a site that joins gets every shot', exec.rowIds.length === 3 && e4821?.tracks.mag?.on === true && e4821?.tracks.pr?.on === true, exec.rowIds.length);
    check('…with the photos the selector dropped in', exec.rowIds.every((id) => Boolean(exec.assets[exec.rows[id].imageHash ?? '']?.thumbUrl)));
    check('joining writes nothing new', uploads() === 2, server.state.uploads);

    // The retoucher's first pass is in Elvis: they link the shot to it.
    const rowId = byShot(london, 'IMG_4821').id;
    const dropped = byShot(london, 'IMG_4821').imageHash;
    const found = await lookupAsset('IMG_4821');
    check('finding the asset by shot number', found.ok && found.hits?.[0]?.name === 'IMG_4821.tif', found);
    london = await run(london, 'Retoucher', async () => {
      const linked = await linkShot(rowId, found.hits![0]);
      check('linking succeeds with its preview', linked.ok && !linked.warning, linked);
    });
    const lRow = london.rows[rowId];
    check('the shot is linked, with the file name and folder from Elvis', lRow.elvisAssetId === 'A1' && lRow.elvisName === 'IMG_4821.tif' && lRow.elvisPath === '/Shoots/Gala');
    check('…its picture is now the Elvis preview', lRow.imageHash !== dropped && london.elvisPreviews.A1?.hash === lRow.imageHash);
    check('…and the link went out in the shared file', fileContent(PATH).rows[rowId].elvisAssetId === 'A1' && fileContent(PATH).rows[rowId].fieldTimes.elvisAssetId?.u === 'Retoucher');

    exec = await run(exec, 'Exec');
    check('another site picks up the link and fetches the preview itself', exec.rows[rowId].elvisAssetId === 'A1' && exec.rows[rowId].imageHash === lRow.imageHash);

    // A new version checked in to Elvis shows up everywhere.
    server.newVersion('A1');
    london = await run(london, 'Retoucher');
    exec = await run(exec, 'Exec');
    check('a new version in Elvis updates the picture at every site', london.rows[rowId].imageHash !== lRow.imageHash && exec.rows[rowId].imageHash === london.rows[rowId].imageHash);
    check('…shown as Elvis’s change, not a person’s', london.rows[rowId].fieldTimes.imageHash?.u === 'Elvis');

    // Idle: nothing written, nothing downloaded again.
    const before = { up: uploads(), img: server.state.imageFetches };
    london = await run(london, 'Retoucher');
    exec = await run(exec, 'Exec');
    check('idle syncs write nothing and fetch no pictures', uploads() === before.up && server.state.imageFetches === before.img, { before, up: uploads(), img: server.state.imageFetches });

    const asked = server.state.queries.slice(queriesFrom);
    check('Elvis is only ever asked for linked ids, the shared folder, or a lookup — never the whole folder', asked.every((q: string) => /^(id:|folderPath:|name:)/.test(q)), asked);
    check('…and the other test frames were never touched', server.state.imageFetches <= 6, server.state.imageFetches);

    // A property added at one site reaches the others through the shared file.
    let webId = '';
    london = await run(london, 'Selector', () => {
      webId = store().addProperty('Website');
      store().setField(byShot(store().doc, 'IMG_4822').id, `${webId}.on`, true);
    });
    exec = await run(exec, 'Exec');
    check('a property added at one site arrives at the others with its shots', exec.properties[webId]?.name === 'Website' && byShot(exec, 'IMG_4822').tracks[webId]?.on === true);

    // An executive concern reaches the retoucher, and the resolution comes back.
    exec = await run(exec, 'Exec', () => store().addComment(rowId, { kind: 'concern', text: 'Skin too warm on the left', side: 'mag' }));
    london = await run(london, 'Retoucher');
    const concern = openConcerns(london.rows[rowId]).find((c) => c.author === 'Exec');
    check('the executive’s concern reaches the retoucher', Boolean(concern));
    london = await run(london, 'Retoucher', () => store().setCommentResolved(rowId, concern!.id, true));
    exec = await run(exec, 'Exec');
    check('…and its resolution comes back', exec.rows[rowId].comments[concern!.id]?.resolved === true);

    // Remote Executive behind firewall (cannot replace existing files via /update, only /create in _relay).
    server.setForbidReplace(true);
    exec = await run(exec, 'Exec', () => store().setStage(rowId, 'mag', 'approved', true));
    check(
      'remote Executive blocked from /update publishes to _relay subfolder without error',
      useSyncStore.getState().status === 'idle' &&
        useSyncStore.getState().sharedFile?.usingRelay === true &&
        relayFiles().length === 1,
      { status: useSyncStore.getState().status, relays: relayFiles() },
    );

    const firstRelayId = relayFiles()[0].id;
    await tick();
    exec = await run(exec, 'Exec', () => store().setField(rowId, 'notes', 'Approved by Exec from remote state'));
    check(
      '…a second remote Executive edit replaces her previous relay file (self-cleanup)',
      relayFiles().length === 1 && relayFiles()[0].id !== firstRelayId,
      relayFiles(),
    );

    // Even if firewall also blocks /remove for the remote Executive, her updates still publish and the office Mac cleans everything up.
    server.setForbidRemove(true);
    await tick();
    exec = await run(exec, 'Exec', () => store().setStage(rowId, 'pr', 'approved', true));
    check(
      '…even when firewall blocks /remove for Executive, her update still publishes cleanly',
      useSyncStore.getState().status === 'idle' && relayFiles().length === 2,
      relayFiles(),
    );

    // Now the office Mac syncs with full permissions: it receives all Executive updates, folds them into the main file, and deletes all relay files.
    server.setForbidReplace(false);
    server.setForbidRemove(false);
    london = await run(london, 'Retoucher');
    check(
      'office Mac receives all remote Executive relay updates immediately',
      london.rows[rowId].tracks.mag.pipeline.approved === true &&
        london.rows[rowId].tracks.pr.pipeline.approved === true &&
        london.rows[rowId].notes === 'Approved by Exec from remote state',
      london.rows[rowId],
    );
    check(
      '…folds the relay updates into the main shared file and deletes all temporary relay files from _relay',
      relayFiles().length === 0 &&
        fileContent(PATH).rows[rowId].tracks.mag.pipeline.approved === true &&
        fileContent(PATH).rows[rowId].notes === 'Approved by Exec from remote state',
      { relaysRemaining: relayFiles().length, mainNotes: fileContent(PATH).rows[rowId].notes },
    );

    // A lost check-in race heals.
    const fileId = filesAt(PATH)[0].id;
    exec = await run(exec, 'Exec', () => store().setStage(rowId, 'pr', 'qc', true));
    const stale = Buffer.from(packDelta(sharedPayload(london)));
    server.state.files.set(fileId, stale);
    filesAt(PATH)[0].metadata.versionNumber += 1;
    const n0 = uploads();
    exec = await run(exec, 'Exec');
    check('a site whose change was overwritten checks it in again', uploads() === n0 + 1 && fileContent(PATH).rows[rowId].tracks.pr.pipeline.qc, server.state.uploads.slice(n0));

    // The asset disappears from Elvis: the shot keeps its last picture.
    server.remove('A1');
    london = await run(london, 'Retoucher');
    check('an asset gone from Elvis is reported, and the picture stays', useSyncStore.getState().missing.join() === 'A1' && Boolean(london.assets[london.rows[rowId].imageHash ?? '']));

    // Unlinking: the picture stays, and now travels in the photos file.
    london = await run(london, 'Retoucher', () => unlinkShot(rowId));
    exec = await run(exec, 'Exec');
    check('unlinking reaches the other sites and keeps the picture', exec.rows[rowId].elvisAssetId === '' && Boolean(exec.assets[exec.rows[rowId].imageHash ?? '']));
    check('…which now travels in the photos file', Boolean(fileContent(PHOTOS).assets[london.rows[rowId].imageHash ?? '']));

    // A deleted shot goes everywhere.
    const r3 = byShot(london, 'IMG_4823').id;
    london = await run(london, 'Selector', () => store().deleteRows([r3]));
    exec = await run(exec, 'Exec');
    check('a deleted shot goes at every site', !exec.rows[r3] && !london.rows[r3]);

    // Two copies at the path: both are read.
    const stray = sharedPayload(exec);
    const extra = { ...stray.rows[rowId], notes: 'from the second copy', fieldTimes: { ...stray.rows[rowId].fieldTimes, notes: { t: Date.now() + 1000, d: 'z', u: 'Z' } } };
    stray.rows = { [rowId]: extra };
    server.state.assets.push({ id: 'Z9', metadata: { filename: 'Gala 2026.ptdelta', name: 'Gala 2026.ptdelta', folderPath: '/PhotoTrack', assetPath: PATH, versionNumber: 1 } });
    server.state.files.set('Z9', Buffer.from(packDelta(stray)));
    london = await run(london, 'Selector');
    check('a second copy of the file is merged, not ignored', london.rows[rowId].notes === 'from the second copy');

    // Something at the path that isn't ours is never overwritten.
    const foreign = '/PhotoTrack/Notes.ptdelta';
    server.state.assets.push({ id: 'Q1', metadata: { filename: 'Notes.ptdelta', name: 'Notes.ptdelta', folderPath: '/PhotoTrack', assetPath: foreign, versionNumber: 1 } });
    server.state.files.set('Q1', Buffer.from('not a zip'));
    const n1 = uploads();
    london = await run({ ...london, elvisFile: foreign }, 'Selector');
    check('a file that isn’t PhotoTrack’s is left alone, with a reason', uploads() === n1 && useSyncStore.getState().status === 'error' && /isn't a PhotoTrack/.test(useSyncStore.getState().lastResult), useSyncStore.getState().lastResult);
    london = await run({ ...london, elvisFile: 'Gala.ptdelta' }, 'Selector');
    check('a path without a folder is refused with a reason', /folder/.test(useSyncStore.getState().lastResult), useSyncStore.getState().lastResult);

    // A project that isn't shared and has nothing linked never talks to Elvis.
    const q0 = server.state.queries.length;
    await run(fresh(), 'Selector', () => store().addRowsFromAssets([fakeAsset('IMG_9.jpg', new Uint8Array([9]))]));
    check('an unshared project with nothing linked makes no Elvis calls', server.state.queries.length === q0);

    check('across all of it, no photo in Elvis was written to', server.state.updates.length === 0 && server.state.uploads.every((u: { id: string }) => !/^A\d+$/.test(u.id)), server.state.updates);
    await server.close();
  }

  // High-res Elvis preview candidate selection for executive review
  {
    const psdHit = {
      id: 'P1',
      name: 'IMG_4821_retouched.psd',
      originalUrl: 'https://dam.example.com/file/P1/IMG_4821_retouched.psd',
      previewUrl: 'https://dam.example.com/preview/P1/previews/maxWidth_600_maxHeight_600.jpg',
      thumbnailUrl: 'https://dam.example.com/preview/P1/previews/maxWidth_200_maxHeight_200.jpg',
      metadata: { filename: 'IMG_4821_retouched.psd' },
    };
    const psdCandidates = highResPreviewCandidates(psdHit);
    check(
      'PSD asset skips non-web originalUrl and prioritizes 3200px & 2400px dynamic Elvis previews',
      psdCandidates.length === 4 &&
        psdCandidates[0].url.includes('maxWidth_3200_maxHeight_3200') &&
        psdCandidates[0].tier === 'elvis-highres' &&
        psdCandidates[1].url.includes('maxWidth_2400_maxHeight_2400') &&
        psdCandidates[2].url === psdHit.previewUrl &&
        psdCandidates[3].url === psdHit.thumbnailUrl,
      psdCandidates,
    );

    const jpgHit = {
      id: 'J1',
      name: 'IMG_4822.jpg',
      originalUrl: 'https://dam.example.com/file/J1/IMG_4822.jpg',
      previewUrl: 'https://dam.example.com/preview/J1/IMG_4822.jpg',
      thumbnailUrl: 'https://dam.example.com/thumbnail/J1/IMG_4822.jpg',
      metadata: { filename: 'IMG_4822.jpg' },
    };
    const jpgCandidates = highResPreviewCandidates(jpgHit);
    check(
      'JPEG asset prioritizes full originalUrl first, then synthesized dynamic high-res previews',
      jpgCandidates[0].url === jpgHit.originalUrl &&
        jpgCandidates[0].tier === 'elvis-original' &&
        jpgCandidates[1].url === 'https://dam.example.com/preview/J1/previews/maxWidth_3200_maxHeight_3200.jpg' &&
        jpgCandidates[2].url === 'https://dam.example.com/preview/J1/previews/maxWidth_2400_maxHeight_2400.jpg',
      jpgCandidates,
    );
  }

  // OpticPlan -> PhotoTrack layout import & status round-trip
  {
    const sampleHandoff = {
      schemaVersion: 'phototrack-handoff.v1',
      app: 'OpticPlan',
      exportedAt: '2026-12-07T00:00:00.000Z',
      event: {
        name: 'Autumn Gala 2026',
        venue: 'Grand Hall',
        date: '2026-12-07',
        client: 'Foundation',
        leadPhotographer: 'Alex Rivera',
      },
      outlets: [
        {
          id: 'press',
          name: 'Press release',
          tag: 'PRESS',
          color: '#1f6fd1',
          unit: 'Slide',
          slides: [
            {
              slotId: 'sl-1',
              outletId: 'press',
              outletTag: 'PRESS',
              outletName: 'Press release',
              unit: 'Slide',
              number: '1',
              title: 'Opening Keynote',
              brief: 'Wide view of the stage',
              places: [
                {
                  placeId: 'pl-press-1',
                  tagKey: 'PRESS:1',
                  displayTag: 'PRESS Slide 1',
                  letter: '',
                  note: 'Center aisle wide',
                  status: 'planned',
                  examplePhoto: {
                    imageId: 'img1',
                    dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
                    caption: 'Test frame',
                    source: 'slide-direct',
                    suggestedFilename: 'PRESS_Slide-01.jpg',
                  },
                  mainAssignment: {
                    photographerName: 'Samira Chen',
                    cameraLabel: 'Cam A',
                    cueLine: 'Cue 1 · 18:00',
                  },
                },
              ],
            },
          ],
        },
        {
          id: 'mag',
          name: 'Magazine',
          tag: 'MAG',
          color: '#c2419a',
          unit: 'Page',
          slides: [
            {
              slotId: 'sl-2',
              outletId: 'mag',
              outletTag: 'MAG',
              outletName: 'Magazine',
              unit: 'Page',
              number: '4',
              title: 'Dinner Spread',
              brief: '',
              places: [
                { placeId: 'pl-mag-4a', tagKey: 'MAG:4A', displayTag: 'MAG Page 4A', letter: 'A', note: 'Left full bleed', status: 'planned' },
                { placeId: 'pl-mag-4b', tagKey: 'MAG:4B', displayTag: 'MAG Page 4B', letter: 'B', note: 'Right detail', status: 'planned' },
              ],
            },
          ],
        },
        {
          id: 'vip-book',
          name: 'VIP Book',
          tag: 'VIP',
          color: '#f59e0b',
          unit: 'Plate',
          slides: [
            {
              slotId: 'sl-3',
              outletId: 'vip-book',
              outletTag: 'VIP',
              outletName: 'VIP Book',
              unit: 'Plate',
              number: '1',
              title: 'Arrivals Portrait',
              places: [{ placeId: 'pl-vip-1', tagKey: 'VIP:1', displayTag: 'VIP Plate 1', letter: '', note: '', status: 'planned' }],
            },
          ],
        },
      ],
    };

    const pkg = parseOpticPlanPayload(JSON.stringify(sampleHandoff));
    const importMock = async (dataUrl: string, fileName: string) => fakeAsset(fileName, new TextEncoder().encode(dataUrl));
    const first = await mergeOpticPlanPackage(emptyDocument(), pkg, { importDataUrl: importMock });

    check('OpticPlan import sets shoot header and creates custom outlet property', first.doc.header.event === 'Autumn Gala 2026' && first.doc.header.name === 'Alex Rivera' && first.summary.propertiesCreated === 1);
    check('OpticPlan import creates 4 layout slots across Press release, Magazine, and VIP Book', first.summary.rowsAdded === 4 && first.summary.photosImported === 1);

    const prSlots = layoutSlots(first.doc, 'pr');
    const magSlots = layoutSlots(first.doc, 'mag');
    check('Press release layout has Slide 1 with reference photo & photographer context', prSlots.length === 1 && prSlots[0].position === '1' && Boolean(first.doc.rows[prSlots[0].mains[0]]?.imageHash) && first.doc.rows[prSlots[0].mains[0]]?.notes.includes('Samira Chen'), prSlots);
    check('Magazine layout has 4A and 4B slots in order', magSlots.length === 2 && magSlots[0].position === '4A' && magSlots[1].position === '4B', magSlots);

    // Simulate retoucher work in PhotoTrack, then re-import an updated OpticPlan live sync envelope
    const prRowId = prSlots[0].mains[0];
    const workedDoc: TrackerDocument = {
      ...first.doc,
      rows: {
        ...first.doc.rows,
        [prRowId]: {
          ...first.doc.rows[prRowId],
          shotNum: 'IMG_4821',
          fieldTimes: { ...first.doc.rows[prRowId].fieldTimes, shotNum: { t: Date.now(), d: 'retoucher-mac', u: 'Jo' } },
          tracks: {
            ...first.doc.rows[prRowId].tracks,
            pr: {
              ...first.doc.rows[prRowId].tracks.pr,
              retoucher: 'Jo',
              pipeline: { ...first.doc.rows[prRowId].tracks.pr.pipeline, retouched: true },
            },
          },
        },
      },
    };

    const liveEnvelope = {
      schemaVersion: 'opticplan-elvis-sync.v1',
      kind: 'master',
      syncId: 'sync-99',
      savedAt: '2026-12-07T01:00:00.000Z',
      seq: 2,
      author: 'Home Desk',
      role: 'lead',
      changeSummary: 'Updated title',
      document: {},
      phototrack: sampleHandoff,
    };
    const parsedLive = parseOpticPlanPayload(JSON.stringify(liveEnvelope));
    const second = await mergeOpticPlanPackage(workedDoc, parsedLive, { importDataUrl: importMock });
    check(
      'Re-importing opticplan-live.json is idempotent and preserves PhotoTrack shot #, retoucher, and stages',
      second.summary.rowsAdded === 0 &&
        second.doc.rowIds.length === 4 &&
        second.doc.rows[prRowId].shotNum === 'IMG_4821' &&
        second.doc.rows[prRowId].tracks.pr.retoucher === 'Jo' &&
        second.doc.rows[prRowId].tracks.pr.pipeline.retouched === true,
      second.summary,
    );

    const statusExport = buildOpticPlanStatusExport(second.doc);
    check(
      'Status export maps PhotoTrack progress back to OpticPlan PRESS:1 and MAG:4A keys',
      statusExport.statuses['PRESS:1'] === 'retouched' && statusExport.statuses['PR:1'] === 'retouched' && statusExport.statuses['MAG:4A'] === 'planned',
      statusExport.statuses,
    );
  }

  // Layout-first redesign: default view, Admin role, explicit Shot # import, status outlines, and Slot Page Templates
  {
    setIdentity({ name: 'Jimmy Admin', role: 'admin' });
    check('Admin identity role persists cleanly', getIdentity()?.role === 'admin');

    const store = useTrackerStore.getState();
    store.newProject();
    store.setView('overview');
    const a1 = fakeAsset('DSC_9001.jpg', new Uint8Array([11, 22, 33]));
    const a2 = fakeAsset('02C1042_stage.png', new Uint8Array([44, 55, 66]));
    const created = store.addRowsFromAssets([a1, a2], {
      propIds: ['mag'],
      position: '3',
      selectType: 'main',
      shotNums: ['02C777', ''],
    });
    check(
      'addRowsFromAssets honors explicit per-file shotNums and extracts embedded shot code from suffixed filenames',
      created.length === 2 &&
        useTrackerStore.getState().doc.rows[created[0]].shotNum === '02C777' &&
        useTrackerStore.getState().doc.rows[created[1]].shotNum === '02C1042',
      created.map((id) => useTrackerStore.getState().doc.rows[id]?.shotNum),
    );

    // Opening a row from Overview routes to Layout (Shots tab is removed)
    store.openRow(created[0]);
    check('openRow from overview switches to layout view', useTrackerStore.getState().view === 'layout');

    // Status outline states: none -> qc-ok -> final-ok -> reject -> reqc
    const rId = created[0];
    check('Unchecked shot has outline none', shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').id === 'none');
    store.setQcDecision(rId, 'mag', 'ok');
    check(
      'QC OK shot has cyan qc-ok outline',
      shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').id === 'qc-ok' &&
        shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').color === '#38bdf8',
    );
    store.setStage(rId, 'mag', 'approved', true);
    check(
      'Final OK (Approved) shot has green final-ok outline',
      shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').id === 'final-ok' &&
        shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').color === '#22c55e',
    );
    store.setQcDecision(rId, 'mag', 'reject');
    check(
      'QC Reject shot overrides with red reject outline',
      shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').id === 'reject' &&
        shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').color === '#ef4444',
    );
    store.setQcReadyForRecheck(rId, 'mag', true);
    check(
      'Ready for Re-QC shot shows amber reqc outline',
      shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').id === 'reqc' &&
        shotOutlineStatus(useTrackerStore.getState().doc.rows[rId], 'mag').color === '#f59e0b',
    );

    // Slot Page Preview template + replaceable photo box + PNG alpha overlay layerMode
    const pageAsset = fakeAsset('Spread_03_overlay.png', new Uint8Array([77, 88, 99]));
    const beforeDoc = useTrackerStore.getState().doc;
    store.setSlotTemplate('mag', '3', {
      image: pageAsset,
      box: { x: 10, y: 12, w: 45, h: 76 },
      layerMode: 'overlay',
    });
    const afterDoc = useTrackerStore.getState().doc;
    const tKey = slotTemplateKey('mag', '3');
    const tpl = afterDoc.slotTemplates[tKey];
    check(
      'setSlotTemplate stores page mockup asset, replaceable box, and overlay layerMode while pruneUnusedAssets keeps its image',
      Boolean(
        tpl &&
          tpl.imageHash === pageAsset.hash &&
          tpl.box?.w === 45 &&
          tpl.layerMode === 'overlay' &&
          pruneUnusedAssets(afterDoc).assets[pageAsset.hash],
      ),
      tpl,
    );

    // Delta round-trip carries slot template, layerMode, and asset
    const delta = buildDelta(afterDoc, beforeDoc);
    const mergedDelta = mergeDelta(beforeDoc, delta);
    check(
      'buildDelta + mergeDelta syncs slotTemplates (including overlay layerMode) and asset across sites',
      mergedDelta.summary.slotTemplatesChanged === 1 &&
        mergedDelta.doc.slotTemplates[tKey]?.imageHash === pageAsset.hash &&
        mergedDelta.doc.slotTemplates[tKey]?.box?.h === 76 &&
        mergedDelta.doc.slotTemplates[tKey]?.layerMode === 'overlay' &&
        Boolean(mergedDelta.doc.assets[pageAsset.hash]),
      mergedDelta.summary,
    );

    // Flipping layerMode back to 'background' also propagates via delta merge
    const beforeFlip = useTrackerStore.getState().doc;
    await tick();
    store.setSlotTemplate('mag', '3', { layerMode: 'background' });
    const afterFlip = useTrackerStore.getState().doc;
    const flipMerged = mergeDelta(beforeFlip, buildDelta(afterFlip, beforeFlip));
    check(
      'switching layerMode between overlay and background merges cleanly across sites',
      flipMerged.summary.slotTemplatesChanged === 1 &&
        flipMerged.doc.slotTemplates[tKey]?.layerMode === 'background',
      flipMerged.summary,
    );

    // Switch back to overlay and verify Elvis sharedFile sync
    await tick();
    store.setSlotTemplate('mag', '3', { layerMode: 'overlay' });
    const overlayDoc = useTrackerStore.getState().doc;
    const sp = sharedPayload(overlayDoc);
    const pp = photosPayload(overlayDoc);
    const remoteBase = emptyDocument();
    const afterShared = mergeShared(remoteBase, [sp]).doc;
    const afterPhotos = mergePhotos(afterShared, [pp]).doc;
    check(
      'Elvis sharedFile sync delivers slotTemplates with layerMode and keeps high-res reviewUrl on page layout mockups',
      afterPhotos.slotTemplates[tKey]?.imageHash === pageAsset.hash &&
        afterPhotos.slotTemplates[tKey]?.box?.x === 10 &&
        afterPhotos.slotTemplates[tKey]?.layerMode === 'overlay' &&
        Boolean(afterPhotos.assets[pageAsset.hash]?.reviewUrl),
      { tpl: afterPhotos.slotTemplates[tKey], asset: afterPhotos.assets[pageAsset.hash] },
    );

    // Clearing a slot template prunes the orphaned page mockup asset cleanly
    await tick();
    store.setSlotTemplate('mag', '3', { clear: true });
    const clearedDoc = useTrackerStore.getState().doc;
    check(
      'clearing a slot template prunes its unused background/overlay image asset',
      clearedDoc.slotTemplates[tKey]?.imageHash === '' && !clearedDoc.assets[pageAsset.hash],
      clearedDoc.slotTemplates[tKey],
    );
  }

  // Custom properties ("Photo Drill"), Layout Search, and 2+ Separate Retouched Assets for the Same Shot across Properties
  console.log('\nCustom properties, Layout search & per-property retouched assets on shared shots');
  {
    setIdentity({ name: 'Jimmy Admin', role: 'admin' });
    const s = useTrackerStore.getState();
    s.newProject();

    // 1. Add a new property ("Photo Drill") and verify it behaves identically to built-in properties
    const drillId = s.addProperty('Photo Drill');
    const drillProp = useTrackerStore.getState().doc.properties[drillId];
    check(
      'addProperty creates a new custom property (Photo Drill) ready for Layout tabs',
      Boolean(drillId && drillProp && drillProp.name === 'Photo Drill' && !drillProp.archived),
      drillProp,
    );

    // 2. Add a shared shot running in Magazine (Spread 4) AND Press release (Slide 2)
    const prBaseAsset = fakeAsset('02C3001_PR_cropped.jpg', new Uint8Array([1, 2, 3, 4]));
    const magRetouchAsset = fakeAsset('02C3001_MAG_clothing_work.jpg', new Uint8Array([5, 6, 7, 8, 9]));
    const drillOnlyAsset = fakeAsset('02C4099_drill.jpg', new Uint8Array([10, 20, 30]));

    const [sharedRowId] = s.addRowsFromAssets([prBaseAsset], {
      propIds: ['mag', 'pr'],
      position: '4',
      shotNums: ['02C3001'],
    });
    s.setField(sharedRowId, 'pr.position', '2');
    s.setField(sharedRowId, 'mag.retoucher', 'Elena');
    s.setField(sharedRowId, 'notes', 'Extra jacket smoothing on Magazine spread');

    const [drillRowId] = s.addRowsFromAssets([drillOnlyAsset], {
      propIds: [drillId],
      position: '1',
      shotNums: ['02C4099'],
    });

    // Attach a Magazine-specific retouched asset to the SAME shot row
    const beforeCustom = useTrackerStore.getState().doc;
    await tick();
    s.assignImage(sharedRowId, magRetouchAsset, 'mag');
    const afterCustom = useTrackerStore.getState().doc;
    const sharedRow = afterCustom.rows[sharedRowId];

    check(
      'assignImage(rowId, asset, "mag") keeps ONE shared ShotRow while giving Magazine and Press release distinct previews',
      afterCustom.rowIds.length === 2 &&
        effectiveImageHash(sharedRow, 'mag') === magRetouchAsset.hash &&
        effectiveImageHash(sharedRow, 'pr') === prBaseAsset.hash &&
        hasCustomPropertyAsset(sharedRow, 'mag') === true &&
        hasCustomPropertyAsset(sharedRow, 'pr') === false &&
        hasDistinctPropertyAssets(sharedRow, ['mag', 'pr']) === true &&
        Boolean(pruneUnusedAssets(afterCustom).assets[magRetouchAsset.hash]) &&
        Boolean(pruneUnusedAssets(afterCustom).assets[prBaseAsset.hash]),
      {
        magHash: effectiveImageHash(sharedRow, 'mag'),
        prHash: effectiveImageHash(sharedRow, 'pr'),
      },
    );

    // 3. Layout search matches shot #, slide/spread #, retoucher, notes, and property-specific filename
    check(
      'matchesLayoutSearch finds shot by shot number, position, retoucher, notes, and property-specific asset filename',
      matchesLayoutSearch(sharedRow, 'mag', afterCustom.assets, '02C3001') &&
        matchesLayoutSearch(sharedRow, 'mag', afterCustom.assets, '02c3001 elena') &&
        matchesLayoutSearch(sharedRow, 'mag', afterCustom.assets, 'clothing_work') &&
        !matchesLayoutSearch(sharedRow, 'pr', afterCustom.assets, 'clothing_work') &&
        matchesLayoutSearch(sharedRow, 'pr', afterCustom.assets, 'pr_cropped') &&
        matchesLayoutSearch(sharedRow, 'pr', afterCustom.assets, '2') &&
        !matchesLayoutSearch(sharedRow, 'mag', afterCustom.assets, '02C4099') &&
        matchesLayoutSearch(afterCustom.rows[drillRowId], drillId, afterCustom.assets, '02C4099'),
    );

    // 4. Delta sync and Elvis sharedFile sync carry per-property custom assets across sites
    const customDelta = buildDelta(afterCustom, beforeCustom);
    const mergedCustom = mergeDelta(beforeCustom, customDelta);
    check(
      'buildDelta + mergeDelta syncs per-property custom imageHash and pixels across sites',
      effectiveImageHash(mergedCustom.doc.rows[sharedRowId], 'mag') === magRetouchAsset.hash &&
        effectiveImageHash(mergedCustom.doc.rows[sharedRowId], 'pr') === prBaseAsset.hash &&
        Boolean(mergedCustom.doc.assets[magRetouchAsset.hash]) &&
        Boolean(mergedCustom.doc.assets[prBaseAsset.hash]),
      mergedCustom.summary,
    );

    const spCustom = sharedPayload(afterCustom);
    const ppCustom = photosPayload(afterCustom);
    const remoteFromShared = mergePhotos(mergeShared(emptyDocument(), [spCustom]).doc, [ppCustom]).doc;
    check(
      'Elvis sharedFile sync delivers both shared and property-specific unlinked retouched previews',
      effectiveImageHash(remoteFromShared.rows[sharedRowId], 'mag') === magRetouchAsset.hash &&
        effectiveImageHash(remoteFromShared.rows[sharedRowId], 'pr') === prBaseAsset.hash &&
        Boolean(remoteFromShared.assets[magRetouchAsset.hash]) &&
        Boolean(remoteFromShared.assets[prBaseAsset.hash]),
    );

    // 5. Reverting Magazine back to Shared clears track override and prunes orphaned custom asset
    await tick();
    s.clearTrackImage(sharedRowId, 'mag');
    const afterClear = useTrackerStore.getState().doc;
    check(
      'clearTrackImage reverts property back to shared preview and prunes orphaned custom asset',
      effectiveImageHash(afterClear.rows[sharedRowId], 'mag') === prBaseAsset.hash &&
        hasCustomPropertyAsset(afterClear.rows[sharedRowId], 'mag') === false &&
        hasDistinctPropertyAssets(afterClear.rows[sharedRowId], ['mag', 'pr']) === false &&
        !afterClear.assets[magRetouchAsset.hash] &&
        Boolean(afterClear.assets[prBaseAsset.hash]),
    );

    // 6. Per-property Elvis links: Magazine links to A_MAG while Press release keeps shared A_PR
    const stamp1 = { t: Date.now() + 10, d: 'mac-1', u: 'Retoucher' };
    const hitPr = {
      id: 'A_PR',
      name: '02C3001_PR.psd',
      metadata: { filename: '02C3001_PR.psd', folderPath: '/Shoots/PR' },
    };
    const hitMag = {
      id: 'A_MAG',
      name: '02C3001_MAG_clothing.psd',
      metadata: { filename: '02C3001_MAG_clothing.psd', folderPath: '/Shoots/MAG' },
    };
    const docWithSharedElvis = linkRow(
      afterClear,
      sharedRowId,
      { assetId: 'A_PR', name: '02C3001_PR.psd', folder: '/Shoots/PR' },
      stamp1,
      undefined,
      null,
    );
    const docWithElvis = linkRow(
      docWithSharedElvis,
      sharedRowId,
      { assetId: 'A_MAG', name: '02C3001_MAG_clothing.psd', folder: '/Shoots/MAG' },
      { ...stamp1, t: stamp1.t + 5 },
      undefined,
      'mag',
    );
    const rowWithBothElvis = docWithElvis.rows[sharedRowId];

    const ids = linkedAssetIds(docWithElvis);
    const magElvisInfo = effectiveElvisAsset(rowWithBothElvis, 'mag');
    const prElvisInfo = effectiveElvisAsset(rowWithBothElvis, 'pr');
    check(
      'linkRow supports separate Elvis links per property while linkedAssetIds tracks both asset IDs',
      ids.includes('A_PR') &&
        ids.includes('A_MAG') &&
        magElvisInfo.assetId === 'A_MAG' &&
        magElvisInfo.isOverride === true &&
        prElvisInfo.assetId === 'A_PR' &&
        prElvisInfo.isOverride === false,
      { ids, magElvisInfo, prElvisInfo },
    );

    const previewPr = fakeAsset('02C3001_PR_elvis.jpg', new Uint8Array([31, 32, 33]));
    const previewMag = fakeAsset('02C3001_MAG_elvis.jpg', new Uint8Array([41, 42, 43, 44]));
    const appliedDoc = applyPreviews(
      docWithElvis,
      [hitPr, hitMag],
      [
        { assetId: 'A_PR', version: 'v1', asset: previewPr },
        { assetId: 'A_MAG', version: 'v2', asset: previewMag },
      ],
    );
    check(
      'applyPreviews updates shared PR preview and Magazine custom preview independently on the same shot',
      effectiveImageHash(appliedDoc.rows[sharedRowId], 'pr') === previewPr.hash &&
        effectiveImageHash(appliedDoc.rows[sharedRowId], 'mag') === previewMag.hash &&
        hasDistinctPropertyAssets(appliedDoc.rows[sharedRowId], ['mag', 'pr']) === true,
    );

    const docUnlinkedMag = unlinkRow(appliedDoc, sharedRowId, { ...stamp1, t: stamp1.t + 20 }, 'mag');
    const unlinkedMag = docUnlinkedMag.rows[sharedRowId];
    check(
      'unlinkRow(..., "mag") clears Magazine Elvis override while keeping Press release linked',
      unlinkedMag.tracks.mag.elvisAssetId === '' && unlinkedMag.elvisAssetId === 'A_PR',
    );
  }

  // Aspect-ratio lock & >100% magazine cropping for Selects and Alts inside Page Layouts
  console.log('\nAspect-locked layout resizing (100%–600%) for Selects & Alts');
  {
    const cases: Array<{ label: string; frameW: number; frameH: number; natW: number; natH: number; zoom: number; x: number; y: number }> = [
      { label: 'landscape photo in tall portrait magazine column @ 100%', frameW: 160, frameH: 320, natW: 3000, natH: 2000, zoom: 1, x: 50, y: 50 },
      { label: 'landscape photo in tall portrait magazine column @ 250%', frameW: 160, frameH: 320, natW: 3000, natH: 2000, zoom: 2.5, x: 20, y: 75 },
      { label: 'portrait photo in wide 2-page spread opening @ 100%', frameW: 480, frameH: 220, natW: 2000, natH: 3000, zoom: 1, x: 50, y: 30 },
      { label: 'portrait photo in wide 2-page spread opening @ 550%', frameW: 480, frameH: 220, natW: 2000, natH: 3000, zoom: 5.5, x: 80, y: 15 },
      { label: 'square shot zoomed to MAX_CROP_ZOOM (600%)', frameW: 240, frameH: 180, natW: 1500, natH: 1500, zoom: MAX_CROP_ZOOM, x: 10, y: 90 },
    ];
    for (const tc of cases) {
      const p = placement({ x: tc.x, y: tc.y, zoom: tc.zoom }, tc.frameW, tc.frameH, tc.natW, tc.natH);
      const natRatio = tc.natW / tc.natH;
      const placedRatio = p.w / p.h;
      const ratioPreserved = Math.abs(placedRatio - natRatio) < 1e-6;
      const coversOpening = p.w >= tc.frameW - 1e-6 && p.h >= tc.frameH - 1e-6;
      const noBlankEdge = p.left <= 1e-6 && p.top <= 1e-6 && p.left + p.w >= tc.frameW - 1e-6 && p.top + p.h >= tc.frameH - 1e-6;
      check(
        `placement locks exact aspect ratio & covers opening (${tc.label})`,
        ratioPreserved && coversOpening && noBlankEdge && p.shown.zoom === tc.zoom,
        { natRatio, placedRatio, p },
      );
    }

    // Independent >100% crops on a Main Select and its Alt sharing the same slot Page Layout
    const s = useTrackerStore.getState();
    s.newProject();
    const selAsset = fakeAsset('02C5100_main.jpg', new Uint8Array([7, 8, 9]));
    const altAsset = fakeAsset('02C5101_alt.jpg', new Uint8Array([10, 11, 12]));
    const pageTpl = fakeAsset('Spread_05_bg.jpg', new Uint8Array([13, 14, 15]));
    const [selId] = s.addRowsFromAssets([selAsset], { propIds: ['mag'], position: '5', shotNums: ['02C5100'] });
    s.setSlotTemplate('mag', '5', { image: pageTpl, box: { x: 52, y: 8, w: 42, h: 84 }, layerMode: 'background' });
    const altId = s.duplicateRowAsAlt(selId, 'mag')!;
    s.assignImage(altId, altAsset);
    s.setField(selId, 'mag.crop', { x: 35, y: 40, zoom: 1.85 });
    s.setField(altId, 'mag.crop', { x: 68, y: 25, zoom: 5.2 });
    const d = useTrackerStore.getState().doc;
    check(
      'Select and Alt in the same page-layout slot hold independent aspect-locked crops up to 600%',
      d.rows[selId].tracks.mag.position === '5' &&
        d.rows[altId].tracks.mag.position === '5' &&
        d.rows[altId].tracks.mag.selectType === 'alt' &&
        d.rows[selId].tracks.mag.crop?.zoom === 1.85 &&
        d.rows[altId].tracks.mag.crop?.zoom === 5.2 &&
        Boolean(d.slotTemplates[slotTemplateKey('mag', '5')]?.box),
      { selCrop: d.rows[selId].tracks.mag.crop, altCrop: d.rows[altId].tracks.mag.crop },
    );
  }

  // Bulk Shift & Close-Gaps Slide/Spread Renumbering (+ moving Page Layout templates & single-step Undo)
  console.log('\nBulk slide/spread shift & gap-closing renumber');
  {
    check(
      'shiftPositionString handles plain numbers, zero-padding, lettered sub-slots, ranges, prefixes, non-numeric labels, and < 1 guard',
      shiftPositionString('1', 1) === '2' &&
        shiftPositionString('09', 1) === '10' &&
        shiftPositionString('02', 1) === '03' &&
        shiftPositionString('4A', 1) === '5A' &&
        shiftPositionString('4B', 1) === '5B' &&
        shiftPositionString('2-3', 2) === '4-5' &&
        shiftPositionString('Slide 1', 1) === 'Slide 2' &&
        shiftPositionString('Cover', 1) === null &&
        shiftPositionString('1', -1) === null,
    );

    const s = useTrackerStore.getState();
    s.newProject();
    const a1 = fakeAsset('02C7001.jpg', new Uint8Array([101, 1]));
    const a2 = fakeAsset('02C7002.jpg', new Uint8Array([102, 2]));
    const a3 = fakeAsset('02C7003.jpg', new Uint8Array([103, 3]));
    const aCover = fakeAsset('02C7004_cover.jpg', new Uint8Array([104, 4]));
    const tpl1 = fakeAsset('PR_Slide1_tpl.jpg', new Uint8Array([201, 11]));
    const tpl2 = fakeAsset('PR_Slide2_tpl.jpg', new Uint8Array([202, 12]));

    // Build Press release slides: Slide 1 (Select + Alt + template), Slide 2 (Select + template), Slide 4A (Select), Cover (non-numeric)
    // Also place r1 on Magazine Spread 1 to prove shifting Press release NEVER alters Magazine!
    const [r1] = s.addRowsFromAssets([a1], { propIds: ['pr', 'mag'], position: '1', shotNums: ['02C7001'] });
    const r1Alt = s.duplicateRowAsAlt(r1, 'pr')!;
    const [r2] = s.addRowsFromAssets([a2], { propIds: ['pr'], position: '2', shotNums: ['02C7002'] });
    const [r4a] = s.addRowsFromAssets([a3], { propIds: ['pr'], position: '4A', shotNums: ['02C7003'] });
    const [rCover] = s.addRowsFromAssets([aCover], { propIds: ['pr'], position: 'Cover', shotNums: ['02C7004'] });

    s.setSlotTemplate('pr', '1', { image: tpl1, box: { x: 10, y: 10, w: 80, h: 80 }, layerMode: 'background' });
    s.setSlotTemplate('pr', '2', { image: tpl2, box: { x: 20, y: 15, w: 60, h: 70 }, layerMode: 'overlay' });

    const beforeShift = useTrackerStore.getState().doc;
    await tick();

    // Shift all Press release slides >= 1 by +1 and insert a blank Select at Slide 1
    const shiftRes = s.renumberPropertyPositions('pr', { mode: 'shift', from: 1, delta: 1, createBlankAt: '1' });
    const afterShift = useTrackerStore.getState().doc;

    check(
      'renumberPropertyPositions(+1 from 1) shifts Selects, Alts, and lettered slots on PR while leaving Magazine and Cover untouched',
      shiftRes.rowsChanged === 4 &&
        shiftRes.templatesMoved === 2 &&
        Boolean(shiftRes.createdRowId) &&
        afterShift.rows[r1].tracks.pr.position === '2' &&
        afterShift.rows[r1Alt].tracks.pr.position === '2' &&
        afterShift.rows[r2].tracks.pr.position === '3' &&
        afterShift.rows[r4a].tracks.pr.position === '5A' &&
        afterShift.rows[rCover].tracks.pr.position === 'Cover' &&
        afterShift.rows[r1].tracks.mag.position === '1' &&
        afterShift.rows[shiftRes.createdRowId!].tracks.pr.position === '1',
      {
        shiftRes,
        r1Pr: afterShift.rows[r1].tracks.pr.position,
        r1Mag: afterShift.rows[r1].tracks.mag.position,
        r2Pr: afterShift.rows[r2].tracks.pr.position,
        r4aPr: afterShift.rows[r4a].tracks.pr.position,
      },
    );

    check(
      'slotTemplates shift atomically without overwriting each other (1->2, 2->3) and tombstone vacated Slide 1',
      afterShift.slotTemplates[slotTemplateKey('pr', '1')]?.imageHash === '' &&
        afterShift.slotTemplates[slotTemplateKey('pr', '2')]?.imageHash === tpl1.hash &&
        afterShift.slotTemplates[slotTemplateKey('pr', '3')]?.imageHash === tpl2.hash &&
        afterShift.slotTemplates[slotTemplateKey('pr', '3')]?.layerMode === 'overlay' &&
        Boolean(afterShift.assets[tpl1.hash]) &&
        Boolean(afterShift.assets[tpl2.hash]),
      afterShift.slotTemplates,
    );

    // Delta sync propagates shifted positions & moved/tombstoned templates cleanly to remote Macs
    const shiftDelta = buildDelta(afterShift, 0);
    const mergedShift = mergeDelta(beforeShift, shiftDelta);
    check(
      'delta sync propagates shifted positions and moved/tombstoned slotTemplates to other sites',
      mergedShift.doc.rows[r1].tracks.pr.position === '2' &&
        mergedShift.doc.rows[r2].tracks.pr.position === '3' &&
        mergedShift.doc.rows[r4a].tracks.pr.position === '5A' &&
        mergedShift.doc.slotTemplates[slotTemplateKey('pr', '1')]?.imageHash === '' &&
        mergedShift.doc.slotTemplates[slotTemplateKey('pr', '2')]?.imageHash === tpl1.hash &&
        mergedShift.doc.slotTemplates[slotTemplateKey('pr', '3')]?.imageHash === tpl2.hash,
    );

    // Single-step Undo (⌘Z) reverts ALL shifted shots, templates, and the new blank slide in one action
    undo();
    const afterUndo = useTrackerStore.getState().doc;
    check(
      'single undo() reverts the entire bulk shift, moved templates, and created blank slot',
      afterUndo.rows[r1].tracks.pr.position === '1' &&
        afterUndo.rows[r2].tracks.pr.position === '2' &&
        afterUndo.rows[r4a].tracks.pr.position === '4A' &&
        !afterUndo.rows[shiftRes.createdRowId!] &&
        afterUndo.slotTemplates[slotTemplateKey('pr', '1')]?.imageHash === tpl1.hash &&
        afterUndo.slotTemplates[slotTemplateKey('pr', '2')]?.imageHash === tpl2.hash,
    );

    // Validation catches below-1 shifts and collisions
    const badPlan = planPositionRenumber(afterUndo, 'pr', { mode: 'shift', from: 1, delta: -1 });
    const collidePlan = planPositionRenumber(afterUndo, 'pr', { mode: 'shift', from: 2, delta: -1 });
    check(
      'planPositionRenumber blocks shifting Slide 1 below 1 and detects slot collisions cleanly',
      badPlan.belowMinErrors.length > 0 && collidePlan.collisions.length === 1 && collidePlan.collisions[0].targetPos === '1',
      { badPlan: badPlan.belowMinErrors, collisions: collidePlan.collisions },
    );

    // Close Gaps mode packs 1, 2, 4A -> 1, 2, 3A (and keeps 4A + 4B grouped on 3A + 3B)
    const [r4b] = s.addRowsFromAssets([fakeAsset('02C7005.jpg', new Uint8Array([105, 5]))], {
      propIds: ['pr'],
      position: '4B',
      shotNums: ['02C7005'],
    });
    await tick();
    const compactRes = s.renumberPropertyPositions('pr', { mode: 'compact', startAt: 1, step: 1 });
    const afterCompact = useTrackerStore.getState().doc;
    check(
      'Close Gaps mode packs 1, 2, 4A, 4B -> 1, 2, 3A, 3B while keeping sub-letters grouped and Cover intact',
      compactRes.rowsChanged === 2 &&
        afterCompact.rows[r1].tracks.pr.position === '1' &&
        afterCompact.rows[r2].tracks.pr.position === '2' &&
        afterCompact.rows[r4a].tracks.pr.position === '3A' &&
        afterCompact.rows[r4b].tracks.pr.position === '3B' &&
        afterCompact.rows[rCover].tracks.pr.position === 'Cover',
      {
        r4a: afterCompact.rows[r4a].tracks.pr.position,
        r4b: afterCompact.rows[r4b].tracks.pr.position,
      },
    );
  }

  // Stability & Sync Persistence: Clock-skew immunity, sync-safe Undo/Redo, and local photo drops over Elvis links
  console.log('\nStability & sync persistence (clock skew, undo across Elvis, local photo drop on Elvis shot)');
  {
    const s = useTrackerStore.getState();
    s.newProject();
    const baseAsset = fakeAsset('02C8001.jpg', new Uint8Array([111, 1]));
    const [rid] = s.addRowsFromAssets([baseAsset], { propIds: ['pr', 'mag'], position: '1', shotNums: ['02C8001'] });
    await tick();

    // 1. Peer Mac A has a system clock 3 minutes (180,000 ms) AHEAD of ours and wrote stale values to Elvis
    const futureStamp = { t: Date.now() + 180_000, d: 'peer-mac-ahead', u: 'PeerAhead' };
    let peerDoc = useTrackerStore.getState().doc;
    let peerRow = peerDoc.rows[rid];
    peerRow = touchRowField(peerRow, 'pr.position', '99', futureStamp);
    peerRow = touchRowField(peerRow, 'notes', 'Stale peer note', futureStamp);
    peerRow = touchRowField(peerRow, 'pr.pipeline.qc', false, futureStamp);
    peerDoc = { ...peerDoc, rows: { ...peerDoc.rows, [rid]: peerRow } };
    const peerElvisDelta = sharedPayload(peerDoc);

    // Local Mac B receives Peer Mac A's delta on periodic Elvis sync
    const pulledFromPeer = mergeShared(useTrackerStore.getState().doc, [peerElvisDelta]);
    s.applyMergedDoc(pulledFromPeer.doc);
    check(
      'receiving future-stamped peer delta merges peer values cleanly',
      useTrackerStore.getState().doc.rows[rid].tracks.pr.position === '99' &&
        useTrackerStore.getState().doc.rows[rid].notes === 'Stale peer note',
    );

    // Local Mac B now fixes those fields locally (even though Date.now() is still ~3 minutes behind futureStamp!)
    s.setField(rid, 'pr.position', '2');
    s.setField(rid, 'notes', 'Fixed local note');
    s.setStage(rid, 'pr', 'qc', true);
    const fixedLocalDoc = useTrackerStore.getState().doc;

    const needsUpload = fileNeedsUpdate(fixedLocalDoc, peerElvisDelta);
    const nextPeriodicSync = mergeShared(fixedLocalDoc, [peerElvisDelta]);
    check(
      'local fixes strictly beat future-skewed peer stamps: uploaded to Elvis and NEVER reverted on later sync ticks',
      needsUpload === true &&
        nextPeriodicSync.doc.rows[rid].tracks.pr.position === '2' &&
        nextPeriodicSync.doc.rows[rid].notes === 'Fixed local note' &&
        nextPeriodicSync.doc.rows[rid].tracks.pr.pipeline.qc === true,
      {
        needsUpload,
        posAfterSync: nextPeriodicSync.doc.rows[rid].tracks.pr.position,
        notesAfterSync: nextPeriodicSync.doc.rows[rid].tracks.pr.pipeline.qc,
      },
    );

    // 2. Sync-safe Undo & Redo: undoing a mistake that already synced to Elvis must NOT be reverted by Elvis!
    await tick();
    s.setField(rid, 'shotNum', 'MISTAKE_999');
    const mistakeSyncedToElvis = sharedPayload(useTrackerStore.getState().doc);
    await tick();
    undo();
    const afterUndoMistake = useTrackerStore.getState().doc;
    const undoNeedsUpload = fileNeedsUpdate(afterUndoMistake, mistakeSyncedToElvis);
    const afterSyncTickPostUndo = mergeShared(afterUndoMistake, [mistakeSyncedToElvis]);
    check(
      'undo() restamps reverted fields so Elvis sync propagates the undo instead of re-applying the mistake',
      afterUndoMistake.rows[rid].shotNum === '02C8001' &&
        undoNeedsUpload === true &&
        afterSyncTickPostUndo.doc.rows[rid].shotNum === '02C8001',
      {
        shotNumAfterUndo: afterUndoMistake.rows[rid].shotNum,
        undoNeedsUpload,
        shotNumAfterSync: afterSyncTickPostUndo.doc.rows[rid].shotNum,
      },
    );

    // Redo also restamps cleanly and beats the undone Elvis payload
    const undoneSyncedToElvis = sharedPayload(afterUndoMistake);
    redo();
    const afterRedoDoc = useTrackerStore.getState().doc;
    const afterSyncTickPostRedo = mergeShared(afterRedoDoc, [undoneSyncedToElvis]);
    check(
      'redo() restamps re-applied fields so Elvis sync preserves redo',
      afterRedoDoc.rows[rid].shotNum === 'MISTAKE_999' &&
        afterSyncTickPostRedo.doc.rows[rid].shotNum === 'MISTAKE_999',
    );
    undo(); // restore '02C8001'

    // Undoing deleteRows resurrects the shot with stamps newer than the tombstone so Elvis never re-deletes it
    await tick();
    s.deleteRows([rid]);
    const deleteSyncedToElvis = sharedPayload(useTrackerStore.getState().doc);
    undo();
    const resurrectedDoc = useTrackerStore.getState().doc;
    const resurrectedAfterElvisSync = mergeShared(resurrectedDoc, [deleteSyncedToElvis]);
    check(
      'undoing deleteRows resurrects the shot with causal stamps that survive Elvis tombstone sync',
      Boolean(resurrectedDoc.rows[rid]) && Boolean(resurrectedAfterElvisSync.doc.rows[rid]),
    );

    // Undoing addRow writes a fresh tombstone so Elvis does not resurrect the un-added shot
    await tick();
    const tempRowId = s.addRow({ propIds: ['pr'], position: '8', shotNum: 'TEMP_888' });
    const addedSyncedToElvis = sharedPayload(useTrackerStore.getState().doc);
    undo();
    const unaddedDoc = useTrackerStore.getState().doc;
    const unaddedAfterElvisSync = mergeShared(unaddedDoc, [addedSyncedToElvis]);
    check(
      'undoing addRow records a tombstone so Elvis sync does not resurrect the undone row',
      !unaddedDoc.rows[tempRowId] && !unaddedAfterElvisSync.doc.rows[tempRowId],
    );

    // 3. Dropping a local replacement photo onto an Elvis-linked shot unlinks the stale Elvis asset
    const linkedDoc = linkRow(
      useTrackerStore.getState().doc,
      rid,
      { assetId: 'ELVIS_SHARED_PR', name: '02C8001_PR.psd', folder: '/Shoots/PR' },
      { t: Date.now(), d: 'local', u: 'Admin' },
    );
    s.applyMergedDoc(linkedDoc);

    // 3a. Property-specific local drop on Magazine: PR keeps ELVIS_SHARED_PR, while Magazine uses custom local photo (no Elvis fallback!)
    const magLocalDrop = fakeAsset('02C8001_MAG_custom.jpg', new Uint8Array([222, 1, 2]));
    s.assignImage(rid, magLocalDrop, 'mag');
    const afterMagDrop = useTrackerStore.getState().doc;
    check(
      'property-specific local photo drop overrides effectiveElvisAsset on that property so Spacebar never pulls the wrong property Elvis file',
      effectiveImageHash(afterMagDrop.rows[rid], 'mag') === magLocalDrop.hash &&
        effectiveElvisAsset(afterMagDrop.rows[rid], 'mag').assetId === '' &&
        effectiveElvisAsset(afterMagDrop.rows[rid], 'pr').assetId === 'ELVIS_SHARED_PR' &&
        Boolean(photosPayload(afterMagDrop).assets[magLocalDrop.hash]),
      {
        magElvis: effectiveElvisAsset(afterMagDrop.rows[rid], 'mag'),
        prElvis: effectiveElvisAsset(afterMagDrop.rows[rid], 'pr'),
      },
    );

    // 3b. Shared local photo drop unlinks the stale shared Elvis asset so the dropped photo syncs and never reverts
    const sharedLocalDrop = fakeAsset('02C8001_replaced.jpg', new Uint8Array([223, 3, 4]));
    s.assignImage(rid, sharedLocalDrop, null);
    const afterSharedDrop = useTrackerStore.getState().doc;
    check(
      'shared local photo drop clears stale elvisAssetId so the dropped photo syncs via .photos.ptdelta and never reverts to Elvis',
      afterSharedDrop.rows[rid].elvisAssetId === '' &&
        afterSharedDrop.rows[rid].imageHash === sharedLocalDrop.hash &&
        sharedPayload(afterSharedDrop).rows[rid]?.imageHash === sharedLocalDrop.hash &&
        Boolean(photosPayload(afterSharedDrop).assets[sharedLocalDrop.hash]),
    );
  }

  // v0.7.4: Restore Points, Accidental .ptdelta Undo, Bulk Clean Up Wave Detection & Delete Property + Photos
  console.log('\nRestore Points, accidental .ptdelta undo, Bulk Clean Up & Property removal');
  {
    await clearRestorePoints();
    const s = useTrackerStore.getState();
    s.newProject();
    s.setHeader({ event: 'Shoot A' });
    s.setElvisFile('/PhotoTrack/ShootA.ptdelta');
    const aOrig1 = fakeAsset('02C9001.jpg', new Uint8Array([240, 1]));
    const aOrig2 = fakeAsset('02C9002.jpg', new Uint8Array([240, 2]));
    const [origId1, origId2] = s.addRowsFromAssets([aOrig1, aOrig2], {
      propIds: ['mag'],
      position: '1',
      shotNums: ['02C9001', '02C9002'],
    });
    const beforeAccidentDoc = useTrackerStore.getState().doc;

    // 1. Save a Restore Point before accidentally merging a second .ptdelta with 50 shots
    const rpMeta = await saveRestorePoint(beforeAccidentDoc, {
      label: 'Before importing ShootB.ptdelta (+50 shots)',
      kind: 'delta-import',
    });
    const listed = await listRestorePoints();
    check(
      'saveRestorePoint & listRestorePoints store snapshot metadata accurately',
      listed.length === 1 &&
        listed[0].id === rpMeta.id &&
        listed[0].shotCount === 2 &&
        listed[0].elvisFile === '/PhotoTrack/ShootA.ptdelta',
      listed,
    );

    // Simulate accidentally merging Shoot B's .ptdelta (50 shots from another device at an earlier timestamp)
    const shootBDoc = emptyDocument();
    shootBDoc.header.event = 'Shoot B';
    const bStamp = { t: Date.now() - 3 * 3600_000, d: 'other-mac-99', u: 'OtherEditor' };
    for (let i = 1; i <= 50; i++) {
      const bAsset = fakeAsset(`09X${String(i).padStart(4, '0')}.jpg`, new Uint8Array([241, i]));
      shootBDoc.assets[bAsset.hash] = bAsset;
      let r = touchRowField(
        {
          ...beforeAccidentDoc.rows[origId1],
          id: `shootb-row-${i}`,
          shotNum: '',
          notes: '',
          imageHash: null,
          elvisAssetId: '',
          elvisName: '',
          elvisPath: '',
          tracks: {},
          fieldTimes: {},
          comments: {},
        },
        'shotNum',
        `09X${String(i).padStart(4, '0')}`,
        bStamp,
      );
      r = touchRowField(r, 'imageHash', bAsset.hash, bStamp);
      r = touchRowField(r, 'pr.on', true, bStamp);
      r = touchRowField(r, 'pr.position', String(i), bStamp);
      shootBDoc.rows[r.id] = r;
      shootBDoc.rowIds.push(r.id);
    }
    const shootBDelta = buildDelta(shootBDoc, 0);
    const mergedAccident = mergeDelta(beforeAccidentDoc, shootBDelta);
    s.applyMergedDoc(mergedAccident.doc);
    check(
      'accidental .ptdelta merge adds all 50 foreign shots into the open project',
      useTrackerStore.getState().doc.rowIds.length === 52,
    );

    // 2. Bulk Clean Up wave detector separates the 50 accidental Shoot B shots from the 2 original Shoot A shots
    const waves = detectImportBatches(useTrackerStore.getState().doc);
    const shootBWave = waves.find((w) => w.rowIds.length === 50);
    const matchedByPrefix = matchCleanupRows(useTrackerStore.getState().doc, { kind: 'all' }, '09X');
    check(
      'detectImportBatches isolates the 50-shot accidental .ptdelta wave cleanly & prefix search matches all 50',
      waves.length === 2 &&
        Boolean(shootBWave) &&
        shootBWave!.user === 'OtherEditor' &&
        matchedByPrefix.length === 50,
      { waveSizes: waves.map((w) => ({ user: w.user, count: w.rowIds.length })), matchedByPrefix: matchedByPrefix.length },
    );

    // 3. Restoring the Restore Point rolls back all 50 accidental shots AND tombstones them for Elvis sync!
    const loadedRp = await loadRestorePoint(rpMeta.id);
    check('loadRestorePoint rehydrates full snapshot document', Boolean(loadedRp) && loadedRp!.doc.rowIds.length === 2);
    restoreDocumentSnapshot(loadedRp!.doc);
    const afterRestore = useTrackerStore.getState().doc;
    const afterNextElvisTick = mergeDelta(afterRestore, shootBDelta);
    check(
      'restoreDocumentSnapshot removes all 50 accidental shots with causal tombstones so Elvis sync never brings them back',
      afterRestore.rowIds.length === 2 &&
        Boolean(afterRestore.rows[origId1]) &&
        Boolean(afterRestore.rows[origId2]) &&
        !afterRestore.rows['shootb-row-1'] &&
        afterNextElvisTick.doc.rowIds.length === 2,
      { afterRestoreCount: afterRestore.rowIds.length, afterElvisCount: afterNextElvisTick.doc.rowIds.length },
    );

    // 4. Cross-elvisFile rollback disconnects from ShootB.ptdelta without polluting ShootA with ShootB tombstones
    s.setElvisFile('/PhotoTrack/ShootB.ptdelta');
    const joinedWrongFile = mergeDelta(useTrackerStore.getState().doc, shootBDelta);
    s.applyMergedDoc(joinedWrongFile.doc);
    restoreDocumentSnapshot(loadedRp!.doc);
    const afterDisconnectRestore = useTrackerStore.getState().doc;
    check(
      'restoring across different elvisFile paths switches back to ShootA.ptdelta cleanly without tombstoning ShootB',
      afterDisconnectRestore.elvisFile === '/PhotoTrack/ShootA.ptdelta' &&
        afterDisconnectRestore.rowIds.length === 2 &&
        !afterDisconnectRestore.deletedRowIds['shootb-row-1'],
    );
    await deleteRestorePoint(rpMeta.id);
    check('deleteRestorePoint removes the snapshot', (await listRestorePoints()).length === 0);

    // 5. Remove Entire Property + Connected Photos (`removePropertyAndShots`)
    s.newProject();
    const drillId = s.addProperty('Photo Drill');
    const d1 = fakeAsset('DRILL_01.jpg', new Uint8Array([250, 1]));
    const d2 = fakeAsset('DRILL_02.jpg', new Uint8Array([250, 2]));
    const sharedImg = fakeAsset('SHARED_01.jpg', new Uint8Array([250, 3]));
    const customDrillImg = fakeAsset('SHARED_01_DRILL_RETOUCH.jpg', new Uint8Array([250, 4]));
    const drillTpl = fakeAsset('DRILL_BG.jpg', new Uint8Array([250, 5]));

    const [drillOnly1, drillOnly2] = s.addRowsFromAssets([d1, d2], {
      propIds: [drillId],
      position: '1',
      shotNums: ['DRILL_01', 'DRILL_02'],
    });
    const [sharedRowId] = s.addRowsFromAssets([sharedImg], {
      propIds: ['mag', drillId],
      position: '2',
      shotNums: ['SHARED_01'],
    });
    s.assignImage(sharedRowId, customDrillImg, drillId);
    s.setSlotTemplate(drillId, '1', { image: drillTpl, box: { x: 10, y: 10, w: 80, h: 80 }, layerMode: 'background' });

    const beforePropDelete = useTrackerStore.getState().doc;
    const breakdown = analyzePropertyPhotos(beforePropDelete, drillId);
    check(
      'analyzePropertyPhotos separates exclusive vs shared shots and counts slot templates',
      breakdown.total === 3 &&
        breakdown.exclusiveIds.length === 2 &&
        breakdown.sharedIds.length === 1 &&
        breakdown.templateCount === 1,
      breakdown,
    );

    // 5a. Safe exclusive removal: deletes the 2 Photo Drill-only shots, unlinks shared shot from Photo Drill (keeping it on Magazine!), tombstones templates, archives property
    const remRes = s.removePropertyAndShots(drillId, 'exclusive');
    const afterPropDelete = useTrackerStore.getState().doc;
    const propDelta = buildDelta(afterPropDelete, 0);
    const syncedRemote = mergeDelta(beforePropDelete, propDelta).doc;
    check(
      'removePropertyAndShots("exclusive") deletes exclusive photos, preserves shared shots on other properties, clears templates, and syncs cleanly',
      remRes.deletedCount === 2 &&
        remRes.unlinkedCount === 1 &&
        remRes.templatesCleared === 1 &&
        afterPropDelete.properties[drillId].archived === true &&
        !afterPropDelete.rows[drillOnly1] &&
        !afterPropDelete.rows[drillOnly2] &&
        Boolean(afterPropDelete.rows[sharedRowId]) &&
        afterPropDelete.rows[sharedRowId].tracks.mag.on === true &&
        afterPropDelete.rows[sharedRowId].tracks[drillId].on === false &&
        afterPropDelete.rows[sharedRowId].tracks[drillId].imageHash === '' &&
        !afterPropDelete.assets[d1.hash] &&
        !afterPropDelete.assets[customDrillImg.hash] &&
        !afterPropDelete.assets[drillTpl.hash] &&
        Boolean(afterPropDelete.assets[sharedImg.hash]) &&
        syncedRemote.properties[drillId].archived === true &&
        !syncedRemote.rows[drillOnly1] &&
        !syncedRemote.rows[drillOnly2] &&
        syncedRemote.rows[sharedRowId].tracks[drillId].on === false,
      { remRes, archived: afterPropDelete.properties[drillId].archived },
    );

    // 5b. Single ⌘Z undo() brings back the entire property, all 3 shots, and its template!
    undo();
    const afterPropUndo = useTrackerStore.getState().doc;
    check(
      'single undo() restores the removed property, all deleted photos, and its slot templates',
      afterPropUndo.properties[drillId].archived === false &&
        Boolean(afterPropUndo.rows[drillOnly1]) &&
        Boolean(afterPropUndo.rows[drillOnly2]) &&
        afterPropUndo.rows[sharedRowId].tracks[drillId].on === true &&
        afterPropUndo.slotTemplates[slotTemplateKey(drillId, '1')]?.imageHash === drillTpl.hash,
    );

    // 5c. Nuclear "all" mode deletes ALL connected shots including shared ones
    const remAllRes = s.removePropertyAndShots(drillId, 'all');
    const afterPropDeleteAll = useTrackerStore.getState().doc;
    check(
      'removePropertyAndShots("all") deletes ALL connected photos including shared ones and prunes all assets',
      remAllRes.deletedCount === 3 &&
        afterPropDeleteAll.rowIds.length === 0 &&
        Object.keys(afterPropDeleteAll.assets).length === 0 &&
        afterPropDeleteAll.properties[drillId].archived === true,
    );
  }

  // Print Layout pagination, Alt ordering, images-per-page scaling & paper geometry
  console.log('\nPrint Layout pagination & scaling');
  {
    const s = useTrackerStore.getState();
    s.newProject();
    // Simulate a 15-slide Press Release where every slide has 1 Main Select + 2 Alts (= 45 shots) plus 2 unplaced shots
    for (let slide = 1; slide <= 15; slide++) {
      const mId = s.addRow({ propIds: ['pr'], position: String(slide), selectType: 'main', shotNum: `PR_${String(slide).padStart(2, '0')}_SEL` });
      s.addRow({ propIds: ['pr'], position: String(slide), selectType: 'alt', shotNum: `PR_${String(slide).padStart(2, '0')}_ALT1`, afterRowId: mId });
      s.addRow({ propIds: ['pr'], position: String(slide), selectType: 'alt', shotNum: `PR_${String(slide).padStart(2, '0')}_ALT2`, afterRowId: mId });
    }
    s.addRow({ propIds: ['pr'], position: '', selectType: 'main', shotNum: 'PR_UNPLACED_1' });
    s.addRow({ propIds: ['pr'], position: '', selectType: 'alt', shotNum: 'PR_UNPLACED_2' });

    const doc = useTrackerStore.getState().doc;
    const placedSlots = buildPrintSlots(doc, 'pr', { includeAlts: true, includeUnplaced: false });
    const withUnplacedSlots = buildPrintSlots(doc, 'pr', { includeAlts: true, includeUnplaced: true });
    const mainsOnlySlots = buildPrintSlots(doc, 'pr', { includeAlts: false, includeUnplaced: false });

    const allCards = buildPrintCardItems(placedSlots);
    const mainsOnlyCards = buildPrintCardItems(mainsOnlySlots);

    check(
      'buildPrintSlots respects includeAlts & includeUnplaced and keeps exact slide order (1..15)',
      placedSlots.length === 15 &&
        withUnplacedSlots.length === 16 &&
        allCards.length === 45 &&
        mainsOnlyCards.length === 15 &&
        allCards[0].position === '1' &&
        allCards[0].role === 'main' &&
        allCards[1].position === '1' &&
        allCards[1].role === 'alt' &&
        allCards[1].roleIndex === 1 &&
        allCards[2].roleIndex === 2 &&
        allCards[3].position === '2' &&
        allCards[3].role === 'main',
      { placedCount: placedSlots.length, cardCount: allCards.length, first4: allCards.slice(0, 4) },
    );

    const pagesAt6 = paginate(allCards, 6);
    const pagesAt12 = paginate(allCards, 12);
    const pagesAt20 = paginate(allCards, 20);
    const slotRowPages = paginate(placedSlots, 4);
    check(
      'paginate scales a 45-photo Press Release accurately across 6/pg (8 pgs), 12/pg (4 pgs), 20/pg (3 pgs), and 4 slides/pg (4 pgs)',
      pagesAt6.length === 8 &&
        pagesAt6[7].length === 3 &&
        pagesAt12.length === 4 &&
        pagesAt12[3].length === 9 &&
        pagesAt20.length === 3 &&
        pagesAt20[2].length === 5 &&
        slotRowPages.length === 4 &&
        slotRowPages[3].length === 3,
      { p6: pagesAt6.length, p12: pagesAt12.length, p20: pagesAt20.length, rows4: slotRowPages.length },
    );

    const letterLand = getPaperDimensionsMm('letter', 'landscape');
    const tabloidPort = getPaperDimensionsMm('tabloid', 'portrait');
    check(
      'getPaperDimensionsMm & printCardDensity compute exact physical dimensions and density tiers',
      letterLand.widthMm === 279.4 &&
        letterLand.heightMm === 215.9 &&
        tabloidPort.widthMm === 279.4 &&
        tabloidPort.heightMm === 431.8 &&
        printCardDensity(4) === 'spacious' &&
        printCardDensity(12) === 'normal' &&
        printCardDensity(20) === 'compact' &&
        printCardDensity(30) === 'micro',
    );
  }

  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

void main();
