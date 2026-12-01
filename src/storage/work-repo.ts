/**
 * 作品集仓库：封装作品与评分的 CRUD，缩略图统一为 dataURL。
 */
import type { ScoreRecord, WorkRecord, StrokeRecord, WritingParams } from '../core/types';
import { STORES, idbPut, idbGet, idbGetAll, idbDelete, idbGetAllByIndex } from './db';
import { uid } from '../core/ids';

export interface SharedWork {
  format: 'shufa-studio/params+strokes';
  version: 1;
  exportedAt: number;
  work: Omit<WorkRecord, 'thumbnail' | 'scores'>;
}

export const workRepo = {
  async save(work: WorkRecord): Promise<WorkRecord> {
    work.updatedAt = Date.now();
    return idbPut(STORES.works, work);
  },

  async get(id: string): Promise<WorkRecord | undefined> {
    return idbGet<WorkRecord>(STORES.works, id);
  },

  async list(): Promise<WorkRecord[]> {
    const all = await idbGetAll<WorkRecord>(STORES.works);
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async remove(id: string): Promise<void> {
    const scores = await idbGetAllByIndex<ScoreRecord>(STORES.scores, 'byWork', id);
    for (const sc of scores) await idbDelete(STORES.scores, sc.id);
    return idbDelete(STORES.works, id);
  },

  createDraft(partial: Partial<WorkRecord> & { title: string }): WorkRecord {
    const now = Date.now();
    return {
      id: uid('work'),
      title: partial.title,
      charId: partial.charId ?? null,
      copybookId: partial.copybookId ?? null,
      script: partial.script ?? 'free',
      strokes: [],
      scores: [],
      thumbnail: '',
      createdAt: now,
      updatedAt: now,
    };
  },

  async addStroke(workId: string, stroke: StrokeRecord): Promise<WorkRecord | undefined> {
    const work = await this.get(workId);
    if (!work) return undefined;
    work.strokes.push(stroke);
    return this.save(work);
  },

  async removeStroke(workId: string, strokeId: string): Promise<WorkRecord | undefined> {
    const work = await this.get(workId);
    if (!work) return undefined;
    work.strokes = work.strokes.filter((s) => s.id !== strokeId);
    return this.save(work);
  },

  async addScore(workId: string, score: Omit<ScoreRecord, 'id' | 'workId' | 'createdAt'>): Promise<ScoreRecord> {
    const record: ScoreRecord = {
      ...score,
      id: uid('score'),
      workId,
      createdAt: Date.now(),
    };
    await idbPut(STORES.scores, record);
    const work = await this.get(workId);
    if (work) {
      work.scores.push(record);
      await this.save(work);
    }
    return record;
  },

  async scoresOfChar(charId: string): Promise<ScoreRecord[]> {
    const all = await idbGetAllByIndex<ScoreRecord>(STORES.scores, 'byChar', charId);
    return all.sort((a, b) => a.createdAt - b.createdAt);
  },

  /** 分享包：只含笔迹与参数快照，不含缩略图，体积小、可直接粘贴 */
  buildSharePayload(work: WorkRecord): SharedWork {
    const { thumbnail: _thumb, scores: _scores, ...rest } = work;
    return {
      format: 'shufa-studio/params+strokes',
      version: 1,
      exportedAt: Date.now(),
      work: rest,
    };
  },

  parseSharePayload(json: string): SharedWork {
    const obj = JSON.parse(json) as SharedWork;
    if (obj.format !== 'shufa-studio/params+strokes' || obj.version !== 1) {
      throw new Error('无法识别的分享文件格式');
    }
    return obj;
  },
};

/** 参数预设（笔墨纸组合）的保存/读取 */
export const presetRepo = {
  save(name: string, params: WritingParams): Promise<{ id: string; name: string; params: WritingParams }> {
    const id = uid('preset');
    return idbPut(STORES.presets, { id, name, params });
  },
  list(): Promise<Array<{ id: string; name: string; params: WritingParams }>> {
    return idbGetAll(STORES.presets);
  },
  remove(id: string): Promise<void> {
    return idbDelete(STORES.presets, id);
  },
};
