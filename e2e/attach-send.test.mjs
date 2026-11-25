// T1874 (s852) — the verdict of accept.mjs's `--attach` step.

import { describe, it, expect } from "vitest";
import { ATTACH_FILE, ATTACH_PROMPT, transcriptHasAttachedTurn } from "./attach-send.mjs";

const user = (content) => JSON.stringify({ type: "user", message: { role: "user", content } });

describe("transcriptHasAttachedTurn", () => {
  it("passes a user turn that carries the prompt and the file path", () => {
    const turn = user(`C:\\Users\\me\\proj\\${ATTACH_FILE}\n\n${ATTACH_PROMPT}`);
    expect(transcriptHasAttachedTurn(["{}", turn].join("\n"), ATTACH_PROMPT, ATTACH_FILE)).toBe(true);
    const blocks = [{ type: "text", text: `@/tmp/${ATTACH_FILE} ${ATTACH_PROMPT}` }];
    expect(transcriptHasAttachedTurn(user(blocks), ATTACH_PROMPT, ATTACH_FILE)).toBe(true);
  });

  it("fails the turn that lost the attachment, and an assistant echo", () => {
    expect(transcriptHasAttachedTurn(user(ATTACH_PROMPT), ATTACH_PROMPT, ATTACH_FILE)).toBe(false);
    const echo = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `${ATTACH_FILE} ${ATTACH_PROMPT}` }] } });
    expect(transcriptHasAttachedTurn(echo, ATTACH_PROMPT, ATTACH_FILE)).toBe(false);
  });
});
