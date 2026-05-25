const puppeteer = require('puppeteer');

const VIEWPORTS = [
  { width: 1365, height: 820 },
  { width: 1024, height: 768 },
  { width: 800, height: 600 },
  { width: 1600, height: 700 },
];

const POINTS = [
  { x: 120, y: 120, name: 'upper-left-safe' },
  { x: 640, y: 360, name: 'center' },
  { x: 1030, y: 690, name: 'lower-right-safe' },
  { x: 1153, y: 453, name: 'bt_start' },
];

const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
// Browser mouse APIs and SDL both quantize fractional CSS pixels. At small
// viewports a sub-pixel page coordinate can land up to two backing pixels away.
const TOLERANCE = 2;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseInputSdl(text) {
  const match = text.match(/\[INPUT-SDL\] (down|up) raw=\((-?\d+),(-?\d+)\) draw=\((-?\d+),(-?\d+)\)/);
  if (!match) return null;
  return {
    phase: match[1],
    rawX: Number(match[2]),
    rawY: Number(match[3]),
    drawX: Number(match[4]),
    drawY: Number(match[5]),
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
    const pageX = rect.left + paddingLeft + x * contentWidth / canvas.width;
    const pageY = rect.top + paddingTop + y * contentHeight / canvas.height;
    return {
      name,
      target: { x, y },
      page: { x: pageX, y: pageY },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        paddingLeft,
        paddingTop,
        paddingRight,
        paddingBottom,
        contentWidth,
        contentHeight,
      },
      viewport: {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
      },
    };
  }, point);
}

async function readHostSdlInputs(page, startIndex) {
  return page.evaluate(start => {
    const inputs = globalThis.__krkr_sdl_inputs || [];
    return inputs.slice(start).map(input => ({
      phase: input.phase,
      rawX: Number(input.rawX),
      rawY: Number(input.rawY),
      drawX: Number(input.drawX),
      drawY: Number(input.drawY),
      text: `[HOST-SDL] ${input.phase} raw=(${input.rawX},${input.rawY}) draw=(${input.drawX},${input.drawY})`,
    }));
  }, startIndex).catch(() => []);
}

async function waitForSdlPair(page, hostStartIndex, events, consoleStartIndex, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hostSlice = await readHostSdlInputs(page, hostStartIndex);
    const hostDown = hostSlice.find(item => item.phase === 'down');
    const hostUp = hostSlice.find(item => item.phase === 'up');
    if (hostDown && hostUp) return { down: hostDown, up: hostUp };

    const slice = events.slice(consoleStartIndex);
    const down = slice.find(item => item.phase === 'down');
    const up = slice.find(item => item.phase === 'up');
    if (down && up) return { down, up };
    await sleep(50);
  }
  return null;
}

async function runViewport(browser, viewport) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  await page.setViewport(viewport);

  const inputEvents = [];
  const markers = [];
  page.on('console', msg => {
    const text = msg.text();
    const input = parseInputSdl(text);
    if (input) inputEvents.push(input);
    if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|ks=title\.ks lbl=\*game|ks=custom\.ks lbl=\*title_game|\[INPUT-SCALE\]/i.test(text)) {
      markers.push(text);
    }
  });
  page.on('pageerror', err => markers.push(`PAGE_ERROR ${err.message}`));

  await page.goto(`http://localhost:8085/?click_trace=1&t=${Date.now()}`, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  await sleep(16000);

  const report = {
    viewport,
    ok: true,
    points: [],
    markers,
  };

  for (const point of POINTS) {
    const click = await engineToPage(page, point);
    const hostStartIndex = await page.evaluate(() => (globalThis.__krkr_sdl_inputs || []).length).catch(() => 0);
    const consoleStartIndex = inputEvents.length;
    await page.mouse.move(click.page.x, click.page.y);
    await sleep(60);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });

    const pair = await waitForSdlPair(page, hostStartIndex, inputEvents, consoleStartIndex);
    const down = pair && pair.down;
    const dx = down ? down.drawX - point.x : null;
    const dy = down ? down.drawY - point.y : null;
    const rawDx = down ? down.rawX - point.x : null;
    const rawDy = down ? down.rawY - point.y : null;
    const ok = !!down &&
      Math.abs(dx) <= TOLERANCE &&
      Math.abs(dy) <= TOLERANCE &&
      Math.abs(rawDx) <= TOLERANCE &&
      Math.abs(rawDy) <= TOLERANCE;
    report.ok = report.ok && ok;
    report.points.push({
      name: point.name,
      target: point,
      page: {
        x: Number(click.page.x.toFixed(2)),
        y: Number(click.page.y.toFixed(2)),
      },
      canvas: {
        width: click.canvas.width,
        height: click.canvas.height,
        rectLeft: Number(click.canvas.rectLeft.toFixed(2)),
        rectTop: Number(click.canvas.rectTop.toFixed(2)),
        rectWidth: Number(click.canvas.rectWidth.toFixed(2)),
        rectHeight: Number(click.canvas.rectHeight.toFixed(2)),
        contentWidth: Number(click.canvas.contentWidth.toFixed(2)),
        contentHeight: Number(click.canvas.contentHeight.toFixed(2)),
      },
      sdl: down ? {
        rawX: down.rawX,
        rawY: down.rawY,
        drawX: down.drawX,
        drawY: down.drawY,
        rawDx,
        rawDy,
        drawDx: dx,
        drawDy: dy,
      } : null,
      ok,
    });

    if (point.name === 'bt_start') await sleep(1200);
  }

  await page.close();
  return report;
}

(async () => {
  const browser = await puppeteer.launch({
    headless: HEADED ? false : true,
    defaultViewport: VIEWPORTS[0],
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

  const reports = [];
  try {
    for (const viewport of VIEWPORTS) {
      console.log(`\n=== viewport ${viewport.width}x${viewport.height} ===`);
      const report = await runViewport(browser, viewport);
      reports.push(report);
      for (const point of report.points) {
        const sdl = point.sdl
          ? `raw=(${point.sdl.rawX},${point.sdl.rawY}) draw=(${point.sdl.drawX},${point.sdl.drawY}) delta=(${point.sdl.drawDx},${point.sdl.drawDy})`
          : 'raw/draw=MISSING';
        console.log(`${point.ok ? 'OK  ' : 'FAIL'} ${point.name.padEnd(16)} target=(${point.target.x},${point.target.y}) page=(${point.page.x},${point.page.y}) rect=${point.canvas.rectWidth}x${point.canvas.rectHeight}@${point.canvas.rectLeft},${point.canvas.rectTop} ${sdl}`);
      }
    }
  } finally {
    if (!HEADED) await browser.close();
  }

  const ok = reports.every(report => report.ok);
  console.log(`\n${ok ? 'SUCCESS' : 'FAIL'} click coordinate offset diagnostic ${ok ? 'passed' : 'found mismatches'}`);
  process.exit(ok ? 0 : 1);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
