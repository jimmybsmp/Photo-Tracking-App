import { create } from 'zustand';

/**
 * App-wide dialogs & view coordination shared across Layout, Sheet, Overview,
 * TopBar, and modals.
 */
export interface ShotTarget {
  rowId: string;
  side: string;
  initialMode?: 'photo' | 'layout' | 'compare';
}

export interface NotifyExecTarget {
  rowId: string;
  side: string;
  defaultKind?: 'shot-ready' | 'fix-ready' | 'submitted' | 'custom';
}

export interface PendingPhotoImport {
  files: File[];
  defaultPropIds: string[];
  defaultPosition: string;
}

export interface RenumberTarget {
  side: string;
  initialFrom?: number | null;
  initialDelta?: number;
  initialCreateBlank?: boolean;
}

interface UiStore {
  /** Currently focused property id across Layout and Sheet views. */
  activePropertyId: string | null;
  setActivePropertyId: (id: string | null) => void;
  propertiesOpen: boolean;
  openProperties: () => void;
  closeProperties: () => void;
  /** Full-screen shot review & inline-edit studio (opened with Spacebar or expand icon). */
  fullScreenTarget: ShotTarget | null;
  openFullScreen: (rowId: string, side: string, initialMode?: ShotTarget['initialMode']) => void;
  closeFullScreen: () => void;
  /** Currently selected or hovered shot card in Layout, so Spacebar knows which shot to open. */
  focusedShot: ShotTarget | null;
  setFocusedShot: (target: ShotTarget | null) => void;
  /** Open the QC Light-Booth Markup & Retoucher Checklist modal. */
  qcMarkupTarget: ShotTarget | null;
  openQcMarkup: (rowId: string, side: string) => void;
  closeQcMarkup: () => void;
  notifyExecTarget: NotifyExecTarget | null;
  openNotifyExec: (rowId: string, side: string, defaultKind?: NotifyExecTarget['defaultKind']) => void;
  closeNotifyExec: () => void;
  notificationDrawerOpen: boolean;
  setNotificationDrawerOpen: (open: boolean) => void;
  /** Queued image files waiting on the streamlined Slide # & Shot # import prompt. */
  pendingPhotoImport: PendingPhotoImport | null;
  openPhotoImportPrompt: (
    fileList: FileList | File[],
    context?: { propIds?: string[]; position?: string },
  ) => void;
  closePhotoImportPrompt: () => void;
  /** Row ID of a newly added Alt (or empty shot) waiting for the replacement photo file picker. */
  pendingAltPhotoRowId: string | null;
  requestAltPhotoPicker: (rowId: string | null) => void;
  /** Shot card currently in interactive aspect-locked Resize / Crop mode on the Layout page. */
  cropEditTarget: { rowId: string; side: string } | null;
  setCropEditTarget: (target: { rowId: string; side: string } | null) => void;
  /** Ordered row IDs currently visible on the active Layout tab (null when LayoutView is unmounted). */
  layoutVisibleIds: string[] | null;
  setLayoutVisibleIds: (ids: string[] | null) => void;
  /** Open the bulk Shift / Renumber Slides modal for a property. */
  renumberTarget: RenumberTarget | null;
  openRenumber: (target: RenumberTarget) => void;
  closeRenumber: () => void;
  /** Open the persistent Restore Points & Sync Undo modal. */
  restorePointsOpen: boolean;
  openRestorePoints: () => void;
  closeRestorePoints: () => void;
  /** Open the Bulk Clean Up Shots modal (wipe by import wave, property, unplaced, or search). */
  bulkCleanupOpen: boolean;
  openBulkCleanup: () => void;
  closeBulkCleanup: () => void;
  /** Open the scaled Print Layout Studio modal. */
  printLayoutOpen: boolean;
  printLayoutSide: string | null;
  openPrintLayout: (side?: string | null) => void;
  closePrintLayout: () => void;
}

export const useUiStore = create<UiStore>((set, get) => ({
  activePropertyId: null,
  setActivePropertyId: (id) => set({ activePropertyId: id }),
  propertiesOpen: false,
  openProperties: () => set({ propertiesOpen: true }),
  closeProperties: () => set({ propertiesOpen: false }),
  fullScreenTarget: null,
  openFullScreen: (rowId, side, initialMode) => set({ fullScreenTarget: { rowId, side, initialMode } }),
  closeFullScreen: () => set({ fullScreenTarget: null }),
  focusedShot: null,
  setFocusedShot: (target) => set({ focusedShot: target }),
  qcMarkupTarget: null,
  openQcMarkup: (rowId, side) => set({ qcMarkupTarget: { rowId, side } }),
  closeQcMarkup: () => set({ qcMarkupTarget: null }),
  notifyExecTarget: null,
  openNotifyExec: (rowId, side, defaultKind) =>
    set({ notifyExecTarget: { rowId, side, defaultKind } }),
  closeNotifyExec: () => set({ notifyExecTarget: null }),
  notificationDrawerOpen: false,
  setNotificationDrawerOpen: (open) => set({ notificationDrawerOpen: open }),
  pendingPhotoImport: null,
  openPhotoImportPrompt: (fileList, context) => {
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name),
    );
    if (files.length === 0) return;
    const activeProp = get().activePropertyId;
    const defaultPropIds =
      context?.propIds !== undefined
        ? context.propIds
        : activeProp
          ? [activeProp]
          : [];
    set({
      pendingPhotoImport: {
        files,
        defaultPropIds,
        defaultPosition: context?.position ?? '',
      },
    });
  },
  closePhotoImportPrompt: () => set({ pendingPhotoImport: null }),
  pendingAltPhotoRowId: null,
  requestAltPhotoPicker: (rowId) => set({ pendingAltPhotoRowId: rowId }),
  cropEditTarget: null,
  setCropEditTarget: (target) => set({ cropEditTarget: target }),
  layoutVisibleIds: null,
  setLayoutVisibleIds: (ids) =>
    set((s) => {
      if (s.layoutVisibleIds === ids) return s;
      if (
        s.layoutVisibleIds &&
        ids &&
        s.layoutVisibleIds.length === ids.length &&
        s.layoutVisibleIds.every((id, i) => id === ids[i])
      ) {
        return s;
      }
      return { layoutVisibleIds: ids };
    }),
  renumberTarget: null,
  openRenumber: (target) => set({ renumberTarget: target }),
  closeRenumber: () => set({ renumberTarget: null }),
  restorePointsOpen: false,
  openRestorePoints: () => set({ restorePointsOpen: true }),
  closeRestorePoints: () => set({ restorePointsOpen: false }),
  bulkCleanupOpen: false,
  openBulkCleanup: () => set({ bulkCleanupOpen: true }),
  closeBulkCleanup: () => set({ bulkCleanupOpen: false }),
  printLayoutOpen: false,
  printLayoutSide: null,
  openPrintLayout: (side) =>
    set((s) => ({
      printLayoutOpen: true,
      printLayoutSide: side ?? s.activePropertyId,
    })),
  closePrintLayout: () => set({ printLayoutOpen: false }),
}));
