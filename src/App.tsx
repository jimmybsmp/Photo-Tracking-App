import { useEffect, useRef, useState } from 'react';
import { useTrackerStore, type ViewMode } from '@/state/useTrackerStore';
import { redo, startHistory, undo } from '@/state/history';
import { activeSides, applicableStages, layoutSlots } from '@/state/selectors';
import { propertyList } from '@/state/properties';
import { useUiStore } from '@/state/ui';
import { clearRecovery, isFreshWindow, readRecovery, writeRecovery } from '@/lib/autosave';
import { debounce } from '@/lib/debounce';
import { desktop } from '@/lib/desktop';
import { getIdentity } from '@/lib/identity';
import { startAutoSync } from '@/lib/elvis/autoSync';
import { isOpticPlanJsonFileName } from '@/lib/opticplanImport';
import { parseProjectBytes } from '@/lib/projectFiles';
import {
  importOpticPlanFileAction,
  importOpticPlanTextAction,
  newProjectAction,
  openProjectAction,
  printAction,
  saveAction,
} from '@/lib/fileActions';
import { toast } from '@/lib/toast';
import type { TrackerDocument } from '@/state/schema';
import { TopBar } from '@/components/shell/TopBar';
import { IdentityDialog } from '@/components/shell/IdentityDialog';
import { ShortcutHelp } from '@/components/shell/ShortcutHelp';
import { Toasts } from '@/components/shell/Toasts';
import { useIdentity, useRetouchers } from '@/components/ui/hooks';
import { Overview } from '@/components/overview/Overview';
import { useFileImport } from '@/components/grid/useFileImport';
import { Inspector } from '@/components/inspector/Inspector';
import { TrackerSheet } from '@/components/table/TrackerSheet';
import { LayoutView } from '@/components/layout/LayoutView';
import { AnalyticsView } from '@/components/analytics/AnalyticsView';
import { ElvisPanel } from '@/components/elvis/ElvisPanel';
import { PropertiesDialog } from '@/components/properties/PropertiesDialog';
import { QcMarkupModal } from '@/components/modals/QcMarkupModal';
import { ImportPhotosModal } from '@/components/modals/ImportPhotosModal';
import { ShotReviewModal } from '@/components/modals/ShotReviewModal';
import { RenumberSlotsModal } from '@/components/modals/RenumberSlotsModal';
import { RestorePointsModal } from '@/components/modals/RestorePointsModal';
import { BulkCleanupModal } from '@/components/modals/BulkCleanupModal';
import { PrintLayoutModal } from '@/components/modals/PrintLayoutModal';
import { ExecutiveNotificationsHost } from '@/components/shell/ExecutiveNotifications';

const STANDARD_VIEW_SHORTCUTS: ViewMode[] = ['layout', 'overview'];
const ADMIN_VIEW_SHORTCUTS: ViewMode[] = ['layout', 'overview', 'sheet', 'analytics'];

/** One autosave scheduler for the app's lifetime. */
const autosave = debounce((doc: TrackerDocument) => void writeRecovery(doc), 800);

