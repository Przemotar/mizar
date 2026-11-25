// T328 Phase 1: 1:1 port of claude-code/utils/messages.ts
// stripPromptXMLTags + isEmptyMessageText utilities.

const STRIPPED_TAGS_RE =
  /<(commit_analysis|context|function_analysis|pr_analysis)>.*?<\/\1>\n?/gs;

export function stripPromptXMLTags(content: string): string {
  if (!content) return "";
  return content.replace(STRIPPED_TAGS_RE, "").trim();
}

export const NO_RESPONSE_REQUESTED = "No response requested.";
export const NO_CONTENT_MESSAGE = "(no content)";

export function isEmptyMessageText(text: string): boolean {
  return (
    stripPromptXMLTags(text).trim() === "" || text.trim() === NO_CONTENT_MESSAGE
  );
}
