const fs = require('fs');
const {
  attachConsoleCapture, createLogger, finishBrowser,
  getEngineSnapshot, launchBrowser, sleep, waitForEngine, writeJson,
} = require('./diag_survey_common');

const ARTIFACT = '/tmp/krkr-logo-dynamic-draw.json';
const CANVAS_ARTIFACT = '/tmp/krkr-logo-dynamic-draw-canvas.png';
const CROP_ARTIFACT = '/tmp/krkr-logo-dynamic-draw-crop.png';
const CONSOLE_PATTERN = /\[MOTION-LOGO-SHOWCASE\]|\[emoteplayer\]|visibleRenderBridge|m2logo\.psb/i;
const M4_SAMPLE_MOTION = 'back_white';
const MOTION_CANDIDATES = [
  'back_black',
  'back_white',
  'icon25',
  'icon27',
  'icon28',
  'icon30',
];

function normalizeVisible(v) {
  const visible = v || {};
  return {
    rendererBackend: visible.rendererBackend || 'void',
    rendered: visible.rendered === '1',
    pathUsed: visible.pathUsed === '1',
    triangleCount: Number(visible.triangleCount) || 0,
    commandCount: Number(visible.commandCount) || 0,
    source: visible.source || 'void',
    staticSnapshotCanvasWidth: Number(visible.staticSnapshotCanvasWidth) || 0,
    staticSnapshotCanvasHeight: Number(visible.staticSnapshotCanvasHeight) || 0,
    staticSnapshotOffsetX: Number(visible.staticSnapshotOffsetX) || 0,
    staticSnapshotOffsetY: Number(visible.staticSnapshotOffsetY) || 0,
    staticSnapshotUsedMotionLayout: visible.staticSnapshotUsedMotionLayout === '1',
    staticSnapshotItemCount: Number(visible.staticSnapshotItemCount) || 0,
    staticReplayScaleX: Number(visible.staticReplayScaleX) || 0,
    staticReplayScaleY: Number(visible.staticReplayScaleY) || 0,
    staticFirstItemSample: visible.staticFirstItemSample || 'void',
    staticLastItemSample: visible.staticLastItemSample || 'void',
    textureUniqueRefCount: Number(visible.textureUniqueRefCount) || 0,
    sampledUvBoundsValid: visible.sampledUvBoundsValid === '1',
    sampledUvMinU: Number(visible.sampledUvMinU) || 0,
    sampledUvMaxU: Number(visible.sampledUvMaxU) || 0,
    sampledUvMinV: Number(visible.sampledUvMinV) || 0,
    sampledUvMaxV: Number(visible.sampledUvMaxV) || 0,
    drawRuntimeResourceBuilt: visible.drawRuntimeResourceBuilt === '1',
    drawRuntimeSource: visible.drawRuntimeSource || 'void',
    drawRuntimeLayoutCount: Number(visible.drawRuntimeLayoutCount) || 0,
    drawRuntimeRenderMethodItemCount: Number(visible.drawRuntimeRenderMethodItemCount) || 0,
    drawRuntimeLimitOriginX: Number(visible.drawRuntimeLimitOriginX) || 0,
    drawRuntimeLimitOriginY: Number(visible.drawRuntimeLimitOriginY) || 0,
    drawRuntimeLimitWidth: Number(visible.drawRuntimeLimitWidth) || 0,
    drawRuntimeLimitHeight: Number(visible.drawRuntimeLimitHeight) || 0,
    drawRuntimeLimitZMax: Number(visible.drawRuntimeLimitZMax) || 0,
    uploadCommandCount: Number(visible.uploadCommandCount) || 0,
    uploadM4SurfaceChainCommandCount: Number(visible.uploadM4SurfaceChainCommandCount) || 0,
    uploadM4MaxSurfaceChainLength: Number(visible.uploadM4MaxSurfaceChainLength) || 0,
    targetWidth: Number(visible.targetWidth) || 0,
    targetHeight: Number(visible.targetHeight) || 0,
    mismatchKind: visible.mismatchKind || 'void',
    mismatchDetails: visible.mismatchDetails || 'void',
    tick: Number(visible.tick) || 0,
    frame: Number(visible.frame) || 0,
    drawCount: Number(visible.drawCount) || 0,
    cacheHitCount: Number(visible.cacheHitCount) || 0,
    replayCount: Number(visible.replayCount) || 0,
  };
}

