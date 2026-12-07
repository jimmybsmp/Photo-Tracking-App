import { memo, useState } from 'react';
import { useTrackerStore } from '@/state/useTrackerStore';
import { activeSides, isRejected, openConcerns } from '@/state/selectors';
import { trackOf } from '@/state/schema';
import { StageTrack } from '@/components/ui/StageTrack';
import { useProperties } from '@/components/ui/hooks';

export const ROW_DRAG_TYPE = 'application/x-phototrack-row';

/**
 * One shot on the contact sheet.
 *
 * Only the ⋮⋮ handle is draggable. When the whole tile was `draggable`, the
 * slightest mouse movement during a click on its checkbox or a button
 * started a drag instead — buttons that "sometimes don't work". Photos are
 * still dropped anywhere on the tile to replace its picture.
 *
 * Renders its own row from the store by id, so editing one shot re-renders
 * only that tile.
 */
function PhotoTileImpl({ rowId, onDropFiles }: { rowId: string; onDropFiles: (rowId: string, files: FileList) => void }) {
  const row = useTrackerStore((s) => s.doc.rows[rowId]);
  const asset = useTrackerStore((s) => (row?.imageHash ? s.doc.assets[row.imageHash] : undefined));
  const thumbUrl = asset?.thumbUrl;
  const selected = useTrackerStore((s) => s.selectedRowIds.includes(rowId));
  const active = useTrackerStore((s) => s.activeRowId === rowId);
  const zoom = useTrackerStore((s) => s.gridZoom);
  const toggleSelect = useTrackerStore((s) => s.toggleSelect);
  const openRow = useTrackerStore((s) => s.openRow);
  const reorderRow = useTrackerStore((s) => s.reorderRow);
  const properties = useProperties();
  const [over, setOver] = useState(false);

  if (!row) return null;
  const sides = activeSides(row, properties);
  const concerns = openConcerns(row).length;
  const rejected = isRejected(row, properties);
  const width = Math.round(215 * zoom);

  const hasMain = sides.some((side) => trackOf(row, side).selectType !== 'alt');
  const hasAlt = sides.some((side) => trackOf(row, side).selectType === 'alt');
  const selectRole = sides.length === 0 ? null : hasMain && hasAlt ? 'mixed' : hasMain ? 'main' : 'alt';
  const subName = row.elvisName || asset?.fileName || '';
  const showSubName = Boolean(subName && subName !== row.shotNum);
  const notes = row.notes.trim();

  return (
    <div
      className={[
        'tile',
        selected && 'tile-selected',
        active && 'tile-active',
        over && 'tile-drop',
        rejected && 'tile-rejected',
        selectRole === 'main' && 'tile-role-main',
        selectRole === 'alt' && 'tile-role-alt',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ width }}
      onClick={(e) => {
        // A plain click opens the shot; selecting for batch changes is
        // deliberate — the checkbox, or ⌘/⇧-click.
        if (e.metaKey || e.ctrlKey || e.shiftKey) toggleSelect(rowId);
        else openRow(rowId);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const dragged = e.dataTransfer.getData(ROW_DRAG_TYPE);
        if (dragged) {
          if (dragged !== rowId) reorderRow(dragged, rowId);
        } else if (e.dataTransfer.files.length) {
          onDropFiles(rowId, e.dataTransfer.files);
        }
      }}
    >
      <div className="tile-thumb" style={{ height: Math.round(width * 0.68) }}>
        {thumbUrl ? <img src={thumbUrl} alt="" loading="lazy" decoding="async" draggable={false} /> : <span className="tile-empty">No photo — drop one here</span>}
        <label className="tile-check" onClick={(e) => e.stopPropagation()} title="Select for batch changes">
          <input type="checkbox" checked={selected} onChange={() => toggleSelect(rowId)} />
        </label>
        {selectRole && !rejected && (
          <span className={`tile-role-badge tile-role-badge-${selectRole}`}>
            {selectRole === 'main' ? 'SELECT' : selectRole === 'alt' ? 'ALT' : 'SELECT / ALT'}
          </span>
        )}
        {rejected && <span className="tile-reject">Reject</span>}
        {concerns > 0 && (
          <span className="tile-concerns" title={`${concerns} open concern${concerns === 1 ? '' : 's'}`}>
            {concerns} {concerns === 1 ? 'Note' : 'Notes'}
          </span>
        )}
        {row.elvisAssetId && <span className="tile-elvis" title={`In Elvis: ${row.elvisPath || ''}`}>ELVIS</span>}
      </div>

      <div className="tile-body">
        <div className="tile-meta">
          <span
            className="drag-handle"
            draggable
            title="Drag to reorder"
            onClick={(e) => e.stopPropagation()}
            onDragStart={(e) => {
              e.dataTransfer.setData(ROW_DRAG_TYPE, rowId);
              e.dataTransfer.effectAllowed = 'move';
              const tile = (e.currentTarget as HTMLElement).closest('.tile');
              if (tile) e.dataTransfer.setDragImage(tile, 20, 20);
            }}
          >
            ⋮⋮
          </span>
          <div className="tile-title-group">
            <span className="tile-shotnum" title={row.elvisName || undefined}>
              {row.shotNum || row.elvisName || 'Untitled shot'}
            </span>
            {showSubName && <span className="tile-filename">{subName}</span>}
          </div>
          {row.shotType !== 'unassigned' && (
            <span className={`shot-type-tag shot-type-${row.shotType}`} title={row.shotType === 'closeup' ? 'Close-up' : 'Longshot (exempt from assembly/submission/approval)'}>
              {row.shotType === 'closeup' ? 'CU' : 'LS'}
            </span>
          )}
        </div>

        {notes && (
          <p className="tile-notes" title={notes}>
            {notes}
          </p>
        )}

        <div className="tile-tracks">
          {sides.length === 0 ? (
            <span className="tile-nousage">Not assigned to a property</span>
          ) : (
            properties.filter((p) => sides.includes(p.id)).map((p) => <StageTrack key={p.id} row={row} prop={p} />)
          )}
        </div>
      </div>
    </div>
  );
}

export const PhotoTile = memo(PhotoTileImpl);
