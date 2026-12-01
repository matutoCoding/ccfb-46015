import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import type { WorkRecord } from '../core/types';
import { workRepo } from '../storage/work-repo';
import { exportWorkJSON, exportWorkPNG, importWorkJSON, renderWorkToCanvas } from '../storage/export';
import { toast } from '../components/Toast';

export function PortfolioPage(): JSX.Element {
  const works = useStore((s) => s.works);
  const refreshWorks = useStore((s) => s.refreshWorks);
  const setReplayWork = useStore((s) => s.setReplayWork);
  const setCompareWork = useStore((s) => s.setCompareWork);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [charFilter, setCharFilter] = useState<string>('all');

  useEffect(() => {
    void refreshWorks();
  }, [refreshWorks]);

  const chars = useMemo(() => {
    const map = new Map<string, number>();
    for (const w of works) if (w.charId) map.set(w.charId, (map.get(w.charId) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [works]);

  const visible = useMemo(
    () => (charFilter === 'all' ? works : works.filter((w) => w.charId === charFilter)),
    [works, charFilter],
  );

  async function ensureThumbnail(work: WorkRecord): Promise<void> {
    if (work.thumbnail) return;
    const canvas = await renderWorkToCanvas(work, 256);
    work.thumbnail = canvas.toDataURL('image/png');
    await workRepo.save(work);
    await refreshWorks();
  }

  useEffect(() => {
    for (const w of works) {
      if (!w.thumbnail && w.strokes.length > 0) void ensureThumbnail(w);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [works.map((w) => w.id).join(','), works.map((w) => w.strokes.length).join(',')]);

  async function handleImport(file: File): Promise<void> {
    try {
      const w = await importWorkJSON(file);
      await refreshWorks();
      toast(`已导入作品「${w.title}」`);
    } catch (e) {
      toast(`导入失败：${(e as Error).message}`);
    }
  }

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h2 className="section-title">
          作品集 <span className="tag">{works.length} 幅</span>
        </h2>
        <div className="btn-row">
          <button className="btn primary" onClick={() => fileRef.current?.click()}>
            导入参数文件
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImport(f);
              e.target.value = '';
            }}
          />
          <select value={charFilter} onChange={(e) => setCharFilter(e.target.value)} style={{ maxWidth: 200 }}>
            <option value="all">全部单字</option>
            {chars.map(([id, count]) => (
              <option key={id} value={id}>
                {id}（{count} 幅）
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid-cards">
        {visible.map((w) => (
          <div key={w.id} className="card" style={{ padding: 12 }}>
            <div
              style={{
                aspectRatio: '1',
                borderRadius: 8,
                overflow: 'hidden',
                background: 'var(--paper)',
                border: '1px solid var(--line)',
              }}
            >
              {w.thumbnail ? (
                <img src={w.thumbnail} alt={w.title} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <div className="muted" style={{ padding: 12 }}>
                  空白作品
                </div>
              )}
            </div>
            <h3 style={{ margin: '10px 0 4px', fontSize: 14 }}>{w.title}</h3>
            <p className="muted" style={{ margin: '0 0 8px' }}>
              {w.strokes.length} 笔 · 评分 {w.scores.length} 次
              {w.scores.length > 0 && (
                <>
                  {' '}
                  · 最近 <b>{w.scores[w.scores.length - 1].score.total}</b> 分
                </>
              )}
            </p>
            <div className="btn-row">
              <button className="btn" style={{ padding: '4px 10px' }} onClick={() => setReplayWork(w.id)}>
                回放
              </button>
              <button className="btn" style={{ padding: '4px 10px' }} onClick={() => setCompareWork(w.id)}>
                评分
              </button>
              <button
                className="btn"
                style={{ padding: '4px 10px' }}
                disabled={busy === w.id || w.strokes.length === 0}
                onClick={async () => {
                  setBusy(w.id);
                  try {
                    await exportWorkPNG(w);
                    toast('高清 PNG 已导出（1024px）');
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                PNG
              </button>
              <button
                className="btn"
                style={{ padding: '4px 10px' }}
                onClick={() => {
                  exportWorkJSON(w);
                  toast('参数文件已导出');
                }}
              >
                分享
              </button>
              <button
                className="btn"
                style={{ padding: '4px 10px', color: 'var(--accent)' }}
                onClick={async () => {
                  if (!window.confirm(`删除作品「${w.title}」？`)) return;
                  await workRepo.remove(w.id);
                  await refreshWorks();
                }}
              >
                删
              </button>
            </div>
          </div>
        ))}
        {visible.length === 0 && <p className="muted">还没有作品。去「书写」页写第一笔吧。</p>}
      </div>

      <CharProgress />
    </div>
  );
}

/** 同一个字多次练习的进步曲线（跨作品聚合该字的全部评分） */
function CharProgress(): JSX.Element {
  const works = useStore((s) => s.works);
  const [series, setSeries] = useState<Array<{ charId: string; points: Array<{ at: number; total: number }> }>>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const byChar = new Map<string, Array<{ at: number; total: number }>>();
      for (const w of works) {
        if (!w.charId) continue;
        const list = await workRepo.scoresOfChar(w.charId);
        const arr = byChar.get(w.charId) ?? [];
        for (const sc of list) arr.push({ at: sc.createdAt, total: sc.score.total });
        byChar.set(w.charId, arr);
      }
      if (cancelled) return;
      setSeries(
        [...byChar.entries()]
          .map(([charId, points]) => ({ charId, points: points.sort((a, b) => a.at - b.at) }))
          .filter((s) => s.points.length >= 2),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [works]);

  if (series.length === 0) return <></>;
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <h2 className="section-title">同字进步曲线（至少两次评分才显示）</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14 }}>
        {series.map((s) => (
          <MiniLine key={s.charId} charId={s.charId} points={s.points} />
        ))}
      </div>
    </div>
  );
}

function MiniLine({ charId, points }: { charId: string; points: Array<{ at: number; total: number }> }): JSX.Element {
  const w = 260;
  const h = 120;
  const pad = 22;
  const x = (i: number): number => pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
  const y = (v: number): number => h - pad - (v / 100) * (h - pad * 2);
  const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(p.total)}`).join(' ');
  const first = points[0].total;
  const last = points[points.length - 1].total;
  return (
    <div style={{ background: 'var(--paper)', borderRadius: 8, padding: 8 }}>
      <div className="muted" style={{ marginBottom: 4 }}>
        {charId} · {first} → <b style={{ color: last >= first ? 'var(--good)' : 'var(--accent)' }}>{last}</b>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%' }}>
        {[25, 50, 75].map((g) => (
          <line key={g} x1={pad} x2={w - pad} y1={y(g)} y2={y(g)} stroke="var(--line)" />
        ))}
        <path d={d} fill="none" stroke="#9a3b2e" strokeWidth={2} />
        {points.map((p, i) => (
          <circle key={p.at} cx={x(i)} cy={y(p.total)} r={3} fill="#9a3b2e" />
        ))}
      </svg>
    </div>
  );
}
