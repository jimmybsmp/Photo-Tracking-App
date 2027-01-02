'use strict';

/**
 * Electron main process.
 *
 * Supports multiple independent project windows at the same time — each window
 * tracks its own open `.phototrack` file path, unsaved-changes flag, and title,
 * while sharing one encrypted WoodWing Elvis client so all open projects reuse
 * the same Elvis session.
 *
 * Targets Electron 22 — the last major version with a macOS 10.13 (High
 * Sierra) build, alongside Apple Silicon via a universal binary.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme, safeStorage, screen } = require('electron');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createElvisClient } = require('./elvisClient.cjs');
const { electronTransport } = require('./elvisTransport.cjs');

const isDev = !app.isPackaged;
const isMac = process.platform === 'darwin';
const DEV_SERVER = process.env.PHOTOTRACK_DEV_SERVER || 'http://localhost:5173';

/**
 * Per-window metadata keyed by BrowserWindow instance.
 * @type {Map<BrowserWindow, { id: number; currentPath: string | null; hasUnsavedChanges: boolean }>}
 */
const windows = new Map();
let nextWindowId = 1;
let quitting = false;

const RECOVERY_FILE = () => path.join(app.getPath('userData'), 'recovery.phototrack');
const ELVIS_CONFIG_FILE = () => path.join(app.getPath('userData'), 'elvis-config.json');
const WINDOW_STATE_FILE = () => path.join(app.getPath('userData'), 'window-state.json');

/* ------------------------------------------------------------------ *
 * Window helpers
 * ------------------------------------------------------------------ */

function activeWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  for (const win of windows.keys()) {
    if (!win.isDestroyed()) return win;
  }
  return null;
}

function windowFromEvent(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win && !win.isDestroyed() ? win : activeWindow();
}

function metaOf(win) {
  if (!win) return null;
  return windows.get(win) ?? null;
}

function sendTo(win, channel, ...args) {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, ...args);
  }
}

function send(channel, ...args) {
  sendTo(activeWindow(), channel, ...args);
}

/**
 * Where a new window opens:
 * - First window: where the last window was left (if still on screen), else fit work area.
 * - Additional windows: cascaded +28px from the currently focused window so side-by-side
 *   projects are immediately obvious.
 */
function initialBounds(cascadeFrom) {
  if (cascadeFrom && !cascadeFrom.isDestroyed() && !cascadeFrom.isFullScreen()) {
    const b = cascadeFrom.getNormalBounds();
    const display = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width, display.width);
    const height = Math.min(b.height, display.height);
    let x = b.x + 28;
    let y = b.y + 28;
    if (x + width > display.x + display.width) x = display.x + 20;
    if (y + height > display.y + display.height) y = display.y + 20;
    return { x, y, width, height, maximized: false };
  }
  try {
    const saved = JSON.parse(fsSync.readFileSync(WINDOW_STATE_FILE(), 'utf8'));
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
      saved.x >= a.x - 40 && saved.y >= a.y - 40 && saved.x + 200 <= a.x + a.width && saved.y + 100 <= a.y + a.height,
    );
    if (onScreen && saved.width >= 900 && saved.height >= 560) return saved;
  } catch {
    /* first launch, or an unreadable file: fall through */
  }
  const area = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(1600, area.width), height: Math.min(980, area.height) };
}

function writeBounds(win) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  try {
    fsSync.writeFileSync(WINDOW_STATE_FILE(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    /* not worth interrupting anything over */
  }
}

let boundsTimer = null;
function rememberBounds(win) {
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => writeBounds(win), 600);
}

/**
 * Create a new independent PhotoTrack window.
 * @param {{ filePath?: string; joinElvis?: string; fresh?: boolean }} [options]
 */
function createWindow(options = {}) {
  const existing = activeWindow();
  const winId = nextWindowId++;
  const isSecondary = windows.size > 0 || Boolean(options.fresh || options.filePath || options.joinElvis);
  const bounds = initialBounds(existing);

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#101215',
    title: 'PhotoTrack',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const meta = { id: winId, currentPath: null, hasUnsavedChanges: false };
  windows.set(win, meta);

  if (bounds.maximized && !existing) win.maximize();
  win.on('resize', () => rememberBounds(win));
  win.on('move', () => rememberBounds(win));
  win.on('close', () => writeBounds(win));

  const query = { win: String(winId) };
  if (isSecondary) query.fresh = '1';
  if (options.joinElvis) query.joinElvis = options.joinElvis;

  void loadApp(win, query);

  if (options.filePath) {
    win.webContents.once('did-finish-load', () => {
      void loadFileIntoWindow(win, options.filePath);
    });
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', (event) => {
    if (quitting || !meta.hasUnsavedChanges) return;
    event.preventDefault();
    const label = meta.currentPath ? path.basename(meta.currentPath) : 'this project';
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Save…', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: `You have unsaved changes in ${label}.`,
      detail: 'Save this project before closing the window?',
    });
    if (choice === 2) return;
    if (choice === 1) {
      meta.hasUnsavedChanges = false;
      win.close();
      return;
    }
    sendTo(win, 'menu:save');
  });

  win.on('closed', () => {
    windows.delete(win);
  });

  nativeTheme.themeSource = 'dark';
  return win;
}

