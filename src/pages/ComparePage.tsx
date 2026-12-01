import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { SIM_GRID, type CopybookEntry, type WorkRecord } from '../core/types';
import { InkEngine } from '../gl/InkEngine';
import { scoreWork, rgbaToDataURL, progressSeries } from '../core/scoring';
import { workRepo } from '../storage/work-repo';
import { drawEntryPaths } from '../components/copybook-draw';
import { toast } from '../components/Toast';

export function ComparePage(): JSX.Element {
  const works = useStore((s) => s.works);
  const copybooks = useStore((s) => s.copybooks);
  const imported = useStore((s) => s.importedCopybooks);
  const compareId = useStore((s) => s.compareWorkId);
  const setCompareWork = useStore((s) => s.setCompareWork);
  const refreshWorks = useStore((s) => s.refreshWorks);

  const glRef = useRef<HTMLCanvasElement | null>(null);
  const heatRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const [work, setWork] = useState<WorkRecord | null>(null);
  const [entry, setEntry] = useState<CopybookEntry | null>(null);
  const [scoreView, setScoreView] = useState<ReturnType<typeof scoreWork> | null>(null);
  const [overlayOn, setOverlayOn] = useState(true);

  const allEntries = useMemo(() => [...copybooks, ...imported], [copybooks, imported]);

  useEffect(() => {
    void refreshWorks();
  }, [refreshWorks]);

  useEffect(() => {
    if (!glRef.current) return;
    const engine = new InkEngine(glRef.current, SIM_GRID);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const target = works.find((w) => w.id === compareId) ?? works[0] ?? null;
    setWork(target);
  }, [compareId, works]);

  useEffect(() => {
    if (!work) {
      setEntry(null);
      return;
    }
    const ref = allEntries.find((e) => e.id === work.charId) ?? null;
    setEntry(ref);
  }, [work, allEntries]);

  // 重绘练习作品（走确定性整笔路径）
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !work) return;
    engine.clearInk();
    for (const st of work.strokes) {
      engine.ensurePaper(st.params);
      engine.depositStroke(st.samples, st.params);
    }
  }, [work]);

  // 叠加参考层
  useEffect(() => {
    const c = overlayRef.current;
    if (!c) return;
    c.width = SIM_GRID;
    c.height = SIM_GRID;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, SIM_GRID, SIM_GRID);
    if (entry && overlayOn) {
      drawEntryPaths(ctx, entry, SIM_GRID, {
        stroke: 'rgba(154,59,46,0.85)',
        width: 3,
        opacity: 0.8,
      });
    }
  }, [entry, overlayOn]);

  async function runScore(): Promise<void> {
    if (!work || !entry) {
      toast('该作品没有关联字帖，无法比对');
      return;
    }
    const result = scoreWork(work.strokes, entry, SIM_GRID);
    setScoreView(result);
    const heatCanvas = heatRef.current;
    if (heatCanvas) {
      heatCanvas.width = result.size;
      heatCanvas.height = result.size;
      heatCanvas.getContext('2d')!.putImageData(new ImageData(result.heatmap, result.size, result.size), 0, 0);
    }
    const heatmap = rgbaToDataURL(result.heatmap, result.size);
    await workRepo.addScore(work.id, {
      charId: work.charId,
      score: result.breakdown,
      heatmap,
    });
    await refreshWorks();
    toast(`评分完成：综合 ${result.breakdown.total} 分`);
  }

  const progress = useMemo(() => {
    if (!work) return [];
    return progressSeries(work.scores.map((s) => ({ createdAt: s.createdAt, score: s.score })));
  }, [work]);

  return (
    <div className="layout-2col">
      <div className="card">
        <h2 className="section-title">临帖比对</h2>
        <div className="control-row">
          <label>
            <span>作品</span>
          </label>
          <select value={work?.id ?? ''} onChange={(e) => setCompareWork(e.target.value || null)}>
            {works.length === 0 && <option value="">（暂无作品）</option>}
            {works.map((w) => (
              <option key={w.id} value={w.id}>
                {w.title} · {w.strokes.length}笔
              </option>
            ))}
          </select>
        </div>
        <div className="stroke-item" style={{ marginBottom: 12 }}>
          <span>参考字帖：</span>
          <b>{entry ? `${entry.char}（${entry.strokeCount}笔）` : '无关联字帖'}</b>
        </div>
        <div className="btn-row" style={{ marginBottom: 14 }}>
          <button className="btn primary" onClick={() => void runScore()} disabled={!work || !entry}>
            开始比对评分
          </button>
          <button className={`btn ${overlayOn ? 'primary' : ''}`} onClick={() => setOverlayOn((v) => !v)}>
            字帖叠加轮廓
          </button>
        </div>

        {scoreView && (
          <>
            <h2 className="section-title">分数明细</h2>
            <div className="pill-row" style={{ marginBottom: 14 }}>
              <div className="score-pill">
                <b>{scoreView.breakdown.total}</b>
                <span>综合</span>
              </div>
              <div className="score-pill">
                <b>{scoreView.breakdown.position}</b>
                <span>位置</span>
              </div>
              <div className="score-pill">
                <b>{scoreView.breakdown.width}</b>
                <span>粗细</span>
              </div>
              <div className="score-pill">
                <b>{scoreView.breakdown.coverage}</b>
                <span>覆盖</span>
              </div>
              <div className="score-pill">
                <b>{scoreView.breakdown.strokeCount}</b>
                <span>笔数</span>
              </div>
            </div>
            <p className="muted">
              热力图：绿色为重合区，红色是你写出字帖轮廓外的部分，蓝色是字帖有而你没写到的缺笔。
            </p>
          </>
        )}

        {progress.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <h2 className="section-title">本作品历次评分</h2>
            <ProgressChart points={progress} />
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card">
          <h2 className="section-title">练习 vs 字帖叠加</h2>
          <div className="canvas-stage">
            <canvas ref={glRef} />
            <canvas ref={overlayRef} className="overlay" />
          </div>
        </div>
        <div className="card">
          <h2 className="section-title">差异热力图</h2>
          <div className="canvas-stage">
            <canvas ref={heatRef} style={{ background: 'var(--paper)' }} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ProgressChart({
  points,
}: {
  points: Array<{ at: number; total: number; position: number; width: number; coverage: number }>;
}): JSX.Element {
  const w = 420;
  const h = 180;
  const pad = 28;
  if (points.length === 0) return <p className="muted">暂无评分记录</p>;
  const x = (i: number): number => pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
  const y = (v: number): number => h - pad - (v / 100) * (h - pad * 2);
  const line = (key: 'total' | 'position' | 'width' | 'coverage'): string =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', background: 'var(--paper)', borderRadius: 8 }}>
      {[0, 25, 50, 75, 100].map((g) => (
        <g key={g}>
          <line x1={pad} x2={w - pad} y1={y(g)} y2={y(g)} stroke="var(--line)" strokeWidth={1} />
          <text x={4} y={y(g) + 4} fontSize={10} fill="var(--ink-soft)">
            {g}
          </text>
        </g>
      ))}
      <path d={line('total')} fill="none" stroke="#9a3b2e" strokeWidth={2.4} />
      <path d={line('position')} fill="none" stroke="#2f5aa8" strokeWidth={1.4} />
      <path d={line('width')} fill="none" stroke="#b7791f" strokeWidth={1.4} />
      <path d={line('coverage')} fill="none" stroke="#2e7d4f" strokeWidth={1.4} />
      {points.map((p, i) => (
        <circle key={p.at} cx={x(i)} cy={y(p.total)} r={3.2} fill="#9a3b2e" />
      ))}
    </svg>
  );
}
