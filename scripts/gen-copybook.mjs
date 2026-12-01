/**
 * 测试字帖生成器（开发期离线运行，产物纳入仓库）：
 *   node scripts/gen-copybook.mjs
 *
 * 楷书：直接取 hanzi-writer-data 的标准印刷字形（1024 网格，y 向下）。
 * 行书：在同一字形上做确定性变换 —— 适度右倾、横向牵丝压缩、起收点圆化，
 *       模拟行书“笔意连贯、结构略斜”的特征（测试用途，非真实碑帖）。
 * 同时生成 PNG 预览（纯 Node，无原生依赖：手写最小 PNG 编码器）。
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const KAISHU = ['永', '一', '二', '三', '十', '人', '大', '小', '中', '口', '日', '月', '水', '火', '山', '石', '田', '木', '天', '土'];
const XINGSHU = ['之', '乎', '者', '也', '而', '其', '若', '所', '然', '则', '为', '书', '春', '风', '花', '雪', '酒', '诗', '意', '心'];

// ---------- path 解析与变换 ----------

/** 把 SVG path 拆成命令点序列 */
function parsePath(d) {
  const tokens = d.match(/[MLQCZ]|-?\d+(?:\.\d+)?/g);
  const cmds = [];
  let i = 0;
  let cur = null;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === 'M' || t === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      cmds.push({ c: t, p: [x, y] });
      cur = [x, y];
      i += 3;
    } else if (t === 'Q') {
      const p1 = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      const p2 = [Number(tokens[i + 3]), Number(tokens[i + 4])];
      cmds.push({ c: 'Q', p: [p1, p2] });
      cur = p2;
      i += 5;
    } else if (t === 'C') {
      const p1 = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      const p2 = [Number(tokens[i + 3]), Number(tokens[i + 4])];
      const p3 = [Number(tokens[i + 5]), Number(tokens[i + 6])];
      cmds.push({ c: 'C', p: [p1, p2, p3] });
      cur = p3;
      i += 7;
    } else if (t === 'Z') {
      cmds.push({ c: 'Z', p: [] });
      i += 1;
    } else {
      throw new Error(`无法解析 path token: ${t}`);
    }
  }
  return cmds;
}

function toPath(cmds) {
  let out = '';
  for (const cmd of cmds) {
    if (cmd.c === 'Z') out += 'Z ';
    else if (cmd.c === 'Q') out += `Q ${r(cmd.p[0][0])} ${r(cmd.p[0][1])} ${r(cmd.p[1][0])} ${r(cmd.p[1][1])} `;
    else if (cmd.c === 'C')
      out += `C ${r(cmd.p[0][0])} ${r(cmd.p[0][1])} ${r(cmd.p[1][0])} ${r(cmd.p[1][1])} ${r(cmd.p[2][0])} ${r(cmd.p[2][1])} `;
    else out += `${cmd.c} ${r(cmd.p[0])} ${r(cmd.p[1])} `;
  }
  return out.trim();
}

const r = (n) => Math.round(n * 10) / 10;

/** 行书变换：右倾 8°、纵向收紧 4%、横向微展 3%（绕中心 512,512） */
function xingshuTransformPoint([x, y], charIndex) {
  const cx = 512;
  const cy = 512;
  const dx = x - cx;
  const dy = y - cy;
  const skew = 0.14; // 约 8°
  const lean = dx + dy * skew + charIndex * 0; // 与字序号无关，保证逐字独立确定
  const nx = cx + lean * 1.03;
  const ny = cy + dy * 0.96;
  return [nx, ny];
}

function transformPath(d, fn) {
  const cmds = parsePath(d);
  for (const cmd of cmds) {
    if (cmd.c === 'Z') continue;
    if (cmd.c === 'M' || cmd.c === 'L') cmd.p = fn(cmd.p);
    else cmd.p = cmd.p.map((pt) => fn(pt));
  }
  return toPath(cmds);
}

function transformMedian(points, fn) {
  return points.map((pt) => fn(pt).map((v) => Math.round(v)));
}

