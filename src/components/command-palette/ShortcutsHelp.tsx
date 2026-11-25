import { comboFor, groupedShortcuts } from "@/commands/registry";
import { Kbd } from "../ui/Kbd";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";

// Keyboard shortcuts reference. Triggered by `?` with no modifier when
// no text input is focused. Read-only — clicking Esc / X / backdrop closes.
//
// Source of truth = `src/commands/registry.ts` (Slice 1, Hermes addendum).
// Add a shortcut THERE, not here — this overlay just renders the registry,
// and `registry.test.ts` guards id/combo invariants.

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsHelp({ open, onClose }: Props) {
  if (!open) return null;
  // Audit M14 (s850): the Dialog shell (Esc, backdrop, focus trap) + the one DialogHeader.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Keyboard shortcuts"
      // R35 (review 2026-09-29): a read-only list - focus on the panel, not a ring on the X.
      initialFocus="panel"
      backdropClassName="lc-scrim"
      panelStyle={{ width: 560, maxHeight: "80vh" }}
    >
      <DialogHeader title="Keyboard shortcuts" onClose={onClose} closeLabel="Close keyboard shortcuts" />
      {/* B171 (the A4 look): the shell's classes instead of utility classes and inline colours. */}
      <div className="lc-dialog-body lc-keys">
        {groupedShortcuts().map((group) => (
          <section key={group.group}>
            <h3 className="label-eyebrow">{group.group}</h3>
            <ul>
              {group.items.map((s, i) => (
                <li key={`${group.group}-${i}`}>
                  <div className="text">
                    <div className="label">{s.label}</div>
                    {s.notes && <div className="notes">{s.notes}</div>}
                  </div>
                  <Kbd keys={comboFor(s)} end />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <footer className="lc-dialog-foot">
        <span><Kbd keys="?" /> opens</span>
        <span><Kbd keys="Esc" /> closes</span>
      </footer>
    </Dialog>
  );
}
