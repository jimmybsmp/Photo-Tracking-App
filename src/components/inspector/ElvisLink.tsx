import { useEffect, useRef, useState } from 'react';
import { isDesktop } from '@/lib/desktop';
import { assetThumbUrl, linkShot, lookupAsset, unlinkShot, useSyncStore } from '@/lib/elvis/autoSync';
import { alreadyLinked, assetModifiedAt, factsOf } from '@/lib/elvis/link';
import { isConfigured, type ElvisHit } from '@/lib/elvis/types';
import { stampTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { activeSides } from '@/state/selectors';
import { useTrackerStore } from '@/state/useTrackerStore';
import { trackOf, trackPath, type ShotRow, type Side } from '@/state/schema';
import { useProperties } from '@/components/ui/hooks';

/**
 * A shot's link to its Elvis asset — supporting both a shared link for the
 * whole shot AND an optional property-specific Elvis link (e.g. a Magazine
 * version with extra clothing retouching vs a Press Release version).
 */
export function ElvisLink({ row, side }: { row: ShotRow; side?: Side | null }) {
  const connected = useSyncStore((s) => isConfigured(s.config));
  const properties = useProperties();
  const sides = activeSides(row, properties);
  const canScopeToProperty = Boolean(side && sides.length > 1);
  const prop = side ? properties.find((p) => p.id === side) : null;
  const track = side ? trackOf(row, side) : null;
  const hasTrackLink = Boolean(track?.elvisAssetId);

  const [scope, setScope] = useState<'property' | 'shared'>(() =>
    canScopeToProperty && hasTrackLink ? 'property' : 'shared',
  );

  // Sync default scope when switching rows or properties
  useEffect(() => {
    setScope(canScopeToProperty && hasTrackLink ? 'property' : 'shared');
  }, [row.id, side, canScopeToProperty, hasTrackLink]);

  const activeSideTarget: Side | null = canScopeToProperty && scope === 'property' ? (side ?? null) : null;
  const activeAssetId = activeSideTarget ? track?.elvisAssetId ?? '' : row.elvisAssetId;
  const activeName = activeSideTarget ? track?.elvisName ?? '' : row.elvisName;
  const activePath = activeSideTarget ? track?.elvisPath ?? '' : row.elvisPath;
  const activeStamp = activeSideTarget
    ? row.fieldTimes[trackPath(activeSideTarget, 'elvisAssetId')]
    : row.fieldTimes.elvisAssetId;

  const missing = useSyncStore((s) => Boolean(activeAssetId) && s.missing.includes(activeAssetId));

  if (!isDesktop()) return null;

  return (
    <section className="inspector-section elvis-link">
      <div className="elvis-link-head">
        <h3>Elvis</h3>
        {canScopeToProperty && prop && (
          <div className="segmented segmented-sm" title="Link one shared Elvis file for all properties, or a dedicated retouched file for this property">
            <button
              type="button"
              className={scope === 'shared' ? 'seg-active' : ''}
              onClick={() => setScope('shared')}
            >
              Shared{row.elvisAssetId ? ' ✓' : ''}
            </button>
            <button
              type="button"
              className={scope === 'property' ? 'seg-active' : ''}
              onClick={() => setScope('property')}
            >
              {prop.short} Only{hasTrackLink ? ' ✓' : ''}
            </button>
          </div>
        )}
      </div>

      {activeAssetId ? (
        <Linked
          rowId={row.id}
          side={activeSideTarget}
          propName={prop?.name}
          assetId={activeAssetId}
          name={activeName}
          path={activePath}
          stamp={activeStamp}
          missing={missing}
        />
      ) : connected ? (
        <Finder
          key={`${row.id}:${activeSideTarget ?? 'shared'}`}
          row={row}
          side={activeSideTarget}
          propName={prop?.name}
        />
      ) : (
        <p className="muted small">Connect to Elvis (top right) to link this shot to its retouched file.</p>
      )}
    </section>
  );
}

function Linked({
  rowId,
  side,
  propName,
  assetId,
  name,
  path,
  stamp,
  missing,
}: {
  rowId: string;
  side: Side | null;
  propName?: string;
  assetId: string;
  name: string;
  path: string;
  stamp?: { t: number; u?: string };
  missing: boolean;
}) {
  return (
    <div className="linked">
      <div className="linked-name">
        <span className="pill pill-elvis">{side ? `${propName || side} Only` : 'Linked'}</span>
        <span title={assetId}>{name || assetId}</span>
      </div>
      {path && <div className="muted small">{path}</div>}
      {stamp?.u && (
        <div className="muted small">
          Linked by {stamp.u} · {stampTime(stamp.t)}
        </div>
      )}
      {missing && (
        <p className="notice small">Elvis no longer has this asset, or this account can't see it. The last picture stays.</p>
      )}
      <p className="muted small">
        {side
          ? `Only ${propName || side} uses this Elvis asset; other properties keep their own preview.`
          : 'The picture updates whenever a new version is checked in to Elvis.'}
      </p>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        onClick={() => {
          const scopeText = side ? `${propName || side}'s custom Elvis link` : 'this shot from Elvis';
          if (confirm(`Unlink ${scopeText}? Its current picture stays.`)) unlinkShot(rowId, side);
        }}
      >
        Unlink
      </button>
    </div>
  );
}

function Finder({ row, side, propName }: { row: ShotRow; side: Side | null; propName?: string }) {
  const [text, setText] = useState(row.shotNum);
  const [hits, setHits] = useState<ElvisHit[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const search = useRef(0);

  const find = async () => {
    const ticket = ++search.current;
    setSearching(true);
    setError('');
    try {
      const result = await lookupAsset(text);
      if (ticket !== search.current) return;
      if (result.ok) {
        setHits(result.hits ?? []);
        setMore(Boolean(result.more));
      } else {
        setHits(null);
        setError(result.error ?? 'Elvis could not be searched.');
      }
    } finally {
      if (ticket === search.current) setSearching(false);
    }
  };

  const link = async (hit: ElvisHit) => {
    const other = alreadyLinked(useTrackerStore.getState().doc, hit.id, row.id);
    if (other && !confirm(`${factsOf(hit).name} is already linked to shot ${other.shotNum || 'without a number'}. Link it here too?`)) return;
    setLinking(hit.id);
    try {
      const result = await linkShot(row.id, hit, side);
      if (!result.ok) setError(result.warning ?? 'Could not link.');
      else {
        const suffix = side ? ` (${propName || side} only)` : '';
        toast(result.warning ?? `Linked to ${factsOf(hit).name}${suffix}`, result.warning ? 'bad' : 'good', result.warning ? 6000 : undefined);
      }
    } finally {
      setLinking(null);
    }
  };

  return (
    <div className="finder">
      <p className="muted small">
        {side
          ? `Link a dedicated Elvis file just for ${propName || side} (leaves other properties untouched).`
          : 'Once the retouched file is in Elvis: paste its id or link, or find it by name.'}
      </p>
      <div className="row-gap">
        <input
          className="field"
          value={text}
          placeholder="Elvis id, link, or file name"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void find();
            }
          }}
        />
        <button type="button" className="btn" onClick={() => void find()} disabled={searching || !text.trim()}>
          {searching ? 'Finding…' : 'Find'}
        </button>
      </div>
      {error && <p className="field-error small">{error}</p>}
      {hits && hits.length === 0 && <p className="muted small">Nothing in Elvis matches “{text.trim()}”.</p>}
      {hits && hits.length > 0 && (
        <ul className="candidates">
          {hits.map((hit) => (
            <Candidate key={hit.id} hit={hit} busy={linking !== null} linking={linking === hit.id} onLink={() => void link(hit)} />
          ))}
        </ul>
      )}
      {more && <p className="muted small">More matched than are shown — type more of the name.</p>}
    </div>
  );
}

function Candidate({ hit, busy, linking, onLink }: { hit: ElvisHit; busy: boolean; linking: boolean; onLink: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    void assetThumbUrl(hit).then((u) => {
      if (alive) setThumb((url = u));
      else if (u) URL.revokeObjectURL(u);
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [hit]);
  const facts = factsOf(hit);
  const modified = assetModifiedAt(hit);
  return (
    <li className="candidate">
      <div className="candidate-thumb">{thumb ? <img src={thumb} alt="" /> : null}</div>
      <div className="candidate-meta">
        <strong>{facts.name}</strong>
        <span className="muted small">{facts.folder}</span>
        {modified > 1 && <span className="muted small">Changed {stampTime(modified)}</span>}
      </div>
      <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onLink}>
        {linking ? 'Linking…' : 'Link'}
      </button>
    </li>
  );
}
