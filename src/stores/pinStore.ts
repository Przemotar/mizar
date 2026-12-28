// B928 (D0096): the sessions he pinned, by their uuid - on top of the list, never ended by Mizar for
// being idle (B378's set, one for a session with and without a pane). Claude Code still stops an idle
// one after about an hour, so each pin keeps its folder and title: its row stays and opens it again.

import { create } from "zustand";
import { readIdlePins, writeIdlePins } from "@/lib/background-sessions";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";

export interface PinInfo {
  cwd: string | null;
  title: string | null;
}
const INFO_KEY = "lc.pinInfo";

interface PinState {
  pins: ReadonlySet<string>;
  info: Record<string, PinInfo>;
  toggle: (uuid: string, info?: PinInfo) => void;
}

export const usePinStore = create<PinState>((set, get) => ({
  pins: readIdlePins(),
  info: readLocalJson<Record<string, PinInfo>>(INFO_KEY, {}),
  toggle: (uuid, about) => {
    const pins = new Set(readIdlePins());
    const { [uuid]: _old, ...info } = get().info;
    if (!pins.delete(uuid)) {
      pins.add(uuid);
      if (about) info[uuid] = about;
    }
    writeIdlePins(pins);
    writeLocalJson(INFO_KEY, info);
    set({ pins, info });
  },
}));
