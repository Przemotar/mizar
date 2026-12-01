// s835 (owner ask) — a `SendMessage` call is a message to a worker, so it renders as one.
//
// It used to fall to `GenericToolUI`, whose summary line prints the input's KEY NAMES when none of
// its candidate keys is present — "(to, summary, message, type, recipient, content)". Measured on
// this session's transcript, those six keys really are all present (so the widget was listing, not
// guessing), but a list of field names is not what the operator wants to read: he wants to know WHO
// it went to and WHAT it said.
//
// Shape, measured (CC 2.1.270, 9 SendMessage calls in one session):
//   input  : { to, recipient, summary, message, content, type }   — `to` == `recipient`,
//            `content` is `message` truncated with an ellipsis for the tool-list preview.
//   result : {"success":true,"message":"Message queued for delivery to <id> at its next tool round.",
//             "pin":{"id":…,"name":…,"ref":…}}

import { ArrowRight } from "lucide-react";
import { recipientHeading } from "@/lib/agent-directory";
import { useAgentDirectory } from "../pane-session-context";
import { DispatchFold } from "./DispatchFold";
import type { RawContentBlock } from "@/lib/claude-session";

interface Props {
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean };
}

/** The one line the delivery result is worth. Never the raw JSON. */
export function deliveryStatus(content: string | unknown[] | undefined): string | null {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? (content as (RawContentBlock | null)[]).map((c) => c?.text ?? "").join("")
        : "";
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text) as { success?: boolean; message?: string };
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    if (parsed.success === true) return "queued for delivery";
  } catch {
    /* not JSON — fall through to the raw text, trimmed */
  }
  return text.trim().slice(0, 200);
}

export function SendMessageToolUI({ input, result }: Props) {
  const directory = useAgentDirectory();
  const to =
    typeof input.to === "string" ? input.to : typeof input.recipient === "string" ? input.recipient : "";
  const body =
    typeof input.message === "string"
      ? input.message
      : typeof input.content === "string"
        ? input.content
        : "";
  const who = recipientHeading(to, directory);
  // s836 point R: the delivery result is ONE line under the fold - "queued ..." verbatim from
  // Claude Code when it succeeded, the error verbatim when it did not.
  const status = result
    ? result.isError
      ? typeof result.content === "string"
        ? result.content
        : "the send failed"
      : deliveryStatus(result.content)
    : "sending\u2026";
  // s837 point 15: a JSX string ATTRIBUTE does not process backslash escapes, so `icon="→"`
  // reached the screen as those six characters. The expression form below does.
  return (
    <DispatchFold
      icon={<ArrowRight size={12} aria-hidden />}
      lead="Message to"
      who={who.label}
      whoTitle={who.detail}
      body={body}
      status={status}
      statusIsError={result?.isError === true}
    />
  );
}