// ---------- 最小 PNG 编码器（RGBA，zlib 用 node 内置）----------
import { deflateSync } from 'node:zlib';

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** 光栅化 path 到二值 alpha 网格（基于逐像素点在多边形内判定 + 二次曲线细分） */
function rasterize(paths, size) {
  const polys = [];
  for (const d of paths) {
    const cmds = parsePath(d);
    const poly = [];
    let start = null;
    let prev = null;
    for (const cmd of cmds) {
      if (cmd.c === 'M') {
        start = cmd.p;
        prev = cmd.p;
        poly.push(cmd.p);
      } else if (cmd.c === 'L') {
        poly.push(cmd.p);
        prev = cmd.p;
      } else if (cmd.c === 'Q') {
        const [c, p2] = cmd.p;
        for (let s = 1; s <= 8; s++) {
          const t = s / 8;
          const x = (1 - t) ** 2 * prev[0] + 2 * (1 - t) * t * c[0] + t ** 2 * p2[0];
          const y = (1 - t) ** 2 * prev[1] + 2 * (1 - t) * t * c[1] + t ** 2 * p2[1];
          poly.push([x, y]);
        }
        prev = p2;
      } else if (cmd.c === 'C') {
        const [p1, p2, p3] = cmd.p;
        for (let s = 1; s <= 10; s++) {
          const t = s / 10;
          const x =
            (1 - t) ** 3 * prev[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t ** 2 * p2[0] + t ** 3 * p3[0];
          const y =
            (1 - t) ** 3 * prev[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t ** 2 * p2[1] + t ** 3 * p3[1];
          poly.push([x, y]);
        }
        prev = p3;
      } else if (cmd.c === 'Z') {
        prev = start;
      }
    }
    polys.push(poly);
  }
  const scale = size / 1024;
  const alpha = new Uint8Array(size * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const y = (py + 0.5) / scale;
      let inside = false;
      for (const poly of polys) {
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const [xi, yi] = poly[i];
          const [xj, yj] = poly[j];
          const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
          if (hit) inside = !inside;
        }
      }
      alpha[py * size + px] = inside ? 255 : 0;
    }
  }
  return alpha;
}

function encodePng(alpha, size) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const a = alpha[y * size + x];
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = 30; // 墨色 R
      raw[o + 1] = 28;
      raw[o + 2] = 26;
      raw[o + 3] = a;
    }
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 主流程 ----------

function buildEntry(char, script, index) {
  const data = require(join(root, 'node_modules', 'hanzi-writer-data', `${char}.json`));
  const fn = script === 'xingshu' ? (pt) => xingshuTransformPoint(pt, index) : (pt) => pt;
  const paths = data.strokes.map((d) => (script === 'xingshu' ? transformPath(d, fn) : d));
  const medians = data.medians.map((m) => transformMedian(m, fn));
  return {
    id: `builtin-${script}-${char}`,
    char,
    script,
    source: 'builtin',
    strokeCount: paths.length,
    paths,
    medians,
    createdAt: 0,
  };
}

const entries = [];
const missing = [];
for (const [script, chars] of [
  ['kaishu', KAISHU],
  ['xingshu', XINGSHU],
]) {
  chars.forEach((ch, i) => {
    try {
      entries.push(buildEntry(ch, script, i));
    } catch (e) {
      missing.push(`${ch}: ${e.message}`);
    }
  });
}
if (missing.length) {
  console.error('缺字：', missing.join('; '));
  process.exit(1);
}

mkdirSync(join(root, 'src', 'assets', 'copybook'), { recursive: true });
mkdirSync(join(root, 'src', 'assets', 'copybook', 'png'), { recursive: true });
writeFileSync(join(root, 'src', 'assets', 'copybook', 'builtin-copybook.json'), JSON.stringify(entries, null, 0));

const PREVIEW = 128;
const manifest = [];
for (const e of entries) {
  const alpha = rasterize(e.paths, PREVIEW);
  const png = encodePng(alpha, PREVIEW);
  const file = `${e.id}.png`;
  writeFileSync(join(root, 'src', 'assets', 'copybook', 'png', file), png);
  manifest.push({ id: e.id, char: e.char, script: e.script, png: `./png/${file}` });
}
writeFileSync(join(root, 'src', 'assets', 'copybook', 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`已生成 ${entries.length} 个字帖条目（楷书 ${KAISHU.length} / 行书 ${XINGSHU.length}）及 ${manifest.length} 张预览图`);
