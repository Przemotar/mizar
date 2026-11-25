// B184 (owner 2026-10-14: "the Claude app shows an image the agent sends inside the reply"): what a
// `SendUserFile` call carries, read from its tool_use input.
//
// MEASURED on Claude Code 2.1.299 (a live transcript): the input is
//   { files: ["/abs/path.png", ...], caption: "...", status: "...", display: "render" }
// and the result text "1 file delivered to user.\n  <path> → file_uuid: ...". The record-level
// `toolUseResult.attachments` repeats the paths, but a resumed session does not carry it (the
// resume reader keeps text and images only), so the input is the one source both paths share.

/** What `read_file_base64` serves as a picture (files.rs extension allowlist). */
const SENT_IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

export interface SentFile {
  path: string;
  name: string;
  isImage: boolean;
}

export interface SentFiles {
  files: SentFile[];
  caption: string | null;
}

export const SEND_USER_FILE = "SendUserFile";

export function sentFiles(input: unknown): SentFiles {
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const raw = Array.isArray(o.files) ? o.files : [];
  const files = raw
    .filter((f): f is string => typeof f === "string" && f.trim() !== "")
    .map((path) => {
      const name = path.split(/[\\/]/).pop() ?? path;
      return { path, name, isImage: SENT_IMAGE_EXT.test(name) };
    });
  const caption = typeof o.caption === "string" && o.caption.trim() ? o.caption.trim() : null;
  return { files, caption };
}
