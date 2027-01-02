/**
 * Bridge to the desktop shell.
 *
 * When the app runs inside Electron, `window.phototrack` is injected by
 * electron/preload.cjs and there are real menus, real Save/Open dialogs, and
 * an autosave-to-disk recovery file. Opened as the standalone HTML file in a
 * browser it is undefined, and callers fall back to the browser's own
 * download and file picker (see lib/projectFiles.ts and lib/autosave.ts).
 * Keeping the check here means the rest of the app never asks which one it
 * is running in.
 *
 * Project and delta files are zip archives (binary), not JSON text, so the
 * bridge passes `Uint8Array` across the preload contextBridge rather than a
 * string — contextBridge structured-clones typed arrays without needing a
 * base64 round trip.
 */

import type {
  ElvisConfig,
  ElvisFileResult,
  ElvisFindResult,
  ElvisIdsResult,
  ElvisImageResult,
  ElvisLookupResult,
  ElvisRemoveResult,
  ElvisTestResult,
  ElvisUpload,
  ElvisUploadResult,
} from './elvis/types';

export interface SaveResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
}

export interface OpenResult {
  ok: boolean;
  path?: string;
  bytes?: Uint8Array;
  canceled?: boolean;
}

export interface DesktopBridge {
  platform: string;

  /** Open a new independent project window (optionally pre-joining an Elvis shared `.ptdelta` file). */
  newWindow?(options?: { joinElvis?: string }): Promise<{ ok: boolean }>;
  /** Pick a `.phototrack` file and open it in a separate window. */
  openInNewWindow?(): Promise<{ ok: boolean; path?: string; canceled?: boolean }>;

  /** Save the open project. `forceDialog` is Save As. */
  save(bytes: Uint8Array, suggestedName: string, forceDialog?: boolean): Promise<SaveResult>;
  /** Open a project file picker; resolves with its bytes. */
  openProject(): Promise<OpenResult>;
  /** Export a delta file via Save dialog (never overwrites the open project). */
  exportDelta(bytes: Uint8Array, suggestedName: string): Promise<SaveResult>;
  /** Pick a delta file to import; resolves with its bytes. */
  importDelta(): Promise<OpenResult>;
  print(): Promise<{ ok: boolean }>;
  /** Export the current view (the sheet) straight to a PDF file. */
  exportPdf(suggestedName: string): Promise<SaveResult>;
  setDirty(dirty: boolean): void;

  writeRecovery(bytes: Uint8Array): Promise<{ ok: boolean }>;
  readRecovery(): Promise<{ ok: boolean; bytes?: Uint8Array }>;
  clearRecovery(): Promise<{ ok: boolean }>;
  promptRecovery(when: string): Promise<{ restore: boolean }>;

  onNew(fn: () => void): () => void;
  onSave(fn: () => void): () => void;
  onSaveAs(fn: () => void): () => void;
  onPrint(fn: () => void): () => void;
  onUndo(fn: () => void): () => void;
  onRedo(fn: () => void): () => void;
  onFileOpened(fn: (bytes: Uint8Array, path: string) => void): () => void;
  onPathChanged(fn: (path: string) => void): () => void;
  onElvisConfigChanged?(fn: (config: unknown) => void): () => void;

  /**
   * WoodWing Elvis sync — desktop-only, because the request has to come from
   * the main process to get past CORS (the renderer's `file://` origin is
   * opaque to a real server). Config, including any API key or password,
   * lives in a local file the main process owns, encrypted at rest with
   * Electron's `safeStorage`. It is never written into the project file, a
   * delta, or anything that leaves this machine.
   */
  /** The stored config, in whatever shape it was saved — normalise before use. */
  elvisGetConfig(): Promise<unknown>;
  elvisSetConfig(config: ElvisConfig): Promise<{ ok: boolean }>;
  /** Address → log in → one-hit search, reporting each step. */
  elvisTest(config: ElvisConfig): Promise<ElvisTestResult>;
  /** The asset a shot should link to, from a pasted id, link, or file name. */
  elvisLookup(config: ElvisConfig, text: string): Promise<ElvisLookupResult>;
  /** The linked assets, by id; ids not found come back in `missing`. */
  elvisAssetsById(config: ElvisConfig, ids: string[]): Promise<ElvisIdsResult>;
  /** The shared tracking files in a folder. */
  elvisListFiles(config: ElvisConfig, folder: string): Promise<ElvisFindResult>;
  /** OpticPlan handoff / live-sync JSON files exported to Elvis. */
  elvisListOpticPlanFiles?(config: ElvisConfig, folder: string): Promise<ElvisFindResult>;
  /** A preview/thumbnail from the configured server only. */
  elvisFetchImage(config: ElvisConfig, url: string): Promise<ElvisImageResult>;
  /** Every asset at exactly this path — the shared tracking file. */
  elvisFindFile(config: ElvisConfig, assetPath: string): Promise<ElvisFindResult>;
  /** Temporary relay delta files inside `<folder>/_relay/` for accounts that cannot replace files in-place. */
  elvisFindRelayFiles?(config: ElvisConfig, assetPath: string): Promise<ElvisFindResult>;
  /** Delete absorbed temporary relay `.ptdelta` files from Elvis. */
  elvisRemoveFiles?(config: ElvisConfig, ids: string[]): Promise<ElvisRemoveResult>;
  /** Any file, from the configured server only. */
  elvisDownload(config: ElvisConfig, url: string): Promise<ElvisFileResult>;
  /** A new asset at a path, or a new version of an existing one. */
  elvisUpload(config: ElvisConfig, file: ElvisUpload): Promise<ElvisUploadResult>;
}

declare global {
  interface Window {
    phototrack?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | undefined =>
  typeof window !== 'undefined' ? window.phototrack : undefined;

export const isDesktop = (): boolean => desktop() !== undefined;

export const isMac = (): boolean =>
  desktop()?.platform === 'darwin' ||
  (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform));
