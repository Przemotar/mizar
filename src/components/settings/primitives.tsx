// Shared building blocks of the settings screen.
//
// The rule these encode (s829, after four "shows a value it never read" defects in one night):
// a settings row renders a VERDICT, and "unknown" is one of its values. `undefined` may never
// collapse into "no" / "0" / a default presented as the current setting.
//
// B171: drawn by the `.lc-set-*` classes in shell.css (they were inline styles here).

import type { ReactNode } from "react";
import { Chip } from "../ui/Chip";
import { Kbd } from "../ui/Kbd";

export function Section({
  title,
  hint,
  badge,
  children,
}: {
  title: string;
  hint?: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="lc-set-section">
      <div className="lc-set-section-head">
        <h3>{title}</h3>
        {badge}
      </div>
      {hint && <p className="lc-set-hint">{hint}</p>}
      <div className="lc-set-section-body">{children}</div>
    </section>
  );
}

/** A scope pill: every setting here is stored by the launcher only (B264: the one section that
 *  wrote Claude Code's global config, the tool-approval hook, is gone). */
export function ScopeBadge({ scope }: { scope: "app" }) {
  // L004 finding 7: the shared Chip (neutral label).
  return (
    <Chip caps title="Stored by this launcher window only. Claude Code never sees it." data-scope={scope}>
      this app
    </Chip>
  );
}

/**
 * A read-only fact row. `value === null` means NOT READ - it renders as "unknown", never as a
 * falsy-looking answer. `title` carries the full text when the value is truncated.
 *
 * Audit L3 (s850): ONE key-value row. The label is always chrome text (body font, 12 px) in a
 * fixed 120 px column whose first 16 px hold the optional icon, so every value starts at the same
 * x whether or not its row has an icon. `mono` applies to the VALUE only (paths, ids = data).
 */
export function Row({
  label,
  value,
  icon,
  mono = true,
}: {
  label: string;
  value: string | null;
  icon?: ReactNode;
  mono?: boolean;
}) {
  const unknown = value === null;
  const valueClass = unknown ? "value is-unknown" : mono ? "value is-mono" : "value";
  return (
    <div data-testid="settings-kv-row" className="lc-set-row">
      <span className="icon">{icon}</span>
      <span data-testid="settings-kv-label" className="label truncate" title={label}>
        {label}
      </span>
      <span data-testid="settings-kv-value" className={`${valueClass} truncate`} title={value ?? "not read"}>
        {value ?? "unknown"}
      </span>
    </div>
  );
}

/**
 * A switch row. `on === null` = the value could not be read; the switch renders in a third,
 * visibly indeterminate state and refuses the click rather than guessing.
 */
export function ToggleRow({
  label,
  shortcut,
  description,
  on,
  onToggle,
}: {
  label: string;
  /** B236 (F10 / F35): the row's shortcut, a key chip next to the label (never wrapped into the prose). */
  shortcut?: string;
  description: ReactNode;
  on: boolean | null;
  onToggle: () => void;
}) {
  const unknown = on === null;
  return (
    <div className="lc-set-toggle">
      <div className="text">
        <div className="lc-set-label">
          {label}
          {shortcut && <Kbd keys={shortcut} />}
        </div>
        <div className="lc-set-desc">{description}</div>
      </div>
      <button
        type="button"
        onClick={unknown ? undefined : onToggle}
        role="switch"
        aria-checked={unknown ? "mixed" : on}
        aria-label={label}
        disabled={unknown}
        title={unknown ? "Not read — this setting cannot be shown here" : on ? "Turn off" : "Turn on"}
        className="lc-switch"
      />
    </div>
  );
}

/**
 * L004 finding 5 (owner 2026-09-28): ONE control for "pick one of a few" in Settings - the segmented
 * pair the pane header uses for Normal / Debug usage (`.lc-seg`), a size up, with the picked
 * option's description under it. It replaced large cards, native radios and a pair of outline
 * buttons. Buttons carry role="radio" so assistive tech reads a radio group. (B190: Theme uses it too,
 * since the theme cards went with the named variants.)
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  testId,
}: {
  options: ReadonlyArray<{ value: T; label: string; hint?: string }>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  testId?: string;
}) {
  const picked = options.find((o) => o.value === value);
  return (
    <div data-testid={testId}>
      <div className="lc-seg is-settings" role="radiogroup" aria-label={ariaLabel}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-pressed={o.value === value}
            data-value={o.value}
            title={o.hint}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {picked?.hint && <div className="lc-set-desc" style={{ marginTop: 4 }}>{picked.hint}</div>}
    </div>
  );
}
