const puppeteer = require('puppeteer');
const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const headed = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const detachBrowser = process.argv.includes('--detach-browser');
const shouldClickTitle = !process.argv.includes('--no-click');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForDevTools(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const version = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/json/version`, res => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve(JSON.parse(body)));
        });
        req.on('error', reject);
        req.setTimeout(1000, () => {
          req.destroy(new Error('DevTools probe timed out'));
        });
      });
      if (version.webSocketDebuggerUrl) return version;
    } catch (err) {
      lastError = err;
    }
    await sleep(250);
  }
  throw lastError || new Error('Timed out waiting for detached browser DevTools endpoint');
}

async function launchBrowser() {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-web-security',
    '--disable-features=IsolateOrigins',
    '--disable-site-isolation-trials',
    '--enable-features=SharedArrayBuffer',
  ];

  if (headed && detachBrowser) {
    const port = await getFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krkr-psb-dump-browser-'));
    const chromeArgs = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1400,900',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      ...args,
      'about:blank',
    ];
    const child = childProcess.spawn(puppeteer.executablePath(), chromeArgs, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    await waitForDevTools(port);
    const browser = await puppeteer.connect({
      browserURL: `http://127.0.0.1:${port}`,
      defaultViewport: { width: 1400, height: 900 },
    });
    return { browser, keepOpen: true };
  }

  const browser = await puppeteer.launch({
    headless: headed ? false : true,
    defaultViewport: { width: 1400, height: 900 },
    args,
  });
  return { browser, keepOpen: false };
}

async function engineToPage(page, point) {
  return page.evaluate(({ x, y, name }) => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    const style = getComputedStyle(canvas);
    const left = parseFloat(style.paddingLeft) || 0;
    const right = parseFloat(style.paddingRight) || 0;
    const top = parseFloat(style.paddingTop) || 0;
    const bottom = parseFloat(style.paddingBottom) || 0;
    const contentWidth = rect.width - left - right;
    const contentHeight = rect.height - top - bottom;
    return {
      name,
      x: rect.left + left + x * contentWidth / canvas.width,
      y: rect.top + top + y * contentHeight / canvas.height,
      canvas: {
        width: canvas.width,
        height: canvas.height,
        cssWidth: rect.width,
        cssHeight: rect.height,
        contentWidth,
        contentHeight,
      },
    };
  }, point);
}

async function getDumpState(page) {
  return page.evaluate(() => {
    const dump = globalThis.__krkr_psb_dumps || { items: [] };
    const items = dump.items || [];
    const chunks = items.filter(item => item.kind === 'chunk');
    const composites = items.filter(item => item.kind === 'composite');
    return {
      enabled: !!globalThis.__krkr_psb_dump_enabled,
      count: items.length,
      chunks: chunks.length,
      composites: composites.length,
      last: items.length ? {
        id: items[items.length - 1].id,
        kind: items[items.length - 1].kind,
        name: items[items.length - 1].name,
        width: items[items.length - 1].width,
        height: items[items.length - 1].height,
        format: items[items.length - 1].meta?.format,
      } : null,
    };
  }).catch(() => ({ enabled: false, count: 0, chunks: 0, composites: 0, last: null }));
}

async function waitForDumps(page, minComposites, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getDumpState(page);
    if (last.enabled && last.composites >= minComposites && last.chunks > 0) return last;
    await sleep(500);
  }
  return last || await getDumpState(page);
}

async function showSummary(page, ok, state) {
  await page.evaluate(({ ok, state }) => {
    if (typeof globalThis.__krkr_showPsbDumps === 'function') {
      globalThis.__krkr_showPsbDumps();
    }
    let overlay = document.getElementById('__psb_dump_diag_overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = '__psb_dump_diag_overlay';
      document.body.appendChild(overlay);
    }
    overlay.style.position = 'fixed';
    overlay.style.left = '12px';
    overlay.style.top = '12px';
    overlay.style.zIndex = '100001';
    overlay.style.padding = '10px 12px';
    overlay.style.background = ok ? 'rgba(16,52,28,0.94)' : 'rgba(76,26,24,0.94)';
    overlay.style.color = '#fff';
    overlay.style.font = '12px/1.45 Menlo, Consolas, monospace';
    overlay.style.whiteSpace = 'pre';
    overlay.style.border = '1px solid rgba(255,255,255,0.24)';
    overlay.textContent =
      `psb dump: ${ok ? 'PASS' : 'FAIL'}\n` +
      `enabled=${state.enabled} chunks=${state.chunks} composites=${state.composites} total=${state.count}\n` +
      `last=${state.last ? `${state.last.kind} ${state.last.width}x${state.last.height} ${state.last.name}` : 'none'}`;
  }, { ok, state });
}

(async () => {
  const { browser, keepOpen } = await launchBrowser();

  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const t0 = Date.now();
  function log(text) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s] ${text}`);
  }

  page.on('console', msg => {
    const text = msg.text();
    if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|\[PSB-DUMP\]|PSB dumps|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|Member.*does not exist/i.test(text)) {
      log(`[${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => log(`[PAGE_ERROR] ${err.message}`));

  try {
    log(`launch headed=${headed}`);
    await page.goto(`http://localhost:8085/?psb_dump=1&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    let state = await waitForDumps(page, 1, 45000);
    log(`initial dumps ${JSON.stringify(state)}`);

    if (shouldClickTitle) {
      const waitBeforeClick = Math.max(0, 16000 - (Date.now() - t0));
      if (waitBeforeClick > 0) await sleep(waitBeforeClick);
      state = await getDumpState(page);
      const beforeClickCount = state.count;
      const click = await engineToPage(page, TITLE_START);
      log(`click ${TITLE_START.name} page=(${click.x.toFixed(1)},${click.y.toFixed(1)}) canvas=${click.canvas.width}x${click.canvas.height}`);
      await page.mouse.move(click.x, click.y);
      await sleep(100);
      await page.mouse.down({ button: 'left' });
      await page.mouse.up({ button: 'left' });

      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        state = await getDumpState(page);
        if (state.count > beforeClickCount) break;
        await sleep(500);
      }
      log(`post-click dumps ${JSON.stringify(state)}`);
    }

    state = await getDumpState(page);
    const ok = state.enabled && state.chunks > 0 && state.composites > 0;
    log(ok ? 'SUCCESS psb dump tooling produced chunk and composite images' : 'FAIL psb dump tooling did not produce expected images');
    await showSummary(page, ok, state);

    if (keepOpen) {
      await browser.disconnect();
      log('Detached independent browser left open for inspection');
    } else if (!headed) {
      await browser.close();
    }
    process.exit(ok ? 0 : 1);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (keepOpen) {
      await browser.disconnect().catch(() => {});
    } else if (!headed) {
      await browser.close();
    }
    process.exit(1);
  }
})();
