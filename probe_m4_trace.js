// Capture krkrsdl2 M4 trace via puppeteer console listener.
//
// Sets globalThis.__motionTraceM4 = 1 BEFORE document load so the C++ trace
// facility sees it on first call. Filters console for "[M4-TRACE] {...}"
// lines and writes the JSON payloads to /tmp/krkrsdl2_trace.jsonl.
//
// Usage:
//   node probe_m4_trace.js [motion]    motion default = back_white
//
// Output: /tmp/krkrsdl2_trace.jsonl

const fs = require('fs');
const puppeteer = require('puppeteer');

const ARTIFACT = '/tmp/krkrsdl2_trace.jsonl';
const MARKER = /\[M4-TRACE\] (\{.*\})$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(motion) {
  const browser = await puppeteer.launch({
    headless: true,
    defaultViewport: { width: 1280, height: 720 },
    args: [
      '--no-sandbox', '--disable-setuid-sandbox',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-web-security',
      '--enable-features=SharedArrayBuffer',
    ],
  });
  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const tracedLines = [];
  let abortMsg = null;
  page.on('console', (msg) => {
    const t = msg.text();
    const m = t.match(MARKER);
    if (m) {
      tracedLines.push(m[1]);
    }
  });
  page.on('pageerror', (e) => {
    abortMsg = e.message;
    console.error('[PAGE_ERROR]', e.message);
  });

  // Set the trace flag before any navigation so the C++ side picks it up
  // on first init call (any draw runs inside the page).
  await page.evaluateOnNewDocument(() => {
    globalThis.__motionTraceM4 = 1;
  });

  console.log(`probe motion=${motion}: navigating`);
  await page.goto(
    `http://localhost:8085/?motion_logo_showcase=1&motion_logo_motion=${encodeURIComponent(
      motion,
    )}&motion_tick=120&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 60000 },
  );

  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const ready = await page
      .evaluate(
        () =>
          !!(
            globalThis.Module &&
            typeof Module.evalTJS === 'function' &&
            globalThis.__krkr_render &&
            __krkr_render.frameCount > 0
          ),
      )
      .catch(() => false);
    if (ready) break;
    await sleep(500);
  }
  console.log('engine ready, capturing 25s of trace lines');
  await sleep(25000);

  await browser.close();
  if (abortMsg) {
    return { lines: tracedLines, abort: abortMsg };
  }
  return { lines: tracedLines };
}

(async () => {
  const motion = process.argv[2] || 'back_white';
  const { lines, abort } = await probe(motion);
  if (abort) console.warn('  page aborted with:', abort);

  fs.writeFileSync(ARTIFACT, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
  console.log(`wrote ${lines.length} JSONL lines to ${ARTIFACT}`);
  if (!lines.length) {
    console.warn('NO trace lines emitted — diagnostics next:');
    console.warn(' 1. confirm Module.evalTJS reachable');
    console.warn(' 2. confirm IR surfaces non-empty');
    console.warn(' 3. confirm uploadPrep called from EmotePlayer::draw');
    process.exit(2);
  }

  const motions = {};
  const ticks = new Set();
  let multi = 0;
  for (const l of lines) {
    try {
      const o = JSON.parse(l);
      motions[o.motion] = (motions[o.motion] || 0) + 1;
      ticks.add(o.tick);
      if ((o.surfaceCount || 0) > 1) multi++;
    } catch (_) {}
  }
  console.log('  by motion:', motions);
  console.log('  unique ticks:', ticks.size, 'sample:', [...ticks].slice(0, 8));
  console.log('  multi-surface lines:', multi);
  console.log('  first line preview:', lines[0].slice(0, 320));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
