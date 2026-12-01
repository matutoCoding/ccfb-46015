/**
 * 确定性随机与整数哈希。
 * 模拟链路（含 GLSL）需要可复现的伪随机：TS 与 shader 使用同一族整数哈希思路。
 */

/** 32 位整数循环哈希 → [0,1)，纯函数，输入相同输出永远相同 */
export function hash32(ix: number, iy: number, seed: number): number {
  let h = (ix | 0) ^ Math.imul(iy | 0, 19349663) ^ Math.imul(seed | 0, 73856093);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 可种子化的连续伪随机流（mulberry32），用于字帖生成等离线场景 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 一维平滑值噪声，格点用 hash32 */
export function valueNoise1D(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash32(i, 0, seed);
  const b = hash32(i + 1, 0, seed);
  return a + (b - a) * u;
}

/** 二维值噪声（双线性 + smoothstep） */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash32(ix, iy, seed);
  const b = hash32(ix + 1, iy, seed);
  const c = hash32(ix, iy + 1, seed);
  const d = hash32(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** 多倍频分形噪声，octaves 固定以便确定性 */
export function fbm2D(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2D(x * freq, y * freq, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}
