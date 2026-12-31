import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { propertyStyle } from '@/state/properties';
import { slotTemplateKey, trackOf } from '@/state/schema';
import { useProperties } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { extractShotNumber } from '@/lib/images';
import { toast } from '@/lib/toast';

/**
 * Global host for:
 * 1. The streamlined Slide / Page # & Shot # import prompt when photos are dropped
 *    or added from the Top Bar. Alts are never created here — they are added exclusively
 *    via "+ Add Alt" on the slot line.
 * 2. The immediate file picker when "+ Add Alt" or an empty shot card asks for a photo.
 */
export function ImportPhotosModal() {
  const pending = useUiStore((s) => s.pendingPhotoImport);
  const closePrompt = useUiStore((s) => s.closePhotoImportPrompt);
  const pendingAltRowId = useUiStore((s) => s.pendingAltPhotoRowId);
  const requestAltPhotoPicker = useUiStore((s) => s.requestAltPhotoPicker);
  const setActivePropertyId = useUiStore((s) => s.setActivePropertyId);
  const setFocusedShot = useUiStore((s) => s.setFocusedShot);
  const properties = useProperties();
  const doc = useTrackerStore((s) => s.doc);
  const { importFiles, importInto, progress } = useFileImport();

  const altFileInputRef = useRef<HTMLInputElement>(null);
  const targetAltRowRef = useRef<string | null>(null);
  const backdropDownRef = useRef(false);

  // When "+ Add Alt" or an empty shot card sets pendingAltPhotoRowId, open the native file picker immediately.
  useEffect(() => {
    if (!pendingAltRowId) return;
    targetAltRowRef.current = pendingAltRowId;
    requestAltPhotoPicker(null);
    if (altFileInputRef.current) {
      altFileInputRef.current.value = '';
      altFileInputRef.current.click();
    }
  }, [pendingAltRowId, requestAltPhotoPicker]);

  const [selectedPropIds, setSelectedPropIds] = useState<string[]>([]);
  const [position, setPosition] = useState<string>('');
  const [shotNums, setShotNums] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Object URL previews for dropped files (up to 12 shown cleanly) — revoked on batch change/unmount.
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);

  // Initialize modal fields ONLY when `pending` object identity changes so background syncs never wipe user input.
  useEffect(() => {
    if (!pending) {
      setSubmitting(false);
      setPreviewUrls([]);
      return;
    }
    const currentProps = properties;
    const currentActiveProp = useUiStore.getState().activePropertyId;
    const validDefaults = pending.defaultPropIds.filter((id) => currentProps.some((p) => p.id === id));
    if (validDefaults.length > 0) {
      setSelectedPropIds(validDefaults);
    } else if (currentActiveProp && currentProps.some((p) => p.id === currentActiveProp)) {
      setSelectedPropIds([currentActiveProp]);
    } else if (currentProps[0]) {
      setSelectedPropIds([currentProps[0].id]);
    } else {
      setSelectedPropIds([]);
    }
    setPosition(pending.defaultPosition);
    setShotNums(pending.files.map((f) => extractShotNumber(f.name)));
    setSubmitting(false);

    const urls = pending.files.slice(0, 12).map((f) => URL.createObjectURL(f));
    setPreviewUrls(urls);
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
    };
    // Intentionally depend ONLY on `pending` so Elvis sync updating `properties` mid-modal never resets typed fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  // Existing slot/slide positions for autocomplete in the selected property
  const existingPositions = useMemo(() => {
    const primaryProp = selectedPropIds[0];
    if (!primaryProp) return [];
    const set = new Set<string>();
    for (const id of doc.rowIds) {
      const r = doc.rows[id];
      if (!r || !r.tracks[primaryProp]?.on) continue;
      const pos = trackOf(r, primaryProp).position.trim();
      if (pos) set.add(pos);
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }, [selectedPropIds, doc.rowIds, doc.rows]);

  const primaryPropDef = useMemo(
    () => properties.find((p) => p.id === selectedPropIds[0]) ?? properties[0] ?? null,
    [properties, selectedPropIds],
  );
  const posLabel = primaryPropDef ? primaryPropDef.positionLabel.replace(/\s*#$/, '') : 'Slide / Page';

  const toggleProp = (propId: string) => {
    setSelectedPropIds((prev) =>
      prev.includes(propId) ? prev.filter((id) => id !== propId) : [...prev, propId],
    );
  };

  const updateShotNum = (index: number, val: string) => {
    setShotNums((prev) => {
      const next = [...prev];
      next[index] = val;
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!pending || submitting) return;
    setSubmitting(true);
    try {
      const trimmedPos = position.trim();
      const createdIds = await importFiles(pending.files, {
        propIds: selectedPropIds,
        selectType: 'main',
        position: trimmedPos,
        shotNums: shotNums.map((s) => s.trim()),
      });
      const targetSide = selectedPropIds[0] ?? properties[0]?.id ?? null;
      if (targetSide) {
        setActivePropertyId(targetSide);
      }
      let focusRowId: string | null = createdIds?.[0] ?? null;
      if (!focusRowId && pending.files.length === 1 && targetSide) {
        const latestDoc = useTrackerStore.getState().doc;
        const pinned = useTrackerStore.getState().pinnedRowIds;
        const lastPinned = pinned[pinned.length - 1];
        if (lastPinned && latestDoc.rows[lastPinned]?.tracks[targetSide]?.on) {
          focusRowId = lastPinned;
        }
      }
      if (focusRowId && targetSide) {
        setFocusedShot({ rowId: focusRowId, side: targetSide });
        if (pending.files.length === 1 && trimmedPos) {
          const latestDoc = useTrackerStore.getState().doc;
          const tpl = latestDoc.slotTemplates?.[slotTemplateKey(targetSide, trimmedPos)];
          if (tpl?.imageHash && latestDoc.assets[tpl.imageHash] && tpl.box) {
            useUiStore.getState().setCropEditTarget({ rowId: focusRowId, side: targetSide });
          }
        }
      }
    } catch (err) {
      toast(
        err instanceof Error ? `Import error: ${err.message}` : 'Something went wrong while importing photos.',
        'bad',
      );
    } finally {
      setSubmitting(false);
      closePrompt();
    }
  };

  useEffect(() => {
    if (!pending) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (useUiStore.getState().propertiesOpen) return;
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        closePrompt();
      } else if (e.key === 'Enter' && !submitting) {
        const target = e.target as HTMLElement;
        if (target.tagName === 'TEXTAREA') return;
        e.preventDefault();
        void handleConfirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const isSingle = pending?.files.length === 1;

  return (
    <>
      <input
        ref={altFileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const rowId = targetAltRowRef.current;
          if (file && rowId) {
            void (async () => {
              await importInto(rowId, file);
              const latestDoc = useTrackerStore.getState().doc;
              const row = latestDoc.rows[rowId];
              const activeProp = useUiStore.getState().activePropertyId;
              if (row && activeProp && row.tracks[activeProp]?.on) {
                const pos = trackOf(row, activeProp).position.trim();
                const tpl = pos ? latestDoc.slotTemplates?.[slotTemplateKey(activeProp, pos)] : undefined;
                if (tpl?.imageHash && latestDoc.assets[tpl.imageHash] && tpl.box) {
                  useUiStore.getState().setFocusedShot({ rowId, side: activeProp });
                  useUiStore.getState().setCropEditTarget({ rowId, side: activeProp });
                }
              }
            })();
          }
          e.target.value = '';
        }}
      />

      {pending && (
        <div
          className="modal-backdrop no-print"
          onMouseDown={(e) => {
            backdropDownRef.current = e.target === e.currentTarget;
          }}
          onMouseUp={(e) => {
            if (backdropDownRef.current && e.target === e.currentTarget && !submitting) {
              closePrompt();
            }
            backdropDownRef.current = false;
          }}
        >
          <div
            className="modal import-photos-modal import-photos-modal-slim"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-photos-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h2 id="import-photos-title">
                  Add {pending.files.length} Photo{pending.files.length === 1 ? '' : 's'}
                </h2>
                <p className="muted small">
                  Pick the {posLabel.toLowerCase()} / page and confirm the shot number. You can edit everything else right on the card.
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={submitting}
                onClick={closePrompt}
                title="Cancel (Esc)"
              >
                ✕
              </button>
            </div>

            <div className="modal-body import-modal-body">
              <div className="field-label">
                <span>Property</span>
                <div className="import-prop-grid">
                  {properties.map((p) => {
                    const checked = selectedPropIds.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`prop-toggle import-prop-btn ${checked ? 'prop-toggle-on' : ''}`}
                        style={propertyStyle(p.color) as CSSProperties}
                        aria-pressed={checked}
                        onClick={() => toggleProp(p.id)}
                      >
                        <span className="prop-toggle-box">{checked ? '✓' : ''}</span>
                        <span>{p.name}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost layout-add-prop-btn"
                    onClick={() => useUiStore.getState().openProperties()}
                    title="Add a new property (e.g. Photo Drill, another Magazine)"
                  >
                    + Property…
                  </button>
                </div>
              </div>

              {selectedPropIds.length > 0 && (
                <label className="field-label">
                  <span>{posLabel} # / Page</span>
                  <input
                    className="field"
                    autoFocus={!pending.defaultPosition}
                    list="import-slot-positions"
                    value={position}
                    onChange={(e) => setPosition(e.target.value)}
                    placeholder={`e.g. 1, 2, Cover, or Patrons Group 1`}
                  />
                  <datalist id="import-slot-positions">
                    {existingPositions.map((pos) => (
                      <option key={pos} value={pos} />
                    ))}
                  </datalist>
                </label>
              )}

              {isSingle ? (
                <div className="import-single-shot-row">
                  {previewUrls[0] && (
                    <img src={previewUrls[0]} alt="" className="import-single-thumb" />
                  )}
                  <label className="field-label import-single-shot-field">
                    <span>Shot #</span>
                    <input
                      className="field"
                      autoFocus={Boolean(pending.defaultPosition)}
                      value={shotNums[0] ?? ''}
                      onChange={(e) => updateShotNum(0, e.target.value)}
                      placeholder="e.g. 02C1234"
                    />
                    <span className="muted small import-filename-hint" title={pending.files[0].name}>
                      {pending.files[0].name}
                    </span>
                  </label>
                </div>
              ) : (
                <div className="field-label">
                  <span>Shot # per photo</span>
                  <div className="import-batch-list">
                    {pending.files.map((f, i) => (
                      <div key={`${f.name}-${i}`} className="import-batch-row">
                        {previewUrls[i] ? (
                          <img src={previewUrls[i]} alt="" className="import-batch-thumb" />
                        ) : (
                          <span className="import-batch-thumb import-batch-thumb-empty" />
                        )}
                        <input
                          className="field field-sm import-batch-shot-input"
                          value={shotNums[i] ?? ''}
                          onChange={(e) => updateShotNum(i, e.target.value)}
                          placeholder="Shot #"
                        />
                        <span className="muted small import-batch-filename" title={f.name}>
                          {f.name}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {progress && (
                <div className="import-modal-progress">
                  <span>
                    Importing {progress.done} of {progress.total}…
                  </span>
                  <span className="bar">
                    <span
                      className="bar-fill"
                      style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
                    />
                  </span>
                </div>
              )}
            </div>

            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={submitting}
                onClick={closePrompt}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={() => void handleConfirm()}
              >
                {submitting
                  ? 'Importing…'
                  : selectedPropIds.length > 0
                    ? `Add to ${selectedPropIds.map((id) => properties.find((p) => p.id === id)?.short ?? id).join(' + ')}`
                    : 'Add Unassigned'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
