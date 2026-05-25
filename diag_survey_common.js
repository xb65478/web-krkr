const fs = require('fs');
const puppeteer = require('puppeteer');

const headed = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const detachBrowser = process.argv.includes('--detach-browser');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createLogger() {
  const t0 = Date.now();
  return function log(text) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s] ${text}`);
  };
}

async function launchBrowser(defaultViewport = { width: 960, height: 720 }) {
  const browser = await puppeteer.launch({
    headless: headed ? false : true,
    defaultViewport,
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
  return browser;
}

function attachConsoleCapture(page, log, pattern) {
  const captured = [];
  page.on('console', msg => {
    const text = msg.text();
    if (pattern.test(text)) {
      const line = `[${msg.type()}] ${text}`;
      captured.push(line);
      log(line);
    }
  });
  page.on('pageerror', err => {
    const line = `[PAGE_ERROR] ${err.message}`;
    captured.push(line);
    log(line);
  });
  return captured;
}

async function waitForEngine(page, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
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

async function waitForEvalTJS(page, timeoutMs = 45000) {
  await page.waitForFunction(() => {
    return !!(globalThis.Module && typeof Module.evalTJS === 'function');
  }, { timeout: timeoutMs, polling: 500 });
}

async function getEngineSnapshot(page) {
  return page.evaluate(() => {
    const render = globalThis.__krkr_render || {};
    return {
      render: {
        w: render.w,
        h: render.h,
        frameCount: render.frameCount || 0,
        pixelFormat: render.pixelFormat,
        surfaceBytesPerPixel: render.surface?.bytesPerPixel,
      },
      hasEvalTJS: !!(globalThis.Module && typeof Module.evalTJS === 'function'),
    };
  }).catch(err => ({ error: err.message }));
}

async function evalTJS(page, script) {
  return page.evaluate(code => Module.evalTJS(code), script);
}

function parseTjsTable(raw) {
  const text = typeof raw === 'string' ? raw : String(raw);
  const lines = text.split(/\r?\n/);
  const header = lines.shift() || '';
  const rows = lines.filter(Boolean).map(line => {
    const parts = line.split('|');
    const step = parts.shift() || '';
    const values = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq === -1) {
        values[part] = '';
      } else {
        values[part.slice(0, eq)] = part.slice(eq + 1);
      }
    }
    return { step, values, raw: line };
  });
  return {
    ok: /^OK\b/.test(header),
    header,
    rows,
    raw: text,
  };
}

function writeJson(pathname, value) {
  fs.writeFileSync(pathname, JSON.stringify(value, null, 2));
}

async function finishBrowser(browser) {
  if (headed && detachBrowser) {
    await browser.disconnect();
    return;
  }
  if (!headed) await browser.close();
}

module.exports = {
  attachConsoleCapture,
  createLogger,
  detachBrowser,
  evalTJS,
  finishBrowser,
  getEngineSnapshot,
  headed,
  launchBrowser,
  parseTjsTable,
  sleep,
  waitForEvalTJS,
  waitForEngine,
  writeJson,
};
