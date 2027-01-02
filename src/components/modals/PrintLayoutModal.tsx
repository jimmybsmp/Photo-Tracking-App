import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { FileDown, Grid2X2, LayoutList, Printer, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useTrackerStore } from '@/state/useTrackerStore';
import { useUiStore } from '@/state/ui';
import { useProperties } from '@/components/ui/hooks';
import { propertyStyle } from '@/state/properties';
import {
  effectiveElvisAsset,
  effectiveImageHash,
  slotTemplateKey,
  trackOf,
  type PropertyDef,
  type ShotRow,
} from '@/state/schema';
import { CompositePageFrame, shotOutlineStatus } from '@/components/layout/SlotPagePreview';
import { desktop, isDesktop } from '@/lib/desktop';
import { suggestedFileName } from '@/lib/projectFiles';
import { toast } from '@/lib/toast';
import {
  GRID_PRESETS,
  PAPER_SIZES,
  buildPrintCardItems,
  buildPrintSlots,
  clampInt,
  getPaperDimensionsMm,
  loadPrintSettings,
  paginate,
  printCardDensity,
  savePrintSettings,
  type PageOrientation,
  type PaperSizeId,
  type PrintCardItem,
  type PrintLayoutSettings,
} from '@/lib/printLayout';

const PAGE_STYLE_ID = 'phototrack-print-layout-page-rule';

