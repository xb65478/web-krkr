// Focused single-motion probe of m2logo.psb via the showcase page.
// Captures ALL console output (including [PSB-GFX] Compositing ...)
// and dumps the cropped 640x480 canvas region to /tmp.

const fs = require('fs');
const puppeteer = require('puppeteer');

const motion = process.argv[2] || 'back_white';
const ARTIFACT_LOG = `/tmp/krkr-probe-m2logo-${motion}.log`;
const ARTIFACT_PNG = `/tmp/krkr-probe-m2logo-${motion}.png`;

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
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
  const lines = [];
  page.on('console', msg => {
    lines.push(`[${msg.type()}] ${msg.text()}`);
  });
  page.on('pageerror', err => {
    lines.push(`[PAGE_ERROR] ${err.message}`);
  });

  console.log(`probe: navigating to showcase motion=${motion}`);
  await page.goto(
    `http://localhost:8085/?motion_logo_showcase=1&motion_logo_motion=${encodeURIComponent(motion)}&motion_tick=120&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );

  // Wait for engine to be live
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const ready = await page.evaluate(() =>
      !!(globalThis.Module && typeof Module.evalTJS === 'function' &&
         globalThis.__krkr_render && __krkr_render.frameCount > 0)).catch(() => false);
    if (ready) break;
    await sleep(500);
  }
  // Let the showcase run a bit so PSB-GFX Compositing fires.
  await sleep(15000);

  const visual = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return { error: 'no-canvas' };
    return {
      width: canvas.width, height: canvas.height,
      dataUrl: canvas.toDataURL('image/png'),
    };
  });

  if (visual.dataUrl) {
    fs.writeFileSync(ARTIFACT_PNG,
      Buffer.from(visual.dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
    console.log(`probe: canvas saved to ${ARTIFACT_PNG} (${visual.width}x${visual.height})`);
  }

  fs.writeFileSync(ARTIFACT_LOG, lines.join('\n'), 'utf8');
  console.log(`probe: ${lines.length} console lines saved to ${ARTIFACT_LOG}`);

  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
