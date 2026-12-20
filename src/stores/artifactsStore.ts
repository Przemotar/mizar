// B158 (owner 2026-10-13): a session's artifacts and the pane's side panel that shows them.
//
//  - `bySession`: what the transcript says this session published or read (lib/artifacts.ts), and
//    its newest plan. Re-read when a turn ends and on Refresh - the count in the pane's ⋯ menu grows;
//    nothing opens by itself.
//  - `earlierBySession`: what the folder's other sessions made (B872), read only while the panel is
//    open: the first reading goes through every transcript of the folder.
//  - `panelByTab`: the panel in a pane - open or not, which tab (Artifacts / Files / Plan), which
//    artifact, the files previewed in this pane, and whether it fills the grid (⤢, Esc returns).
//  - the placement (right / below / its own column) is remembered per session in localStorage.

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import {
  parseArtifacts,
  parseEarlier,
  latestArtifact,
  type ArtifactEntry,
  type EarlierSessionPayload,
  type SessionArtifactsPayload,
} from "@/lib/artifacts";

export type PanelTab = "artifacts" | "files" | "plan";
export type PanelPlacement = "right" | "below" | "column";

export interface PreviewFile {
  path: string;
  agentId: string;
  cwd: string | null;
  at: number;
}

export interface PanelState {
  open: boolean;
  tab: PanelTab;
  selectedUrl: string | null;
  files: PreviewFile[];
  selectedFile: string | null;
  filled: boolean;
}

export interface SessionArtifactsState {
  entries: ArtifactEntry[];
  plan: string | null;
  planAt: number | null;
  loadedAt: number;
  error: string | null;
}

export interface EarlierArtifactsState {
  entries: ArtifactEntry[];
  loading: boolean;
  error: string | null;
}

const PLACEMENT_KEY = "cl-artifact-panel-placement-v1";

