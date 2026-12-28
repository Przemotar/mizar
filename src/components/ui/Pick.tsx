// One value picked from a list, shown as quiet text that opens the app's menu: the effort and the permission mode of a
// session, the project of the Recent sessions list.
import type { ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import * as Radix from "@radix-ui/react-dropdown-menu";
import { Z } from "@/lib/z-layers";

interface Props {
  /** What is picked ("effort"); the trigger's accessible name. */
  label: string;
  title: string;
  value: string;
  /** How the value reads on the trigger; the value itself when absent. */
  valueLabel?: string;
  options: readonly string[];
  onChange: (v: string) => void;
  renderItem?: (option: string, selected: boolean) => ReactNode;
  /** A line under the list ("Changing this requires Restart"). */
  footer?: ReactNode;
  /** Says "label: value" with an arrow, where nothing beside it tells what it is. */
  labelled?: boolean;
  /** The menu's layer: one opened from inside a dialog passes `Z.dialogPopover`. */
  zIndex?: number;
}

export function Pick({ label, title, value, valueLabel, options, onChange, renderItem, footer, labelled = false, zIndex = Z.popover }: Props) {
  const shown = valueLabel ?? value;
  return (
    <Radix.Root>
      <Radix.Trigger asChild>
        <button type="button" title={title} className="ui-pick" data-labelled={labelled || undefined} aria-label={labelled ? undefined : `${label}: ${shown}`}>
          {labelled && <span className="ui-pick-label">{label}:</span>}
          <span>{shown}</span>
          {labelled && <ChevronDown size={12} aria-hidden />}
        </button>
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Content className="ui-menu is-pick" sideOffset={4} align="start" collisionPadding={8} style={{ zIndex }}>
          {options.map((o) => (
            <Radix.Item key={o} className="ui-menu-row" data-picked={o === value || undefined} onSelect={() => onChange(o)}>
              {renderItem ? renderItem(o, o === value) : (
                <>
                  <span className="ui-menu-text">{o}</span>
                  {o === value && <Check size={13} aria-hidden />}
                </>
              )}
            </Radix.Item>
          ))}
          {footer && <div className="ui-menu-foot">{footer}</div>}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
