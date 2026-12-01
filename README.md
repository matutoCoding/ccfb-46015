# 墨痕 · 书法临帖工作室

浏览器内的书法笔触复现与临帖比对系统。TypeScript + WebGL2，毛笔/墨/宣纸渗化全部自写
shader，作品持久化在 IndexedDB。

## 核心能力

| 页面 | 功能 |
| --- | --- |
| 字帖 | 内置楷/行各 20 字（含笔顺编号）；导入图片自动二值化、连通域切单字 |
| 笔墨纸 | 笔毛长度/弹性/收尖、含墨量/黏度/浓度、生熟宣/施胶度/纤维，实时预览、预设存取 |
| 书写 | 鼠标/数位板（原生压感），压力+速度决定笔锋，影格临帖，实时延迟 HUD，一致性自检 |
| 笔画回放 | 时间轴播放、0.5/1/2x、任意拖动，起笔/行笔/收笔自动分段高亮 |
| 比对评分 | 字帖叠加、位置/粗细/覆盖/笔数四维评分、差异热力图、历次进步曲线 |
| 作品集 | 缩略图、1024px 高清 PNG 导出、参数+笔迹 JSON 分享/再导入、同字进步曲线 |

## 确定性设计（像素级回放一致的根基）

1. **录制只存原始采样点** `{t,x,y,p}` + 落笔时的笔墨纸参数快照。`t` 仅控制回放节奏，
   不参与任何几何/墨色计算。
2. **笔锋几何是采样点的纯函数**（`src/core/brush.ts`）：按固定弧长子步重采样，弹簧笔毫
   用固定步长显式欧拉积分，速度取自空间采样密度而非墙钟，因此事件到达快慢不影响结果。
3. **墨色模拟固定调用序列**（`src/gl/InkEngine.ts`）：每个 ribbon quad 固定
   `deposit → 2 次扩散`，一笔结束固定 8 次收尾扩散。实时书写与回放共用同一条
   `renderQuads` 路径，只在「何时调用」上不同。
4. **无随机源**：shader 噪声全部来自整数坐标哈希 + 种子，禁用 `Math.random`/时间 uniform。
5. 浮点纹理（RGBA16F，无此扩展时回退 RGBA8）+ NEAREST，避免过滤/格式抖动。

书写页「运行像素一致性自检」会：整笔渲染两次比对（须 0 差异字节）、流式分批渲染 vs
整笔渲染比对、跨引擎实例比对。CI 中由 Playwright 在真实 Chromium 上自动验证。

## 延迟

引擎构造时做一次 GPU 预热，把驱动惰性编译移出真实书写。实测（RTX 3060，512² 网格）
单事件处理 P50 ≈ 0.1ms、P95 ≈ 0.4ms、最大 < 1ms，远低于 20ms 目标。HUD 显示滚动 P95。

## 目录

```
src/core   纯逻辑：笔锋几何、分段、评分、随机哈希、输入、图片切字（可单测，无 DOM/GL 依赖）
src/gl     WebGL2 引擎与 GLSL（纸纹理/着墨/渗化/合成）
src/storage IndexedDB 仓库、导入导出
src/pages  六个页面
e2e        Playwright：GL 确定性测试台 + 应用主流程
scripts    内置字帖生成器（hanzi-writer-data → 40 字 + PNG 预览）
```

## 命令

```bash
npm install
npm run gen:copybook   # 重新生成内置 40 字帖（产物已入库，通常无需跑）
npm run dev
npm test               # Vitest 纯逻辑单测
npm run build
npx playwright test    # 需先 npm run dev 或让其自动起服务
```

> Playwright 默认指向本机 Chromium（见 `playwright.config.ts` 的 executablePath），
> 可用环境变量 `PW_CHROME` 覆盖；WebGL 后端在本机用 D3D11（`--use-angle=gl` 在部分
> 环境取不到上下文）。
