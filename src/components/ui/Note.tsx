// One thing the app has to say beside a conversation, in one line: what it is, and what can be done about it. Quiet; amber
// ground for what needs care, red for what failed.
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";

interface Props extends HTMLAttributes<HTMLDivElement> {
  icon?: ReactNode;
  tone?: "warn" | "trouble";
  acts?: ReactNode;
}

export function Note({ icon, tone, acts, children, className, ...rest }: Props) {
  return (
    <div {...rest} className={className ? `lc-note ${className}` : "lc-note"} data-tone={tone}>
      {icon}
      <span className="fill">{children}</span>
      {acts && <span className="acts">{acts}</span>}
    </div>
  );
}

/** What can be done about it; the one `main` button is plain ink. */
export function NoteButton({ main, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { main?: boolean }) {
  return <button type="button" {...rest} data-main={main || undefined} />;
}
