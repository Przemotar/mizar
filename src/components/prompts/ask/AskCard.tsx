// The one card for everything that waits for the user's answer (B911): its head names the kind in amber, then the matter;
// it folds to one line so the conversation can be read; below it the title, what the answer is about, the answers as rows.
// What is sent stays with the card that uses it.
import { forwardRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { ChevronDown, CircleHelp, Info, ListChecks, ShieldCheck } from "lucide-react";

export type AskKind = "Question" | "Permission" | "Plan" | "Notice";
const ICON = { Question: CircleHelp, Permission: ShieldCheck, Plan: ListChecks, Notice: Info };

interface Props extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  kind: AskKind;
  /** The kind in the head's words when "Question" would be wrong ("Before you start"). */
  kindText?: string;
  /** What it is about, after the kind ("Bash command", "2 of 3 · Scope"). */
  tag?: ReactNode;
  /** Who asks, a clock: at the head's end, before the fold. */
  meta?: ReactNode;
  /** The question in one line, for the folded card. */
  short?: string;
  folded?: boolean;
  onFold?: (folded: boolean) => void;
  children: ReactNode;
}

export const AskCard = forwardRef<HTMLDivElement, Props>(function AskCard({ kind, kindText, tag, meta, short, folded, onFold, children, className, ...rest }, ref) {
  // a card that need not know folds by itself
  const [own, setOwn] = useState(false);
  const shut = folded ?? own;
  const fold = onFold ?? setOwn;
  const Icon = ICON[kind];
  const name = kindText ?? kind;
  return (
    <div ref={ref} className={`lc-ask lc-enter-card${className ? ` ${className}` : ""}`} data-kind={kind} data-collapsed={shut ? "1" : "0"} {...rest}>
      {shut ? (
        <button type="button" className="lc-ask-line" data-testid="pty-auq-fold" aria-expanded={false} onClick={() => fold(false)} title="Show the question again">
          <Icon size={14} aria-hidden /> <span className="kind">{name}</span> <span className="what">{short || tag}</span> <u>Show</u>
        </button>
      ) : (
        <>
          <div className="lc-ask-head">
            <Icon size={15} aria-hidden />
            <span className="kind" data-testid="pty-auq-title">{name}</span>
            {tag && <span className="tag" data-testid="pty-auq-tag">{tag}</span>}
            <span className="fill" />
            {meta}
            <button type="button" className="ui-ib" data-testid="pty-auq-fold" aria-expanded aria-label="Fold the question" title="Fold it to one line and read the conversation" onClick={() => fold(true)}>
              <ChevronDown size={15} aria-hidden />
            </button>
          </div>
          {children}
        </>
      )}
    </div>
  );
});

/** What the answer is about, above the answers; a long command or file scrolls inside its own box. */
export const AskBody = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function AskBody(props, ref) {
  return <div ref={ref} {...props} className="lc-ask-body" />;
});

export const AskTitle = ({ children }: { children: ReactNode }) => <div className="lc-ask-title">{children}</div>;

/** The last line of a card that needs one: what is going on, or a button. */
export const AskFoot = ({ children, acts }: { children?: ReactNode; acts?: ReactNode }) =>
  children || acts ? (
    <div className="lc-ask-foot">
      {children && <span className="lc-ask-keys" data-testid="pty-auq-keys">{children}</span>}
      {acts}
    </div>
  ) : null;

/** A button of a card. One in a card is plain ink (it commits); the rest are quiet. */
export function AskButton({ quiet, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { quiet?: boolean }) {
  return <button type="button" {...rest} className={`lc-ask-btn${quiet ? " is-quiet" : ""}${className ? ` ${className}` : ""}`} />;
}
