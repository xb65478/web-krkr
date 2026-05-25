#!/usr/bin/env node
/**
 * Black screen root cause diagnostic script.
 * Captures ALL console output with timestamps, monitors rendering pipeline,
 * detects script execution stalls, and reports findings.
 */
const puppeteer = require('puppeteer');

const argv = process.argv.slice(2);
const HEADED = argv.includes('--headed') || argv.includes('--head') || process.env.HEADED === '1';
const WAIT_SECONDS = parseInt(process.env.WAIT_SECONDS || '40', 10);
const SNAPSHOT_INTERVAL = parseInt(process.env.SNAPSHOT_INTERVAL || '10', 10);

(async () => {
  console.log('=== BLACK SCREEN DIAGNOSTIC ===');
  console.log(`Mode: ${HEADED ? 'HEADED (visible browser)' : 'headless'}  observation: ${WAIT_SECONDS}s  snapshots every ${SNAPSHOT_INTERVAL}s`);

  const browser = await puppeteer.launch({
    headless: HEADED ? false : 'new',
    devtools: HEADED,
    defaultViewport: HEADED ? null : undefined,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-web-security',
      '--disable-features=IsolateOrigins',
      '--disable-site-isolation-trials',
      '--enable-features=SharedArrayBuffer',
      ...(HEADED ? ['--window-size=1400,1024'] : []),
    ]
  });
  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const t0 = Date.now();
  const allLogs = [];
  const errors = [];
  const tjsErrors = [];
  const renderFrameLogs = [];
  const proxyLogs = [];
  const wasmTraps = [];
  const networkFails = [];
  const ignoredNetworkFails = [];

  // Spammy rendering logs that flood the diagnostic output
  // (Temporarily relaxed to trace the
  //  window-update -> bitmap-completion -> put_surface chain.)
  const SPAM_PATTERN = /\[SPB\]|SRC BITS/;

  // Capture ALL console output with precise timestamps
  page.on('console', msg => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const type = msg.type();
    const text = msg.text();
    const entry = `[+${elapsed}s][${type}] ${text}`;
    // Skip spammy rendering logs - don't even store them
    if (!SPAM_PATTERN.test(text)) {
      allLogs.push(entry);
    }

    // Classify
    if (/Member.*does not exist|TJS2 exception|Script Error|exception\s*:/i.test(text)) {
      tjsErrors.push(entry);
    }
    if (/krkr_put_surface|PUT_SURFACE/i.test(text)) {
      renderFrameLogs.push(entry);
    }
    if (/\[PROXY\]/i.test(text)) {
      proxyLogs.push(entry);
    }
    if (/WASM Trap/i.test(text)) {
      wasmTraps.push(entry);
    }
    if (type === 'error') {
      errors.push(entry);
    }

    // Print important logs in real-time (suppress spam)
    if (!SPAM_PATTERN.test(text) && (type === 'error' || /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|exception|Member.*does not exist|WASM Trap|krkr_put_surface|PROXY|Fallback|模块唤醒|致命|abort|Script Error|dtDrawDib|PSB-INTERCEPT|PSB-GFX/i.test(text))) {
      console.log(entry);
    }
  });

  page.on('pageerror', err => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const entry = `[+${elapsed}s][PAGE_ERROR] ${err.message}`;
    allLogs.push(entry);
    errors.push(entry);
    console.log(entry);
  });

  function isBenignNetworkAbort(req) {
    const failure = req.failure()?.errorText || '';
    return failure === 'net::ERR_ABORTED' && /\.xp3(?:[?#]|$)/i.test(req.url());
  }

  page.on('requestfailed', req => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    let initiator = 'unknown';
    try {
      // In newer Puppeteer versions, initiator is available
      initiator = JSON.stringify(req.initiator());
    } catch(e) {}
    const entry = `[+${elapsed}s][NET_FAIL] ${req.url()} - ${req.failure()?.errorText} (initiator: ${initiator})`;
    if (isBenignNetworkAbort(req)) {
      ignoredNetworkFails.push(entry);
      return;
    }
    networkFails.push(entry);
    console.log(entry);
  });

  console.log('\n--- Navigating to game page ---');
  await page.goto('http://localhost:8085/?t=' + Date.now(), {
    waitUntil: 'domcontentloaded',
    timeout: 30000
  });

  // Inject diagnostic hooks into the page
  await page.evaluate(() => {
    // Monitor main thread responsiveness
    window.__diag = {
      mainThreadAlive: [],
      proxyCallTimestamps: [],
    };

    // Heartbeat: proves main thread event loop is running
    let heartbeatCount = 0;
    window.__diagHeartbeat = setInterval(() => {
      heartbeatCount++;
      window.__diag.mainThreadAlive.push(Date.now());
      if (heartbeatCount <= 3 || heartbeatCount % 10 === 0) {
        console.log(`[DIAG:HEARTBEAT] #${heartbeatCount} main thread alive at ${Date.now()}`);
      }
    }, 2000);

    // Monitor Atomics.wait calls (if any on main thread - would block!)
    const origWait = Atomics.wait;
    if (origWait) {
      Atomics.wait = function(...args) {
        console.warn('[DIAG:ATOMICS_WAIT] Atomics.wait called on main thread! This BLOCKS the event loop!', new Error().stack?.split('\n').slice(0,3).join(' | '));
        return origWait.apply(this, args);
      };
    }
  });

  // (No timed screenshots — user is watching the headed browser directly.)

  // Periodic state snapshots
  const snapshots = [];
  for (let i = 1; i <= Math.floor(WAIT_SECONDS / SNAPSHOT_INTERVAL); i++) {
    const waitMs = SNAPSHOT_INTERVAL * 1000;
    await new Promise(r => setTimeout(r, waitMs));

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`\n--- Snapshot at +${elapsed}s ---`);

    const snap = await page.evaluate(() => {
      const result = {};

      // Render state
      const r = globalThis.__krkr_render;
      if (r) {
        result.render = {
          w: r.w, h: r.h,
          frameCount: r.frameCount,
          lastFrameAgo: r.lastFrame ? (Date.now() - r.lastFrame) + 'ms' : 'never',
          pixels: r.pixels,
        };
      } else {
        result.render = null;
      }

      // Proxy count
      result.fbProxyCount = globalThis.__fb_proxy_count || 0;
      result.wasmTrapCount = globalThis.__wasmTrapCount || 0;

      // SDL2 state
      if (typeof Module !== 'undefined' && Module.SDL2) {
        result.sdl2 = {
          hasCtx: !!Module.SDL2.ctx,
          hasImage: !!Module.SDL2.image,
          w: Module.SDL2.w,
          h: Module.SDL2.h,
        };
      }

      // Canvas metadata only. Visual review is done from the final screenshot.
      try {
        const canvas = document.getElementById('canvas');
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          result.canvas = { w: canvas.width, h: canvas.height };
        }
      } catch(e) { result.canvasError = e.message; }

      // HEAP pointer metadata only; no visual pixel statistics.
      if (r && r.w && r.h && r.pixels && typeof Module !== 'undefined' && Module.wasmMemory) {
        try {
          result.heapSurface = {
            pointer: r.pixels,
            byteLength: r.w * r.h * 4,
            wasmMemoryBytes: Module.wasmMemory.buffer.byteLength,
          };
        } catch(e) { result.heapError = e.message; }
      }

      // Main thread heartbeat check
      result.heartbeats = window.__diag?.mainThreadAlive?.length || 0;

      // Module state
      if (typeof Module !== 'undefined') {
        result.moduleState = {
          calledRun: Module.calledRun,
          hasFS: !!Module.FS,
          hasWasmMemory: !!Module.wasmMemory,
        };
      }

      return result;
    }).catch(e => ({ evaluateError: e.message }));

    snapshots.push({ elapsed, ...snap });
    console.log(JSON.stringify(snap, null, 2));
  }

  // Final comprehensive analysis
  console.log('\n\n====================================');
  console.log('=== FINAL DIAGNOSTIC REPORT ===');
  console.log('====================================');

  console.log(`\n[1] TIMELINE STATS:`);
  console.log(`  Total log lines: ${allLogs.length}`);
  console.log(`  Errors: ${errors.length}`);
  console.log(`  TJS script errors: ${tjsErrors.length}`);
  console.log(`  Render frame logs: ${renderFrameLogs.length}`);
  console.log(`  Proxy calls logged: ${proxyLogs.length}`);
  console.log(`  WASM traps: ${wasmTraps.length}`);
  console.log(`  Network failures: ${networkFails.length}`);

  console.log(`\n[2] TJS SCRIPT ERRORS (all):`);
  if (tjsErrors.length === 0) {
    console.log('  None detected');
  } else {
    // Deduplicate
    const seen = new Map();
    for (const e of tjsErrors) {
      const key = e.replace(/\+[\d.]+s/, '');
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    for (const [msg, count] of seen) {
      console.log(`  [x${count}] ${msg.substring(0, 300)}`);
    }
    // Show first 5 with timestamps
    console.log('  --- First 5 with timestamps: ---');
    for (const e of tjsErrors.slice(0, 5)) {
      console.log(`  ${e.substring(0, 300)}`);
    }
  }

  console.log(`\n[3] WASM TRAPS:`);
  if (wasmTraps.length === 0) {
    console.log('  None detected');
  } else {
    console.log(`  Total: ${wasmTraps.length}`);
    for (const t of wasmTraps.slice(0, 5)) {
      console.log(`  ${t.substring(0, 300)}`);
    }
  }

  console.log(`\n[4] RENDERING PIPELINE:`);
  const lastSnap = snapshots[snapshots.length - 1];
  if (lastSnap) {
    console.log(`  Render data: ${lastSnap.render ? 'EXISTS' : 'MISSING'}`);
    if (lastSnap.render) {
      console.log(`  Frame count: ${lastSnap.render.frameCount}`);
      console.log(`  Last frame: ${lastSnap.render.lastFrameAgo} ago`);
      console.log(`  Resolution: ${lastSnap.render.w}x${lastSnap.render.h}`);
    }
    console.log(`  Proxy calls: ${lastSnap.fbProxyCount}`);
    console.log(`  SDL2: ${JSON.stringify(lastSnap.sdl2 || 'not initialized')}`);
    console.log(`  Canvas: ${JSON.stringify(lastSnap.canvas || 'N/A')}`);
    console.log(`  HEAP surface: ${JSON.stringify(lastSnap.heapSurface || 'N/A')}`);
    console.log(`  Main thread heartbeats: ${lastSnap.heartbeats}`);
  }

  // Frame progression analysis
  console.log(`\n[5] FRAME PROGRESSION OVER TIME:`);
  for (const s of snapshots) {
    const fc = s.render?.frameCount || 0;
    const proxy = s.fbProxyCount || 0;
    const hb = s.heartbeats || 0;
    const canvas = s.canvas ? `${s.canvas.w}x${s.canvas.h}` : 'N/A';
    console.log(`  +${s.elapsed}s: frames=${fc} proxy=${proxy} heartbeats=${hb} canvas=${canvas}`);
  }

  console.log(`\n[6] NETWORK FAILURES:`);
  if (networkFails.length === 0) {
    console.log('  None');
  } else {
    for (const f of networkFails.slice(0, 10)) console.log(`  ${f}`);
  }
  if (ignoredNetworkFails.length > 0) {
    console.log(`  Ignored benign XP3 aborts: ${ignoredNetworkFails.length}`);
  }

  console.log(`\n[7] ALL ERRORS (first 30):`);
  for (const e of errors.slice(0, 30)) {
    console.log(`  ${e.substring(0, 300)}`);
  }

  // Dump ALL logs to understand the full timeline
  console.log(`\n[8] FULL LOG DUMP (last 200 lines, spam filtered at capture):`);
  // Logs already filtered at capture time; show last 200
  for (const l of allLogs.slice(-200)) {
    console.log(`  ${l.substring(0, 400)}`);
  }

  // Screenshot
  await page.screenshot({ path: '/Users/xiabin/my_work1/web-krkr/diag_screenshot.png', fullPage: false });
  console.log('\nScreenshot saved to diag_screenshot.png');

  if (HEADED) {
    const linger = parseInt(process.env.LINGER_SECONDS || '120', 10);
    console.log(`\n[HEADED] Browser will stay open ${linger}s for inspection. Close it manually or wait. Ctrl+C to abort.`);
    await new Promise(r => setTimeout(r, linger * 1000));
  }
  await browser.close();
  console.log('\n=== DIAGNOSTIC COMPLETE ===');
})();
