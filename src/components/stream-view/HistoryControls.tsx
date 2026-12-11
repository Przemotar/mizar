// T1825: the resume-history controls above the conversation (loading hint, "Show older
// messages", "Load full history"), moved out of StreamView.tsx unchanged.

export function HistoryControls({
  resumeLoading,
  olderCount,
  parseCapped,
  loadingFull,
  onShowOlder,
  onLoadFull,
}: {
  resumeLoading: boolean;
  olderCount: number;
  parseCapped: boolean;
  loadingFull: boolean;
  onShowOlder: () => void;
  onLoadFull: () => void;
}) {
  return (
    <>
      {/* s398: perceived-responsiveness — feedback while the resume tail fetch is in flight
          (pane was blank before → felt "clunky"). B842: until the history is here, also when a
          running session's new line came first (it stood alone, then everything above it). */}
      {resumeLoading && (
        <div
          data-testid="resume-loading"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            margin: "18px auto",
            fontSize: 12,
            color: "var(--fg-muted)",
          }}
        >
          <span
            aria-hidden
            style={{
              width: 12,
              height: 12,
              border: "2px solid var(--border)",
              borderTopColor: "var(--fg-secondary)",
              borderRadius: "50%",
              animation: "lc-spin 0.7s linear infinite",
              display: "inline-block",
            }}
          />
          Loading session history…
        </div>
      )}
      {olderCount > 0 && (
        <button
          type="button"
          onClick={onShowOlder}
          title="The older part of the history is parsed but not rendered (fast resume). Click to render all of it."
          style={{
            display: "block",
            margin: "0 auto 10px",
            background: "var(--bg-surface)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: "5px 12px",
            fontSize: 12,
            color: "var(--fg-secondary)",
            cursor: "pointer",
          }}
        >
          Show older messages ({olderCount})
        </button>
      )}
      {/* s398: session longer than the fetched tail — the rest lives on disk only. */}
      {olderCount === 0 && parseCapped && (
        <button
          type="button"
          data-testid="load-full-history"
          onClick={onLoadFull}
          disabled={loadingFull}
          title="This session is longer than the loaded tail (fast resume shows only the newest messages). Click to fetch the full history from disk."
          style={{
            display: "block",
            margin: "0 auto 10px",
            background: "var(--bg-surface)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: "5px 12px",
            fontSize: 12,
            color: "var(--fg-secondary)",
            cursor: loadingFull ? "wait" : "pointer",
            opacity: loadingFull ? 0.6 : 1,
          }}
        >
          {loadingFull ? "Loading full history…" : "Load full history (older messages)"}
        </button>
      )}
    </>
  );
}