function readPlacements(): Record<string, PanelPlacement> {
  try {
    const raw = window.localStorage.getItem(PLACEMENT_KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, PanelPlacement>) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const EMPTY_PANEL: PanelState = { open: false, tab: "artifacts", selectedUrl: null, files: [], selectedFile: null, filled: false };

interface ArtifactsStore {
  bySession: Record<string, SessionArtifactsState>;
  earlierBySession: Record<string, EarlierArtifactsState>;
  panelByTab: Record<string, PanelState>;
  placementBySession: Record<string, PanelPlacement>;
  load: (sessionId: string, workingDir: string) => Promise<void>;
  loadEarlier: (sessionId: string, workingDir: string) => Promise<void>;
  /** Open the panel on a tab; Artifacts opens on the latest artifact unless one is chosen. */
  openPanel: (tabId: string, sessionId: string | null, tab: PanelTab, selectUrl?: string) => void;
  closePanel: (tabId: string) => void;
  setTab: (tabId: string, tab: PanelTab) => void;
  select: (tabId: string, url: string) => void;
  setPlacement: (key: string, placement: PanelPlacement) => void;
  setFilled: (tabId: string, filled: boolean) => void;
  /** A file or image link: previewed in this pane's panel, on its Files tab. */
  previewFile: (tabId: string, file: Omit<PreviewFile, "at">) => void;
  selectFile: (tabId: string, path: string) => void;
  closeFile: (tabId: string, path: string) => void;
}

export const useArtifactsStore = create<ArtifactsStore>((set, get) => ({
  bySession: {},
  earlierBySession: {},
  panelByTab: {},
  placementBySession: readPlacements(),
  load: async (sessionId, workingDir) => {
    try {
      const payload = await invoke<SessionArtifactsPayload | null>("session_artifacts", { workingDir, uuid: sessionId });
      const entries = parseArtifacts(payload?.records ?? []);
      set((s) => ({
        bySession: {
          ...s.bySession,
          [sessionId]: {
            entries,
            plan: payload?.plan ?? null,
            planAt: payload?.plan_at ? Date.parse(payload.plan_at) || null : null,
            loadedAt: Date.now(),
            error: null,
          },
        },
      }));
    } catch (e) {
      set((s) => ({
        bySession: {
          ...s.bySession,
          [sessionId]: { ...(s.bySession[sessionId] ?? { entries: [], plan: null, planAt: null }), loadedAt: Date.now(), error: String(e) },
        },
      }));
    }
  },
  loadEarlier: async (sessionId, workingDir) => {
    const prev = get().earlierBySession[sessionId];
    if (prev?.loading) return;
    const put = (v: EarlierArtifactsState) => set((s) => ({ earlierBySession: { ...s.earlierBySession, [sessionId]: v } }));
    put({ entries: prev?.entries ?? [], loading: true, error: null });
    try {
      const sessions = await invoke<EarlierSessionPayload[] | null>("earlier_artifacts", { workingDir, uuid: sessionId });
      put({ entries: parseEarlier(sessions ?? []), loading: false, error: null });
    } catch (e) {
      put({ entries: prev?.entries ?? [], loading: false, error: String(e) });
    }
  },
  openPanel: (tabId, sessionId, tab, selectUrl) =>
    set((s) => {
      const prev = s.panelByTab[tabId] ?? EMPTY_PANEL;
      const entries = sessionId ? s.bySession[sessionId]?.entries ?? [] : [];
      const selectedUrl = selectUrl ?? (tab === "artifacts" ? latestArtifact(entries)?.url ?? prev.selectedUrl : prev.selectedUrl);
      return { panelByTab: { ...s.panelByTab, [tabId]: { ...prev, open: true, tab, selectedUrl } } };
    }),
  closePanel: (tabId) =>
    set((s) => ({ panelByTab: { ...s.panelByTab, [tabId]: { ...(s.panelByTab[tabId] ?? EMPTY_PANEL), open: false, filled: false } } })),
  setTab: (tabId, tab) =>
    set((s) => ({ panelByTab: { ...s.panelByTab, [tabId]: { ...(s.panelByTab[tabId] ?? EMPTY_PANEL), tab } } })),
  select: (tabId, url) =>
    set((s) => ({ panelByTab: { ...s.panelByTab, [tabId]: { ...(s.panelByTab[tabId] ?? EMPTY_PANEL), selectedUrl: url, tab: "artifacts" } } })),
  setPlacement: (key, placement) => {
    const next = { ...get().placementBySession, [key]: placement };
    try {
      window.localStorage.setItem(PLACEMENT_KEY, JSON.stringify(next));
    } catch {
      /* a storage-less window keeps it for the run */
    }
    set({ placementBySession: next });
  },
  setFilled: (tabId, filled) =>
    set((s) => ({ panelByTab: { ...s.panelByTab, [tabId]: { ...(s.panelByTab[tabId] ?? EMPTY_PANEL), filled } } })),
  previewFile: (tabId, file) =>
    set((s) => {
      const prev = s.panelByTab[tabId] ?? EMPTY_PANEL;
      const files = [{ ...file, at: Date.now() }, ...prev.files.filter((f) => f.path !== file.path)].slice(0, 20);
      return { panelByTab: { ...s.panelByTab, [tabId]: { ...prev, open: true, tab: "files", files, selectedFile: file.path } } };
    }),
  selectFile: (tabId, path) =>
    set((s) => ({ panelByTab: { ...s.panelByTab, [tabId]: { ...(s.panelByTab[tabId] ?? EMPTY_PANEL), selectedFile: path, tab: "files" } } })),
  closeFile: (tabId, path) =>
    set((s) => {
      const prev = s.panelByTab[tabId] ?? EMPTY_PANEL;
      const files = prev.files.filter((f) => f.path !== path);
      return { panelByTab: { ...s.panelByTab, [tabId]: { ...prev, files, selectedFile: files[0]?.path ?? null } } };
    }),
}));

export const NO_ENTRIES: ArtifactEntry[] = [];
export const CLOSED_PANEL = EMPTY_PANEL;

/** The key a placement is remembered under: the session, or the pane before it has one. */
export function placementKey(tabId: string, sessionId: string | null | undefined): string {
  return sessionId ?? `tab:${tabId}`;
}
