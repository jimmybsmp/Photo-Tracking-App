import { Keyboard, X } from 'lucide-react';
import { isMac } from '@/lib/desktop';
import { Modal } from '@/components/ui/Modal';

const MOD = isMac() ? '⌘' : 'Ctrl';

const GROUPS: Array<{ title: string; items: Array<[string[], string]> }> = [
  {
    title: 'Workspaces',
    items: [
      [[MOD, '1'], 'Overview (executive dashboard)'],
      [[MOD, '2'], 'Shots (contact sheet)'],
      [[MOD, '3'], 'Layout (Magazine & Press Release)'],
      [[MOD, '4'], 'Sheet (production tracker)'],
      [[MOD, '5'], 'Analytics (QC insights)'],
      [['?'], 'Show or hide this reference'],
    ],
  },
  {
    title: 'Tracking & review',
    items: [
      [['N'], 'Add new shot (in Shots / Layout / Sheet)'],
      [['Space'], 'Open Side-by-Side Cull & Compare'],
      [['1–5'], 'Toggle stages on first property (shot open)'],
      [['⇧', '1–5'], 'Toggle stages on second property'],
      [['Esc'], 'Close shot panel or clear selection'],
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
