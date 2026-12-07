import { useEffect, useRef, useState } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { redo, startHistory, undo } from '@/state/history';
import { activeSides, applicableStages } from '@/state/selectors';
import { propertyList } from '@/state/properties';
import { useUiStore } from '@/state/ui';
import { clearRecovery, readRecovery, writeRecovery } from '@/lib/autosave';
import { debounce } from '@/lib/debounce';
import { desktop } from '@/lib/desktop';
import { getIdentity } from '@/lib/identity';
import { startAutoSync } from '@/lib/elvis/autoSync';
import { parseProjectBytes } from '@/lib/projectFiles';
import { newProjectAction, openProjectAction, printAction, saveAction } from '@/lib/fileActions';
import { toast } from '@/lib/toast';
import type { TrackerDocument } from '@/state/schema';
import { TopBar } from '@/components/shell/TopBar';
import { IdentityDialog } from '@/components/shell/IdentityDialog';
import { Toasts } from '@/components/shell/Toasts';
import { useRetouchers } from '@/components/ui/hooks';
import { Overview } from '@/components/overview/Overview';
import { ContactSheet } from '@/components/grid/ContactSheet';
import { useFileImport } from '@/components/grid/useFileImport';
import { Inspector } from '@/components/inspector/Inspector';
import { TrackerSheet } from '@/components/table/TrackerSheet';
import { LayoutView } from '@/components/layout/LayoutView';
import { AnalyticsView } from '@/components/analytics/AnalyticsView';
import { ElvisPanel } from '@/components/elvis/ElvisPanel';
import { PropertiesDialog } from '@/components/properties/PropertiesDialog';
import { CompareModal } from '@/components/compare/CompareModal';
import { QcMarkupModal } from '@/components/modals/QcMarkupModal';
import { ImportPhotosModal } from '@/components/modals/ImportPhotosModal';
import { ExecutiveNotificationsHost } from '@/components/shell/ExecutiveNotifications';

/** One autosave scheduler for the app's lifetime. */
const autosave = debounce((doc: TrackerDocument) => void writeRecovery(doc), 800);

export default function App() {
  const view = useTrackerStore((s) => s.view);
  const activeRowId = useTrackerStore((s) => s.activeRowId);
  const revision = useTrackerStore((s) => s.revision);
  const [elvisOpen, setElvisOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(() => !getIdentity());
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const { promptAndImportFiles } = useFileImport();
  const importRef = useRef<HTMLInputElement>(null);
  const propertiesOpen = useUiStore((s) => s.propertiesOpen);
  const closeProperties = useUiStore((s) => s.closeProperties);
  const compareOpen = useUiStore((s) => s.compareOpen);
  const qcMarkupTarget = useUiStore((s) => s.qcMarkupTarget);
  const notifyExecTarget = useUiStore((s) => s.notifyExecTarget);
  const notificationDrawerOpen = useUiStore((s) => s.notificationDrawerOpen);
  const pendingPhotoImport = useUiStore((s) => s.pendingPhotoImport);
  const modalOpen =
    elvisOpen ||
    identityOpen ||
    propertiesOpen ||
    compareOpen ||
    Boolean(qcMarkupTarget) ||
    Boolean(notifyExecTarget) ||
    Boolean(pendingPhotoImport) ||
    notificationDrawerOpen;

  useEffect(() => startHistory(), []);
  useEffect(() => startAutoSync(), []);
  useEffect(() => {
    const id = getIdentity();
    if (id?.role === 'staff' && id.name.trim()) {
      useTrackerStore.getState().registerStaffMember(id.name.trim());
    }
  }, []);

  // Crash recovery, once at startup. A restored copy stays marked unsaved:
  // it exists only in the recovery store until someone saves it.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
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

  // Keyboard. Stage hotkeys act on the shot open in the inspector: 1–5 for
  // the first property it runs in, ⇧1–5 for the second. Nothing fires while
  // typing in a field or with a dialog up.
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
      if (typing || modalOpen || mod) return;

      const store = useTrackerStore.getState();
      if (e.code === 'Space' && store.doc.rowIds.length > 0 && target.tagName !== 'BUTTON') {
        e.preventDefault();
        useUiStore.getState().openCompare();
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
        const activeProp = useUiStore.getState().activePropertyId;
        const defaultProp =
          activeProp && props.some((p) => p.id === activeProp)
            ? activeProp
            : props[0]?.id;
        store.openRow(store.addRow(defaultProp ? { propIds: [defaultProp] } : undefined));
        return;
      }
      const digit = /^Digit([1-5])$/.exec(e.code);
      if (digit && store.activeRowId) {
        const row = store.doc.rows[store.activeRowId];
        if (!row) return;
        const side = activeSides(row, propertyList(store.doc.properties))[e.shiftKey ? 1 : 0];
        const stage = applicableStages(row)[Number(digit[1]) - 1];
        if (!side || !stage) return;
        e.preventDefault();
        store.toggleStage(row.id, side, stage);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (modalOpen || view === 'analytics') return;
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
          promptAndImportFiles(e.dataTransfer.files);
        }
      }}
    >
      <TopBar onOpenElvis={() => setElvisOpen(true)} onEditIdentity={() => setIdentityOpen(true)} />
      <main className="app-main">
        <div className="app-view">
          {view === 'overview' && <Overview onImport={() => importRef.current?.click()} />}
          {view === 'shots' && <ContactSheet />}
          {view === 'layout' && <LayoutView />}
          {view === 'sheet' && <TrackerSheet />}
          {view === 'analytics' && <AnalyticsView />}
        </div>
        {activeRowId && view !== 'overview' && view !== 'analytics' && <Inspector />}
      </main>

      {globalDragOver && (
        <div className="drop-veil global-drop-veil no-print">
          Drop photos to add shots &amp; choose property…
        </div>
      )}

      <input
        ref={importRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            promptAndImportFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {elvisOpen && <ElvisPanel onClose={() => setElvisOpen(false)} />}
      {identityOpen && <IdentityDialog required={!getIdentity()} onDone={() => setIdentityOpen(false)} />}
      {propertiesOpen && <PropertiesDialog onClose={closeProperties} />}
      {compareOpen && <CompareModal />}
      {qcMarkupTarget && <QcMarkupModal />}
      <ImportPhotosModal />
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