function parseShowcaseRows(raw) {
  const rows = {};
  const ordered = [];
  String(raw || '').split(/\r?\n/).forEach(line => {
    if (!line || line.indexOf('|') < 0) return;
    const parts = line.split('|');
    const step = parts.shift();
    const values = {};
    parts.forEach(part => {
      const eq = part.indexOf('=');
      if (eq < 0) values[part] = '';
      else values[part.slice(0, eq)] = part.slice(eq + 1);
    });
    ordered.push({ step, values });
    if (!rows[step]) rows[step] = [];
    rows[step].push(values);
  });
  return { rows, ordered };
}

function approx(value, expected, tolerance = 0.002) {
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number - expected) <= tolerance;
}

function checkM4Sdl3Semantics(snapshot) {
  const parsed = parseShowcaseRows(snapshot?.raw || '');
  const visible = normalizeVisible(
    (parsed.rows['m2logo.visibleBridge'] || [])[0] || snapshot?.visible,
  );
  const commands = parsed.rows['m2logo.rendererCommand'] || [];
  const surfaces = parsed.rows['m2logo.rendererCommandSurface'] || [];
  const icon29 = surfaces.filter(surface => surface.sourceKey === 'src/logo/icon29');
  const firstIcon29 = icon29.find(surface =>
    Number(surface.surfaceIndex) === 0 && Number(surface.renderIndex) === 1);
  const secondIcon29 = icon29.find(surface =>
    Number(surface.surfaceIndex) === 1 && Number(surface.renderIndex) === 0);

  const checks = {
    rendererAlive:
      visible.rendererBackend === 'cpu-ir' &&
      visible.rendered &&
      visible.pathUsed &&
      visible.triangleCount > 0 &&
      visible.commandCount > 0 &&
      visible.mismatchKind === 'none' &&
      visible.cacheHitCount === 0,
    limitMatchesSdl3:
      approx(visible.drawRuntimeLimitOriginX, 0) &&
      approx(visible.drawRuntimeLimitOriginY, 0) &&
      approx(visible.drawRuntimeLimitWidth, 1280) &&
      approx(visible.drawRuntimeLimitHeight, 720) &&
      approx(visible.drawRuntimeLimitZMax, 30) &&
      Number(visible.targetWidth) === 1280 &&
      Number(visible.targetHeight) === 720,
    commandBlockMatchesSdl3:
      Number(visible.commandCount) === 19 &&
      Number(visible.drawRuntimeRenderMethodItemCount) === 31 &&
      Number(visible.drawRuntimeLayoutCount) >= 100 &&
      Number(visible.uploadCommandCount) === 19 &&
      Number(visible.uploadM4SurfaceChainCommandCount) === 19 &&
      Number(visible.uploadM4MaxSurfaceChainLength) === 2 &&
      commands.length === 19 &&
      surfaces.length === 23,
    icon29SurfaceOrderMatchesSdl3:
      icon29.length === 2 &&
      !!firstIcon29 &&
      !!secondIcon29 &&
      approx(firstIcon29.m00, 1.999987, 0.01) &&
      approx(firstIcon29.m03, 6.416132, 0.02) &&
      approx(firstIcon29.m11, -1.999987, 0.01) &&
      approx(firstIcon29.m13, 5.910889, 0.08) &&
      approx(secondIcon29.m00, 0.021282, 0.01) &&
      approx(secondIcon29.m03, -0.41361, 0.02) &&
      approx(secondIcon29.m11, -0.023283, 0.01) &&
      approx(secondIcon29.m13, 0.13502, 0.02),
    textureAndUvUsable:
      visible.textureUniqueRefCount >= 15 &&
      visible.sampledUvBoundsValid,
  };
  const ok = Object.values(checks).every(Boolean);
  return {
    ok,
    checks,
    evidence: {
      tick: visible.tick,
      drawCount: visible.drawCount,
      commandCount: visible.commandCount,
      commandRows: commands.length,
      surfaceRows: surfaces.length,
      drawRuntimeLayoutCount: visible.drawRuntimeLayoutCount,
      drawRuntimeRenderMethodItemCount: visible.drawRuntimeRenderMethodItemCount,
      drawRuntimeLimit: [
        visible.drawRuntimeLimitOriginX,
        visible.drawRuntimeLimitOriginY,
        visible.drawRuntimeLimitWidth,
        visible.drawRuntimeLimitHeight,
        visible.drawRuntimeLimitZMax,
      ].join(','),
      uploadM4SurfaceChainCommandCount: visible.uploadM4SurfaceChainCommandCount,
      uploadM4MaxSurfaceChainLength: visible.uploadM4MaxSurfaceChainLength,
      mismatchKind: visible.mismatchKind,
      icon29Surfaces: icon29.map(surface => ({
        surfaceIndex: Number(surface.surfaceIndex),
        renderIndex: Number(surface.renderIndex),
        m00: Number(surface.m00),
        m03: Number(surface.m03),
        m11: Number(surface.m11),
        m13: Number(surface.m13),
        m22: Number(surface.m22),
      })),
      sdl3Oracle: {
        drawBlockClock: 20.150,
        logoUniforms: 19,
        logoSurfaces: 23,
        limit: '0.0,0.0,1280.0,720.0,30.0',
        icon29SurfaceOrder: 'surfaceIndex=0/renderIndex=1 then surfaceIndex=1/renderIndex=0',
      },
    },
    visible,
  };
}

