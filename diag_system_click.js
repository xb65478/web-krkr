const fs = require('fs');
const puppeteer = require('puppeteer');

const TITLE_START = { x: 1084, y: 443, name: 'bt_start' };
const ADVANCE_POINTS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const SYSTEM_BAR_POINTS = [
  { x: 764, y: 690, name: 'bt_hold', motion: 'bt11' },
  { x: 824, y: 690, name: 'bt_save', motion: 'bt12', systemAction: 'save' },
  { x: 876, y: 690, name: 'bt_load', motion: 'bt13', systemAction: 'load' },
  { x: 945, y: 690, name: 'bt_qsave', motion: 'bt14', systemAction: 'qsave' },
  { x: 1018, y: 690, name: 'bt_qload', motion: 'bt15', systemAction: 'qload' },
  { x: 1090, y: 690, name: 'bt_system', motion: 'bt16', systemAction: 'option' },
];
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
}

async function waitForTitleReady(page, events, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    const titleStable = events.some(e =>
      /\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|visibleRenderBridge rasterized path=title\.psb|Player\.draw loaded layer image: title\.psb|\[GFX-LOAD\].*title\.psb|TVPCreateStream: .*title\.psb|ks=title\.ks lbl=\*wait/i.test(e.text)
    );
    if (ready && titleStable) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
}

function parseInputSdl(text) {
  const m = text.match(/\[INPUT-SDL\] (down|up) raw=\((-?\d+),(-?\d+)\) draw=\((-?\d+),(-?\d+)\)/);
  if (!m) return null;
  return {
    phase: m[1],
    rawX: Number(m[2]),
    rawY: Number(m[3]),
    drawX: Number(m[4]),
    drawY: Number(m[5]),
    text,
  };
}

function parseInputLayer(text) {
  const m = text.match(/\[INPUT-LAYER\] (down|up|click) primary=\((-?\d+),(-?\d+)\) hit=([^ ]+) name=([^ ]*) capture=([^ ]*)/);
  if (!m) return null;
  return {
    phase: m[1],
    x: Number(m[2]),
    y: Number(m[3]),
    hit: m[4],
    name: m[5],
    capture: m[6],
    text,
  };
}

async function engineToPage(page, point) {
  return page.evaluate(({ x, y, name }) => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    const style = getComputedStyle(canvas);
    const paddingLeft = parseFloat(style.paddingLeft) || 0;
    const paddingRight = parseFloat(style.paddingRight) || 0;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const contentWidth = rect.width - paddingLeft - paddingRight;
    const contentHeight = rect.height - paddingTop - paddingBottom;
    return {
      name,
      target: { x, y },
      page: {
        x: rect.left + paddingLeft + x * contentWidth / canvas.width,
        y: rect.top + paddingTop + y * contentHeight / canvas.height,
      },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        contentWidth,
        contentHeight,
      },
    };
  }, point);
}

async function getCanvasState(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      ok: !!canvas,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      frameCount: globalThis.__krkr_render?.frameCount || 0,
    };
  });
}

async function waitForConsole(events, startIndex, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = events.slice(startIndex).find(predicate);
    if (found) return found;
    await sleep(50);
  }
  return null;
}

async function waitForTextClickWait(events, startIndex, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const slice = events.slice(startIndex);
    const loopCount = slice.filter(e => /click_wait\.asd.*lbl=\*loop/.test(e.text)).length;
    const stableWin = slice.some(e => /\[RCH-WIN\].*clickWaiting=1/.test(e.text));
    const stableWin2 = slice.some(e => /\[RCH-WIN2\].*inStable=1/.test(e.text));
    if (loopCount >= 4 || (stableWin && stableWin2)) {
      return { loopCount, stableWin, stableWin2 };
    }
    await sleep(50);
  }
  return null;
}

async function clickEngine(page, point, events, t0) {
  const mapped = await engineToPage(page, point);
  const startIndex = events.length;
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[+${elapsed}s][diag] click ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(60);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await sleep(350);

  const slice = events.slice(startIndex);
  const sdl = slice.map(e => e.sdl).filter(Boolean);
  const layers = slice.map(e => e.layer).filter(Boolean);
  return { mapped, sdl, layers, lines: slice.map(e => e.text) };
}

