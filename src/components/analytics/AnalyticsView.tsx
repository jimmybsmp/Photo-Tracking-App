import { useMemo, useRef, useState } from 'react';
import {
  analyzeDocument,
  CATEGORY_BY_ID,
  decryptAnalyticsSnapshot,
  encryptAnalyticsSnapshot,
  isAnalyticsSnapshot,
  isEncryptedAnalyticsEnvelope,
  RETOUCH_CATEGORIES,
  type AnalyticsSnapshot,
  type EncryptedAnalyticsEnvelope,
  type RetouchCategoryId,
} from '@/lib/analytics';
import { printAction } from '@/lib/fileActions';
import { parseProjectBytes } from '@/lib/projectFiles';
import { toast } from '@/lib/toast';
import { useProperties, useRetouchers, useIdentity } from '@/components/ui/hooks';
import { useUiStore } from '@/state/ui';
import { useTrackerStore } from '@/state/useTrackerStore';
import type { Side } from '@/state/schema';

export function AnalyticsView() {
  const doc = useTrackerStore((s) => s.doc);
  const openRow = useTrackerStore((s) => s.openRow);
  const addWatchlistRule = useTrackerStore((s) => s.addWatchlistRule);
  const removeWatchlistRule = useTrackerStore((s) => s.removeWatchlistRule);
  const openQcMarkup = useUiStore((s) => s.openQcMarkup);

  const properties = useProperties();
  const retouchers = useRetouchers();
  const identity = useIdentity();

  const [propFilter, setPropFilter] = useState<'all' | Side>('all');
  const [retoucherFilter, setRetoucherFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'qc' | 'office' | 'concern'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | RetouchCategoryId>('all');

  // Local checklist state so retouchers can tick items off during pre-QC review
  const [checkedWatchlistIds, setCheckedWatchlistIds] = useState<Record<string, boolean>>({});
  const [newRuleText, setNewRuleText] = useState('');

  // Multi-shoot comparison snapshots loaded from past .phototrack or .ptanalytics files
  const [comparedSnapshots, setComparedSnapshots] = useState<AnalyticsSnapshot[]>([]);
  // Optional: inspect a loaded external snapshot as the primary view
  const [inspectedSnapshotId, setInspectedSnapshotId] = useState<string | 'current'>('current');

  // Modals for Encrypted Export & Encrypted Import Unlock
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportPass, setExportPass] = useState('');
  const [exportPassConfirm, setExportPassConfirm] = useState('');
  const [exportError, setExportError] = useState('');

  const [pendingEncrypted, setPendingEncrypted] = useState<{
    fileName: string;
    envelope: EncryptedAnalyticsEnvelope;
  } | null>(null);
  const [unlockPass, setUnlockPass] = useState('');
  const [unlockError, setUnlockError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const liveSnapshot = useMemo(
    () =>
      analyzeDocument(doc, {
        property: propFilter,
        retoucher:
          retoucherFilter === 'mine' ? identity?.name?.trim() || 'all' : retoucherFilter,
        source: sourceFilter,
        category: categoryFilter,
      }),
    [doc, propFilter, retoucherFilter, sourceFilter, categoryFilter, identity?.name],
  );

  // Baseline unfiltered snapshot of current project for multi-shoot comparison
  const baselineCurrentSnapshot = useMemo(() => analyzeDocument(doc), [doc]);

  const activeSnapshot: AnalyticsSnapshot = useMemo(() => {
    if (inspectedSnapshotId === 'current') return liveSnapshot;
    return comparedSnapshots.find((s) => s.id === inspectedSnapshotId) ?? liveSnapshot;
  }, [inspectedSnapshotId, liveSnapshot, comparedSnapshots]);

  const isInspectingExternal = inspectedSnapshotId !== 'current' && activeSnapshot !== liveSnapshot;

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        // First check if it's a JSON .ptanalytics or snapshot file
        let parsedJson: unknown = null;
        try {
          const text = new TextDecoder().decode(bytes);
          if (text.trim().startsWith('{')) {
            parsedJson = JSON.parse(text);
          }
        } catch {
          // Might be a compressed .phototrack file; fall through to parseProjectBytes
        }

        if (isEncryptedAnalyticsEnvelope(parsedJson)) {
          setPendingEncrypted({ fileName: file.name, envelope: parsedJson });
          setUnlockPass('');
          setUnlockError('');
          continue;
        }

        if (isAnalyticsSnapshot(parsedJson)) {
          const snap = { ...parsedJson, id: `${parsedJson.shootName}-${file.name}-${Date.now()}` };
          setComparedSnapshots((prev) => [...prev, snap]);
          toast(`Loaded analytics snapshot "${snap.shootName}" for comparison.`, 'good');
          continue;
        }

        // Otherwise parse as a full .phototrack / .json project file
        const loadedDoc = await parseProjectBytes(bytes);
        const snap = analyzeDocument(loadedDoc);
        const namedSnap: AnalyticsSnapshot = {
          ...snap,
          id: `${loadedDoc.header.event || file.name}-${Date.now()}`,
          shootName: loadedDoc.header.event.trim() || file.name.replace(/\.(phototrack|json)$/i, ''),
        };
        setComparedSnapshots((prev) => [...prev, namedSnap]);
        toast(`Analyzed "${namedSnap.shootName}" (${namedSnap.totalShots} shots) for comparison.`, 'good');
      } catch (err) {
        toast(
          err instanceof Error ? err.message : `Could not load ${file.name} for analysis.`,
          'bad',
        );
      }
    }
  };

  const handleExportEncrypted = () => {
    setExportError('');
    if (exportPass.length < 4) {
      setExportError('Choose a passphrase of at least 4 characters.');
      return;
    }
    if (exportPass !== exportPassConfirm) {
      setExportError('Passphrases do not match.');
      return;
    }
    try {
      const json = encryptAnalyticsSnapshot(activeSnapshot, exportPass);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const safeName = (activeSnapshot.shootName || 'Shoot')
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName || 'Shoot'}-Analytics.ptanalytics`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExportModalOpen(false);
      setExportPass('');
      setExportPassConfirm('');
      toast('Exported encrypted .ptanalytics report (protected by your passphrase).', 'good');
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Encryption failed.');
    }
  };

  const handleUnlockEncrypted = () => {
    if (!pendingEncrypted) return;
    setUnlockError('');
    try {
      const snap = decryptAnalyticsSnapshot(pendingEncrypted.envelope, unlockPass);
      const withId: AnalyticsSnapshot = {
        ...snap,
        id: `${snap.shootName}-${pendingEncrypted.fileName}-${Date.now()}`,
      };
      setComparedSnapshots((prev) => [...prev, withId]);
      setInspectedSnapshotId(withId.id);
      setPendingEncrypted(null);
      setUnlockPass('');
      toast(`Unlocked "${withId.shootName}" analytics report.`, 'good');
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : 'Incorrect passphrase.');
    }
  };

  const allComparisonShoots = useMemo(
    () => [baselineCurrentSnapshot, ...comparedSnapshots],
    [baselineCurrentSnapshot, comparedSnapshots],
  );

  const hasFilters =
    propFilter !== 'all' ||
    retoucherFilter !== 'all' ||
    sourceFilter !== 'all' ||
    categoryFilter !== 'all';

  return (
    <div className="analytics-scroll">
      <div className="analytics-page">
        {/* Top Control & Scope Bar */}
        <div className="analytics-toolbar no-print">
          <div className="analytics-toolbar-left">
            <div className="analytics-title-group">
              <h1>QC &amp; Retouching Analytics</h1>
              <span className="muted small">
                {activeSnapshot.shootName}
                {activeSnapshot.shootDate ? ` · ${activeSnapshot.shootDate}` : ''}
                {isInspectingExternal ? ' · Viewing Loaded Report' : ' · 100% Offline Analysis'}
              </span>
            </div>

            {comparedSnapshots.length > 0 && (
              <label className="filter">
                <span>Report</span>
                <select
                  value={inspectedSnapshotId}
                  onChange={(e) => setInspectedSnapshotId(e.target.value)}
                >
                  <option value="current">Current project ({baselineCurrentSnapshot.shootName})</option>
                  {comparedSnapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      Loaded: {s.shootName} ({s.totalPlacements} placements)
                    </option>
                  ))}
                </select>
              </label>
            )}

            {!isInspectingExternal && (
              <>
                <label className="filter">
                  <span>Property</span>
                  <select value={propFilter} onChange={(e) => setPropFilter(e.target.value)}>
                    <option value="all">All properties</option>
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="filter">
                  <span>Retoucher</span>
                  <select value={retoucherFilter} onChange={(e) => setRetoucherFilter(e.target.value)}>
                    <option value="all">All retouchers</option>
                    {identity?.name && (
                      <option value="mine">My assigned shots ({identity.name})</option>
                    )}
                    <option value="unassigned">Unassigned</option>
                    {retouchers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="filter">
                  <span>Feedback source</span>
                  <select
                    value={sourceFilter}
                    onChange={(e) =>
                      setSourceFilter(e.target.value as 'all' | 'qc' | 'office' | 'concern')
                    }
                  >
                    <option value="all">All rejects &amp; concerns</option>
                    <option value="qc">QC rejects &amp; markup pins</option>
                    <option value="office">Office rejects</option>
                    <option value="concern">Executive concerns</option>
                  </select>
                </label>

                {hasFilters && (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setPropFilter('all');
                      setRetoucherFilter('all');
                      setSourceFilter('all');
                      setCategoryFilter('all');
                    }}
                  >
                    Reset filters
                  </button>
                )}
              </>
            )}
          </div>

          <div className="analytics-toolbar-right">
            <button
              className="btn"
              onClick={() => fileInputRef.current?.click()}
              title="Load past .phototrack project files or encrypted .ptanalytics reports to compare trends or inspect"
            >
              + Load Shoot / Report…
            </button>
            <button
              className="btn"
              onClick={() => {
                setExportError('');
                setExportPass('');
                setExportPassConfirm('');
                setExportModalOpen(true);
              }}
              title="Export an AES/SHA-256 passphrase-encrypted .ptanalytics file readable only with your password"
            >
              Export Encrypted Report…
            </button>
            <button
              className="btn btn-primary"
              onClick={printAction}
              title="Print the Pre-QC Retoucher Watchlist and QC Analytics summary"
            >
              Print Watchlist &amp; Report
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".phototrack,.json,.ptanalytics"
          multiple
          hidden
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Print-only Header */}
        <div className="analytics-print-head print-only">
          <h1>
            {activeSnapshot.shootName} — Pre-QC Retoucher Watchlist &amp; Rejection Analysis
          </h1>
          <p>
            Prepared {new Date(activeSnapshot.exportedAt).toLocaleDateString()} ·{' '}
            {activeSnapshot.totalPlacements} placements · First-pass QC rate:{' '}
            {activeSnapshot.firstPassRate}% · Total reject rounds: {activeSnapshot.totalRejectRounds}
          </p>
        </div>

        {/* 4-Column KPI Summary Strip */}
        <section className="analytics-kpi-grid">
          <div className="analytics-kpi-card">
            <span className="analytics-kpi-label">First-Pass QC Rate</span>
            <div className="analytics-kpi-value-row">
              <strong
                className={`analytics-kpi-num ${
                  activeSnapshot.firstPassRate >= 80
                    ? 'analytics-num-good'
                    : activeSnapshot.firstPassRate >= 50
                      ? 'analytics-num-warn'
                      : 'analytics-num-bad'
                }`}
              >
                {activeSnapshot.firstPassRate}%
              </strong>
              <span className="muted small">
                {activeSnapshot.firstPassCount} of {activeSnapshot.evaluatedPlacements} evaluated passed first try
              </span>
            </div>
          </div>

          <div className="analytics-kpi-card">
            <span className="analytics-kpi-label">Rejected Placements &amp; Rounds</span>
            <div className="analytics-kpi-value-row">
              <strong className="analytics-kpi-num">
                {activeSnapshot.rejectedPlacements}{' '}
                <span className="analytics-kpi-sub">({activeSnapshot.rejectRate}%)</span>
              </strong>
              <span className="muted small">
                {activeSnapshot.totalRejectRounds} total reject{' '}
                {activeSnapshot.totalRejectRounds === 1 ? 'round' : 'rounds'} ·{' '}
                {activeSnapshot.avgRoundsPerRejected}× avg per rejected shot
              </span>
            </div>
          </div>

          <div className="analytics-kpi-card">
            <span className="analytics-kpi-label">Back-and-Forth (2+ Bounces)</span>
            <div className="analytics-kpi-value-row">
              <strong
                className={`analytics-kpi-num ${
                  activeSnapshot.multiBouncePlacements > 0 ? 'analytics-num-bad' : 'analytics-num-good'
                }`}
              >
                {activeSnapshot.multiBouncePlacements}
              </strong>
              <span className="muted small">
                {activeSnapshot.multiBouncePlacements === 1 ? 'placement' : 'placements'} rejected 2 or more times (
                {activeSnapshot.multiBounceRate}%)
              </span>
            </div>
          </div>

          <div className="analytics-kpi-card">
            <span className="analytics-kpi-label">Top Recurring Issue</span>
            <div className="analytics-kpi-value-row">
              <strong className="analytics-kpi-num analytics-kpi-text">
                {activeSnapshot.categories[0]?.shortLabel ?? 'No rejects logged'}
              </strong>
              <span className="muted small">
                {activeSnapshot.totalFeedbackPoints} total feedback{' '}
                {activeSnapshot.totalFeedbackPoints === 1 ? 'point' : 'points'} (
                {activeSnapshot.totalMarkupPins} markup pins)
              </span>
            </div>
          </div>
        </section>

        {/* Printable Pre-QC Retoucher Watchlist */}
        <section className="panel analytics-watchlist-panel">
          <div className="panel-head">
            <div>
              <h2>Pre-QC Retoucher Watchlist Checklist</h2>
              <p className="muted small">
                Built automatically from your most frequent rejection points plus pinned studio standards. Check items off before marking a shot Retouched or Ready for Re-QC.
              </p>
            </div>
            <button className="btn btn-sm no-print" onClick={printAction}>
              Print Watchlist
            </button>
          </div>

          {activeSnapshot.watchlist.length === 0 ? (
            <p className="muted small">
              No recurring rejection patterns yet — add custom Pre-QC checklist items below or log QC markup points on shots to populate this watchlist automatically.
            </p>
          ) : (
            <ul className="watchlist-grid">
              {activeSnapshot.watchlist.map((item, idx) => {
                const checked = Boolean(checkedWatchlistIds[item.id]);
                const catDef = item.category ? CATEGORY_BY_ID[item.category] : null;
                return (
                  <li
                    key={item.id}
                    className={`watchlist-item ${checked ? 'watchlist-item-checked' : ''}`}
                    onClick={() =>
                      setCheckedWatchlistIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                  >
                    <span className="watchlist-check" aria-hidden="true">
                      {checked ? '✓' : ''}
                    </span>
                    <div className="watchlist-body">
                      <div className="watchlist-top">
                        <span className="watchlist-index">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        <strong>{item.title}</strong>
                        {catDef && (
                          <span
                            className="watchlist-cat-label"
                            style={{ color: catDef.color }}
                          >
                            · {catDef.shortLabel}
                          </span>
                        )}
                        {item.kind === 'custom' && !isInspectingExternal && (
                          <button
                            className="btn-link watchlist-remove no-print"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeWatchlistRule(item.title);
                            }}
                            title="Remove custom rule"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <p className="watchlist-detail">{item.detail}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {!isInspectingExternal && (
            <form
              className="watchlist-add-form no-print"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newRuleText.trim()) return;
                addWatchlistRule(newRuleText.trim());
                setNewRuleText('');
                toast('Added rule to Pre-QC Retoucher Watchlist', 'good');
              }}
            >
              <input
                type="text"
                className="cell"
                placeholder="Add a permanent studio Pre-QC check rule (e.g. Always inspect collar & hair cutout edges at 200% zoom)…"
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
              />
              <button type="submit" className="btn" disabled={!newRuleText.trim()}>
                + Pin Watchlist Rule
              </button>
            </form>
          )}
        </section>

        {/* 2-Column Split: Issue Categories & Recurring Phrases */}
        <div className="analytics-two-col">
          {/* Left: Issue Category Breakdown */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Recurring Rejection Categories</h2>
                <p className="muted small">
                  Click any category to filter the shots and notes below.
                </p>
              </div>
              {categoryFilter !== 'all' && (
                <button
                  className="btn btn-sm no-print"
                  onClick={() => setCategoryFilter('all')}
                >
                  Show all categories
                </button>
              )}
            </div>

            {activeSnapshot.categories.length === 0 ? (
              <p className="muted small">No rejection notes or markup pins recorded yet.</p>
            ) : (
              <div className="analytics-cat-list">
                {activeSnapshot.categories.map((cat) => {
                  const isSelected = categoryFilter === cat.id;
                  return (
                    <div
                      key={cat.id}
                      className={`analytics-cat-row ${isSelected ? 'analytics-cat-row-active' : ''}`}
                      onClick={() =>
                        !isInspectingExternal &&
                        setCategoryFilter((prev) => (prev === cat.id ? 'all' : cat.id))
                      }
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (!isInspectingExternal) {
                            setCategoryFilter((prev) => (prev === cat.id ? 'all' : cat.id));
                          }
                        }
                      }}
                    >
                      <div className="analytics-cat-head">
                        <span className="analytics-cat-name">
                          <span
                            className="analytics-cat-swatch"
                            style={{ background: cat.color }}
                          />
                          <strong>{cat.label}</strong>
                        </span>
                        <span className="analytics-cat-metrics">
                          <b>{cat.count}</b> {cat.count === 1 ? 'point' : 'points'} ({cat.sharePct}%) ·{' '}
                          {cat.shotCount} {cat.shotCount === 1 ? 'shot' : 'shots'}
                        </span>
                      </div>
                      <div className="analytics-bar-track">
                        <div
                          className="analytics-bar-fill"
                          style={{
                            width: `${Math.max(4, cat.sharePct)}%`,
                            background: cat.color,
                          }}
                        />
                      </div>
                      {cat.sampleNotes.length > 0 && (
                        <div className="analytics-cat-samples">
                          Examples: &ldquo;{cat.sampleNotes.slice(0, 3).join('” · “')}&rdquo;
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right: Exact Recurring Phrases & Callouts */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Repeated Phrases &amp; Specific Callouts</h2>
                <p className="muted small">
                  Exact phrases that come up repeatedly in QC markup notes, office rejects, and concerns.
                </p>
              </div>
            </div>

            {activeSnapshot.phrases.length === 0 ? (
              <p className="muted small">
                Once QC reject notes or markup pins are added, recurring phrases will be ranked here.
              </p>
            ) : (
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Recurring Phrase / Callout</th>
                    <th>Category</th>
                    <th className="num-col">Count</th>
                    <th>Affected Shots</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSnapshot.phrases.map((p) => {
                    const catDef = CATEGORY_BY_ID[p.category];
                    return (
                      <tr key={p.phrase}>
                        <td className="analytics-phrase-cell">
                          <strong>&ldquo;{p.phrase}&rdquo;</strong>
                        </td>
                        <td>
                          <span style={{ color: catDef.color }}>{catDef.shortLabel}</span>
                        </td>
                        <td className="num-col">
                          <b>{p.count}×</b>
                        </td>
                        <td>
                          <div className="analytics-shot-links">
                            {p.shotRefs.slice(0, 5).map((ref) => (
                              <button
                                key={`${ref.rowId}-${ref.side}`}
                                className="analytics-shot-btn"
                                disabled={isInspectingExternal}
                                onClick={() => openQcMarkup(ref.rowId, ref.side)}
                                title={
                                  isInspectingExternal
                                    ? `${ref.shotNum} (${ref.propShort})`
                                    : `Open Shot ${ref.shotNum} (${ref.propShort}) in QC Light-Booth`
                                }
                              >
                                {ref.shotNum} · {ref.propShort}
                              </button>
                            ))}
                            {p.shotRefs.length > 5 && (
                              <span className="muted small">+{p.shotRefs.length - 5} more</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>

        {/* High-Bounce ("Back-and-Forth") Shots Table */}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Back-and-Forth Shots &amp; Rejection Round Log</h2>
              <p className="muted small">
                Every placement that was rejected or flagged, ranked by total back-and-forth rounds (preserved even after final approval).
              </p>
            </div>
            <span className="muted small">
              {activeSnapshot.shotBounces.length}{' '}
              {activeSnapshot.shotBounces.length === 1 ? 'placement' : 'placements'} with feedback
            </span>
          </div>

          {activeSnapshot.shotBounces.length === 0 ? (
            <p className="muted small">
              No shots have been rejected in the current filter scope.
            </p>
          ) : (
            <div className="analytics-table-wrap">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Shot</th>
                    <th>Property &amp; Slot</th>
                    <th>Retoucher</th>
                    <th className="num-col">Bounce Rounds</th>
                    <th>Breakdown</th>
                    <th>Current Status</th>
                    <th>Reject Notes &amp; Round History</th>
                    {!isInspectingExternal && <th className="no-print">Inspect</th>}
                  </tr>
                </thead>
                <tbody>
                  {activeSnapshot.shotBounces.map((item) => (
                    <tr
                      key={`${item.rowId}-${item.side}`}
                      className={
                        item.rounds >= 2
                          ? 'analytics-row-multibounce'
                          : item.isCurrentlyRejected
                            ? 'analytics-row-rejected'
                            : ''
                      }
                    >
                      <td className="mono-cell">
                        <strong>{item.shotNum}</strong>
                      </td>
                      <td>
                        <span style={{ color: item.propColor, fontWeight: 700 }}>
                          {item.propShort}
                        </span>
                        {item.position ? ` · #${item.position}` : ''}
                      </td>
                      <td>{item.retoucher}</td>
                      <td className="num-col">
                        <span
                          className={`analytics-bounce-text ${
                            item.rounds >= 2
                              ? 'analytics-num-bad'
                              : item.rounds === 1
                                ? 'analytics-num-warn'
                                : 'muted'
                          }`}
                        >
                          {item.rounds > 0
                            ? `${item.rounds} ${item.rounds === 1 ? 'round' : 'rounds'}`
                            : 'Concern only'}
                        </span>
                      </td>
                      <td className="muted small mono-cell">
                        {[
                          item.qcRounds > 0 && `${item.qcRounds} QC`,
                          item.officeRounds > 0 && `${item.officeRounds} Office`,
                          item.markupPinCount > 0 && `${item.markupPinCount} pins`,
                          item.concernCount > 0 && `${item.concernCount} concerns`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td>
                        <span
                          className={
                            item.isCurrentlyRejected
                              ? 'analytics-num-bad'
                              : item.isComplete
                                ? 'analytics-num-good'
                                : 'muted'
                          }
                        >
                          {item.statusLabel}
                        </span>
                      </td>
                      <td>
                        <div className="analytics-notes-stack">
                          {item.feedbackNotes.slice(0, 4).map((note, idx) => (
                            <div key={idx} className="analytics-note-line">
                              {note}
                            </div>
                          ))}
                          {item.feedbackNotes.length > 4 && (
                            <div className="muted small">
                              +{item.feedbackNotes.length - 4} more notes
                            </div>
                          )}
                        </div>
                      </td>
                      {!isInspectingExternal && (
                        <td className="no-print">
                          <div className="analytics-row-actions">
                            <button
                              className="btn btn-sm"
                              onClick={() => openQcMarkup(item.rowId, item.side)}
                              title="Open in QC Light-Booth Markup"
                            >
                              QC Markup
                            </button>
                            <button
                              className="btn btn-sm"
                              onClick={() => {
                                const ui = useUiStore.getState();
                                ui.setActivePropertyId(item.side);
                                ui.setFocusedShot({ rowId: item.rowId, side: item.side });
                                openRow(item.rowId);
                              }}
                              title="Open shot in Layout"
                            >
                              Open Shot
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Per-Retoucher Quality & Coaching Breakdown */}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Retoucher Quality &amp; Coaching Breakdown</h2>
              <p className="muted small">
                First-pass approval rates, back-and-forth bounce counts, and top recurring watch-out categories per retoucher.
              </p>
            </div>
          </div>

          {activeSnapshot.retouchers.length === 0 ? (
            <p className="muted small">No placements assigned yet.</p>
          ) : (
            <div className="analytics-table-wrap">
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Retoucher</th>
                    <th className="num-col">Assigned</th>
                    <th className="num-col">First-Pass QC %</th>
                    <th className="num-col">Rejected Shots</th>
                    <th className="num-col">2+ Bounces</th>
                    <th className="num-col">Total Rounds</th>
                    <th className="num-col">Avg Bounces / Reject</th>
                    <th>Primary Watch-Out Categories &amp; Phrases</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSnapshot.retouchers.map((r) => (
                    <tr
                      key={r.retoucher}
                      className="analytics-clickable-row"
                      onClick={() => {
                        if (isInspectingExternal) return;
                        const val = r.retoucher === 'Unassigned' ? 'unassigned' : r.retoucher;
                        setRetoucherFilter((prev) => (prev === val ? 'all' : val));
                      }}
                      title={
                        isInspectingExternal
                          ? r.retoucher
                          : `Click to filter analytics by ${r.retoucher}`
                      }
                    >
                      <td>
                        <strong>{r.retoucher}</strong>
                      </td>
                      <td className="num-col mono-cell">{r.assigned}</td>
                      <td className="num-col mono-cell">
                        <span
                          className={
                            r.firstPassRate >= 80
                              ? 'analytics-num-good'
                              : r.firstPassRate >= 50
                                ? 'analytics-num-warn'
                                : 'analytics-num-bad'
                          }
                        >
                          {r.evaluated > 0 ? `${r.firstPassRate}%` : '—'}
                        </span>{' '}
                        <span className="muted small">
                          ({r.firstPassCount}/{r.evaluated})
                        </span>
                      </td>
                      <td className="num-col mono-cell">{r.rejectedPlacements}</td>
                      <td className="num-col mono-cell">
                        <span className={r.multiBouncePlacements > 0 ? 'analytics-num-bad' : 'muted'}>
                          {r.multiBouncePlacements}
                        </span>
                      </td>
                      <td className="num-col mono-cell">
                        <b>{r.totalRejectRounds}</b>
                      </td>
                      <td className="num-col mono-cell">
                        {r.rejectedPlacements > 0 ? `${r.avgBouncesWhenRejected}×` : '—'}
                      </td>
                      <td>
                        {r.topCategories.length === 0 ? (
                          <span className="muted small">No rejections logged</span>
                        ) : (
                          <div className="analytics-retoucher-cats">
                            {r.topCategories.map((c, idx) => (
                              <span key={c.id}>
                                {idx > 0 && ' · '}
                                <span style={{ color: c.color, fontWeight: 600 }}>
                                  {c.shortLabel}
                                </span>{' '}
                                ({c.count})
                              </span>
                            ))}
                            {r.topPhrases.length > 0 && (
                              <span className="muted small">
                                {' '}
                                — e.g. &ldquo;{r.topPhrases[0].phrase}&rdquo;
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Side-by-Side Trend Comparison Across Multiple Shoots */}
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Side-by-Side Trend Comparison Across Shoots</h2>
              <p className="muted small">
                Load past <code>.phototrack</code> project files or encrypted <code>.ptanalytics</code> reports to see whether rejection rates and recurring issues are improving over time.
              </p>
            </div>
            <div className="row-gap no-print">
              {comparedSnapshots.length > 0 && (
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setComparedSnapshots([]);
                    setInspectedSnapshotId('current');
                  }}
                >
                  Clear loaded shoots
                </button>
              )}
              <button className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
                + Load Past Shoot / Report…
              </button>
            </div>
          </div>

          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Shoot / Report</th>
                  <th className="num-col">Placements</th>
                  <th className="num-col">First-Pass QC %</th>
                  <th className="num-col">Reject Rate %</th>
                  <th className="num-col">2+ Bounces %</th>
                  <th className="num-col">Avg Bounces</th>
                  <th className="num-col">Feedback Points</th>
                  <th>Top 2 Recurring Issues</th>
                  <th className="no-print">Action</th>
                </tr>
              </thead>
              <tbody>
                {allComparisonShoots.map((snap, idx) => {
                  const isCurrent = idx === 0;
                  const isViewing =
                    (isCurrent && inspectedSnapshotId === 'current') ||
                    (!isCurrent && inspectedSnapshotId === snap.id);
                  return (
                    <tr
                      key={snap.id}
                      className={isViewing ? 'analytics-row-selected' : ''}
                    >
                      <td>
                        <strong>{snap.shootName}</strong>
                        {isCurrent && <span className="muted small"> · Current Project</span>}
                        {snap.shootDate && <span className="muted small"> · {snap.shootDate}</span>}
                      </td>
                      <td className="num-col mono-cell">{snap.totalPlacements}</td>
                      <td className="num-col mono-cell">
                        <span
                          className={
                            snap.firstPassRate >= 80
                              ? 'analytics-num-good'
                              : snap.firstPassRate >= 50
                                ? 'analytics-num-warn'
                                : 'analytics-num-bad'
                          }
                        >
                          {snap.firstPassRate}%
                        </span>
                      </td>
                      <td className="num-col mono-cell">{snap.rejectRate}%</td>
                      <td className="num-col mono-cell">
                        <span className={snap.multiBounceRate > 0 ? 'analytics-num-bad' : 'muted'}>
                          {snap.multiBounceRate}% ({snap.multiBouncePlacements})
                        </span>
                      </td>
                      <td className="num-col mono-cell">
                        {snap.rejectedPlacements > 0 ? `${snap.avgRoundsPerRejected}×` : '—'}
                      </td>
                      <td className="num-col mono-cell">{snap.totalFeedbackPoints}</td>
                      <td>
                        {snap.categories.length === 0 ? (
                          <span className="muted small">None</span>
                        ) : (
                          snap.categories.slice(0, 2).map((c, cIdx) => (
                            <span key={c.id}>
                              {cIdx > 0 && ' · '}
                              <span style={{ color: c.color, fontWeight: 600 }}>
                                {c.shortLabel}
                              </span>{' '}
                              ({c.sharePct}%)
                            </span>
                          ))
                        )}
                      </td>
                      <td className="no-print">
                        {isViewing ? (
                          <span className="muted small">Viewing above</span>
                        ) : (
                          <button
                            className="btn btn-sm"
                            onClick={() =>
                              setInspectedSnapshotId(isCurrent ? 'current' : snap.id)
                            }
                          >
                            View details
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {comparedSnapshots.length > 0 && (
            <div className="analytics-trend-matrix">
              <h3>Category Share Comparison Across Shoots (%)</h3>
              <table className="analytics-table">
                <thead>
                  <tr>
                    <th>Issue Category</th>
                    {allComparisonShoots.map((s) => (
                      <th key={s.id} className="num-col">
                        {s.shootName}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {RETOUCH_CATEGORIES.map((cat) => (
                    <tr key={cat.id}>
                      <td>
                        <span
                          className="analytics-cat-swatch"
                          style={{ background: cat.color }}
                        />{' '}
                        <strong>{cat.label}</strong>
                      </td>
                      {allComparisonShoots.map((s) => {
                        const found = s.categories.find((c) => c.id === cat.id);
                        return (
                          <td key={s.id} className="num-col mono-cell">
                            {found ? `${found.sharePct}% (${found.count})` : '0%'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Modal: Export Passphrase-Encrypted .ptanalytics */}
      {exportModalOpen && (
        <div className="modal-backdrop no-print" onMouseDown={() => setExportModalOpen(false)}>
          <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Export Encrypted Analytics Report</h2>
              <button className="btn-icon" onClick={() => setExportModalOpen(false)}>
                ✕
              </button>
            </div>
            <p className="muted small">
              Creates a compact, image-free <code>.ptanalytics</code> file encrypted offline with your passphrase (PBKDF2-HMAC-SHA256 + SHA256-CTR + HMAC authentication). Only someone who knows this passphrase can unlock and read it.
            </p>
            <label className="field">
              <span>Passphrase</span>
              <input
                type="password"
                value={exportPass}
                onChange={(e) => setExportPass(e.target.value)}
                placeholder="Enter a secret passphrase…"
                autoFocus
              />
            </label>
            <label className="field">
              <span>Confirm passphrase</span>
              <input
                type="password"
                value={exportPassConfirm}
                onChange={(e) => setExportPassConfirm(e.target.value)}
                placeholder="Re-enter passphrase…"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleExportEncrypted();
                }}
              />
            </label>
            {exportError && <p className="field-error small">{exportError}</p>}
            <div className="modal-actions">
              <button className="btn" onClick={() => setExportModalOpen(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleExportEncrypted}>
                Encrypt &amp; Download .ptanalytics
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Unlock Encrypted .ptanalytics */}
      {pendingEncrypted && (
        <div className="modal-backdrop no-print" onMouseDown={() => setPendingEncrypted(null)}>
          <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Unlock Encrypted Analytics Report</h2>
              <button className="btn-icon" onClick={() => setPendingEncrypted(null)}>
                ✕
              </button>
            </div>
            <p className="muted small">
              Enter the passphrase used when <strong>{pendingEncrypted.fileName}</strong> was encrypted.
            </p>
            <label className="field">
              <span>Passphrase</span>
              <input
                type="password"
                value={unlockPass}
                onChange={(e) => setUnlockPass(e.target.value)}
                placeholder="Passphrase…"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleUnlockEncrypted();
                }}
              />
            </label>
            {unlockError && <p className="field-error small">{unlockError}</p>}
            <div className="modal-actions">
              <button className="btn" onClick={() => setPendingEncrypted(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleUnlockEncrypted}>
                Unlock Report
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
