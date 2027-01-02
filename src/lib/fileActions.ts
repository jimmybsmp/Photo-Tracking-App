import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { undo } from '@/state/history';
import { buildDelta, mergeDelta } from './delta';
import { getLastDeltaExportAt, setLastDeltaExportAt } from './deltaCursor';
import { desktop } from './desktop';
import { clearRecovery } from './autosave';
import { getIdentity } from './identity';
import {
  buildOpticPlanStatusExport,
  mergeOpticPlanPackage,
  parseOpticPlanPayload,
  type OpticPlanImportSummary,
} from './opticplanImport';
import { openDelta, openProject, saveDelta, saveProject, suggestedFileName } from './projectFiles';
import { saveRestorePoint } from './snapshots';
import { toast } from './toast';

/**
 * Every file command in one place, so the menu bar, the File menu in the
 * window, and keyboard shortcuts all do exactly the same thing.
 */

const store = () => useTrackerStore.getState();

function guardUnsaved(action: string): boolean {
  if (!store().isDirty()) return true;
  return confirm(`You have unsaved changes. Discard them and ${action}?`);
}

export function newProjectAction() {
  if (!guardUnsaved('start a new project')) return;
  store().newProject();
}

export async function openProjectAction() {
  if (!guardUnsaved('open a different project')) return;
  const result = await openProject();
  if (result) {
    store().setDoc(result.doc, result.path);
    toast(`Opened ${result.path ? result.path.split('/').pop() : 'project'}`, 'good');
  }
}

export async function newWindowAction(options?: { joinElvis?: string }) {
  const bridge = desktop();
  if (bridge?.newWindow) {
    await bridge.newWindow(options);
    return;
  }
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    url.searchParams.set('fresh', '1');
    url.searchParams.set('win', String(Date.now()));
    window.open(url.toString(), '_blank');
  }
}

export async function openInNewWindowAction() {
  const bridge = desktop();
  if (bridge?.openInNewWindow) {
    await bridge.openInNewWindow();
    return;
  }
  await newWindowAction();
}

export async function saveAction(forceDialog = false) {
  const path = await saveProject(store().doc, forceDialog);
  if (!path) return;
  store().markSaved(path);
  void clearRecovery();
  toast(`Saved ${path.split('/').pop()}`, 'good');
}

/** Print what's printable: Layout, Sheet, or Analytics when open, else Layout (or Sheet for Admin). */
function onPrintable(run: () => void) {
  const v = store().view;
  if (v !== 'layout' && v !== 'sheet' && v !== 'analytics') {
    store().setView(getIdentity()?.role === 'admin' ? 'sheet' : 'layout');
  }
  // Let the view render before the print engine snapshots the page.
  requestAnimationFrame(() => requestAnimationFrame(run));
}

export function printAction() {
  const ui = useUiStore.getState();
  if (!ui.printLayoutOpen && (store().view === 'layout' || store().view === 'overview')) {
    ui.openPrintLayout();
    return;
  }
  onPrintable(() => {
    const bridge = desktop();
    if (bridge) void bridge.print();
    else window.print();
  });
}

export function exportPdfAction() {
  onPrintable(() => {
    const bridge = desktop();
    if (bridge) void bridge.exportPdf(suggestedFileName(store().doc, ''));
  });
}

export async function exportDeltaAction() {
  const doc = store().doc;
  const delta = buildDelta(doc, getLastDeltaExportAt());
  const changedRows = Object.keys(delta.rows).length;
  const deletedRows = Object.keys(delta.deletedRowIds).length;
  const changedTemplates = Object.keys(delta.slotTemplates ?? {}).length;
  if (changedRows === 0 && deletedRows === 0 && changedTemplates === 0) {
    toast('Nothing has changed since the last delta export.');
    return;
  }
  const path = await saveDelta(delta, doc);
  if (path) {
    setLastDeltaExportAt(delta.exportedAt);
    toast(
      changedRows > 0
        ? `Exported ${changedRows} changed shot(s)`
        : `Exported ${changedTemplates} page layout change(s)`,
      'good',
    );
  }
}

