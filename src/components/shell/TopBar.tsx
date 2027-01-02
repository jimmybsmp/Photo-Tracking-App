import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Columns2,
  History,
  ImagePlus,
  Keyboard,
  LayoutDashboard,
  Plus,
  Redo2,
  Table2,
  Undo2,
} from 'lucide-react';
import { useTrackerStore, type ViewMode } from '@/state/useTrackerStore';
import { redo, undo } from '@/state/history';
import { useHistoryFlags } from '@/state/useHistoryFlags';
import { isDesktop, isMac } from '@/lib/desktop';
import {
  exportDeltaAction,
  exportOpticPlanStatusAction,
  exportPdfAction,
  importDeltaAction,
  importOpticPlanFileAction,
  newProjectAction,
  newWindowAction,
  openInNewWindowAction,
  openProjectAction,
  printAction,
  saveAction,
} from '@/lib/fileActions';
import { useIdentity, useProperties } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { useUiStore } from '@/state/ui';
import { isRejected, openConcerns } from '@/state/selectors';
import { toast } from '@/lib/toast';
import { SyncChip } from './SyncChip';
import { NotificationBellButton } from './ExecutiveNotifications';

const CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk to stay well below proxy limits
const MOD = isMac() ? '⌘' : 'Ctrl+';

