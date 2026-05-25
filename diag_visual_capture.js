const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const headed = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const detachBrowser = process.argv.includes('--detach-browser');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const OUT_PNG = '/tmp/krkr-visual-capture.png';

function probeServer(timeoutMs = 1500) {
  return new Promise(resolve => {
    const req = http.get(SERVER_URL, res => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureServer() {
  if (await probeServer()) return { started: false, process: null };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => process.stdout.write(`[server] ${chunk}`));
  child.stderr.on('data', chunk => process.stderr.write(`[server] ${chunk}`));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await probeServer()) return { started: true, process: child };
    await sleep(250);
  }
  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}`);
}

async function waitForEngine(page) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      return !!(
        globalThis.Module &&
        typeof Module.evalTJS === 'function' &&
        globalThis.__krkr_render &&
        __krkr_render.frameCount > 0
      );
    }).catch(() => false);
    if (ready) return;
    await sleep(500);
  }
  throw new Error('Timed out waiting for Module.evalTJS and first rendered frame');
}

async function drawPattern(page) {
  const script = String.raw`
(function(){
  try {
    var w = Window.mainWindow;
    var base = w.primaryLayer;
    var bw = base.width;
    var bh = base.height;
    if (!bw || bw < 1) bw = w.width || 1280;
    if (!bh || bh < 1) bh = w.height || 720;
    var old = typeof global.__visualCaptureLayer !== 'undefined' ? global.__visualCaptureLayer : void;
    if (old !== void) {
      try { old.visible = false; old.update(0, 0, old.width, old.height); } catch(e) {}
    }
    var l = new Layer(w, base);
    global.__visualCaptureLayer = l;
    l.setPos(0, 0);
    l.setSize(bw, bh);
    l.type = 1;
    l.face = 1;
    l.opacity = 255;
    l.visible = true;
    l.fillRect(0, 0, bw, bh, 0xff101010);
    l.fillRect(32, 32, 96, 96, 0xffff0000);
    l.fillRect(bw - 128, 32, 96, 96, 0xff00ff00);
    l.fillRect(32, bh - 128, 96, 96, 0xff0000ff);
    l.fillRect(bw - 128, bh - 128, 96, 96, 0xffffffff);
    l.fillRect(416, 32, 96, 96, 0xff00ffff);
    l.fillRect(544, 32, 96, 96, 0x80ff00ff);
    l.bringToFront();
    l.update(0, 0, bw, bh);
    return 'OK ' + bw + 'x' + bh;
  } catch(e) {
    return 'ERR ' + e.message;
  }
})()`;

  const result = await page.evaluate(code => Module.evalTJS(code), script);
  if (typeof result !== 'string' || !result.startsWith('OK ')) {
    throw new Error(`TJS visual pattern failed: ${result}`);
  }
  return result;
}

async function waitForFreshFrame(page, previousFrameCount) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const frameCount = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0);
    if (frameCount > previousFrameCount) return frameCount;
    await sleep(100);
  }
  throw new Error('Timed out waiting for a rendered frame after drawing visual pattern');
}

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  fs.writeFileSync(outputPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

(async () => {
  const server = await ensureServer();
  const browser = await puppeteer.launch({
    headless: headed ? false : true,
    defaultViewport: { width: 960, height: 720 },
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
  function log(text) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s] ${text}`);
  }

  page.on('console', msg => {
    const text = msg.text();
    if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|模块唤醒|PUT_SURFACE|Fallback|PAGE_ERROR|TJS-THROW|TJS2 exception/i.test(text)) {
      log(`[${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => log(`[PAGE_ERROR] ${err.message}`));

  try {
    log(`launch headed=${headed}`);
    await page.goto(`${SERVER_URL}?visual_capture=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    await waitForEngine(page);
    const before = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0);
    const tjsResult = await drawPattern(page);
    log(`TJS ${tjsResult}`);
    await waitForFreshFrame(page, before);
    await sleep(500);

    const render = await page.evaluate(() => {
      const canvas = document.getElementById('canvas');
      const state = globalThis.__krkr_render || {};
      return {
        canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
        frameCount: state.frameCount || 0,
        surfaceBytesPerPixel: state.surface?.bytesPerPixel,
      };
    });
    await saveCanvasPng(page, OUT_PNG);
    log(`render ${JSON.stringify(render)}`);
    log(`screenshot ${OUT_PNG}`);
    log('SUCCESS visual capture screenshot captured');

    if (headed && detachBrowser) {
      await browser.disconnect();
      log('Detached browser left open for inspection');
    } else if (!headed) {
      await browser.close();
    }
    if (server.started && server.process) server.process.kill('SIGTERM');
    process.exit(0);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  }
})();