function selectM4SemanticSnapshot(showcase) {
  const candidates = [];
  if (showcase?.state) candidates.push(showcase.state);
  for (const item of showcase?.historyTail || []) {
    if (item && !candidates.includes(item)) candidates.push(item);
  }
  const evaluated = candidates
    .map(candidate => ({ snapshot: candidate, semantic: checkM4Sdl3Semantics(candidate) }))
    .filter(item => item.semantic.visible.rendered);
  return evaluated.find(item =>
    Number(item.semantic.evidence.commandCount) === 19 &&
    Number(item.semantic.evidence.surfaceRows) === 23) ||
    evaluated.find(item => item.semantic.ok) ||
    evaluated[evaluated.length - 1] ||
    { snapshot: showcase?.state || null, semantic: checkM4Sdl3Semantics(showcase?.state || null) };
}

async function waitForShowcase(page, log, timeoutMs = 90000, expectedBackend = null) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let stableTerminalCount = 0;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => {
      const state = globalThis.__motionLogoShowcaseState || null;
      const history = globalThis.__motionLogoShowcaseHistory || [];
      return {
        state,
        historyLength: history.length,
        historyTail: history.slice(-8),
        panelText: document.getElementById('motion_logo_showcase_panel')?.innerText || '',
      };
    }).catch(err => ({ error: err.message }));
    const visible = last.state?.visible || {};
    const backendOk = !expectedBackend || visible.rendererBackend === expectedBackend;
    if (backendOk && last.state?.animated) return last;
    if (backendOk && last.state?.ok && (Number(visible.drawCount) || 0) > 1) return last;
    const terminalMismatch = visible.mismatchKind &&
      visible.mismatchKind !== 'none' &&
      Number(visible.drawCount || 0) >= 3;
    const terminalStatic = last.state?.ok &&
      Number(visible.drawCount || 0) >= 6;
    if (terminalMismatch || terminalStatic) {
      stableTerminalCount++;
      if (stableTerminalCount >= 2) return last;
    } else {
      stableTerminalCount = 0;
    }
    await sleep(500);
  }
  log('Timed out waiting for animated showcase state');
  return last;
}