async function loadApp(win, query = {}) {
  const built = path.join(__dirname, '..', 'dist', 'index.html');
  const qs = new URLSearchParams(query).toString();
  if (isDev) {
    try {
      await win.loadURL(qs ? `${DEV_SERVER}?${qs}` : DEV_SERVER);
      return;
    } catch {
      /* no dev server; fall through to the build */
    }
  }
  try {
    await win.loadFile(built, Object.keys(query).length > 0 ? { query } : undefined);
  } catch (error) {
    dialog.showErrorBox(
      'PhotoTrack could not start',
      `The interface was not found at:\n${built}\n\nRun \`npm run build\` first.\n\n${error}`,
    );
  }
}

/* ------------------------------------------------------------------ *
 * Menu
 * ------------------------------------------------------------------ */

function buildMenu() {
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => send('menu:new') },
        { label: 'New Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => createWindow({ fresh: true }) },
        { type: 'separator' },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => void openProjectDialog(undefined, activeWindow(), false) },
        { label: 'Open in New Window…', accelerator: 'Shift+CmdOrCtrl+O', click: () => void openProjectDialog(undefined, activeWindow(), true) },
        {
          label: 'Open Recent',
          role: 'recentdocuments',
          submenu: [{ label: 'Clear Menu', role: 'clearrecentdocuments' }],
        },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('menu:save') },
        { label: 'Save As…', accelerator: 'Shift+CmdOrCtrl+S', click: () => send('menu:saveAs') },
        { type: 'separator' },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => send('menu:print') },
        { type: 'separator' },
        { role: 'close', label: 'Close Window' },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('menu:undo') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: () => send('menu:redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(isDev ? [{ role: 'toggleDevTools' }] : []),
      ],
    },
    { role: 'windowMenu' },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ *
 * Project files (binary — a .phototrack is a zip, not JSON text)
 * ------------------------------------------------------------------ */

const PROJECT_FILTERS = [{ name: 'PhotoTrack Project', extensions: ['phototrack'] }];
const DELTA_FILTERS = [{ name: 'PhotoTrack Delta', extensions: ['ptdelta'] }];

function findWindowByPath(filePath) {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  for (const [win, meta] of windows.entries()) {
    if (!win.isDestroyed() && meta.currentPath && path.resolve(meta.currentPath) === resolved) {
      return win;
    }
  }
  return null;
}

function noteOpened(win, filePath) {
  const meta = metaOf(win);
  if (meta) meta.currentPath = filePath;
  app.addRecentDocument(filePath);
  if (win && !win.isDestroyed()) {
    win.setRepresentedFilename?.(filePath);
    win.setTitle(`PhotoTrack — ${path.basename(filePath)}`);
    sendTo(win, 'file:pathChanged', filePath);
  }
}

async function loadFileIntoWindow(win, filePath) {
  try {
    const buffer = await fs.readFile(filePath);
    noteOpened(win, filePath);
    sendTo(win, 'file:opened', new Uint8Array(buffer), filePath);
    return { ok: true, path: filePath };
  } catch (error) {
    dialog.showErrorBox('Could not open that project', String(error));
    return { ok: false };
  }
}

