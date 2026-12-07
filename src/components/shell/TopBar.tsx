import { useEffect, useRef, useState } from 'react';
import { useTrackerStore, type ViewMode } from '@/state/useTrackerStore';
import { redo, undo } from '@/state/history';
import { useHistoryFlags } from '@/state/useHistoryFlags';
import { isDesktop } from '@/lib/desktop';
import {
  exportDeltaAction,
  exportPdfAction,
  importDeltaAction,
  newProjectAction,
  openProjectAction,
  printAction,
  saveAction,
} from '@/lib/fileActions';
import { useIdentity } from '@/components/ui/hooks';
import { useUiStore } from '@/state/ui';
import { toast } from '@/lib/toast';
import { SyncChip } from './SyncChip';
import { NotificationBellButton } from './ExecutiveNotifications';

const CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk to stay well below proxy limits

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

const VIEWS: Array<{ id: ViewMode; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'shots', label: 'Shots' },
  { id: 'layout', label: 'Layout' },
  { id: 'sheet', label: 'Sheet' },
  { id: 'analytics', label: 'Analytics' },
];

export function TopBar({ onOpenElvis, onEditIdentity }: { onOpenElvis: () => void; onEditIdentity: () => void }) {
  const view = useTrackerStore((s) => s.view);
  const setView = useTrackerStore((s) => s.setView);
  const event = useTrackerStore((s) => s.doc.header.event);
  const dirty = useTrackerStore((s) => s.revision !== s.savedRevision);
  const path = useTrackerStore((s) => s.currentPath);
  const { undo: canUndo, redo: canRedo } = useHistoryFlags();
  const identity = useIdentity();
  const [dlStatus, setDlStatus] = useState<string | null>(null);

  return (
    <header className="topbar no-print">
      <div className="topbar-left">
        <FileMenu dlStatus={dlStatus} onDownload={setDlStatus} />
        {dlStatus && <span className="sync-chip sync-busy">{dlStatus}</span>}
        <div className="topbar-title">
          <span className="topbar-event">{event || 'Untitled shoot'}</span>
          <span className="topbar-file">
            {path ? path.split('/').pop() : 'Not saved yet'}
            {dirty && <span className="topbar-dirty"> · unsaved</span>}
          </span>
        </div>
      </div>

      <nav className="tabs" role="tablist">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            className={`tab ${view === v.id ? 'tab-active' : ''}`}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </nav>

      <div className="topbar-right">
        <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo (⌘Z)">
          ↶
        </button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Redo (⇧⌘Z)">
          ↷
        </button>
        <NotificationBellButton />
        <SyncChip onClick={onOpenElvis} />
        <button className="user-chip" onClick={onEditIdentity} title="Change your name or role">
          <span className="user-avatar">{(identity?.name || '?').slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{identity?.name || 'Set your name'}</span>
          {identity?.role === 'executive' && <span className="role-badge">Exec</span>}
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
          {item('Open…', openProjectAction, '⌘O')}
          {item('Save', () => saveAction(false), '⌘S')}
          {item('Save as…', () => saveAction(true), '⇧⌘S')}
          <div className="menu-sep" />
          {item('Properties…', () => useUiStore.getState().openProperties())}
          <div className="menu-sep" />
          {item('Export changes for another unit…', exportDeltaAction)}
          {item('Import changes from another unit…', importDeltaAction)}
          <div className="menu-sep" />
          {item('Print sheet or layout…', printAction, '⌘P')}
          {isDesktop() && item('Export sheet or layout as PDF…', exportPdfAction)}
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
