const puppeteer = require('puppeteer');

const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const GAME_CLICKS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const TITLE_TO_STORY_PATTERN = /ks=title\.ks lbl=\*game|ks=custom\.ks lbl=\*title_game|ks=start\.ks lbl=\*start|\[MOTION-ACTION(?:-ROUTE)?\].*name=bt_start.*target=\*game|kagenvplayer\.tjs|mono_loop\.psb|click_wait\.asd|\[KAG-TEXT\]|\[PSB-NATIVE\].*\.scn/i;
const headed = process.env.HEADLESS === 'false';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForTitleReady(page, isTitleStable, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    if (ready && isTitleStable()) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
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

(async () => {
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
  let foundTarget = false;
  let sawClickWait = false;
  let waitLoopLines = 0;
  let titleStable = false;
  let titleEntered = false;

  function logLine(kind, text) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s][${kind}] ${text}`);
  }

  page.on('console', msg => {
    const text = msg.text();
    if (/\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|ks=title\.ks lbl=\*wait|ResourceManager\.load: title\.psb|\[PERF\] emote\.(?:resource\.load|psb\.read|psb\.parse|layout\.build) path=title\.psb|\[PERF\] psb\.gfx\.load path=title\.psb|Player\.draw loaded layer image: title\.psb|visibleRenderBridge .*path=title\.psb/i.test(text)) {
      titleStable = true;
    }
    if (text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて')) {
      foundTarget = true;
      logLine(msg.type(), text);
      return;
    }
    if (/click_wait\.asd/.test(text)) {
      sawClickWait = true;
      if (/tag=(clip|wait)/.test(text)) {
        waitLoopLines++;
        if (waitLoopLines <= 12 || waitLoopLines % 100 === 0) logLine(msg.type(), `${text} [loop=${waitLoopLines}]`);
      } else {
        logLine(msg.type(), text);
      }
      return;
    }
    if (TITLE_TO_STORY_PATTERN.test(text)) {
      titleEntered = true;
    }
    if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|\[KAG-TEXT\]|\[KENV\]|\[DRAW-TEXT\]|\[FT-FONT\]|\[HTTP-FONT\]|\[PLACE-FONT\]|\[Plugin Stub\]|\[INPUT-|\[RCH-|\[CH-|sceneplay|mono_loop|title\.game|\*game|Member.*does not exist|TJS-(?:THROW|TRACE|EXCEPTION|LOAD|SNIP)|KS-DUMP|window\.process|envplay|envstart|kagenv|click_wait/i.test(text)) {
      logLine(msg.type(), text);
    }
  });

  page.on('pageerror', err => logLine('PAGE_ERROR', err.message));

  logLine('diag', `launch headed=${headed}`);
  await page.goto('http://localhost:8085/?t=' + Date.now(), {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  await waitForTitleReady(page, () => titleStable);
  for (let attempt = 1; attempt <= 4 && !titleEntered && !sawClickWait && !foundTarget; attempt++) {
    const start = await engineToPage(page, TITLE_START);
    logLine('diag', `click ${TITLE_START.name} attempt=${attempt} page=(${start.x.toFixed(1)},${start.y.toFixed(1)}) canvas=${start.canvas.width}x${start.canvas.height}`);
    await page.mouse.move(start.x, start.y);
    await sleep(100);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    const retryDeadline = Date.now() + 1800;
    while (!titleEntered && !sawClickWait && !foundTarget && Date.now() < retryDeadline) {
      await sleep(100);
    }
  }

  const enterDeadline = Date.now() + 25000;
  while (!sawClickWait && Date.now() < enterDeadline && !foundTarget) {
    await sleep(250);
  }

  logLine('diag', `post-title sawClickWait=${sawClickWait} foundTarget=${foundTarget}`);

  for (let i = 0; i < 80 && !foundTarget; i++) {
    const point = GAME_CLICKS[i % GAME_CLICKS.length];
    const click = await engineToPage(page, point);
    logLine('diag', `advance click #${i + 1} ${point.name} page=(${click.x.toFixed(1)},${click.y.toFixed(1)})`);
    await page.mouse.move(click.x, click.y);
    await sleep(40);
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    if (i % 10 === 9) await page.keyboard.press('Enter');
    await sleep(450);
  }

  await sleep(3000);
  const snap = await page.evaluate(() => {
    const r = globalThis.__krkr_render;
    return {
      frameCount: r?.frameCount,
      lastFrameAgo: r?.lastFrame ? Date.now() - r.lastFrame : null,
    };
  });
  logLine('diag', `snap ${JSON.stringify(snap)}`);
  logLine('diag', foundTarget ? `SUCCESS target text: ${TARGET_TEXT}` : 'FAIL target text not observed');

  if (!headed) await browser.close();
  process.exit(foundTarget ? 0 : 1);
})();
