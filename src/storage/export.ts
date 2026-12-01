/**
 * 高清导出与分享：
 * - PNG：离屏 InkEngine 以 EXPORT_GRID 重放全部笔画（u_scale=2），确定性重绘后 toBlob
 * - 参数文件：JSON 分享包（笔迹+参数快照），可再导入还原
 */
import { EXPORT_GRID, SIM_GRID, type WorkRecord } from '../core/types';
import { InkEngine } from '../gl/InkEngine';
import { workRepo, type SharedWork } from '../storage/work-repo';

export async function renderWorkToCanvas(work: WorkRecord, gridSize: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = gridSize;
  canvas.height = gridSize;
  const engine = new InkEngine(canvas, gridSize);
  try {
    engine.clearInk();
    const scale = gridSize / SIM_GRID;
    for (const st of work.strokes) {
      engine.ensurePaper(st.params);
      engine.depositStroke(st.samples, st.params, scale);
    }
    engine.composite();
  } finally {
    engine.dispose();
  }
  return canvas;
}

export async function exportWorkPNG(work: WorkRecord): Promise<void> {
  const canvas = await renderWorkToCanvas(work, EXPORT_GRID);
  const url = canvas.toDataURL('image/png');
  download(url, `${sanitize(work.title)}-${EXPORT_GRID}px.png`);
}

export function exportWorkJSON(work: WorkRecord): void {
  const payload: SharedWork = workRepo.buildSharePayload(work);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  download(url, `${sanitize(work.title)}.shufa.json`);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function importWorkJSON(file: File): Promise<WorkRecord> {
  const text = await file.text();
  const payload = workRepo.parseSharePayload(text);
  const now = Date.now();
  const work: WorkRecord = {
    ...payload.work,
    id: `work_${now.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    thumbnail: '',
    scores: [],
    createdAt: now,
    updatedAt: now,
  };
  await workRepo.save(work);
  return work;
}

function download(href: string, filename: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_');
}
