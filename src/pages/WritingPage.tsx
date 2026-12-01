import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { SIM_GRID, type PointerSample, type StrokeRecord, type WorkRecord } from '../core/types';
import { InkEngine } from '../gl/InkEngine';
import { InputController } from '../core/input-controller';
import { workRepo } from '../storage/work-repo';
import { uid } from '../core/ids';
import { drawEntryPaths } from '../components/copybook-draw';
import { toast } from '../components/Toast';

export function WritingPage(): JSX.Element {
  const params = useStore((s) => s.params);
  const copybooks = useStore((s) => s.copybooks);
  const imported = useStore((s) => s.importedCopybooks);
  const selectedId = useStore((s) => s.selectedEntryId);
  const selectEntry = useStore((s) => s.selectEntry);
  const reportLatency = useStore((s) => s.reportLatency);
  const reportDeterminism = useStore((s) => s.reportDeterminism);
  const refreshWorks = useStore((s) => s.refreshWorks);
  const setReplayWork = useStore((s) => s.setReplayWork);

  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const inputRef = useRef<InputController | null>(null);
  const workRef = useRef<WorkRecord | null>(null);
  const paramsRef = useRef(params);
  const quadsRef = useRef<Float32Array[]>([]);
  const samplesRef = useRef<PointerSample[]>([]);
  const latencyWindow = useRef<number[]>([]);

  const [workId, setWorkId] = useState<string | null>(null);
  const [strokeCount, setStrokeCount] = useState(0);
  const [showGuide, setShowGuide] = useState(true);
  const [showMedian, setShowMedian] = useState(false);
  const [selfCheck, setSelfCheck] = useState<string>('尚未自检');

  const entry = useMemo(
    () => [...copybooks, ...imported].find((e) => e.id === selectedId) ?? null,
    [copybooks, imported, selectedId],
  );
  const allEntries = useMemo(() => [...copybooks, ...imported], [copybooks, imported]);

  useEffect(() => {
    paramsRef.current = params;
    engineRef.current?.ensurePaper(params);
    engineRef.current?.composite();
  }, [params]);

  // 引擎 + 输入装配
  useEffect(() => {
    if (!glCanvasRef.current) return;
    const engine = new InkEngine(glCanvasRef.current, SIM_GRID);
    engineRef.current = engine;
    engine.ensurePaper(paramsRef.current);

    const input = new InputController(glCanvasRef.current, {
      gridSize: SIM_GRID,
      onSamples: (_all, batch) => {
        const t0 = performance.now();
        samplesRef.current = _all;
        if (batch.length === 1 && _all.length === 1) {
          // 落笔：为新一笔建 quad 缓存
          quadsRef.current = [];
        }
        // 增量几何：只在新采样到达时重算整笔几何（采样率下足够便宜），
        // 仅提交新增 quad，flush 等抬笔后做 —— 与回放路径的调用序列保持一致
        const quads = InkEngine.quadsOf(_all, paramsRef.current);
        const prevCount = quadsRef.current.length;
        if (quads.length > prevCount) {
          // 只增量着墨新增的 [prevCount, quads.length) 区间，历史 quad 不重复提交
          engine.renderQuads(quads, paramsRef.current, {
            fromIndex: prevCount,
            toIndex: quads.length,
            flush: false,
          });
        }
        quadsRef.current = quads;
        const cost = performance.now() - t0;
        latencyWindow.current.push(cost);
        if (latencyWindow.current.length > 30) latencyWindow.current.shift();
        const p95 = percentile(latencyWindow.current, 0.95);
        reportLatency(p95);
      },
      onStrokeEnd: async (samples) => {
        if (samples.length < 2) {
          toast('笔画过短，未记录');
          return;
        }
        // 抬笔 flush：只追加固定收尾扩散，quad 不重复提交
        engine.flush();
        engine.composite();
        const stroke: StrokeRecord = {
          id: uid('stroke'),
          charId: entry?.id ?? null,
          samples: samples.map((s) => ({ ...s })),
          params: JSON.parse(JSON.stringify(paramsRef.current)),
          recordedAt: Date.now(),
        };
        const work = await persistStroke(stroke);
        workRef.current = work;
        setWorkId(work.id);
        setStrokeCount(work.strokes.length);
        await refreshWorks();
        samplesRef.current = [];
        quadsRef.current = [];
      },
    });
    input.attach();
    inputRef.current = input;
    return () => {
      input.detach();
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 字帖参考层
  useEffect(() => {
    const c = overlayRef.current;
    if (!c) return;
    c.width = SIM_GRID;
    c.height = SIM_GRID;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, SIM_GRID, SIM_GRID);
    if (entry && showGuide) {
      drawEntryPaths(ctx, entry, SIM_GRID, {
        stroke: 'rgba(154,59,46,0.5)',
        width: 3,
        opacity: showMedian ? 0.35 : 0.75,
      });
    }
  }, [entry, showGuide, showMedian]);

  const persistStroke = useCallback(
    async (stroke: StrokeRecord): Promise<WorkRecord> => {
      let work = workRef.current;
      if (!work) {
        work = workRepo.createDraft({
          title: entry ? `临·${entry.char}` : '自由练习',
          charId: entry?.id ?? null,
          copybookId: entry?.id ?? null,
          script: entry?.script ?? 'free',
        });
      }
      await workRepo.save(work);
      await workRepo.addStroke(work.id, stroke);
      const saved = await workRepo.get(work.id);
      return saved!;
    },
    [entry],
  );

  const clearPaper = useCallback(() => {
    engineRef.current?.clearInk();
  }, []);

  const newWork = useCallback(() => {
    workRef.current = null;
    setWorkId(null);
    setStrokeCount(0);
    clearPaper();
  }, [clearPaper]);

  const runSelfCheck = useCallback(() => {
    const engine = engineRef.current;
    const work = workRef.current;
    if (!engine || !work || work.strokes.length === 0) {
      toast('先写至少一笔再自检');
      return;
    }
    const report = engine.verifyDeterminism(
      work.strokes.map((s) => ({ samples: s.samples, params: s.params })),
    );
    reportDeterminism(report.identical && report.streamEqualsFull);
    setSelfCheck(
      `两次整笔渲染差异字节 ${report.diffBytes}/${report.totalBytes}；` +
        `流式 vs 整笔 ${report.streamEqualsFull ? '一致' : '不一致'}；纹理 ${report.textureType}`,
    );
    toast(report.identical && report.streamEqualsFull ? '像素级一致性自检通过' : '自检失败，请查看详情');
  }, [reportDeterminism]);

  return (
    <div className="layout-2col">
      <div className="card">
        <h2 className="section-title">书写台</h2>
        <div className="control-row">
          <label>
            <span>临帖字</span>
          </label>
          <select value={selectedId ?? ''} onChange={(e) => selectEntry(e.target.value || null)}>
            <option value="">自由练习（不临帖）</option>
            {allEntries.map((e) => (
              <option key={e.id} value={e.id}>
                {e.char}（{e.script === 'kaishu' ? '楷' : '行'}·{e.strokeCount}笔）
              </option>
            ))}
          </select>
        </div>
        <div className="btn-row" style={{ marginBottom: 12 }}>
          <button className={`btn ${showGuide ? 'primary' : ''}`} onClick={() => setShowGuide((v) => !v)}>
            字帖影格
          </button>
          <button className={`btn ${showMedian ? 'primary' : ''}`} onClick={() => setShowMedian((v) => !v)}>
            淡影模式
          </button>
          <button className="btn" onClick={clearPaper}>
            擦净宣纸
          </button>
          <button className="btn" onClick={newWork}>
            新开一幅
          </button>
        </div>
        <div className="stroke-list">
          <div className="stroke-item">
            <span>当前作品已写</span>
            <b>{strokeCount}</b>
            <span>笔</span>
            {workId && (
              <button className="btn" style={{ marginLeft: 'auto', padding: '3px 10px' }} onClick={() => setReplayWork(workId)}>
                去回放
              </button>
            )}
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <button className="btn primary" onClick={runSelfCheck}>
            运行像素一致性自检
          </button>
          <p className="muted" style={{ marginTop: 8 }}>
            {selfCheck}
          </p>
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          鼠标按下书写（模拟压力 0.5）；数位板/触屏直接取原生压力。HUD 显示几何+着墨调用的 P95 耗时。
        </p>
      </div>

      <div className="card">
        <div className="canvas-stage">
          <canvas ref={glCanvasRef} />
          <canvas ref={overlayRef} className="overlay" />
        </div>
      </div>
    </div>
  );
}

function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return sorted[idx];
}