export default function App() {
  const view = useTrackerStore((s) => s.view);
  const setView = useTrackerStore((s) => s.setView);
  const activeRowId = useTrackerStore((s) => s.activeRowId);
  const revision = useTrackerStore((s) => s.revision);
  const docProperties = useTrackerStore((s) => s.doc.properties);
  const identity = useIdentity();
  const isAdmin = identity?.role === 'admin';

  const [elvisOpen, setElvisOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(() => !getIdentity());
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const { promptAndImportFiles } = useFileImport();

  const propertiesOpen = useUiStore((s) => s.propertiesOpen);
  const closeProperties = useUiStore((s) => s.closeProperties);
  const fullScreenTarget = useUiStore((s) => s.fullScreenTarget);
  const qcMarkupTarget = useUiStore((s) => s.qcMarkupTarget);
  const notifyExecTarget = useUiStore((s) => s.notifyExecTarget);
  const notificationDrawerOpen = useUiStore((s) => s.notificationDrawerOpen);
  const pendingPhotoImport = useUiStore((s) => s.pendingPhotoImport);
  const renumberTarget = useUiStore((s) => s.renumberTarget);
  const closeRenumber = useUiStore((s) => s.closeRenumber);
  const restorePointsOpen = useUiStore((s) => s.restorePointsOpen);
  const closeRestorePoints = useUiStore((s) => s.closeRestorePoints);
  const bulkCleanupOpen = useUiStore((s) => s.bulkCleanupOpen);
  const closeBulkCleanup = useUiStore((s) => s.closeBulkCleanup);
  const printLayoutOpen = useUiStore((s) => s.printLayoutOpen);
  const printLayoutSide = useUiStore((s) => s.printLayoutSide);
  const closePrintLayout = useUiStore((s) => s.closePrintLayout);
  const renumberProp = renumberTarget ? docProperties[renumberTarget.side] : undefined;

  const modalOpen =
    elvisOpen ||
    identityOpen ||
    shortcutsOpen ||
    propertiesOpen ||
    restorePointsOpen ||
    bulkCleanupOpen ||
    printLayoutOpen ||
    Boolean(fullScreenTarget) ||
    Boolean(qcMarkupTarget) ||
    Boolean(notifyExecTarget) ||
    Boolean(pendingPhotoImport) ||
    Boolean(renumberTarget) ||
    notificationDrawerOpen;

  useEffect(() => startHistory(), []);
  useEffect(() => startAutoSync(), []);
  useEffect(() => {
    const id = getIdentity();
    if (id?.role === 'staff' && id.name.trim()) {
      useTrackerStore.getState().registerStaffMember(id.name.trim());
    }
  }, []);

  // Keep removed 'shots' view and Admin-only ('sheet', 'analytics') views safely redirected to Layout.
  useEffect(() => {
    if (view === 'shots' || (!isAdmin && (view === 'sheet' || view === 'analytics'))) {
      setView('layout');
    }
  }, [view, isAdmin, setView]);

  // Clear the global drop veil whenever any modal opens so it can never linger behind or over a dialog.
  useEffect(() => {
    if (modalOpen) setGlobalDragOver(false);
  }, [modalOpen]);

  // Capture-phase drag cleanup: child drop zones call e.stopPropagation() on drop, which previously
  // prevented `.app`'s onDrop from clearing globalDragOver (leaving the drop veil frozen over the app).
  useEffect(() => {
    const clearDrag = () => setGlobalDragOver(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGlobalDragOver(false);
    };
    window.addEventListener('drop', clearDrag, true);
    window.addEventListener('dragend', clearDrag, true);
    window.addEventListener('blur', clearDrag);
    window.addEventListener('pointerdown', clearDrag, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('drop', clearDrag, true);
      window.removeEventListener('dragend', clearDrag, true);
      window.removeEventListener('blur', clearDrag);
      window.removeEventListener('pointerdown', clearDrag, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // Crash recovery, once at startup. A restored copy stays marked unsaved:
  // it exists only in the recovery store until someone saves it.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    if (isFreshWindow()) return;
    void (async () => {
      const recovered = await readRecovery();
      if (!recovered || recovered.doc.rowIds.length === 0) return;
      const bridge = desktop();
      const restore = bridge
        ? (await bridge.promptRecovery('your last session')).restore
        : confirm('PhotoTrack found unsaved work from your last session. Restore it?');
      if (restore) {
        useTrackerStore.getState().setDoc(recovered.doc, null, { dirty: true });
        toast('Restored your unsaved work — save it to keep it.', 'good', 6000);
      } else {
        void clearRecovery();
      }
    })();
  }, []);

  useEffect(() => {
    if (revision > 0) autosave(useTrackerStore.getState().doc);
  }, [revision]);

  // The window title: the shoot's name, as the macOS title bar shows it.
  const event = useTrackerStore((s) => s.doc.header.event);
  useEffect(() => {
    document.title = `${event || 'Untitled shoot'} — PhotoTrack`;
  }, [event]);

  // Unsaved-changes warning on close. The desktop app shows a native one.
  useEffect(() => {
    const bridge = desktop();
    if (bridge) {
      bridge.setDirty(useTrackerStore.getState().isDirty());
      return undefined;
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!useTrackerStore.getState().isDirty()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [revision]);

  // A photo dropped where nothing accepts it must never navigate the window
  // to the image — that would throw away everything unsaved.
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  // The desktop menu bar.
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return undefined;
    const offs = [
      bridge.onNew(() => newProjectAction()),
      bridge.onSave(() => void saveAction(false)),
      bridge.onSaveAs(() => void saveAction(true)),
      bridge.onPrint(() => printAction()),
      bridge.onUndo(() => undo()),
      bridge.onRedo(() => redo()),
      bridge.onFileOpened((bytes, path) => {
        void parseProjectBytes(bytes)
          .then((doc) => useTrackerStore.getState().setDoc(doc, path))
          .catch(() => toast('That file could not be opened.', 'bad'));
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // Keyboard shortcuts: ⌘1–4 workspaces, Space full-screen shot review & edit, N new shot, 1–5 stages, ? help.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const target = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;

      if (mod && key === 'z' && !typing) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === 's') {
        e.preventDefault();
        void saveAction(e.shiftKey);
        return;
      }
      if (mod && key === 'o' && !desktop()) {
        e.preventDefault();
        void openProjectAction();
        return;
      }
      if (mod && key === 'p' && !modalOpen) {
        e.preventDefault();
        printAction();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey) {
        const viewIdx = /^Digit([1-4])$/.exec(e.code);
        if (viewIdx && !modalOpen) {
          const shortcuts = isAdmin ? ADMIN_VIEW_SHORTCUTS : STANDARD_VIEW_SHORTCUTS;
          const targetView = shortcuts[Number(viewIdx[1]) - 1];
          if (targetView) {
            e.preventDefault();
            useTrackerStore.getState().setView(targetView);
            return;
          }
        }
      }
      if (!typing && !mod && e.key === '?') {
        if (!modalOpen || shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen((v) => !v);
          return;
        }
      }
      if (typing || modalOpen || mod) return;

      const store = useTrackerStore.getState();
      const ui = useUiStore.getState();

      // Spacebar opens the full-screen review & inline-edit studio for the selected shot.
      if (e.code === 'Space' && store.doc.rowIds.length > 0 && target.tagName !== 'BUTTON') {
        const props = propertyList(store.doc.properties);
        const activeProp =
          ui.activePropertyId && props.some((p) => p.id === ui.activePropertyId)
            ? ui.activePropertyId
            : props[0]?.id ?? 'mag';

        let targetRowId: string | null = null;
        let targetSide: string = activeProp;

        if (store.view === 'layout') {
          const visibleIds = ui.layoutVisibleIds;
          const isVisibleOnTab = (id: string | null | undefined): id is string => {
            if (!id) return false;
            const r = store.doc.rows[id];
            if (!r || !r.tracks[activeProp]?.on) return false;
            return visibleIds === null || visibleIds.includes(id);
          };

          if (ui.cropEditTarget?.side === activeProp && isVisibleOnTab(ui.cropEditTarget.rowId)) {
            targetRowId = ui.cropEditTarget.rowId;
          } else if (isVisibleOnTab(store.activeRowId)) {
            targetRowId = store.activeRowId;
          } else if (ui.focusedShot?.side === activeProp && isVisibleOnTab(ui.focusedShot.rowId)) {
            targetRowId = ui.focusedShot.rowId;
          } else if (visibleIds !== null) {
            targetRowId = visibleIds[0] ?? null;
          } else {
            const slots = layoutSlots(store.doc, activeProp, store.filters.retoucher);
            targetRowId = slots[0]?.mains[0] ?? slots[0]?.alts[0] ?? null;
          }
          targetSide = activeProp;
        } else {
          const candidateId =
            (store.activeRowId && store.doc.rows[store.activeRowId] ? store.activeRowId : null) ??
            store.selectedRowIds.find((id) => Boolean(store.doc.rows[id])) ??
            (ui.focusedShot && store.doc.rows[ui.focusedShot.rowId] ? ui.focusedShot.rowId : null) ??
            store.doc.rowIds[0] ??
            null;
          if (candidateId) {
            targetRowId = candidateId;
            const rowSides = activeSides(store.doc.rows[candidateId], props);
            const preferred =
              ui.focusedShot?.rowId === candidateId && props.some((p) => p.id === ui.focusedShot!.side)
                ? ui.focusedShot.side
                : activeProp;
            targetSide = rowSides.includes(preferred) ? preferred : (rowSides[0] ?? activeProp);
          }
        }

        if (targetRowId) {
          e.preventDefault();
          ui.setFocusedShot({ rowId: targetRowId, side: targetSide });
          ui.openFullScreen(targetRowId, targetSide);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (store.activeRowId) store.openRow(null);
        else store.clearSelection();
        return;
      }

      if (key === 'n' && store.view !== 'overview' && store.view !== 'analytics') {
        e.preventDefault();
        const props = propertyList(store.doc.properties);
        const defaultProp =
          ui.activePropertyId && props.some((p) => p.id === ui.activePropertyId)
            ? ui.activePropertyId
            : props[0]?.id;
        const newId = store.addRow(defaultProp ? { propIds: [defaultProp] } : undefined);
        if (defaultProp) {
          ui.setActivePropertyId(defaultProp);
          ui.setFocusedShot({ rowId: newId, side: defaultProp });
        }
        store.openRow(newId);
        return;
      }

      const digit = /^Digit([1-5])$/.exec(e.code);
      if (digit) {
        const props = propertyList(store.doc.properties);
        const activeProp =
          ui.activePropertyId && props.some((p) => p.id === ui.activePropertyId)
            ? ui.activePropertyId
            : props[0]?.id ?? 'mag';
        let hotkeyRowId: string | null = null;
        if (store.view === 'layout') {
          if (ui.cropEditTarget?.side === activeProp && store.doc.rows[ui.cropEditTarget.rowId]?.tracks[activeProp]?.on) {
            hotkeyRowId = ui.cropEditTarget.rowId;
          } else if (store.activeRowId && store.doc.rows[store.activeRowId]?.tracks[activeProp]?.on) {
            hotkeyRowId = store.activeRowId;
          } else if (ui.focusedShot?.side === activeProp && store.doc.rows[ui.focusedShot.rowId]?.tracks[activeProp]?.on) {
            hotkeyRowId = ui.focusedShot.rowId;
          }
        } else {
          hotkeyRowId = store.activeRowId ?? ui.focusedShot?.rowId ?? null;
        }
        if (!hotkeyRowId) return;
        const row = store.doc.rows[hotkeyRowId];
        if (!row) return;
        const sides = activeSides(row, props);
        const preferredSide =
          store.view === 'layout' && !e.shiftKey && sides.includes(activeProp)
            ? activeProp
            : !e.shiftKey && ui.focusedShot?.rowId === hotkeyRowId && sides.includes(ui.focusedShot.side)
              ? ui.focusedShot.side
              : sides[e.shiftKey ? 1 : 0];
        const stage = applicableStages(row)[Number(digit[1]) - 1];
        if (!preferredSide || !stage) return;
        e.preventDefault();
        store.toggleStage(row.id, preferredSide, stage);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, shortcutsOpen, isAdmin]);

  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (modalOpen || view === 'analytics') {
          if (globalDragOver) setGlobalDragOver(false);
          return;
        }
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (!globalDragOver) setGlobalDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setGlobalDragOver(false);
        }
      }}
      onDrop={(e) => {
        setGlobalDragOver(false);
        if (modalOpen || view === 'analytics') return;
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          const allFiles = Array.from(e.dataTransfer.files);
          const opticPlanFiles = allFiles.filter(
            (f) => isOpticPlanJsonFileName(f.name) || f.type === 'application/json',
          );
          if (opticPlanFiles.length > 0) {
            void (async () => {
              for (const f of opticPlanFiles) {
                await importOpticPlanTextAction(await f.text());
              }
            })();
            return;
          }
          promptAndImportFiles(e.dataTransfer.files);
        }
      }}
    >
      <TopBar
        onOpenElvis={() => setElvisOpen(true)}
        onEditIdentity={() => setIdentityOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />
      <main className="app-main">
        <div className="app-view">
          {view === 'layout' && <LayoutView />}
          {view === 'overview' && (
            <Overview
              onImportOpticPlan={() => void importOpticPlanFileAction()}
              onOpenElvis={() => setElvisOpen(true)}
            />
          )}
          {view === 'sheet' && isAdmin && <TrackerSheet />}
          {view === 'analytics' && isAdmin && <AnalyticsView />}
        </div>
        {activeRowId && view === 'sheet' && isAdmin && <Inspector />}
      </main>

      {globalDragOver && !modalOpen && (
        <div className="drop-veil global-drop-veil no-print">
          Drop photos to add shots, drop on a card to replace it, or drop an OpticPlan layout (.json)
        </div>
      )}

      {elvisOpen && <ElvisPanel onClose={() => setElvisOpen(false)} />}
      {identityOpen && <IdentityDialog required={!getIdentity()} onDone={() => setIdentityOpen(false)} />}
      {shortcutsOpen && <ShortcutHelp onClose={() => setShortcutsOpen(false)} />}
      {fullScreenTarget && <ShotReviewModal />}
      {qcMarkupTarget && <QcMarkupModal />}
      <ImportPhotosModal />
      {propertiesOpen && <PropertiesDialog onClose={closeProperties} />}
      {restorePointsOpen && (
        <RestorePointsModal
          onClose={closeRestorePoints}
          onOpenBulkCleanup={() => useUiStore.getState().openBulkCleanup()}
        />
      )}
      {bulkCleanupOpen && (
        <BulkCleanupModal
          onClose={closeBulkCleanup}
          onOpenRestorePoints={() => useUiStore.getState().openRestorePoints()}
          onOpenProperties={() => useUiStore.getState().openProperties()}
        />
      )}
      {printLayoutOpen && <PrintLayoutModal initialSide={printLayoutSide} onClose={closePrintLayout} />}
      {renumberTarget && renumberProp && (
        <RenumberSlotsModal
          prop={renumberProp}
          initialFrom={renumberTarget.initialFrom}
          initialDelta={renumberTarget.initialDelta}
          initialCreateBlank={renumberTarget.initialCreateBlank}
          onClose={closeRenumber}
        />
      )}
      <ExecutiveNotificationsHost />
      <RetoucherDatalist />
      <Toasts />
    </div>
  );
}

function RetoucherDatalist() {
  const retouchers = useRetouchers();
  return (
    <datalist id="phototrack-retoucher-list">
      {retouchers.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}
