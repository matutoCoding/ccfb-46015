import { create } from 'zustand';
import type {
  CopybookEntry,
  WorkRecord,
  WritingParams,
} from '../core/types';
import { defaultParams, SIM_GRID } from '../core/types';
import { workRepo, presetRepo } from '../storage/work-repo';
import { STORES, idbGetAll, idbPut } from '../storage/db';
import builtinCopybook from '../assets/copybook/builtin-copybook.json';

export type PageKey = 'copybook' | 'settings' | 'writing' | 'replay' | 'compare' | 'portfolio';

interface AppState {
  page: PageKey;
  params: WritingParams;
  copybooks: CopybookEntry[];
  importedCopybooks: CopybookEntry[];
  selectedEntryId: string | null;
  currentWorkId: string | null;
  works: WorkRecord[];
  replayWorkId: string | null;
  compareWorkId: string | null;
  latencyMs: number;
  determinismOk: boolean | null;
  setPage: (p: PageKey) => void;
  patchParams: (p: DeepPartial<WritingParams>) => void;
  resetParams: () => void;
  loadCopybooks: () => Promise<void>;
  addImportedEntry: (e: CopybookEntry) => Promise<void>;
  selectEntry: (id: string | null) => void;
  setCurrentWork: (id: string | null) => void;
  refreshWorks: () => Promise<void>;
  setReplayWork: (id: string | null) => void;
  setCompareWork: (id: string | null) => void;
  reportLatency: (ms: number) => void;
  reportDeterminism: (ok: boolean) => void;
  savePreset: (name: string) => Promise<void>;
  loadPresets: () => Promise<Array<{ id: string; name: string; params: WritingParams }>>;
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

function mergeParams(target: WritingParams, patch: DeepPartial<WritingParams>): WritingParams {
  return {
    ...target,
    brush: { ...target.brush, ...(patch.brush ?? {}) },
    ink: { ...target.ink, ...(patch.ink ?? {}) },
    paper: { ...target.paper, ...(patch.paper ?? {}) },
  };
}

export const useStore = create<AppState>((set, get) => ({
  page: 'copybook',
  params: defaultParams(SIM_GRID),
  copybooks: builtinCopybook as CopybookEntry[],
  importedCopybooks: [],
  selectedEntryId: null,
  currentWorkId: null,
  works: [],
  replayWorkId: null,
  compareWorkId: null,
  latencyMs: 0,
  determinismOk: null,

  setPage: (page) => set({ page }),
  patchParams: (patch) => set({ params: mergeParams(get().params, patch) }),
  resetParams: () => set({ params: defaultParams(SIM_GRID) }),

  loadCopybooks: async () => {
    const imported = await idbGetAll<CopybookEntry>(STORES.copybooks);
    set({ importedCopybooks: imported });
  },
  addImportedEntry: async (entry) => {
    await idbPut(STORES.copybooks, entry);
    set({ importedCopybooks: [...get().importedCopybooks, entry] });
  },
  selectEntry: (selectedEntryId) => set({ selectedEntryId }),
  setCurrentWork: (currentWorkId) => set({ currentWorkId }),
  refreshWorks: async () => set({ works: await workRepo.list() }),
  setReplayWork: (replayWorkId) => set({ replayWorkId, page: replayWorkId ? 'replay' : get().page }),
  setCompareWork: (compareWorkId) => set({ compareWorkId, page: compareWorkId ? 'compare' : get().page }),
  reportLatency: (latencyMs) => set({ latencyMs }),
  reportDeterminism: (determinismOk) => set({ determinismOk }),
  savePreset: async (name) => {
    await presetRepo.save(name, get().params);
  },
  loadPresets: () => presetRepo.list(),
}));

export { mergeParams };