async function downloadReleaseFile(
  fileName: string,
  mimeType: string,
  onProgress: (label: string | null) => void,
) {
  try {
    onProgress(`Preparing ${fileName} (building if needed)…`);
    const infoRes = await fetch(`./api/release-info?name=${encodeURIComponent(fileName)}`);
    if (!infoRes.ok) {
      const errBody = await infoRes.json().catch(() => ({}));
      throw new Error((errBody as { error?: string }).error || `Could not prepare ${fileName} (${infoRes.status})`);
    }
    const { size } = (await infoRes.json()) as { name: string; size: number };
    if (!size || size < 1024) throw new Error('Release file is empty or missing.');

    const chunks: BlobPart[] = [];
    let received = 0;

    while (received < size) {
      const end = Math.min(size, received + CHUNK_BYTES);
      const pct = Math.round((received / size) * 100);
      const mbDone = (received / (1024 * 1024)).toFixed(0);
      const mbTotal = (size / (1024 * 1024)).toFixed(0);
      onProgress(`Downloading ${mbDone}/${mbTotal} MB (${pct}%)…`);

      const sliceRes = await fetch(
        `./api/release-slice?name=${encodeURIComponent(fileName)}&start=${received}&end=${end}`,
      );
      if (!sliceRes.ok) throw new Error(`Download interrupted at ${mbDone} MB (${sliceRes.status})`);
      const buf = await sliceRes.arrayBuffer();
      if (buf.byteLength === 0) throw new Error('Received empty chunk from server.');
      chunks.push(buf);
      received += buf.byteLength;
    }

    onProgress('Saving file…');
    const blob = new Blob(chunks, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    toast(`Downloaded ${fileName} (${(size / (1024 * 1024)).toFixed(1)} MB)`, 'good', 5000);
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Download failed', 'bad', 6000);
  } finally {
    onProgress(null);
  }
}

const ALL_VIEWS: Array<{ id: ViewMode; label: string; Icon: typeof LayoutDashboard; adminOnly?: boolean }> = [
  { id: 'layout', label: 'Layout', Icon: Columns2 },
  { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { id: 'sheet', label: 'Sheet', Icon: Table2, adminOnly: true },
  { id: 'analytics', label: 'Analytics', Icon: BarChart3, adminOnly: true },
];

export function TopBar({
  onOpenElvis,
  onEditIdentity,
  onOpenShortcuts,
}: {
  onOpenElvis: () => void;
  onEditIdentity: () => void;
  onOpenShortcuts: () => void;
}) {
  const view = useTrackerStore((s) => s.view);
  const setView = useTrackerStore((s) => s.setView);
  const addRow = useTrackerStore((s) => s.addRow);
  const openRow = useTrackerStore((s) => s.openRow);
  const event = useTrackerStore((s) => s.doc.header.event);
  const setHeader = useTrackerStore((s) => s.setHeader);
  const rowIds = useTrackerStore((s) => s.doc.rowIds);
  const rows = useTrackerStore((s) => s.doc.rows);
  const dirty = useTrackerStore((s) => s.revision !== s.savedRevision);
  const path = useTrackerStore((s) => s.currentPath);
  const activePropertyId = useUiStore((s) => s.activePropertyId);
  const properties = useProperties();
  const { undo: canUndo, redo: canRedo } = useHistoryFlags();
  const identity = useIdentity();
  const { promptAndImportFiles } = useFileImport();
  const addPhotosRef = useRef<HTMLInputElement>(null);
  const [dlStatus, setDlStatus] = useState<string | null>(null);

  const isAdmin = identity?.role === 'admin';
  const visibleViews = useMemo(
    () => ALL_VIEWS.filter((v) => !v.adminOnly || isAdmin),
    [isAdmin],
  );

  const tabCounts = useMemo(() => {
    let alerts = 0;
    for (const id of rowIds) {
      const r = rows[id];
      if (!r) continue;
      if (isRejected(r, properties) || openConcerns(r).length > 0) alerts++;
    }
    return { shots: rowIds.length, alerts };
  }, [rowIds, rows, properties]);

  const targetPropId =
    (activePropertyId && properties.some((p) => p.id === activePropertyId)
      ? activePropertyId
      : properties[0]?.id) ?? null;

  const handleNewShot = () => {
    const id = addRow(targetPropId ? { propIds: [targetPropId] } : undefined);
    if (view !== 'layout' && view !== 'sheet') {
      setView('layout');
    }
    if (targetPropId) {
      useUiStore.getState().setActivePropertyId(targetPropId);
      useUiStore.getState().setFocusedShot({ rowId: id, side: targetPropId });
    }
    openRow(id);
  };

  return (
    <header className="topbar no-print">
      <div className="topbar-left">
        <FileMenu dlStatus={dlStatus} onDownload={setDlStatus} />
        {dlStatus && <span className="sync-chip sync-busy">{dlStatus}</span>}
        <div className="topbar-brand">
          <div className="topbar-brand-row">
            <span className="topbar-app-tag">PHOTOTRACK</span>
            <span className="topbar-file">
              {path ? path.split('/').pop() : 'Unsaved'}
              {dirty && <span className="topbar-dirty"> · edited</span>}
            </span>
          </div>
          <input
            className="topbar-event-input"
            value={event}
            placeholder="Untitled shoot"
            aria-label="Shoot name"
            onChange={(e) => setHeader({ event: e.target.value })}
          />
        </div>
      </div>

      <nav className="tabs" role="tablist">
        {visibleViews.map((v, idx) => {
          const Icon = v.Icon;
          const badge =
            v.id === 'layout' && tabCounts.shots > 0
              ? String(tabCounts.shots)
              : v.id === 'overview' && tabCounts.alerts > 0
                ? String(tabCounts.alerts)
                : null;
          const isAlertBadge = v.id === 'overview' && tabCounts.alerts > 0;
          return (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              className={`tab ${view === v.id ? 'tab-active' : ''}`}
              title={`${v.label} (${MOD}${idx + 1})`}
              onClick={() => setView(v.id)}
            >
              <Icon size={13} strokeWidth={2.1} className="tab-icon" />
              <span>{v.label}</span>
              {badge && (
                <span className={`tab-badge ${isAlertBadge ? 'tab-badge-alert' : ''}`}>{badge}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="topbar-right">
        <div className="topbar-add-group">
          <button
            type="button"
            className="btn btn-primary btn-sm topbar-new-shot-btn"
            onClick={handleNewShot}
            title={`Add a new shot to ${properties.find((p) => p.id === targetPropId)?.name ?? 'active property'} (N)`}
          >
            <Plus size={13} strokeWidth={2.4} />
            <span>New Shot</span>
          </button>
          <button
            type="button"
            className="btn btn-sm topbar-add-photos-btn"
            onClick={() => addPhotosRef.current?.click()}
            title="Import photo files as new shots"
          >
            <ImagePlus size={13} strokeWidth={2.1} />
            <span>Photos</span>
          </button>
          <input
            ref={addPhotosRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                promptAndImportFiles(
                  e.target.files,
                  targetPropId ? { propIds: [targetPropId] } : undefined,
                );
              }
              e.target.value = '';
            }}
          />
        </div>
        <button className="icon-btn" onClick={undo} disabled={!canUndo} title={`Undo (${MOD}Z)`}>
          <Undo2 size={14} />
        </button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} title={`Redo (⇧${MOD}Z)`}>
          <Redo2 size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => useUiStore.getState().openRestorePoints()}
          title="Restore Points & Undo Sync…"
        >
          <History size={14} />
        </button>
        <button className="icon-btn" onClick={onOpenShortcuts} title="Keyboard shortcuts (?)">
          <Keyboard size={14} />
        </button>
        <NotificationBellButton />
        <SyncChip onClick={onOpenElvis} />
        <button className="user-chip" onClick={onEditIdentity} title="Change your name or role">
          <span className="user-avatar">{(identity?.name || '?').slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{identity?.name || 'Set your name'}</span>
          {identity?.role === 'executive' && <span className="role-badge">Exec</span>}
          {identity?.role === 'admin' && <span className="role-badge role-badge-admin">Admin</span>}
        </button>
      </div>
    </header>
  );
}

function FileMenu({ dlStatus, onDownload }: { dlStatus: string | null; onDownload: (s: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const item = (label: string, run: () => unknown, hint?: string, disabled?: boolean) => (
    <button
      className="menu-item"
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        void run();
      }}
    >
      <span>{label}</span>
      {hint && <span className="menu-hint">{hint}</span>}
    </button>
  );

  return (
    <div className="menu" ref={ref}>
      <button className="btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        File ▾
      </button>
      {open && (
        <div className="menu-panel">
          {item('New project', newProjectAction)}
          {item('New window', () => newWindowAction(), '⇧⌘N')}
          <div className="menu-sep" />
          {item('Open…', openProjectAction, '⌘O')}
          {item('Open in new window…', openInNewWindowAction, '⇧⌘O')}
          <div className="menu-sep" />
          {item('Save', () => saveAction(false), '⌘S')}
          {item('Save as…', () => saveAction(true), '⇧⌘S')}
          <div className="menu-sep" />
          {item('Restore Points / Undo Sync…', () => useUiStore.getState().openRestorePoints())}
          {item('Bulk Clean Up Shots…', () => useUiStore.getState().openBulkCleanup())}
          {item('Properties (Add / Hide / Delete)…', () => useUiStore.getState().openProperties())}
          <div className="menu-sep" />
          {item('Import OpticPlan layout (.json)…', importOpticPlanFileAction, 'OpticPlan')}
          {item('Export status for OpticPlan (.json)…', exportOpticPlanStatusAction)}
          <div className="menu-sep" />
          {item('Export changes for another unit…', exportDeltaAction)}
          {item('Import changes from another unit…', importDeltaAction)}
          <div className="menu-sep" />
          {item('Print Layout (Scale & Pages)…', () => useUiStore.getState().openPrintLayout(), '⌘P')}
          {item('Print current sheet / report…', printAction)}
          {isDesktop() && item('Export current view as PDF…', exportPdfAction)}
          {!isDesktop() && (
            <>
              <div className="menu-sep" />
              {item(
                'Download Mac App (Apple Silicon)',
                () => downloadReleaseFile('PhotoTrack-0.7.0-arm64-mac.zip', 'application/zip', onDownload),
                '81 MB .zip',
                Boolean(dlStatus),
              )}
              {item(
                'Download Mac App (Intel)',
                () => downloadReleaseFile('PhotoTrack-0.7.0-mac.zip', 'application/zip', onDownload),
                '85 MB .zip',
                Boolean(dlStatus),
              )}
              {item(
                'Download Standalone HTML',
                () => downloadReleaseFile('PhotoTrack-Standalone.html', 'text/html', onDownload),
                '580 KB .html',
                Boolean(dlStatus),
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
