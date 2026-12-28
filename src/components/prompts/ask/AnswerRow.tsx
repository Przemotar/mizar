// One answer of a card as a row: its number (a key that gives it), the words, a badge on the one Claude recommends.
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Square, SquareCheck } from "lucide-react";
import { Kbd } from "@/components/ui/Kbd";

const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** The answer's words without Claude's "(Recommended)", which the row says with a badge. */
export const splitRecommended = (label: string): { words: string; recommended: boolean } => ({ words: label.replace(RECOMMENDED, ""), recommended: RECOMMENDED.test(label) });

export function RowKey({ n, checked }: { n?: number; checked?: boolean }) {
  return (
    <>
      {checked !== undefined && (
        <span className="lc-ask-tick" data-checked={checked ? "1" : "0"}>
          {checked ? <SquareCheck size={15} aria-hidden /> : <Square size={15} aria-hidden />}
        </span>
      )}
      {n !== undefined && <span className="lc-ask-key">{n}</span>}
    </>
  );
}

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  n?: number;
  checked?: boolean;
  label: string;
  note?: ReactNode;
  /** The row the card's keys are on. */
  focused?: boolean;
}

export const AnswerRow = forwardRef<HTMLButtonElement, Props>(function AnswerRow({ n, checked, label, note, focused, ...rest }, ref) {
  const { words, recommended } = splitRecommended(label);
  return (
    <button ref={ref} type="button" {...rest} className="lc-ask-row" data-focus={focused ? "1" : "0"}>
      <RowKey n={n} checked={checked} />
      <span className="words">
        {words}
        {recommended && <span className="lc-ask-rec">Recommended</span>}
        {note && <small>{note}</small>}
      </span>
      {focused && <Kbd keys="Enter" />}
    </button>
  );
});
