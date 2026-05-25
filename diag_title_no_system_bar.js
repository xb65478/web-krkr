const fs = require('fs');
const puppeteer = require('puppeteer');

const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const TITLE_OUTPUT = '/tmp/krkr-title-no-system-bar.png';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForTitleReady(page, events, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    const titleDrawn = events.some(text =>
      /Player\.draw loaded layer image: title\.psb|ks=title\.ks lbl=\*wait/i.test(text)
    );
    if (ready && titleDrawn) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
}

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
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

  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const t0 = Date.now();
  const events = [];
  function emit(kind, text) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s][${kind}] ${text}`);
  }

  page.on('console', msg => {
    const text = msg.text();
    events.push(text);
    if (/\[HACK-P0\]|ks=title\.ks lbl=\*wait|Player\.draw loaded layer image: title\.psb|main\.psb menu overlay result|TJS-(?:THROW|TRACE|EXCEPTION)|PAGE_ERROR/i.test(text)) {
      emit(msg.type(), text);
    }
  });
  page.on('pageerror', err => emit('PAGE_ERROR', err.message));

  emit('diag', `launch headed=${HEADED}`);
  await page.goto(`http://localhost:8085/?title_no_system_bar=${Date.now()}`, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  await waitForTitleReady(page, events);
  await sleep(600);
  await saveCanvasPng(page, TITLE_OUTPUT);
  const canvasState = await getCanvasState(page);
  emit('diag', `canvas state ${JSON.stringify(canvasState)}`);
  emit('diag', `saved canvas ${TITLE_OUTPUT}`);

  const failures = [];
  if (!canvasState.ok) {
    failures.push('could not capture title canvas');
  }

  if (!HEADED) await browser.close();
  if (failures.length) {
    for (const failure of failures) console.error(`[diag] FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`[+${((Date.now() - t0) / 1000).toFixed(2)}s][diag] SUCCESS title screenshot captured for QuickMenu/system-bar review`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