async function waitForShowcaseAdvance(page, previousDrawCount, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => {
      const state = globalThis.__motionLogoShowcaseState || null;
      const history = globalThis.__motionLogoShowcaseHistory || [];
      return {
        state,
        historyLength: history.length,
        historyTail: history.slice(-8),
        panelText: document.getElementById('motion_logo_showcase_panel')?.innerText || '',
      };
    }).catch(err => ({ error: err.message }));
    if (last?.error) break;
    const visible = last.state?.visible || {};
    const drawCount = Number(visible.drawCount) || 0;
    if (drawCount > previousDrawCount) return last;
    if (visible.mismatchKind && visible.mismatchKind !== 'none' && drawCount >= previousDrawCount) {
      return last;
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for showcase drawCount to advance beyond ${previousDrawCount}`);
}

function savePng(pathname, dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) return false;
  fs.writeFileSync(pathname, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
  return true;
}

function safeName(value) {
  return String(value || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '_');
}

async function captureVisualArtifact(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return { error: 'no-canvas' };
    const w = canvas.width;
    const h = canvas.height;
    const cropW = Math.min(640, w);
    const cropH = Math.min(480, h);
    const cropX = Math.max(0, Math.floor((w - cropW) / 2));
    const cropY = Math.max(0, Math.floor((h - cropH) / 2));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = cropW;
    cropCanvas.height = cropH;
    cropCanvas
      .getContext('2d')
      .drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

    return {
      width: w,
      height: h,
      crop: { x: cropX, y: cropY, width: cropW, height: cropH },
      canvasDataUrl: canvas.toDataURL('image/png'),
      cropDataUrl: cropCanvas.toDataURL('image/png'),
    };
  });
}

function writeArtifactPng(pathname, dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) return false;
  fs.writeFileSync(pathname, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
  return true;
}

async function runM4BackWhiteGate(page, log) {
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);

  log('Navigating to M4 back_white SDL3 semantic showcase...');
  await page.goto(`http://localhost:8085/?motion_logo_showcase=1&motion_logo_motion=${encodeURIComponent(M4_SAMPLE_MOTION)}&motion_renderer_backend=cpu-ir&motion_tick=120&t=${Date.now()}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  log('Waiting for engine...');
  await waitForEngine(page, 90000);
  const engine = await getEngineSnapshot(page);
  log(`Engine ready: frameCount=${engine.render?.frameCount} w=${engine.render?.w} h=${engine.render?.h}`);

  const showcase = await waitForShowcase(page, log, 90000, 'cpu-ir');
  const selected = selectM4SemanticSnapshot(showcase);
  const semantic = selected.semantic;
  const ok = semantic.ok;
  log(`  semantic tick=${semantic.evidence.tick} commands=${semantic.evidence.commandRows} surfaces=${semantic.evidence.surfaceRows} limit=${semantic.evidence.drawRuntimeLimit}`);
  log(`  icon29 surfaces=${JSON.stringify(semantic.evidence.icon29Surfaces)} checks=${JSON.stringify(semantic.checks)}`);
  const summary = {
    ok,
    mode: 'm4',
    engine,
    results: {
      m2logo: {
        motion: M4_SAMPLE_MOTION,
        semanticOk: semantic.ok,
        checks: semantic.checks,
        evidence: semantic.evidence,
        visible: semantic.visible,
        selectedRaw: selected.snapshot?.raw || '',
      },
    },
    consoleEvents: consoleEvents.slice(-160),
    timestamp: new Date().toISOString(),
  };
  writeJson(ARTIFACT, summary);
  log(`Summary written to ${ARTIFACT}`);
  if (ok) {
    log('SUCCESS: M4 back_white SDL3 semantic gate passed');
  } else {
    log(`WARNING: M4 back_white SDL3 semantic gate failed checks=${JSON.stringify(semantic.checks)}`);
  }
  return ok;
}

