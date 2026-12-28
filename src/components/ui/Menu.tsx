// The app's one menu (B911): Radix gives the keys, the focus and the layers, this gives the look (ui.css). Every
// dropdown is built of these parts; a row is an icon, its words, and at the end a shortcut, a value or its check.
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import * as Radix from "@radix-ui/react-dropdown-menu";
import { Kbd } from "./Kbd";

export function Menu({ trigger, children, align = "end" }: { trigger: ReactNode; children: ReactNode; align?: "start" | "end" }) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content className="ui-menu" align={align} sideOffset={4}>
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

/** What a row shows after its icon. */
interface Row {
  icon?: ReactNode;
  children: ReactNode;
  /** A quieter second line. */
  note?: ReactNode;
  /** At the end of the row, before a check. */
  value?: ReactNode;
  title?: string;
  disabled?: boolean;
  testId?: string;
}

function RowBody({ icon, children, note, value }: Row) {
  return (
    <>
      <span className="ui-menu-icon" aria-hidden>{icon}</span>
      <span className="ui-menu-text">
        {children}
        {note && <span className="ui-menu-note">{note}</span>}
      </span>
      {value !== undefined && <span className="ui-menu-value">{value}</span>}
    </>
  );
}

export function MenuItem({ onSelect, shortcut, ...row }: Row & { onSelect: () => void; shortcut?: string }) {
  return (
    <Radix.Item className="ui-menu-row lc-menu-item" onSelect={onSelect} disabled={row.disabled} title={row.title} data-testid={row.testId}>
      <RowBody {...row} />
      {shortcut && <Kbd keys={shortcut} end />}
    </Radix.Item>
  );
}

const CheckMark = () => (
  <Radix.ItemIndicator className="ui-menu-check">
    <Check size={13} aria-hidden />
  </Radix.ItemIndicator>
);

/** A row that is on or off; the menu stays open, so several can be set in one go. */
export function MenuCheck({ checked, onToggle, ...row }: Row & { checked: boolean; onToggle: () => void }) {
  return (
    <Radix.CheckboxItem
      className="ui-menu-row lc-menu-item"
      checked={checked}
      disabled={row.disabled}
      title={row.title}
      data-testid={row.testId}
      onSelect={(e) => {
        e.preventDefault();
        onToggle();
      }}
    >
      <RowBody {...row} />
      <CheckMark />
    </Radix.CheckboxItem>
  );
}

export function MenuRadios<V extends string>({ value, onChange, options }: { value: V; onChange: (v: V) => void; options: { value: V; label: string; icon?: ReactNode }[] }) {
  return (
    <Radix.RadioGroup value={value} onValueChange={(v) => onChange(v as V)}>
      {options.map((o) => (
        <Radix.RadioItem key={o.value} value={o.value} className="ui-menu-row lc-menu-item">
          <RowBody icon={o.icon}>{o.label}</RowBody>
          <CheckMark />
        </Radix.RadioItem>
      ))}
    </Radix.RadioGroup>
  );
}

/** A named part of a menu; every part but the first is set off by a line. */
export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <Radix.Group className="ui-menu-group">
      {label && <Radix.Label className="ui-menu-label">{label}</Radix.Label>}
      {children}
    </Radix.Group>
  );
}
