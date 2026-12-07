import { create } from 'zustand';

/**
 * App-wide dialogs that more than one place opens — the property manager is
 * reached from the shot panel, the overview and the File menu.
 */
export interface CompareOptions {
  propId?: string;
  position?: string;
  rowIds?: string[];
}

export interface QcMarkupTarget {
  rowId: string;
  side: string;
}

export interface NotifyExecTarget {
  rowId: string;
  side: string;
  defaultKind?: 'shot-ready' | 'fix-ready' | 'submitted' | 'custom';
}

export interface PendingPhotoImport {
  files: File[];
  defaultPropIds: string[];
  defaultSelectType: 'main' | 'alt';
  defaultPosition: string;
}

interface UiStore {
  /** Currently focused property id across Layout, Sheet, or Shots views. */
  activePropertyId: string | null;
  setActivePropertyId: (id: string | null) => void;
  propertiesOpen: boolean;
  openProperties: () => void;
  closeProperties: () => void;
  compareOpen: boolean;
  compareOptions: CompareOptions | null;
  openCompare: (options?: CompareOptions) => void;
  closeCompare: () => void;
  qcMarkupTarget: QcMarkupTarget | null;
  openQcMarkup: (rowId: string, side: string) => void;
  closeQcMarkup: () => void;
  notifyExecTarget: NotifyExecTarget | null;
  openNotifyExec: (rowId: string, side: string, defaultKind?: NotifyExecTarget['defaultKind']) => void;
  closeNotifyExec: () => void;
  notificationDrawerOpen: boolean;
  setNotificationDrawerOpen: (open: boolean) => void;
  /** Queued image files waiting on the Property Assignment Prompt modal. */
  pendingPhotoImport: PendingPhotoImport | null;
  openPhotoImportPrompt: (
    fileList: FileList | File[],
    context?: { propIds?: string[]; selectType?: 'main' | 'alt'; position?: string },
  ) => void;
  closePhotoImportPrompt: () => void;
  /** Row ID of a newly duplicated Alt waiting for the replacement photo file picker. */
  pendingAltPhotoRowId: string | null;
  requestAltPhotoPicker: (rowId: string | null) => void;
}

export const useUiStore = create<UiStore>((set, get) => ({
  activePropertyId: null,
  setActivePropertyId: (id) => set({ activePropertyId: id }),
  propertiesOpen: false,
  openProperties: () => set({ propertiesOpen: true }),
  closeProperties: () => set({ propertiesOpen: false }),
  compareOpen: false,
  compareOptions: null,
  openCompare: (options) => set({ compareOpen: true, compareOptions: options ?? null }),
  closeCompare: () => set({ compareOpen: false, compareOptions: null }),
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
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name));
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
        defaultSelectType: context?.selectType ?? 'main',
        defaultPosition: context?.position ?? '',
      },
    });
  },
  closePhotoImportPrompt: () => set({ pendingPhotoImport: null }),
  pendingAltPhotoRowId: null,
  requestAltPhotoPicker: (rowId) => set({ pendingAltPhotoRowId: rowId }),
}));