async function main() {
  const browser = await launchBrowser({ width: 1280, height: 720 });
  const log = createLogger();

  const runM4 = process.argv.includes('--m4') || process.env.MOTION_LOGO_GATED === 'm4';
  if (runM4) {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const ok = await runM4BackWhiteGate(page, log);
    await page.close();
    await finishBrowser(browser);
    process.exit(ok ? 0 : 1);
    return;
  }

  const motionResults = {};
  const allConsoleEvents = [];
  let engine = null;

  for (const motion of MOTION_CANDIDATES) {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);
    const canvasArtifact = `/tmp/krkr-logo-dynamic-draw-${safeName(motion)}-canvas.png`;
    const cropArtifact = `/tmp/krkr-logo-dynamic-draw-${safeName(motion)}-crop.png`;

    log(`Navigating to motion logo showcase: ${motion}...`);
    await page.goto(`http://localhost:8085/?motion_logo_showcase=1&motion_logo_motion=${encodeURIComponent(motion)}&motion_renderer_backend=static-psb&motion_tick=120&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    log(`Waiting for engine: ${motion}...`);
    await waitForEngine(page, 90000);
    engine = engine || await getEngineSnapshot(page);
    log(`Engine ready: frameCount=${engine.render?.frameCount} w=${engine.render?.w} h=${engine.render?.h}`);

    const showcase = await waitForShowcase(page, log, 90000);
    const visible = normalizeVisible(showcase?.state?.visible);
    const rendererAlive =
      !!showcase?.state?.animated &&
      visible.rendered &&
      visible.pathUsed &&
      visible.triangleCount > 0 &&
      visible.commandCount > 0 &&
      visible.targetWidth > 0 &&
      visible.targetHeight > 0 &&
      visible.drawRuntimeLimitWidth > 0 &&
      visible.drawRuntimeLimitHeight > 0 &&
      visible.mismatchKind === 'none' &&
      visible.drawCount > 1 &&
      visible.cacheHitCount === 0;
    const visual = await captureVisualArtifact(page);
    if (visual.canvasDataUrl) savePng(canvasArtifact, visual.canvasDataUrl);
    if (visual.cropDataUrl) savePng(cropArtifact, visual.cropDataUrl);
    if (motion === 'back_white') {
      if (visual.canvasDataUrl) savePng(CANVAS_ARTIFACT, visual.canvasDataUrl);
      if (visual.cropDataUrl) savePng(CROP_ARTIFACT, visual.cropDataUrl);
    }
    delete visual.canvasDataUrl;
    delete visual.cropDataUrl;

    motionResults[motion] = {
      conclusion: rendererAlive && !visual.error ? 'RENDERER_PATH_CAPTURED_FOR_VISUAL_REVIEW' :
        rendererAlive ? 'RENDERER_PATH_DYNAMIC_BUT_SCREENSHOT_MISSING' :
          visible.rendered ? 'RENDERER_PATH_VISIBLE_BUT_NOT_DYNAMIC' : 'NO_RENDERER_PATH',
      motion,
      ...visible,
      status: showcase?.state?.status || 'missing',
      animated: !!showcase?.state?.animated,
      rendererAlive,
      visual,
      artifacts: {
        canvas: canvasArtifact,
        crop: cropArtifact,
      },
    };

    log(`  ${motion}: rendererAlive=${rendererAlive} screenshot=${canvasArtifact} crop=${cropArtifact}`);
    allConsoleEvents.push(...consoleEvents);
    await page.close();
  }

  const bestMotion = MOTION_CANDIDATES.find(motion =>
    motionResults[motion]?.rendererAlive && !motionResults[motion]?.visual?.error) ||
    MOTION_CANDIDATES.find(motion => motionResults[motion]?.rendererAlive) ||
    MOTION_CANDIDATES[0];
  const ok = !!motionResults[bestMotion]?.rendererAlive && !motionResults[bestMotion]?.visual?.error;

  const results = {
    m2logo: motionResults[bestMotion],
    motions: motionResults,
    bestMotion,
  };

  const summary = {
    ok,
    engine,
    results,
    consoleEvents: allConsoleEvents.slice(-160),
    timestamp: new Date().toISOString(),
  };
  writeJson(ARTIFACT, summary);
  log(`Summary written to ${ARTIFACT}`);

  if (ok) {
    log(`SUCCESS: M2 logo renderer path captured for screenshot review via ${bestMotion}`);
  } else {
    log('WARNING: M2 logo runtime visible renderer path did not produce screenshot artifacts');
    for (const motion of MOTION_CANDIDATES) {
      const result = motionResults[motion];
      log(`  ${motion}: ${result?.conclusion || 'missing'} rendererAlive=${!!result?.rendererAlive}`);
      log(`    canvas=${result?.artifacts?.canvas}`);
      log(`    crop=${result?.artifacts?.crop}`);
    }
  }

  await finishBrowser(browser);
  process.exit(ok ? 0 : 1);
}

main().catch(err => {
  console.error('FATAL:', err.message || String(err));
  console.error(err.stack);
  process.exit(2);
});
