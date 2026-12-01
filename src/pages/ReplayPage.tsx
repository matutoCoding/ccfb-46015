import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { SIM_GRID, type StrokeRecord, type WorkRecord } from '../core/types';
import { InkEngine } from '../gl/InkEngine';
import { buildStrokeGeometry } from '../core/brush';
import { workRepo } from '../storage/work-repo';
import { toast } from '../components/Toast';

interface TimelineItem {
  stroke: StrokeRecord;
  /** 在整幅时间轴上的起点/终点 ms */
  t0: number;
  t1: number;
  index: number;
}

const SPEEDS = [0.5, 1, 2];

export function ReplayPage(): JSX.Element {
  const works = useStore((s) => s.works);
  const replayId = useStore((s) => s.replayWorkId);
  const setReplayWork = useStore((s) => s.setReplayWork);
  const refreshWorks = useStore((s) => s.refreshWorks);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const rafRef = useRef<number | null>(null);
  const playStartWall = useRef(0);
  const playFromMs = useRef(0);

  const [work, setWork] = useState<WorkRecord | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [cursorMs, setCursorMs] = useState(0);
  const [activeStroke, setActiveStroke] = useState(-1);
  const [phaseFilter, setPhaseFilter] = useState<'all' | 'start' | 'middle' | 'end'>('all');

  useEffect(() => {
    void refreshWorks();
  }, [refreshWorks]);

  useEffect(() => {
    if (!replayId) {
      setWork(works[0] ?? null);
      return;
    }
    void workRepo.get(replayId).then((w) => setWork(w ?? null));
  }, [replayId, works]);

  // 时间轴：每笔用录制时间戳，笔画之间补 240ms 间隔便于观看
  const timeline = useMemo<TimelineItem[]>(() => {
    if (!work) return [];
    let cursor = 0;
    return work.strokes.map((stroke, index) => {
      const duration = Math.max(120, stroke.samples[stroke.samples.length - 1]?.t ?? 0);
      const item = { stroke, t0: cursor, t1: cursor + duration, index };
      cursor += duration + 240;
      return item;
    });
  }, [work]);
  const totalMs = timeline.at(-1)?.t1 ?? 0;

  // 引擎初始化
  useEffect(() => {
    if (!canvasRef.current) return;
    const engine = new InkEngine(canvasRef.current, SIM_GRID);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  /**
   * 确定性渲染到指定时间轴位置：
   * 完全重放 [0, cursor] 内所有 quad。因为每笔的 quad 序列与扩散步数固定，
   * 任意 cursor 位置的画面都只取决于数据，与播放次数/速度无关。
   */
  const renderAtExact = (ms: number): void => {
    const engine = engineRef.current;
    if (!engine || !work) return;
    engine.clearInk();
    let current = -1;
    for (const item of timeline) {
      const localMs = ms - item.t0;
      if (localMs < 0) break;
      engine.ensurePaper(item.stroke.params);
      const allQuads = InkEngine.quadsOf(item.stroke.samples, item.stroke.params);
      const ratio = Math.min(1, localMs / Math.max(1, item.t1 - item.t0));
      const count = ratio >= 1 ? allQuads.length : Math.max(0, Math.floor(allQuads.length * ratio));
      for (let i = 0; i < count; i++) {
        engine.depositQuadPublic(allQuads[i], item.stroke.params);
        engine.diffusePublic(2);
      }
      if (count >= allQuads.length) engine.flush();
      current = item.index;
    }
    engine.composite();
    setActiveStroke(current);
  };

  useEffect(() => {
    if (!work) return;
    renderAtExact(0);
    setCursorMs(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work]);

  const stopRaf = (): void => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  };

  const play = (): void => {
    if (!work || totalMs === 0) return;
    if (cursorMs >= totalMs) {
      setCursorMs(0);
      playFromMs.current = 0;
    } else {
      playFromMs.current = cursorMs;
    }
    playStartWall.current = performance.now();
    setPlaying(true);
    const tick = (): void => {
      const elapsed = (performance.now() - playStartWall.current) * speed + playFromMs.current;
      if (elapsed >= totalMs) {
        renderAtExact(totalMs);
        setCursorMs(totalMs);
        setPlaying(false);
        stopRaf();
        return;
      }
      renderAtExact(elapsed);
      setCursorMs(elapsed);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const pause = (): void => {
    stopRaf();
    setPlaying(false);
  };

  useEffect(() => stopRaf, []);

  const phaseInfo = useMemo(() => {
    if (!work || activeStroke < 0) return null;
    const stroke = work.strokes[activeStroke];
    if (!stroke) return null;
    const geom = buildStrokeGeometry(stroke.samples, stroke.params);
    return geom.phases.map((ph) => ({
      ...ph,
      label: ph.kind === 'start' ? '起笔' : ph.kind === 'middle' ? '行笔' : '收笔',
    }));
  }, [work, activeStroke]);

  return (
    <div className="layout-2col">
      <div className="card">
        <h2 className="section-title">笔画回放</h2>
        <div className="control-row">
          <select value={replayId ?? work?.id ?? ''} onChange={(e) => setReplayWork(e.target.value || null)}>
            {works.length === 0 && <option value="">（暂无作品）</option>}
            {works.map((w) => (
              <option key={w.id} value={w.id}>
                {w.title} · {w.strokes.length}笔
              </option>
            ))}
          </select>
        </div>
        <div className="btn-row" style={{ marginBottom: 12 }}>
          <button className="btn primary" disabled={!work} onClick={playing ? pause : play}>
            {playing ? '暂停' : '播放'}
          </button>
          <button className="btn" disabled={!work} onClick={() => renderAtExact(0)}>
            回到开头
          </button>
          {SPEEDS.map((sp) => (
            <button key={sp} className={`btn ${speed === sp ? 'primary' : ''}`} onClick={() => setSpeed(sp)}>
              {sp}x
            </button>
          ))}
        </div>
        <div className="control-row">
          <label>
            <span>时间轴</span>
            <b>
              {Math.round(cursorMs)} / {Math.round(totalMs)} ms
            </b>
          </label>
          <input
            type="range"
            min={0}
            max={Math.max(1, totalMs)}
            value={cursorMs}
            onChange={(e) => {
              pause();
              const v = Number(e.target.value);
              setCursorMs(v);
              renderAtExact(v);
            }}
          />
        </div>
        <div className="control-row">
          <label>
            <span>分段高亮</span>
          </label>
          <div className="btn-row">
            {(['all', 'start', 'middle', 'end'] as const).map((k) => (
              <button
                key={k}
                className={`btn ${phaseFilter === k ? 'primary' : ''}`}
                onClick={() => setPhaseFilter(k)}
              >
                {k === 'all' ? '全部' : k === 'start' ? '起笔' : k === 'middle' ? '行笔' : '收笔'}
              </button>
            ))}
          </div>
        </div>

        <h2 className="section-title" style={{ marginTop: 18 }}>
          笔画列表 {activeStroke >= 0 && <span className="tag">当前第 {activeStroke + 1} 笔</span>}
        </h2>
        <div className="stroke-list">
          {timeline.map((item) => {
            const geom = buildStrokeGeometry(item.stroke.samples, item.stroke.params);
            return (
              <div key={item.stroke.id} className={`stroke-item ${item.index === activeStroke ? 'active' : ''}`}>
                <span>第 {item.index + 1} 笔</span>
                <span className="muted">{item.stroke.samples.length} 采样点</span>
                <span className="muted">{geom.vertices.length} 脊线点</span>
                <button
                  className="btn"
                  style={{ marginLeft: 'auto', padding: '3px 10px' }}
                  onClick={() => {
                    pause();
                    setCursorMs(item.t0);
                    renderAtExact(item.t0);
                    toast(`定位到第 ${item.index + 1} 笔起笔`);
                  }}
                >
                  跳转
                </button>
              </div>
            );
          })}
          {timeline.length === 0 && <p className="muted">还没有作品，先去「书写」页落笔。</p>}
        </div>

        {phaseInfo && (
          <div style={{ marginTop: 14 }}>
            <h2 className="section-title">本笔分段（脊线顶点区间）</h2>
            {phaseInfo.map((ph) => (
              <div
                key={ph.kind}
                className="stroke-item"
                style={{
                  opacity: phaseFilter === 'all' || phaseFilter === ph.kind ? 1 : 0.35,
                }}
              >
                <span className={`phase-chip phase-${ph.kind}`}>{ph.label}</span>
                <span className="muted">
                  顶点 {ph.begin}–{ph.end}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="canvas-stage">
          <canvas ref={canvasRef} />
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          回放按录制时间戳推进，但每一帧都从空白宣纸按固定 quad/扩散序列重放，因此拖到任意时刻、重复播放任意次，像素结果完全一致。
        </p>
      </div>
    </div>
  );
}
