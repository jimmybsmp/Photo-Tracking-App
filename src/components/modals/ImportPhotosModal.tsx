import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { propertyStyle } from '@/state/properties';
import { trackOf, type ShotType } from '@/state/schema';
import { useProperties } from '@/components/ui/hooks';
import { useFileImport } from '@/components/grid/useFileImport';
import { extractShotNumber } from '@/lib/images';

/**
 * Global host for:
 * 1. The Property Assignment Prompt Modal when photos are dragged into the app or chosen via "Add Photos…".
 * 2. The immediate file picker when duplicating a slide/shot as an Alt ("Duplicate as Alt").
 */
export function ImportPhotosModal() {
  const pending = useUiStore((s) => s.pendingPhotoImport);
  const closePrompt = useUiStore((s) => s.closePhotoImportPrompt);
  const pendingAltRowId = useUiStore((s) => s.pendingAltPhotoRowId);
  const requestAltPhotoPicker = useUiStore((s) => s.requestAltPhotoPicker);
  const activePropertyId = useUiStore((s) => s.activePropertyId);
  const properties = useProperties();
  const doc = useTrackerStore((s) => s.doc);
  const openRow = useTrackerStore((s) => s.openRow);
  const { importFiles, importInto, progress } = useFileImport();

  const altFileInputRef = useRef<HTMLInputElement>(null);
  const targetAltRowRef = useRef<string | null>(null);

  // When duplicateAndPickPhoto sets pendingAltPhotoRowId, open the native file picker immediately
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
  const [selectType, setSelectType] = useState<'main' | 'alt'>('main');
  const [position, setPosition] = useState<string>('');
  const [shotType, setShotType] = useState<ShotType>('unassigned');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Initialize modal fields whenever a new batch of files is dropped/selected
  useEffect(() => {
    if (!pending) {
      setSubmitting(false);
      return;
    }
    const validDefaults = pending.defaultPropIds.filter((id) => properties.some((p) => p.id === id));
    if (validDefaults.length > 0) {
      setSelectedPropIds(validDefaults);
    } else if (activePropertyId && properties.some((p) => p.id === activePropertyId)) {
      setSelectedPropIds([activePropertyId]);
    } else if (properties[0]) {
      setSelectedPropIds([properties[0].id]);
    } else {
      setSelectedPropIds([]);
    }
    setSelectType(pending.defaultSelectType);
    setPosition(pending.defaultPosition);
    setShotType('unassigned');
    setNotes('');
    setSubmitting(false);
  }, [pending, activePropertyId, properties]);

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
  const posLabel = primaryPropDef ? primaryPropDef.positionLabel.replace(/\s*#$/, '') : 'Slide / Spread';

  const toggleProp = (propId: string) => {
    setSelectedPropIds((prev) =>
      prev.includes(propId) ? prev.filter((id) => id !== propId) : [...prev, propId],
    );
  };

  const handleConfirm = async () => {
    if (!pending || submitting) return;
    setSubmitting(true);
    try {
      const createdIds = await importFiles(pending.files, {
        propIds: selectedPropIds,
        selectType,
        position: position.trim(),
        shotType,
        notes: notes.trim(),
      });
      if (createdIds && createdIds.length === 1) {
        openRow(createdIds[0]);
      }
      closePrompt();
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!pending) return undefined;
    const onKey = (e: KeyboardEvent) => {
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
            void importInto(rowId, file);
          }
          e.target.value = '';
        }}
      />

      {pending && (
        <div
          className="modal-backdrop no-print"
          onClick={() => !submitting && closePrompt()}
        >
          <div
            className="modal import-photos-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-photos-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h2 id="import-photos-title">
                  Import {pending.files.length} Photo{pending.files.length === 1 ? '' : 's'}
                </h2>
                <p className="muted small">
                  Choose which property and slot {pending.files.length === 1 ? 'this photo belongs' : 'these photos belong'} to.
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
              <div className="import-files-summary">
                {pending.files.slice(0, 6).map((f, i) => (
                  <span key={`${f.name}-${i}`} className="import-file-chip" title={f.name}>
                    <strong>{extractShotNumber(f.name) || f.name}</strong>
                    <span className="muted">{f.name}</span>
                  </span>
                ))}
                {pending.files.length > 6 && (
                  <span className="import-file-more muted small">
                    +{pending.files.length - 6} more
                  </span>
                )}
              </div>

              <div className="field-label">
                <span>Property (Runs In)</span>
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
                    className={`btn btn-sm ${selectedPropIds.length === 0 ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setSelectedPropIds([])}
                    title="Import without assigning to any property yet"
                  >
                    No Property
                  </button>
                </div>
              </div>

              {selectedPropIds.length > 0 && (
                <div className="form-grid import-form-grid">
                  <div className="field-label">
                    <span>Role in Property</span>
                    <div className="segmented segmented-sm">
                      <button
                        type="button"
                        className={selectType === 'main' ? 'seg-active' : ''}
                        onClick={() => setSelectType('main')}
                      >
                        Main Select
                      </button>
                      <button
                        type="button"
                        className={selectType === 'alt' ? 'seg-active' : ''}
                        onClick={() => setSelectType('alt')}
                      >
                        Alt Shot
                      </button>
                    </div>
                  </div>

                  <label className="field-label">
                    <span>{posLabel} # / Name (optional)</span>
                    <input
                      className="field"
                      list="import-slot-positions"
                      value={position}
                      onChange={(e) => setPosition(e.target.value)}
                      placeholder={`e.g. 1, Cover, or Patrons Group 1`}
                    />
                    <datalist id="import-slot-positions">
                      {existingPositions.map((pos) => (
                        <option key={pos} value={pos} />
                      ))}
                    </datalist>
                  </label>
                </div>
              )}

              <div className="form-grid import-form-grid">
                <div className="field-label">
                  <span>Shot Type (optional)</span>
                  <div className="segmented segmented-sm">
                    {(['unassigned', 'closeup', 'longshot'] as ShotType[]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={shotType === t ? 'seg-active' : ''}
                        onClick={() => setShotType(t)}
                      >
                        {t === 'unassigned' ? '—' : t === 'closeup' ? 'Close-up' : 'Longshot'}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="field-label">
                  <span>Description / Notes (optional)</span>
                  <input
                    className="field"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="What the shot is…"
                  />
                </label>
              </div>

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
                    ? `Import into ${selectedPropIds.map((id) => properties.find((p) => p.id === id)?.short ?? id).join(' + ')}`
                    : 'Import Unassigned'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
