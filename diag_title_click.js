const puppeteer = require('puppeteer');

const TARGET = { x: 1153, y: 453, name: 'bt_start' };

async function waitForTitleReady(page, isTitleStable, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    if (ready && isTitleStable()) return;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for title-ready frame window');
}

(async () => {
  const browser = await puppeteer.launch({
    headless: true,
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
  const markers = [];
  const postClickMarkers = [];
  let clicked = false;
  let titleStable = false;

  page.on('console', msg => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const text = msg.text();
    if (/\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|KAG-TAG|\[MOTION-ACTION|title\.game|window\.process|\*game|Member.*does not exist|exception|emoteplayer|TJS-(?:LOAD|SNIP|EXCEPTION|TRACE|THROW)|PSB-(?:NATIVE|GFX)/i.test(text)) {
      const line = `[+${elapsed}s][${msg.type()}] ${text}`;
      console.log(line);
      markers.push(line);
      if (clicked) postClickMarkers.push(line);
    }
    if (/\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|ResourceManager\.load: title\.psb|visibleRenderBridge rasterized path=title\.psb|Player\.draw loaded layer image: title\.psb|\[GFX-LOAD\].*title\.psb|TVPCreateStream: .*title\.psb|ks=title\.ks lbl=\*wait/i.test(text)) {
      titleStable = true;
    }
  });

  page.on('pageerror', err => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const line = `[+${elapsed}s][PAGE_ERROR] ${err.message}`;
    console.log(line);
    markers.push(line);
    if (clicked) postClickMarkers.push(line);
  });

  console.log('Navigating...');
  await page.goto('http://localhost:8085/?loglevel=2&t=' + Date.now(), {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  console.log('Waiting for title...');
  await waitForTitleReady(page, () => titleStable);

  const before = await page.evaluate(() => {
    const r = globalThis.__krkr_render;
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    return {
      frameCount: r?.frameCount,
      lastFrameAgo: r?.lastFrame ? Date.now() - r.lastFrame : null,
      canvas: {
        width: canvas.width,
        height: canvas.height,
        cssWidth: rect.width,
        cssHeight: rect.height,
      },
    };
  });
  console.log('BEFORE:', JSON.stringify(before));

  const click = await page.evaluate(({ x, y }) => {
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
      x: rect.left + left + x * contentWidth / canvas.width,
      y: rect.top + top + y * contentHeight / canvas.height,
      rect: {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        contentWidth,
        contentHeight,
        paddingLeft: left,
        paddingTop: top,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
      },
    };
  }, TARGET);

  clicked = true;
  for (let attempt = 1; attempt <= 4; attempt++) {
    console.log(`Clicking ${TARGET.name} attempt=${attempt}: engine=(${TARGET.x}, ${TARGET.y}) page=(${click.x.toFixed(1)}, ${click.y.toFixed(1)})`);
    await page.mouse.move(click.x, click.y);
    await new Promise(r => setTimeout(r, 200));
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await new Promise(r => setTimeout(r, 1200));
    if (postClickMarkers.some(line =>
      /ks=title\.ks lbl=\*game|ks=custom\.ks lbl=\*title_game|ks=start\.ks lbl=\*start|\[MOTION-ACTION(?:-ROUTE)?\].*name=bt_start.*target=\*game|kagenvplayer\.tjs|mono_loop\.psb|click_wait\.asd|\[KAG-TEXT\]|\[PSB-NATIVE\].*\.scn/i.test(line)
    )) {
      break;
    }
  }
  await new Promise(r => setTimeout(r, 3000));

  const after = await page.evaluate(() => {
    const r = globalThis.__krkr_render;
    return {
      frameCount: r?.frameCount,
      lastFrameAgo: r?.lastFrame ? Date.now() - r.lastFrame : null,
    };
  });
  console.log('AFTER:', JSON.stringify(after));

  const success = postClickMarkers.some(line =>
    /ks=title\.ks lbl=\*game|ks=custom\.ks lbl=\*title_game|ks=start\.ks lbl=\*start|\[MOTION-ACTION(?:-ROUTE)?\].*name=bt_start.*target=\*game|kagenvplayer\.tjs|mono_loop\.psb|click_wait\.asd|\[KAG-TEXT\]|\[PSB-NATIVE\].*\.scn/i.test(line)
  );
  console.log('\n=== TITLE CLICK RESULT ===');
  console.log(success ? 'SUCCESS: bt_start reached title *game path.' : 'FAIL: bt_start did not reach *game.');

  await browser.close();
  process.exit(success ? 0 : 1);
})();
