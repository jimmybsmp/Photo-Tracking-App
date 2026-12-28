import { Keyboard, X } from 'lucide-react';
import { isMac } from '@/lib/desktop';
import { Modal } from '@/components/ui/Modal';

const MOD = isMac() ? '⌘' : 'Ctrl';

const GROUPS: Array<{ title: string; items: Array<[string[], string]> }> = [
  {
    title: 'Workspaces',
    items: [
      [[MOD, '1'], 'Layout (main workspace — Magazine & Press Release)'],
      [[MOD, '2'], 'Overview (executive dashboard)'],
      [[MOD, '3'], 'Sheet (production tracker — Admin only)'],
      [[MOD, '4'], 'Analytics (QC insights — Admin only)'],
      [['?'], 'Show or hide this reference'],
    ],
  },
  {
    title: 'Tracking & review',
    items: [
      [['Space'], 'Open full-screen shot review & inline editor'],
      [['←', '→'], 'Step between shots in full-screen view'],
      [['N'], 'Add new shot to active property'],
      [['1–5'], 'Toggle stages on focused shot'],
      [['Esc'], 'Close inline editor or modal'],
    ],
  },
  {
    title: 'QC Light Booth',
    items: [
      [['V'], 'Select, move, or resize existing marks'],
      [['H'], 'Hold to temporarily hide marks'],
      [['Space'], 'Hold + drag to pan while zoomed in'],
      [['Esc'], 'Cancel active mode, then close studio'],
    ],
  },
  {
    title: 'File & edits',
    items: [
      [[MOD, 'S'], 'Save project'],
      [['⇧', MOD, 'S'], 'Save as…'],
      [[MOD, 'O'], 'Open project'],
      [[MOD, 'P'], 'Print active sheet or layout'],
      [[MOD, 'Z'], 'Undo'],
      [['⇧', MOD, 'Z'], 'Redo'],
    ],
  },
];

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} title="Keyboard shortcuts" wide>
      <div className="shortcut-help-head">
        <Keyboard size={15} className="shortcut-help-icon" />
        <span className="muted small">Matches OpticPlan navigation conventions</span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
          <X size={14} />
        </button>
      </div>
      <div className="shortcut-grid">
        {GROUPS.map((group) => (
          <section key={group.title} className="shortcut-group">
            <h4>{group.title}</h4>
            <dl className="shortcut-list">
              {group.items.map(([keys, desc]) => (
                <div key={desc} className="shortcut-row">
                  <dt>
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd>{desc}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
