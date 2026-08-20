import { create } from "zustand";

const ACCOUNT_STORAGE_KEY = "clipiq-active-account-id";

function readStoredAccountId(): string | null {
  try { return window.sessionStorage.getItem(ACCOUNT_STORAGE_KEY); } catch { return null; }
}

function persistAccountId(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(ACCOUNT_STORAGE_KEY, id);
    else window.sessionStorage.removeItem(ACCOUNT_STORAGE_KEY);
  } catch { /* memory state remains authoritative for this session */ }
}

interface SelectionState {
  activeVideoId: string | null;
  activeAnalysisId: string | null;
  activeAccountId: string | null;

  setActiveVideoId: (id: string | null) => void;
  setActiveAnalysisId: (id: string | null) => void;
  setActiveAccountId: (id: string | null) => void;
}

export const useSelectionStore = create<SelectionState>((set) => ({
  activeVideoId: null,
  activeAnalysisId: null,
  activeAccountId: readStoredAccountId(),
  setActiveVideoId: (id) => set({ activeVideoId: id }),
  setActiveAnalysisId: (id) => set({ activeAnalysisId: id }),
  setActiveAccountId: (id) => {
    persistAccountId(id);
    set({ activeAccountId: id });
  },
}));