/** Open a project by dialog, or by a path the OS handed us (double-click / Open Recent). */
async function openProjectDialog(filePath, parentWin = activeWindow(), forceNewWindow = false) {
  let target = filePath;
  if (!target) {
    const dialogOptions = {
      title: forceNewWindow ? 'Open Project in New Window' : 'Open Project',
      properties: ['openFile'],
      filters: PROJECT_FILTERS,
    };
    const { canceled, filePaths } = parentWin
      ? await dialog.showOpenDialog(parentWin, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (canceled || filePaths.length === 0) return { ok: false, canceled: true };
    target = filePaths[0];
  }

  // If this exact file is already open in a window, focus it rather than duplicating it.
  const already = findWindowByPath(target);
  if (already) {
    if (already.isMinimized()) already.restore();
    already.focus();
    return { ok: true, path: target };
  }

  if (forceNewWindow || !parentWin) {
    createWindow({ filePath: target, fresh: true });
    return { ok: true, path: target };
  }

  // When OS hands us a file via double-click / Open Recent while a window already has a project open,
  // open it in a new window so we never clobber the user's open project!
  const parentMeta = metaOf(parentWin);
  if (filePath && parentMeta && (parentMeta.currentPath || parentMeta.hasUnsavedChanges)) {
    createWindow({ filePath: target, fresh: true });
    return { ok: true, path: target };
  }

  return loadFileIntoWindow(parentWin, target);
}

ipcMain.handle('window:new', async (_event, options) => {
  const opts = options && typeof options === 'object' ? options : {};
  createWindow({
    fresh: true,
    joinElvis: typeof opts.joinElvis === 'string' && opts.joinElvis.trim() ? opts.joinElvis.trim() : undefined,
  });
  return { ok: true };
});

ipcMain.handle('window:openInNew', async (event) => {
  return openProjectDialog(undefined, windowFromEvent(event), true);
});

ipcMain.handle('project:openDialog', async (event) => {
  const win = windowFromEvent(event);
  const { canceled, filePaths } = win
    ? await dialog.showOpenDialog(win, { title: 'Open Project', properties: ['openFile'], filters: PROJECT_FILTERS })
    : await dialog.showOpenDialog({ title: 'Open Project', properties: ['openFile'], filters: PROJECT_FILTERS });
  if (canceled || filePaths.length === 0) return { ok: false, canceled: true };
  const target = filePaths[0];
  const already = findWindowByPath(target);
  if (already && already !== win) {
    if (already.isMinimized()) already.restore();
    already.focus();
    return { ok: false, canceled: true };
  }
  try {
    const buffer = await fs.readFile(target);
    noteOpened(win, target);
    return { ok: true, path: target, bytes: new Uint8Array(buffer) };
  } catch (error) {
    dialog.showErrorBox('Could not open that project', String(error));
    return { ok: false };
  }
});

ipcMain.handle('project:save', async (event, bytes, suggestedName, forceDialog) => {
  const win = windowFromEvent(event);
  const meta = metaOf(win);
  let target = forceDialog ? null : (meta?.currentPath ?? null);
  if (!target) {
    const opts = {
      title: 'Save Project',
      defaultPath: meta?.currentPath ?? suggestedName,
      filters: PROJECT_FILTERS,
    };
    const { canceled, filePath } = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (canceled || !filePath) return { ok: false, canceled: true };
    target = filePath;
  }
  try {
    await fs.writeFile(target, Buffer.from(bytes));
    noteOpened(win, target);
    if (meta) meta.hasUnsavedChanges = false;
    return { ok: true, path: target };
  } catch (error) {
    dialog.showErrorBox('Could not save that project', String(error));
    return { ok: false };
  }
});

ipcMain.handle('delta:export', async (event, bytes, suggestedName) => {
  const win = windowFromEvent(event);
  const opts = {
    title: 'Export Delta',
    defaultPath: suggestedName,
    filters: DELTA_FILTERS,
  };
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    await fs.writeFile(filePath, Buffer.from(bytes));
    return { ok: true, path: filePath };
  } catch (error) {
    dialog.showErrorBox('Could not export the delta file', String(error));
    return { ok: false };
  }
});

ipcMain.handle('delta:import', async (event) => {
  const win = windowFromEvent(event);
  const opts = {
    title: 'Import Delta',
    properties: ['openFile'],
    filters: DELTA_FILTERS,
  };
  const { canceled, filePaths } = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (canceled || filePaths.length === 0) return { ok: false, canceled: true };
  try {
    const buffer = await fs.readFile(filePaths[0]);
    return { ok: true, path: filePaths[0], bytes: new Uint8Array(buffer) };
  } catch (error) {
    dialog.showErrorBox('Could not read that delta file', String(error));
    return { ok: false };
  }
});