async function clickTitleStart(page, events, t0) {
  await waitForTitleReady(page, events);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = await clickEngine(page, TITLE_START, events, t0);
    if (result.lines.some(line => /\[MOTION-ACTION\].*\bname=bt_start\b/.test(line))) {
      return result;
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s][diag] bt_start action not observed attempt=${attempt}; retrying after title lock window`);
    await sleep(900);
  }
  return null;
}

function shouldEchoConsole(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-(?:LOAD|INTERNAL)\]|\[INPUT-(?:SDL|WINDOW|DRAW|LAYER)\]|\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Member .*does not exist|TJS-(?:THROW|TRACE|EXCEPTION)/i.test(text)) return true;
  if (/\[emoteplayer\] main layer /i.test(text)) return true;
  if (/\[emoteplayer\].*(?:main\.psb menu overlay result|visibleRenderBridge rasterized path=main\.psb|Player\.draw loaded layer image: main\.psb)/i.test(text)) return true;
  if (/\[PSB-GFX\].*(?:main static motion selected|static motion .*?(?:selected|missed).*?(?:main|MSGWIN|menubar|menubar_on)|Player\.draw loaded layer image: main\.psb|visibleRenderBridge rasterized path=main\.psb)/i.test(text)) return true;
  return false;
}

async function runButtonDiagnostic(browser, point, index, allEvents, suiteT0) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const t0 = Date.now();
  const events = [];
  let foundTarget = false;
  let sawClickWait = false;

  function emit(kind, text) {
    const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s][${point.name}][${kind}] ${text}`);
  }

  page.on('console', msg => {
    const text = msg.text();
    const item = {
      point: point.name,
      time: Date.now(),
      type: msg.type(),
      text,
      sdl: parseInputSdl(text),
      layer: parseInputLayer(text),
    };
    events.push(item);
    allEvents.push(item);

    if (text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて')) {
      foundTarget = true;
      emit(msg.type(), text);
      return;
    }
    if (/click_wait\.asd/.test(text)) sawClickWait = true;
    if (shouldEchoConsole(text)) {
      emit(msg.type(), text);
    }
  });
  page.on('pageerror', err => emit('PAGE_ERROR', err.message));

  try {
    emit('diag', `launch headed=${HEADED} index=${index + 1}/${SYSTEM_BAR_POINTS.length}`);
    await page.goto(`http://localhost:8085/?click_trace=1&system_diag=${Date.now()}_${point.name}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    await clickTitleStart(page, events, t0);

    const enterDeadline = Date.now() + 30000;
    while (!sawClickWait && !foundTarget && Date.now() < enterDeadline) await sleep(250);
    emit('diag', `post-title sawClickWait=${sawClickWait} foundTarget=${foundTarget}`);

    for (let i = 0; i < 90 && !foundTarget; i++) {
      await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0);
      if (i % 10 === 9) await page.keyboard.press('Enter');
      await sleep(250);
    }

    const stableStart = events.length;
    emit('diag', 'waiting for text click-wait loop before system click');
    const stable = await waitForTextClickWait(events, stableStart, 8000);
    emit('diag', `text click-wait ${stable ? JSON.stringify(stable) : 'not observed before timeout'}`);
    await sleep(500);
    const canvasState = await getCanvasState(page);
    emit('diag', `canvas state ${JSON.stringify(canvasState)}`);
    await saveCanvasPng(page, `/tmp/krkr-system-click-before-${point.name}.png`);
    if (index === 0) {
      await saveCanvasPng(page, '/tmp/krkr-system-click-before.png');
    }
    emit('diag', `saved canvas /tmp/krkr-system-click-before-${point.name}.png`);

    const beforeFrame = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0);
    const clickStartIndex = events.length;
    const result = await clickEngine(page, point, events, t0);
    await sleep(1200);
    const afterFrame = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0);
    const postClickEvents = events.slice(clickStartIndex);
    const postClickLines = postClickEvents.map(e => e.text);
    const summary = {
      point,
      page: {
        x: Number(result.mapped.page.x.toFixed(2)),
        y: Number(result.mapped.page.y.toFixed(2)),
      },
      sdl: postClickEvents.map(e => e.sdl).filter(Boolean).map(e => ({
        phase: e.phase,
        rawX: e.rawX,
        rawY: e.rawY,
        drawX: e.drawX,
        drawY: e.drawY,
      })),
      layers: postClickEvents.map(e => e.layer).filter(Boolean).map(e => ({
        phase: e.phase,
        x: e.x,
        y: e.y,
        hit: e.hit,
        name: e.name,
        capture: e.capture,
      })),
      frameDelta: afterFrame - beforeFrame,
      canvasState,
      actionLines: postClickLines.filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
      systemLines: postClickLines.filter(line => /\[INPUT-LAYER\]|\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Member .*does not exist|TJS-(?:THROW|TRACE|EXCEPTION)/i.test(line)),
    };
    console.log(`[SYSTEM-SUMMARY] ${JSON.stringify(summary)}`);
    await saveCanvasPng(page, `/tmp/krkr-system-click-after-${point.name}.png`);
    return summary;
  } finally {
    if (!HEADED) await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    headless: HEADED ? false : true,
    defaultViewport: { width: 1280, height: 720 },
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-web-security',
      '--disable-features=IsolateOrigins',
      '--disable-site-isolation-trials',
      '--enable-features=SharedArrayBuffer',
    ],
  });

  const allEvents = [];
  const summaries = [];
  const suiteT0 = Date.now();

  for (let i = 0; i < SYSTEM_BAR_POINTS.length; i++) {
    const point = SYSTEM_BAR_POINTS[i];
    const summary = await runButtonDiagnostic(browser, point, i, allEvents, suiteT0);
    summaries.push(summary);
  }

  fs.writeFileSync('/tmp/krkr-system-click-summary.json', JSON.stringify(summaries, null, 2));
  const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
  console.log(`[+${elapsed}s][diag] saved /tmp/krkr-system-click-summary.json`);

  const eventText = allEvents.map(e => e.text).join('\n');
  const failures = [];
  if (/main-psb-system-action|\[INPUT-LAYER\] main\.psb action=/.test(eventText)) {
    failures.push('old LayerManager main.psb SystemAction bridge was triggered');
  }
  if (/\[HACK-P0\].*id=P0-006|quickmenu-child-reroute/.test(eventText)) {
    failures.push('old QuickMenu child reroute hack was triggered');
  }
  if (/__krkrSystemBar|systembar fallback/i.test(eventText)) {
    failures.push('old __krkrSystemBarLayer fallback was observed');
  }
  for (const summary of summaries) {
    if (!summary.canvasState?.ok) {
      failures.push(`${summary.point.name} could not capture the canvas before click`);
    }
    if (!summary.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu') &&
      !summary.actionLines.some(line => new RegExp(`\\[MOTION-ACTION\\].*name=${summary.point.motion}\\b`).test(line))) {
      failures.push(`${summary.point.name} did not mouse-down original QuickMenu layer`);
    }
    if (!summary.actionLines.some(line => new RegExp(`\\[MOTION-ACTION\\].*name=${summary.point.motion}\\b`).test(line))) {
      failures.push(`${summary.point.name} did not enter MotionButton ${summary.point.motion}`);
    }
    if (
      summary.point.systemAction &&
      !summary.actionLines.some(line => new RegExp(`\\[SYSTEM-ACTION\\].*name=${summary.point.systemAction}\\b`).test(line))
    ) {
      failures.push(`${summary.point.name} did not enter SystemAction.${summary.point.systemAction}()`);
    }
  }

  if (!HEADED) await browser.close();
  if (failures.length) {
    for (const failure of failures) console.error(`[diag] FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`[+${((Date.now() - suiteT0) / 1000).toFixed(2)}s][diag] SUCCESS visible in-game QuickMenu click diagnostic passed`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
