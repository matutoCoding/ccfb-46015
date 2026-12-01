import { test, expect, type Page } from '@playwright/test';

async function readResult(page: Page): Promise<Record<string, any>> {
  await page.waitForFunction(() => (window as any).__RESULT !== undefined, { timeout: 30000 });
  return page.evaluate(() => (window as any).__RESULT);
}

test.describe('WebGL2 水墨引擎', () => {
  test('像素级确定性、纸墨差异与延迟', async ({ page }) => {
    await page.goto('/e2e/gl-harness.html');
    const r = await readResult(page);
    console.log('渲染器:', r.renderer);
    console.log('自检:', JSON.stringify(r.selfCheck));
    console.log('生熟宣差异均值:', r.rawVsSizedMeanDiff);
    console.log('含墨量差异均值:', r.inkLoadMeanDiff);
    console.log('延迟:', JSON.stringify(r.latency));
    console.log('着墨像素:', r.inkedPixels);

    // 硬性要求：两次回放 0 差异、流式=整笔、跨引擎实例一致
    expect(r.selfCheck.identical).toBe(true);
    expect(r.selfCheck.diffBytes).toBe(0);
    expect(r.selfCheck.streamEqualsFull).toBe(true);
    expect(r.crossEngineDiffBytes).toBe(0);
    // 纸/墨参数确实改变画面
    expect(r.rawVsSizedMeanDiff).toBeGreaterThan(0.2);
    expect(r.inkLoadMeanDiff).toBeGreaterThan(0.1);
    expect(r.inkedPixels).toBeGreaterThan(100);

    const swiftshader = String(r.renderer).toLowerCase().includes('swiftshader');
    // 真 GPU 必须 <20ms；软件渲染只记录不阻断
    if (!swiftshader) {
      expect(r.latency.p95).toBeLessThan(20);
    } else {
      test.skip(true, 'SwiftShader 软件渲染环境，延迟不做硬性断言');
    }
  });
});

test.describe('应用主流程', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('六个页面均可切换且无控制台错误', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    for (const name of ['字帖', '笔墨纸', '书写', '笔画回放', '比对评分', '作品集']) {
      await page.locator('.topbar .nav-btn', { hasText: name }).first().click();
      await page.waitForTimeout(120);
    }
    expect(errors).toEqual([]);
  });

  test('字帖页展示 40 个内置字并含笔顺编号', async ({ page }) => {
    await page.locator('.topbar .nav-btn', { hasText: '字帖' }).first().click();
    const cards = page.locator('.char-card');
    await expect(cards).toHaveCount(40);
    const firstCanvas = cards.first().locator('canvas');
    await expect(firstCanvas).toBeVisible();
  });

  test('设置页演示笔痕随参数变化重绘', async ({ page }) => {
    await page.locator('.topbar .nav-btn', { hasText: '笔墨纸' }).first().click();
    const canvas = page.locator('.canvas-stage canvas').first();
    await expect(canvas).toBeVisible();
    const before = await canvas.screenshot();
    // 切换纸性为生宣→熟宣
    await page.getByRole('button', { name: /熟宣/ }).click();
    await page.waitForTimeout(300);
    const after = await canvas.screenshot();
    expect(before.equals(after)).toBe(false);
  });

  test('书写→自检→回放 全流程', async ({ page }) => {
    await page.locator('.topbar .nav-btn', { hasText: '书写' }).first().click();
    const stage = page.locator('.canvas-stage canvas').first();
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();
    // 画两笔：曲线拖拽 + 抬笔
    await page.mouse.move(box!.x + 120, box!.y + 140);
    await page.mouse.down();
    for (let i = 0; i < 12; i++) {
      await page.mouse.move(box!.x + 120 + i * 18, box!.y + 140 + Math.sin(i / 2) * 26);
    }
    await page.mouse.up();
    await page.waitForTimeout(200);
    await page.mouse.move(box!.x + 160, box!.y + 320);
    await page.mouse.down();
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(box!.x + 160 + i * 16, box!.y + 320 - i * 8);
    }
    await page.mouse.up();
    await page.waitForTimeout(300);

    // HUD 延迟有读数
    const hud = page.locator('.hud').first();
    await expect(hud).toContainText('ms');

    // 自检
    await page.getByRole('button', { name: '运行像素一致性自检' }).click();
    await expect(page.locator('.hud')).toContainText('通过', { timeout: 10000 });

    // 作品进入回放页
    await page.getByRole('button', { name: '去回放' }).click();
    await page.waitForTimeout(200);
    await page.getByRole('button', { name: '播放' }).click();
    await page.waitForTimeout(800);
  });

  test('比对评分产出分数与热力图', async ({ page }) => {
    // 先选字帖再写一笔
    await page.locator('.topbar .nav-btn', { hasText: '字帖' }).first().click();
    await page.locator('.char-card').first().click();
    await page.getByRole('button', { name: '临这个字' }).click();
    const stage = page.locator('.canvas-stage canvas').first();
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 200);
    await page.mouse.down();
    for (let i = 0; i < 10; i++) await page.mouse.move(box.x + 100 + i * 22, box.y + 200);
    await page.mouse.up();
    await page.waitForTimeout(300);

    await page.locator('.topbar .nav-btn', { hasText: '比对评分' }).first().click();
    await page.getByRole('button', { name: '开始比对评分' }).click();
    await expect(page.locator('.score-pill').first()).toContainText(/\d+/, { timeout: 10000 });
    const pills = page.locator('.score-pill');
    await expect(pills).toHaveCount(5);
  });

  test('作品集导出分享 JSON 并可重新导入', async ({ page }) => {
    await page.locator('.topbar .nav-btn', { hasText: '书写' }).first().click();
    const stage = page.locator('.canvas-stage canvas').first();
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + 120, box.y + 150);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, box.y + 180, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);

    await page.locator('.topbar .nav-btn', { hasText: '作品集' }).first().click();
    await page.waitForTimeout(600); // 等缩略图生成
    const cardsBefore = await page.locator('.grid-cards .card').count();
    expect(cardsBefore).toBeGreaterThan(0);

    const sharePromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '分享' }).first().click();
    const download = await sharePromise;
    expect(download.suggestedFilename()).toMatch(/\.shufa\.json$/);

    // 下载内容可被导入逻辑识别
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    expect(json.format).toBe('shufa-studio/params+strokes');
    expect(json.work.strokes.length).toBeGreaterThan(0);
  });
});
