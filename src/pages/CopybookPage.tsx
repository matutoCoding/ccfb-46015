import { useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import type { CopybookEntry } from '../core/types';
import { binarize, boxToEntry, connectedBoxes, loadImage, type CharBox } from '../core/image-import';
import { drawEntryPaths, drawStrokeOrder } from '../components/copybook-draw';
import { toast } from '../components/Toast';

export function CopybookPage(): JSX.Element {
  const copybooks = useStore((s) => s.copybooks);
  const imported = useStore((s) => s.importedCopybooks);
  const selectedId = useStore((s) => s.selectedEntryId);
  const selectEntry = useStore((s) => s.selectEntry);
  const addImported = useStore((s) => s.addImportedEntry);
  const setPage = useStore((s) => s.setPage);
  const [scriptFilter, setScriptFilter] = useState<'all' | 'kaishu' | 'xingshu'>('all');
  const [showOrder, setShowOrder] = useState(true);

  const all = useMemo(() => {
    const list = [...copybooks, ...imported];
    return scriptFilter === 'all' ? list : list.filter((e) => e.script === scriptFilter);
  }, [copybooks, imported, scriptFilter]);

  const selected = all.find((e) => e.id === selectedId) ?? null;

  return (
    <div className="layout-2col">
      <div className="card">
        <h2 className="section-title">
          字帖库 <span className="tag">{all.length} 字</span>
        </h2>
        <div className="btn-row" style={{ marginBottom: 12 }}>
          {(['all', 'kaishu', 'xingshu'] as const).map((k) => (
            <button
              key={k}
              className={`btn ${scriptFilter === k ? 'primary' : ''}`}
              onClick={() => setScriptFilter(k)}
            >
              {k === 'all' ? '全部' : k === 'kaishu' ? '楷书' : '行书'}
            </button>
          ))}
          <button className="btn" onClick={() => setShowOrder((v) => !v)}>
            笔顺 {showOrder ? '开' : '关'}
          </button>
        </div>
        <ImportPanel onImported={addImported} />
      </div>

      <div>
        <div className="grid-cards">
          {all.map((e) => (
            <CharCard
              key={e.id}
              entry={e}
              selected={e.id === selectedId}
              showOrder={showOrder}
              onSelect={() => selectEntry(e.id)}
            />
          ))}
        </div>
        {selected && (
          <div className="card" style={{ marginTop: 18 }}>
            <h2 className="section-title">
              {selected.char}
              <span className="tag">{selected.script === 'kaishu' ? '楷书' : '行书'}</span>
              <span className="tag">{selected.strokeCount} 笔</span>
              {selected.source === 'imported' && <span className="tag">导入</span>}
            </h2>
            <div className="btn-row">
              <button
                className="btn primary"
                onClick={() => {
                  selectEntry(selected.id);
                  setPage('writing');
                }}
              >
                临这个字
              </button>
              <button className="btn" onClick={() => setPage('compare')}>
                去比对
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CharCard({
  entry,
  selected,
  showOrder,
  onSelect,
}: {
  entry: CopybookEntry;
  selected: boolean;
  showOrder: boolean;
  onSelect: () => void;
}): JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const size = 140;
  return (
    <div className={`char-card ${selected ? 'selected' : ''}`} onClick={onSelect}>
      <canvas
        ref={(c) => {
          ref.current = c;
          if (!c) return;
          c.width = size;
          c.height = size;
          const ctx = c.getContext('2d')!;
          ctx.clearRect(0, 0, size, size);
          drawEntryPaths(ctx, entry, size, { fill: 'rgba(35,32,28,0.85)' });
          if (showOrder) drawStrokeOrder(ctx, entry, size);
        }}
        className="glyph"
      />
      <div className="meta">
        <span>{entry.char}</span>
        <span>{entry.strokeCount}笔</span>
      </div>
    </div>
  );
}

function ImportPanel({ onImported }: { onImported: (e: CopybookEntry) => Promise<void> }): JSX.Element {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [boxes, setBoxes] = useState<CharBox[]>([]);
  const [mask, setMask] = useState<Uint8Array | null>(null);
  const [imgW, setImgW] = useState(0);
  const [preview, setPreview] = useState<HTMLCanvasElement | null>(null);

  async function handleFile(file: File): Promise<void> {
    const { canvas, ctx } = await loadImage(file);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const m = binarize(img.data, canvas.width, canvas.height);
    const found = connectedBoxes(m, canvas.width, canvas.height, Math.max(30, (canvas.width * canvas.height) / 40000));
    setMask(m);
    setImgW(canvas.width);
    setBoxes(found);
    setPreview(canvas);
    toast(`识别到 ${found.length} 个候选字，可直接导入`);
  }

  async function confirmImport(): Promise<void> {
    if (!mask || !boxes.length) return;
    let n = 0;
    for (const [i, box] of boxes.entries()) {
      const entry = boxToEntry(mask, imgW, box, i);
      await onImported(entry);
      n++;
    }
    toast(`已导入 ${n} 个单字`);
    setBoxes([]);
    setMask(null);
  }

  return (
    <div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
          e.target.value = '';
        }}
      />
      <div className="btn-row">
        <button className="btn primary" onClick={() => fileRef.current?.click()}>
          导入字帖图片
        </button>
        {boxes.length > 0 && (
          <button className="btn" onClick={() => void confirmImport()}>
            导入切出的 {boxes.length} 字
          </button>
        )}
      </div>
      {preview && boxes.length > 0 && (
        <div style={{ marginTop: 12, position: 'relative' }}>
          <img
            src={preview.toDataURL()}
            style={{ width: '100%', borderRadius: 8, border: '1px solid var(--line)' }}
            alt="导入预览"
          />
          <BoxOverlay boxes={boxes} canvas={preview} />
        </div>
      )}
      <p className="muted" style={{ marginTop: 10 }}>
        自动二值化 + 连通域切字；导入后的字可在卡片中查看笔顺编号。
      </p>
    </div>
  );
}

function BoxOverlay({ boxes, canvas }: { boxes: CharBox[]; canvas: HTMLCanvasElement }): JSX.Element {
  return (
    <svg
      viewBox={`0 0 ${canvas.width} ${canvas.height}`}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
    >
      {boxes.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={b.y}
          width={b.w}
          height={b.h}
          fill="rgba(154,59,46,0.08)"
          stroke="#9a3b2e"
          strokeWidth={3}
        />
      ))}
    </svg>
  );
}
