import { useCallback, useState } from 'react';
import { importImageFile } from '@/lib/images';
import { toast } from '@/lib/toast';
import { useTrackerStore, type AddRowOptions } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import type { AssetMeta } from '@/state/schema';

const IMPORT_CONCURRENCY = 2;

export interface ImportProgress {
  done: number;
  total: number;
}

/**
 * Photo import: resize and hash every image (lib/images.ts), a few at a time,
 * then hand the finished set to the store in one batch — so undo treats
 * "imported 40 photos" as one step, not forty.
 */
export function useFileImport() {
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const addRowsFromAssets = useTrackerStore((s) => s.addRowsFromAssets);
  const assignImage = useTrackerStore((s) => s.assignImage);
  const duplicateRowAsAlt = useTrackerStore((s) => s.duplicateRowAsAlt);

  const importFiles = useCallback(
    async (fileList: FileList | File[], options?: AddRowOptions) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name),
      );
      if (files.length === 0) {
        toast('No photos in that drop — PhotoTrack imports JPEG, PNG and similar image files.', 'bad');
        return [];
      }

      setProgress({ done: 0, total: files.length });
      const results: Array<{ asset: AssetMeta; shotNum?: string } | null> = new Array(files.length).fill(null);
      const existingAssets = useTrackerStore.getState().doc.assets;
      let next = 0;
      let finished = 0;
      let failed = 0;
      try {
        const worker = async () => {
          while (next < files.length) {
            const i = next++;
            try {
              const asset = await importImageFile(files[i], existingAssets);
              results[i] = { asset, shotNum: options?.shotNums?.[i] };
            } catch {
              failed++;
            }
            setProgress({ done: ++finished, total: files.length });
          }
        };
        await Promise.all(Array.from({ length: Math.min(IMPORT_CONCURRENCY, files.length) }, worker));
      } finally {
        setProgress(null);
      }

      const succeeded = results.filter((r): r is { asset: AssetMeta; shotNum?: string } => r !== null);
      const assets = succeeded.map((r) => r.asset);
      const alignedOptions: AddRowOptions | undefined = options
        ? {
            ...options,
            shotNums: options.shotNums ? succeeded.map((r) => r.shotNum ?? '') : undefined,
          }
        : undefined;
      const created = addRowsFromAssets(assets, alignedOptions);

      const skipped = assets.length - created.length;
      const docProps = useTrackerStore.getState().doc.properties;
      const propNames = (options?.propIds ?? [])
        .map((id) => docProps[id]?.name ?? id)
        .filter(Boolean);
      const targetSuffix = propNames.length > 0 ? ` into ${propNames.join(' + ')}` : '';
      const parts = [
        created.length > 0
          ? `Added ${created.length} ${options?.selectType === 'alt' ? 'Alt ' : ''}shot${created.length === 1 ? '' : 's'}${targetSuffix}`
          : skipped > 0 && propNames.length > 0
            ? `Assigned ${skipped} existing shot${skipped === 1 ? '' : 's'}${targetSuffix}`
            : `Added 0 shots`,
      ];
      if (skipped && created.length > 0) parts.push(`${skipped} already tracked`);
      if (failed) parts.push(`${failed} couldn't be read`);
      toast(parts.join(' · '), failed ? 'bad' : 'good');
      return created;
    },
    [addRowsFromAssets],
  );

  /** Open the streamlined Slide # & Shot # import prompt for dropped or picked files. */
  const promptAndImportFiles = useCallback(
    (
      fileList: FileList | File[],
      context?: { propIds?: string[]; position?: string },
    ) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name),
      );
      if (files.length === 0) {
        toast('No photos in that drop — PhotoTrack imports JPEG, PNG and similar image files.', 'bad');
        return;
      }
      useUiStore.getState().openPhotoImportPrompt(files, context);
    },
    [],
  );

  /** Replace one shot's shared photo, or its property-specific retouch when `side` is passed. */
  const importInto = useCallback(
    async (rowId: string, file: File | undefined, side?: string | null) => {
      if (!file || (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name))) return;
      try {
        const asset = await importImageFile(file, useTrackerStore.getState().doc.assets);
        assignImage(rowId, asset, side);
        if (side) {
          const propName = useTrackerStore.getState().doc.properties[side]?.name ?? side;
          toast(`Updated preview for ${propName} only (${file.name})`, 'good', 2800);
        }
      } catch {
        toast(`Couldn't read ${file.name}`, 'bad');
      }
    },
    [assignImage],
  );

  /** Duplicate a shot/slide as an Alt (copying slot, description, and shotType) and immediately prompt for its replacement photo. */
  const duplicateAndPickPhoto = useCallback(
    (sourceRowId: string, targetPropId?: string) => {
      const newId = duplicateRowAsAlt(sourceRowId, targetPropId);
      if (!newId) return null;
      useUiStore.getState().requestAltPhotoPicker(newId);
      toast('Duplicated slide as Alt — choose or drop the replacement photo.', 'good', 3200);
      return newId;
    },
    [duplicateRowAsAlt],
  );

  return { importFiles, promptAndImportFiles, importInto, duplicateAndPickPhoto, progress };
}