export function PrintLayoutModal({
  initialSide,
  onClose,
}: {
  initialSide?: string | null;
  onClose: () => void;
}) {
  const doc = useTrackerStore((s) => s.doc);
  const selectedRowIds = useTrackerStore(useShallow((s) => s.selectedRowIds));
  const retoucherFilter = useTrackerStore((s) => s.filters.retoucher);
  const activePropertyId = useUiStore((s) => s.activePropertyId);
  const properties = useProperties();

  const [propId, setPropId] = useState<string>(() => {
    const preferred = initialSide ?? activePropertyId;
    if (preferred && properties.some((p) => p.id === preferred)) return preferred;
    return properties[0]?.id ?? 'mag';
  });
  const [settings, setSettings] = useState<PrintLayoutSettings>(() => loadPrintSettings());
  const [onlySelected, setOnlySelected] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const prop = properties.find((p) => p.id === propId) ?? properties[0];

  const updateSettings = (patch: Partial<PrintLayoutSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      savePrintSettings(next);
      return next;
    });
  };

  const { widthMm, heightMm } = getPaperDimensionsMm(settings.paper, settings.orientation);

  // Inject dynamic @page paper size/orientation and toggle body print mode while this composer is open.
  useEffect(() => {
    document.body.classList.add('pl-printing-active');
    let styleEl = document.getElementById(PAGE_STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = PAGE_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }`;
    return () => {
      document.body.classList.remove('pl-printing-active');
      document.getElementById(PAGE_STYLE_ID)?.remove();
    };
  }, [widthMm, heightMm]);

  // Keyboard shortcuts: Esc closes modal; ⌘P prints.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void handlePrint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, prop?.id, widthMm, heightMm]);

  const selectedSet = useMemo(
    () => (onlySelected && selectedRowIds.length > 0 ? new Set(selectedRowIds) : null),
    [onlySelected, selectedRowIds],
  );

  // Count selected shots belonging to this property so the toggle is honest
  const selectedInPropCount = useMemo(() => {
    if (!prop || selectedRowIds.length === 0) return 0;
    return selectedRowIds.filter((id) => Boolean(doc.rows[id]?.tracks[prop.id]?.on)).length;
  }, [doc.rows, prop, selectedRowIds]);

  const slots = useMemo(
    () =>
      prop
        ? buildPrintSlots(doc, prop.id, {
            includeAlts: settings.includeAlts,
            includeUnplaced: settings.includeUnplaced,
            retoucherFilter,
            onlyRowIds: selectedSet,
          })
        : [],
    [doc, prop, settings.includeAlts, settings.includeUnplaced, retoucherFilter, selectedSet],
  );

  const allItems = useMemo(() => buildPrintCardItems(slots), [slots]);
  const perPageGrid = settings.cols * settings.rows;
  const gridPages = useMemo(() => paginate(allItems, perPageGrid), [allItems, perPageGrid]);
  const rowPages = useMemo(() => paginate(slots, settings.slidesPerPage), [slots, settings.slidesPerPage]);

  const totalPages = settings.mode === 'grid' ? gridPages.length : rowPages.length;
  const totalMains = useMemo(() => slots.reduce((n, s) => n + s.mains.length, 0), [slots]);
  const totalAlts = useMemo(() => slots.reduce((n, s) => n + s.alts.length, 0), [slots]);
  const hasAnyTemplates = useMemo(() => {
    if (!prop) return false;
    return slots.some((s) => {
      if (!s.position) return false;
      const tpl = doc.slotTemplates?.[slotTemplateKey(prop.id, s.position)];
      return Boolean(tpl?.imageHash && doc.assets[tpl.imageHash] && tpl.box);
    });
  }, [slots, doc.slotTemplates, doc.assets, prop]);

  const density = printCardDensity(
    settings.mode === 'grid' ? perPageGrid : settings.slidesPerPage * 3,
  );

  const handlePrint = async () => {
    if (totalPages === 0 || printing) return;
    setPrinting(true);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const bridge = desktop();
      if (bridge) await bridge.print();
      else window.print();
    } finally {
      setPrinting(false);
    }
  };

  const handleExportPdf = async () => {
    const bridge = desktop();
    if (!bridge || totalPages === 0 || exportingPdf) return;
    setExportingPdf(true);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const base = suggestedFileName(doc, '');
      const propTag = prop?.short ? `-${prop.short}` : '';
      const res = await bridge.exportPdf(`${base}${propTag}-Layout`);
      if (res.ok && res.path) {
        toast(`Saved PDF: ${res.path.split('/').pop()}`, 'good', 5000);
      }
    } finally {
      setExportingPdf(false);
    }
  };

  if (!prop) return null;

  const posLabelSingular = prop.positionLabel.replace(/\s*#$/, '') || 'Slide';
  const shootTitle = doc.header.event.trim() || 'Untitled Shoot';
  const dateLabel = doc.header.date.trim() || new Date().toLocaleDateString();

  const sheetCssVars = {
    ...(propertyStyle(prop.color) as CSSProperties),
    '--pl-w-mm': `${widthMm}mm`,
    '--pl-h-mm': `${heightMm}mm`,
    '--pl-aspect': `${widthMm} / ${heightMm}`,
    '--pl-cols': String(settings.cols),
    '--pl-rows': String(settings.rows),
    '--pl-slides-per-page': String(settings.slidesPerPage),
  } as CSSProperties;

  return (
    <div
      className="modal-backdrop pl-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pl-shell" role="dialog" aria-modal="true" aria-label="Print Layout Studio">
        {/* Top bar (hidden when printing) */}
        <header className="pl-topbar no-print">
          <div className="pl-topbar-left">
            <Printer size={16} />
            <h2>Print Layout</h2>
            <span className="pl-summary-pill">
              {allItems.length} photo{allItems.length === 1 ? '' : 's'} ({totalMains} sel
              {settings.includeAlts ? ` · ${totalAlts} alt` : ''}) →{' '}
              <strong>
                {totalPages} page{totalPages === 1 ? '' : 's'}
              </strong>
            </span>
          </div>
          <div className="pl-topbar-actions">
            {isDesktop() && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={totalPages === 0 || exportingPdf}
                onClick={() => void handleExportPdf()}
              >
                <FileDown size={13} />
                <span>{exportingPdf ? 'Saving PDF…' : 'Save PDF…'}</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={totalPages === 0 || printing}
              onClick={() => void handlePrint()}
            >
              <Printer size={13} />
              <span>{printing ? 'Printing…' : `Print ${totalPages} Page${totalPages === 1 ? '' : 's'}…`}</span>
            </button>
            <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)">
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="pl-body">
          {/* Left Controls Rail (hidden when printing) */}
          <aside className="pl-sidebar no-print">
            {/* Property picker */}
            <div className="pl-ctrl-group">
              <label className="pl-ctrl-label">Property</label>
              <div className="pl-prop-pills">
                {properties.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`prop-toggle ${p.id === prop.id ? 'prop-toggle-on' : ''}`}
                    style={propertyStyle(p.color) as CSSProperties}
                    onClick={() => setPropId(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              {selectedInPropCount > 0 && (
                <label className="pl-check-row" style={{ marginTop: 6 }}>
                  <input
                    type="checkbox"
                    checked={onlySelected}
                    onChange={(e) => setOnlySelected(e.target.checked)}
                  />
                  <span>Only selected shots ({selectedInPropCount})</span>
                </label>
              )}
            </div>

            {/* Layout Mode */}
            <div className="pl-ctrl-group">
              <label className="pl-ctrl-label">Layout Style</label>
              <div className="segmented pl-mode-seg">
                <button
                  type="button"
                  className={settings.mode === 'grid' ? 'seg-active' : ''}
                  onClick={() => updateSettings({ mode: 'grid' })}
                  title="Pack a chosen number of images (Selects + Alts) per page"
                >
                  <Grid2X2 size={13} /> Contact Grid
                </button>
                <button
                  type="button"
                  className={settings.mode === 'rows' ? 'seg-active' : ''}
                  onClick={() => updateSettings({ mode: 'rows' })}
                  title="One horizontal band per Slide / Spread with its Alts alongside"
                >
                  <LayoutList size={13} /> {posLabelSingular} Rows
                </button>
              </div>
            </div>

            {/* Images per Page Scaling */}
            {settings.mode === 'grid' ? (
              <div className="pl-ctrl-group">
                <div className="pl-ctrl-head">
                  <label className="pl-ctrl-label">Images per Page</label>
                  <span className="pl-ctrl-readout">
                    <strong>{perPageGrid}</strong> ({settings.cols}×{settings.rows})
                  </span>
                </div>
                <div className="pl-preset-grid">
                  {GRID_PRESETS.map((preset) => {
                    const active = settings.cols === preset.cols && settings.rows === preset.rows;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        className={`pl-preset-btn ${active ? 'is-active' : ''}`}
                        onClick={() => updateSettings({ cols: preset.cols, rows: preset.rows })}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <div className="pl-slider-row">
                  <span>Columns</span>
                  <input
                    type="range"
                    min={1}
                    max={6}
                    step={1}
                    value={settings.cols}
                    onChange={(e) => updateSettings({ cols: clampInt(e.target.value, 1, 6, 4) })}
                    aria-label="Columns per page"
                  />
                  <b>{settings.cols}</b>
                </div>
                <div className="pl-slider-row">
                  <span>Rows</span>
                  <input
                    type="range"
                    min={1}
                    max={6}
                    step={1}
                    value={settings.rows}
                    onChange={(e) => updateSettings({ rows: clampInt(e.target.value, 1, 6, 3) })}
                    aria-label="Rows per page"
                  />
                  <b>{settings.rows}</b>
                </div>
              </div>
            ) : (
              <div className="pl-ctrl-group">
                <div className="pl-ctrl-head">
                  <label className="pl-ctrl-label">{posLabelSingular}s per Page</label>
                  <span className="pl-ctrl-readout">
                    <strong>{settings.slidesPerPage}</strong> / page
                  </span>
                </div>
                <div className="pl-preset-grid">
                  {[2, 3, 4, 5, 6, 8].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`pl-preset-btn ${settings.slidesPerPage === n ? 'is-active' : ''}`}
                      onClick={() => updateSettings({ slidesPerPage: n })}
                    >
                      {n} / pg
                    </button>
                  ))}
                </div>
                <div className="pl-slider-row">
                  <span>Scale</span>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={1}
                    value={settings.slidesPerPage}
                    onChange={(e) => updateSettings({ slidesPerPage: clampInt(e.target.value, 1, 10, 4) })}
                    aria-label="Slides per page"
                  />
                  <b>{settings.slidesPerPage}</b>
                </div>
              </div>
            )}

            {/* Paper & Orientation */}
            <div className="pl-ctrl-group">
              <label className="pl-ctrl-label">Paper &amp; Orientation</label>
              <select
                className="field field-sm"
                value={settings.paper}
                onChange={(e) => updateSettings({ paper: e.target.value as PaperSizeId })}
                aria-label="Paper size"
              >
                {Object.values(PAPER_SIZES).map((spec) => (
                  <option key={spec.id} value={spec.id}>
                    {spec.label}
                  </option>
                ))}
              </select>
              <div className="segmented segmented-sm" style={{ marginTop: 6 }}>
                {(['landscape', 'portrait'] as PageOrientation[]).map((ori) => (
                  <button
                    key={ori}
                    type="button"
                    className={settings.orientation === ori ? 'seg-active' : ''}
                    onClick={() => updateSettings({ orientation: ori })}
                  >
                    {ori === 'landscape' ? 'Landscape' : 'Portrait'}
                  </button>
                ))}
              </div>
            </div>

            {/* Content & Fit Options */}
            <div className="pl-ctrl-group">
              <label className="pl-ctrl-label">Include on Sheet</label>
              <label className="pl-check-row">
                <input
                  type="checkbox"
                  checked={settings.includeAlts}
                  onChange={(e) => updateSettings({ includeAlts: e.target.checked })}
                />
                <span>Include Alt shots</span>
              </label>
              <label className="pl-check-row">
                <input
                  type="checkbox"
                  checked={settings.includeUnplaced}
                  onChange={(e) => updateSettings({ includeUnplaced: e.target.checked })}
                />
                <span>Include unplaced shots</span>
              </label>
              {hasAnyTemplates && (
                <label className="pl-check-row">
                  <input
                    type="checkbox"
                    checked={settings.usePageTemplates}
                    onChange={(e) => updateSettings({ usePageTemplates: e.target.checked })}
                  />
                  <span>Use Page Layout mockups</span>
                </label>
              )}
              <label className="pl-check-row">
                <input
                  type="checkbox"
                  checked={settings.showStatus}
                  onChange={(e) => updateSettings({ showStatus: e.target.checked })}
                />
                <span>Show QC / Final OK status</span>
              </label>
              <label className="pl-check-row">
                <input
                  type="checkbox"
                  checked={settings.showNotes}
                  onChange={(e) => updateSettings({ showNotes: e.target.checked })}
                />
                <span>Show notes / description</span>
              </label>
              <label className="pl-check-row">
                <input
                  type="checkbox"
                  checked={settings.showRetoucher}
                  onChange={(e) => updateSettings({ showRetoucher: e.target.checked })}
                />
                <span>Show retoucher</span>
              </label>
            </div>

            <div className="pl-ctrl-group">
              <label className="pl-ctrl-label">Photo Fit</label>
              <div className="segmented segmented-sm">
                <button
                  type="button"
                  className={settings.photoFit === 'contain' ? 'seg-active' : ''}
                  onClick={() => updateSettings({ photoFit: 'contain' })}
                  title="Show the entire uncropped frame inside each box"
                >
                  Full Frame
                </button>
                <button
                  type="button"
                  className={settings.photoFit === 'cover' ? 'seg-active' : ''}
                  onClick={() => updateSettings({ photoFit: 'cover' })}
                  title="Fill each box cleanly (aspect ratio locked)"
                >
                  Fill Box
                </button>
              </div>
            </div>
          </aside>

          {/* Right Live Preview & Exact Print Output */}
          <div className="pl-preview-scroll">
            {totalPages === 0 ? (
              <div className="pl-empty no-print">
                <p>
                  <strong>No shots to print in {prop.name}.</strong>
                </p>
                <p className="muted small">
                  {!settings.includeUnplaced
                    ? `Assign ${posLabelSingular} numbers to your shots or check “Include unplaced shots” on the left.`
                    : `Add shots to ${prop.name} or switch properties on the left.`}
                </p>
              </div>
            ) : (
              <div
                className={`pl-sheets-container pl-ori-${settings.orientation} pl-density-${density}`}
                style={sheetCssVars}
              >
                {settings.mode === 'grid'
                  ? gridPages.map((pageItems, pageIdx) => (
                      <section key={`grid-${pageIdx}`} className="pl-sheet">
                        <header className="pl-sheet-head">
                          <div className="pl-sheet-head-left">
                            <span className="pl-sheet-prop-badge">{prop.name}</span>
                            <strong className="pl-sheet-title">{shootTitle}</strong>
                            <span className="pl-sheet-meta">
                              {dateLabel} · {allItems.length} photo{allItems.length === 1 ? '' : 's'} ({totalMains} sel
                              {settings.includeAlts ? `, ${totalAlts} alt` : ''})
                            </span>
                          </div>
                          <span className="pl-sheet-page-num">
                            Page {pageIdx + 1} of {totalPages}
                          </span>
                        </header>

                        <div className="pl-grid-body">
                          {pageItems.map((item) => {
                            const row = doc.rows[item.rowId];
                            if (!row) return null;
                            return (
                              <PrintShotCard
                                key={item.rowId}
                                row={row}
                                item={item}
                                prop={prop}
                                posLabelSingular={posLabelSingular}
                                settings={settings}
                                assets={doc.assets}
                                slotTemplates={doc.slotTemplates}
                              />
                            );
                          })}
                        </div>
                      </section>
                    ))
                  : rowPages.map((pageSlots, pageIdx) => (
                      <section key={`rows-${pageIdx}`} className="pl-sheet">
                        <header className="pl-sheet-head">
                          <div className="pl-sheet-head-left">
                            <span className="pl-sheet-prop-badge">{prop.name}</span>
                            <strong className="pl-sheet-title">{shootTitle}</strong>
                            <span className="pl-sheet-meta">
                              {dateLabel} · {slots.length} {posLabelSingular.toLowerCase()}
                              {slots.length === 1 ? '' : 's'} ({totalMains} sel
                              {settings.includeAlts ? `, ${totalAlts} alt` : ''})
                            </span>
                          </div>
                          <span className="pl-sheet-page-num">
                            Page {pageIdx + 1} of {totalPages}
                          </span>
                        </header>

                        <div className="pl-rows-body">
                          {pageSlots.map((slot) => {
                            const slotKey = slot.position || '__unplaced__';
                            const mainItems: PrintCardItem[] = slot.mains.map((rowId, i) => ({
                              rowId,
                              position: slot.position,
                              role: 'main',
                              roleIndex: i + 1,
                              siblingCount: slot.mains.length,
                            }));
                            const altItems: PrintCardItem[] = slot.alts.map((rowId, i) => ({
                              rowId,
                              position: slot.position,
                              role: 'alt',
                              roleIndex: i + 1,
                              siblingCount: slot.alts.length,
                            }));
                            return (
                              <div key={slotKey} className="pl-slot-row">
                                <div className="pl-slot-row-label">
                                  <span className="pl-slot-row-kind">
                                    {slot.position ? posLabelSingular : 'Unplaced'}
                                  </span>
                                  <strong className="pl-slot-row-num">{slot.position || '—'}</strong>
                                  <span className="pl-slot-row-counts">
                                    {slot.mains.length} sel
                                    {settings.includeAlts ? ` · ${slot.alts.length} alt` : ''}
                                  </span>
                                </div>
                                <div className="pl-slot-row-cards">
                                  {[...mainItems, ...altItems].map((item) => {
                                    const row = doc.rows[item.rowId];
                                    if (!row) return null;
                                    return (
                                      <PrintShotCard
                                        key={item.rowId}
                                        row={row}
                                        item={item}
                                        prop={prop}
                                        posLabelSingular={posLabelSingular}
                                        settings={settings}
                                        assets={doc.assets}
                                        slotTemplates={doc.slotTemplates}
                                        compactSlotTag
                                      />
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function PrintShotCard({
  row,
  item,
  prop,
  posLabelSingular,
  settings,
  assets,
  slotTemplates,
  compactSlotTag = false,
}: {
  row: ShotRow;
  item: PrintCardItem;
  prop: PropertyDef;
  posLabelSingular: string;
  settings: PrintLayoutSettings;
  assets: ReturnType<typeof useTrackerStore.getState>['doc']['assets'];
  slotTemplates: ReturnType<typeof useTrackerStore.getState>['doc']['slotTemplates'];
  compactSlotTag?: boolean;
}) {
  const track = trackOf(row, prop.id);
  const hash = effectiveImageHash(row, prop.id);
  const asset = hash ? assets[hash] : undefined;
  const url = asset ? asset.reviewUrl || asset.thumbUrl : undefined;
  const elvis = effectiveElvisAsset(row, prop.id);
  const shotLabel = row.shotNum.trim() || elvis.name || asset?.fileName || 'Untitled';
  const outline = shotOutlineStatus(row, prop.id);

  const tpl =
    settings.usePageTemplates && item.position
      ? slotTemplates?.[slotTemplateKey(prop.id, item.position)]
      : undefined;
  const bgAsset = tpl?.imageHash ? assets[tpl.imageHash] : undefined;
  const showComposite = Boolean(bgAsset && tpl?.box);

  const roleText =
    item.role === 'main'
      ? item.siblingCount > 1
        ? `SELECT ${item.roleIndex}`
        : 'SELECT'
      : item.siblingCount > 1
        ? `ALT ${item.roleIndex}`
        : 'ALT';

  const posText = item.position ? `${posLabelSingular} ${item.position}` : 'Unplaced';

  return (
    <article
      className={`pl-card pl-card-${item.role} ${settings.showStatus && outline.id !== 'none' ? `pl-card-status-${outline.id}` : ''}`}
    >
      <div className="pl-card-head">
        {!compactSlotTag && <span className="pl-card-pos">{posText}</span>}
        <span className={`pl-card-role pl-card-role-${item.role}`}>{roleText}</span>
        {settings.showStatus && outline.id !== 'none' && (
          <span className={`pl-card-status pl-status-${outline.id}`}>{outline.label}</span>
        )}
      </div>

      <div className="pl-card-media">
        {showComposite && bgAsset && tpl?.box ? (
          <CompositePageFrame
            bgAsset={bgAsset}
            box={tpl.box}
            layerMode={tpl.layerMode}
            shotUrl={url}
            shotAsset={asset}
            crop={track.crop}
            editing={false}
            highResBg
            className="pl-comp-frame"
          />
        ) : url ? (
          <img
            src={url}
            alt={shotLabel}
            className={`pl-card-img pl-fit-${settings.photoFit}`}
            style={
              settings.photoFit === 'cover' && track.crop
                ? { objectPosition: `${track.crop.x}% ${track.crop.y}%` }
                : undefined
            }
          />
        ) : (
          <div className="pl-card-empty">No photo</div>
        )}
      </div>

      <div className="pl-card-foot">
        <div className="pl-card-shot-row">
          <strong className="pl-card-shotnum" title={shotLabel}>
            {shotLabel}
          </strong>
          {settings.showRetoucher && track.retoucher.trim() && (
            <span className="pl-card-retoucher">{track.retoucher.trim()}</span>
          )}
        </div>
        {settings.showNotes && row.notes.trim() && (
          <div className="pl-card-notes" title={row.notes.trim()}>
            {row.notes.trim()}
          </div>
        )}
      </div>
    </article>
  );
}