ipcMain.handle('sheets:exportPdf', async (event, suggestedName) => {
  const win = windowFromEvent(event);
  const opts = {
    title: 'Export as PDF',
    defaultPath: `${suggestedName}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  };
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    const pdf = await event.sender.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      margins: { marginType: 'none' },
    });
    await fs.writeFile(filePath, pdf);
    return { ok: true, path: filePath };
  } catch (error) {
    dialog.showErrorBox('Could not export the PDF', String(error));
    return { ok: false };
  }
});

ipcMain.handle('project:print', async (event) => {
  event.sender.print({ printBackground: true }, () => {});
  return { ok: true };
});

ipcMain.on('state:dirty', (event, dirty) => {
  const win = windowFromEvent(event);
  const meta = metaOf(win);
  const flag = Boolean(dirty);
  if (meta) meta.hasUnsavedChanges = flag;
  if (win && !win.isDestroyed()) {
    win.setDocumentEdited?.(flag);
  }
});

/* --- autosave / crash recovery ------------------------------------- */

ipcMain.handle('recovery:write', async (_event, bytes) => {
  try {
    await fs.writeFile(RECOVERY_FILE(), Buffer.from(bytes));
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('recovery:read', async () => {
  try {
    const buffer = await fs.readFile(RECOVERY_FILE());
    return { ok: true, bytes: new Uint8Array(buffer) };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('recovery:clear', async () => {
  try {
    await fs.unlink(RECOVERY_FILE());
  } catch {
    /* nothing to clear */
  }
  return { ok: true };
});

ipcMain.handle('recovery:prompt', async (event, when) => {
  const win = windowFromEvent(event);
  const opts = {
    type: 'question',
    buttons: ['Restore', 'Discard'],
    defaultId: 0,
    cancelId: 1,
    message: 'PhotoTrack closed unexpectedly.',
    detail: `There are unsaved changes from ${when}. Restore them?`,
  };
  const choice = win ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts);
  return { restore: choice === 0 };
});

/* ------------------------------------------------------------------ *
 * WoodWing Elvis sync
 * ------------------------------------------------------------------ */

async function readElvisConfig() {
  try {
    const raw = await fs.readFile(ELVIS_CONFIG_FILE());
    if (safeStorage.isEncryptionAvailable()) {
      return JSON.parse(safeStorage.decryptString(raw));
    }
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
}

async function writeElvisConfig(config) {
  const json = JSON.stringify(config);
  const payload = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json, 'utf8');
  await fs.writeFile(ELVIS_CONFIG_FILE(), payload);
}

const DEFAULT_ELVIS_CONFIG = {};

ipcMain.handle('elvis:getConfig', async () => {
  return (await readElvisConfig()) ?? DEFAULT_ELVIS_CONFIG;
});

ipcMain.handle('elvis:setConfig', async (_event, config) => {
  try {
    await writeElvisConfig(config);
    elvis.forget();
    // Broadcast updated Elvis credentials/settings to every open window.
    for (const win of windows.keys()) {
      sendTo(win, 'elvis:configChanged', config);
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

// One client for the app's lifetime, so all open windows reuse one Elvis session.
const elvis = createElvisClient(electronTransport);

ipcMain.handle('elvis:test', async (_event, config) => elvis.test(config));
ipcMain.handle('elvis:lookup', async (_event, config, text) => elvis.lookup(config, text));
ipcMain.handle('elvis:assetsById', async (_event, config, ids) => elvis.assetsById(config, ids));
ipcMain.handle('elvis:listFiles', async (_event, config, folder) => elvis.listFiles(config, folder));
ipcMain.handle('elvis:listOpticPlanFiles', async (_event, config, folder) => elvis.listOpticPlanFiles(config, folder));
ipcMain.handle('elvis:fetchImage', async (_event, config, url) => elvis.fetchImage(config, url));
ipcMain.handle('elvis:findFile', async (_event, config, assetPath) => elvis.findFile(config, assetPath));
ipcMain.handle('elvis:findRelayFiles', async (_event, config, assetPath) => elvis.findRelayFiles(config, assetPath));
ipcMain.handle('elvis:removeFiles', async (_event, config, ids) => elvis.removeFiles(config, ids));
ipcMain.handle('elvis:download', async (_event, config, url) => elvis.download(config, url));
ipcMain.handle('elvis:upload', async (_event, config, file) => elvis.upload(config, file));

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

const pendingOpen = [];
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (app.isReady()) {
    void openProjectDialog(filePath, activeWindow(), false);
  } else {
    pendingOpen.push(filePath);
  }
});

app.whenReady().then(() => {
  buildMenu();
  if (pendingOpen.length > 0) {
    while (pendingOpen.length > 0) {
      createWindow({ filePath: pendingOpen.shift(), fresh: true });
    }
  } else {
    createWindow();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', (event) => {
  if (quitting) return;
  const dirtyWindows = [...windows.entries()].filter(([w, m]) => !w.isDestroyed() && m.hasUnsavedChanges);
  if (dirtyWindows.length > 0) {
    const parent = dirtyWindows[0][0];
    const count = dirtyWindows.length;
    const choice = dialog.showMessageBoxSync(parent, {
      type: 'warning',
      buttons: ['Cancel', 'Quit Without Saving'],
      defaultId: 0,
      cancelId: 0,
      message:
        count === 1
          ? 'You have unsaved changes in an open project.'
          : `You have unsaved changes in ${count} open projects.`,
      detail: 'Cancel to save your work first, or quit anyway.',
    });
    if (choice === 0) {
      event.preventDefault();
      return;
    }
  }
  quitting = true;
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
