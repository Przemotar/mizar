// Shared utility -- a navigator.clipboard wrapper with error handling.
// Used by: CodeBlock (Copy button), AssistantTextMessage (Copy-as-markdown button).
//
// Returns true on success, false on rejection (browser denial, missing API).
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.error("[copyToClipboard] failed:", err);
    return false;
  }
}
