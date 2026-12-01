import { useEffect, useRef } from 'react';
import { InkEngine } from '../gl/InkEngine';
import type { WritingParams } from '../core/types';

/**
 * 拥有一个 InkEngine 实例的生命周期。
 *
 * StrictMode 下 effect 会 mount→cleanup→mount：
 * cleanup 只删除 GL 对象、断开引用，不调用 loseContext —— 否则第二次
 * getContext 会拿到已丢失的上下文导致 shader 编译失败、整树崩溃。
 * 真正的上下文随 canvas 节点由 React 回收时自然释放。
 */
export function useInkEngine(gridSize: number) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<InkEngine | null>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    let engine: InkEngine | null = null;
    try {
      engine = new InkEngine(canvasRef.current, gridSize);
      engineRef.current = engine;
    } catch (e) {
      engineRef.current = null;
      console.error('InkEngine 初始化失败', e);
    }
    return () => {
      engineRef.current = null;
      engine?.dispose();
    };
  }, [gridSize]);

  return { canvasRef, engineRef };
}

/** 切换纸参数时同步纸纹理（不擦墨） */
export function syncPaper(engine: InkEngine | null, params: WritingParams): void {
  engine?.ensurePaper(params);
  engine?.composite();
}