export async function importDeltaAction() {
  const delta = await openDelta();
  if (!delta) return;
  const localDoc = store().doc;
  const { doc, summary } = mergeDelta(localDoc, delta);

  const incomingEvent = delta.header?.event?.trim() || '';
  const localEvent = localDoc.header.event.trim();
  const differentShoot =
    Boolean(incomingEvent && localEvent) && incomingEvent.toLowerCase() !== localEvent.toLowerCase();

  if (localDoc.rowIds.length > 0 && (summary.rowsAdded >= 10 || (differentShoot && summary.rowsAdded > 0))) {
    const shootNote = differentShoot
      ? `\n\nWarning: this file is from “${incomingEvent}”, while your open project is “${localEvent}”.`
      : '';
    const ok = confirm(
      `Merge this .ptdelta file into your open project (${localDoc.rowIds.length} shots)?\n\n` +
        `It will add ${summary.rowsAdded} new shot(s)` +
        (summary.rowsUpdated ? `, update ${summary.rowsUpdated}` : '') +
        (summary.rowsDeleted ? `, delete ${summary.rowsDeleted}` : '') +
        `.${shootNote}\n\n` +
        `A Restore Point will be saved automatically before merging so you can undo anytime.`,
    );
    if (!ok) return;
  }

  if (localDoc.rowIds.length > 0) {
    const label = incomingEvent
      ? `Before importing ${incomingEvent}.ptdelta (+${summary.rowsAdded} shots)`
      : `Before importing .ptdelta (+${summary.rowsAdded} shots)`;
    await saveRestorePoint(localDoc, { label, kind: 'delta-import' });
  }

  store().applyMergedDoc(doc);
  toast(
    `Merged: ${summary.rowsAdded} new, ${summary.rowsUpdated} updated, ${summary.rowsDeleted} deleted` +
      (summary.commentsChanged ? `, ${summary.commentsChanged} comment(s)` : ''),
    'good',
    9000,
    { label: 'Undo', onClick: () => undo() },
  );
}

export function formatOpticPlanSummary(summary: OpticPlanImportSummary): string {
  const outlets = summary.outletsMatched.length ? summary.outletsMatched.join(', ') : 'Layout';
  const parts: string[] = [];
  if (summary.rowsAdded) parts.push(`${summary.rowsAdded} added`);
  if (summary.rowsUpdated) parts.push(`${summary.rowsUpdated} updated`);
  if (summary.photosImported) parts.push(`${summary.photosImported} ref photo${summary.photosImported === 1 ? '' : 's'}`);
  if (summary.propertiesCreated) parts.push(`${summary.propertiesCreated} new propert${summary.propertiesCreated === 1 ? 'y' : 'ies'}`);
  const detail = parts.length ? parts.join(', ') : 'already up to date';
  return `OpticPlan (${outlets}): ${detail}`;
}

export async function importOpticPlanTextAction(rawText: string): Promise<OpticPlanImportSummary | null> {
  try {
    const pkg = parseOpticPlanPayload(rawText);
    const localDoc = store().doc;
    const { doc, summary } = await mergeOpticPlanPackage(localDoc, pkg);
    if (localDoc.rowIds.length > 0 && (summary.rowsAdded > 0 || summary.rowsUpdated > 0)) {
      await saveRestorePoint(localDoc, {
        label: `Before OpticPlan import (+${summary.rowsAdded} shots)`,
        kind: 'opticplan-import',
      });
    }
    store().applyMergedDoc(doc);
    toast(formatOpticPlanSummary(summary), 'good', 8000, { label: 'Undo', onClick: () => undo() });
    if (summary.rowsAdded > 0 && store().view === 'overview') {
      store().setView('layout');
    }
    return summary;
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Could not import OpticPlan file.', 'bad', 6000);
    return null;
  }
}

export async function importOpticPlanFileAction(): Promise<void> {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,.phototrack.json,application/json';
  const file = await new Promise<File | null>((resolve) => {
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return;
  const text = await file.text();
  await importOpticPlanTextAction(text);
}

export function exportOpticPlanStatusAction(): void {
  const payload = buildOpticPlanStatusExport(store().doc);
  const count = Object.keys(payload.statuses).length;
  if (count === 0) {
    toast('No placed shots with slide/spread numbers to export for OpticPlan yet.', 'info');
    return;
  }
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedFileName(store().doc, '.phototrack.json');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Exported ${count} slot status${count === 1 ? '' : 'es'} for OpticPlan`, 'good', 4500);
}
