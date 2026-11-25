import { create } from "zustand";

// B144 (owner 2026-10-13, mockup state 5): a project the Add project dialog has just put on the list
// is marked "new" until its row is clicked. In memory only: a reload shows a plain row again.

interface NewProjectsState {
  ids: string[];
  mark: (id: string) => void;
  clear: (id: string) => void;
}

export const useNewProjectsStore = create<NewProjectsState>((set, get) => ({
  ids: [],
  mark: (id) => {
    if (!get().ids.includes(id)) set({ ids: [...get().ids, id] });
  },
  clear: (id) => {
    if (get().ids.includes(id)) set({ ids: get().ids.filter((x) => x !== id) });
  },
}));
