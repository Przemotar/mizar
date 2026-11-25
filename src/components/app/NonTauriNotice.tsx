import { Monitor } from "lucide-react";
// s703: honest non-Tauri detection notice. The web build rendered outside the desktop runtime
// (browser preview, design gate, accidental dist open) used to cascade into `undefined.invoke`
// TypeErrors dressed up as an auth error. Say what is actually happening instead.
export function NonTauriNotice() {
  return (
    <div
      style={{
        height: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
        background: "var(--fallback-bg)", color: "var(--fallback-fg)", fontFamily: "var(--font-body)",
      }}
    >
      <div style={{ maxWidth: 420, padding: 32, textAlign: "center" }}>
        <Monitor size={40} aria-hidden style={{ marginBottom: 12, opacity: 0.7 }} />
        <h1 style={{ fontSize: 18, margin: "0 0 8px" }}>Mizar needs its desktop runtime</h1>
        <p style={{ fontSize: 14, lineHeight: 1.5, color: "var(--fallback-fg-soft)", margin: 0 }}>
          You are viewing the raw web build — the Tauri backend (sessions, PTY, agents) is not
          available here. Start the desktop app instead:{" "}
          <code style={{ fontFamily: "var(--font-mono)", fontSize: 12.5 }}>pnpm tauri dev</code>{" "}
          or the installed Mizar.
        </p>
      </div>
    </div>
  );
}
