#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const zlib = require('zlib');

const {
  attachConsoleCapture,
  createLogger,
  evalTJS,
  finishBrowser,
  getEngineSnapshot,
  headed,
  launchBrowser,
  parseTjsTable,
  sleep,
  waitForEvalTJS,
  writeJson,
} = require('./diag_survey_common');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = process.env.DIAG_VIDEO_ARTIFACT || '/tmp/krkr-video-wait-summary.json';
const SCREENSHOT = process.env.DIAG_VIDEO_SCREENSHOT || '/tmp/krkr-video-wait-frame.png';
const RESULT_ROOT = path.join(ROOT, 'diag-results');
const VIDEO_STORAGE = process.env.DIAG_VIDEO_STORAGE || `${SERVER_URL}DRACU-RIOT!/video.xp3>mono_loop.wmv`;
const EXPECT_WIDTH = Number(process.env.DIAG_VIDEO_EXPECT_WIDTH || 1280);
const EXPECT_HEIGHT = Number(process.env.DIAG_VIDEO_EXPECT_HEIGHT || 720);
const RESULT_PREFIX = process.env.DIAG_VIDEO_RESULT_PREFIX || 'video-phase4';
const EXPECT_NATURAL_COMPLETE = process.env.DIAG_VIDEO_EXPECT_NATURAL_COMPLETE !== '0';
const LOGLEVEL = process.env.DIAG_VIDEO_LOGLEVEL || '2';
const CONSOLE_PATTERN = /\[FFmpeg-VideoPlayer\]|\[FFmpeg-AVIO\]|\[VIDEO-|\[NBC\]|\[GTSBC\]|\[TB-ENTER\]|\[DIAG-TB\]|\[TB\]|\[SDL-RENDER\]|OpenAL|audio|VideoOverlay|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|Member.*does not exist|waitvideo|wm|PUT_SURFACE|Fallback|FATAL|abort|exception/i;

function timestampForPath(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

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

async function ensureServer(outDir) {
  if (await probeServer()) {
    return { started: false, process: null, logPath: null };
  }

  const logPath = path.join(outDir, 'server.log');
  const log = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await probeServer()) {
      return { started: true, process: child, logPath };
    }
    await sleep(250);
  }

  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}. See ${logPath}`);
}

async function saveVisiblePng(page, outputPath) {
  await page.screenshot({ path: outputPath, fullPage: false });
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function getPngStats(filePath) {
  try {
    const png = fs.readFileSync(filePath);
    if (png.length < 8 || png.toString('ascii', 1, 4) !== 'PNG') {
      return { available: false, error: 'not png' };
    }
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    const idat = [];
    while (offset + 8 <= png.length) {
      const length = png.readUInt32BE(offset);
      const type = png.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > png.length) break;
      if (type === 'IHDR') {
        width = png.readUInt32BE(dataStart);
        height = png.readUInt32BE(dataStart + 4);
        bitDepth = png[dataStart + 8];
        colorType = png[dataStart + 9];
      } else if (type === 'IDAT') {
        idat.push(png.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }
    if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
      return { available: false, width, height, bitDepth, colorType, error: 'unsupported png color type' };
    }
    const channels = colorType === 6 ? 4 : 3;
    const bpp = channels;
    const stride = width * channels;
    const inflated = zlib.inflateSync(Buffer.concat(idat));
    const pixels = Buffer.alloc(stride * height);
    let src = 0;
    for (let y = 0; y < height; y++) {
      const filter = inflated[src++];
      const row = y * stride;
      const prev = y > 0 ? row - stride : -1;
      for (let x = 0; x < stride; x++) {
        const raw = inflated[src++];
        const left = x >= bpp ? pixels[row + x - bpp] : 0;
        const up = prev >= 0 ? pixels[prev + x] : 0;
        const upLeft = prev >= 0 && x >= bpp ? pixels[prev + x - bpp] : 0;
        let value = raw;
        if (filter === 1) value = raw + left;
        else if (filter === 2) value = raw + up;
        else if (filter === 3) value = raw + Math.floor((left + up) / 2);
        else if (filter === 4) value = raw + paeth(left, up, upLeft);
        else if (filter !== 0) return { available: false, width, height, error: `unsupported png filter ${filter}` };
        pixels[row + x] = value & 0xff;
      }
    }
    let nonBlack = 0;
    let nonTransparent = 0;
    let alphaSum = 0;
    let rgbSum = 0;
    const totalPixels = width * height;
    const sampleTarget = Math.min(8192, totalPixels);
    const step = Math.max(1, Math.floor(totalPixels / sampleTarget));
    let sampled = 0;
    for (let i = 0; i < totalPixels; i += step) {
      const p = i * channels;
      const r = pixels[p] || 0;
      const g = pixels[p + 1] || 0;
      const b = pixels[p + 2] || 0;
      const a = channels === 4 ? (pixels[p + 3] || 0) : 255;
      if (a > 0) nonTransparent++;
      if (r || g || b) nonBlack++;
      alphaSum += a;
      rgbSum += r + g + b;
      sampled++;
    }
    return {
      available: true,
      width,
      height,
      bitDepth,
      colorType,
      sampled,
      nonBlack,
      nonTransparent,
      avgAlpha: sampled ? alphaSum / sampled : 0,
      avgRgb: sampled ? rgbSum / sampled : 0,
      looksBlack: nonBlack === 0,
    };
  } catch (err) {
    return { available: false, error: err.message };
  }
}

async function getCanvasStats(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) return { available: false, error: 'missing canvas' };
    const ctx = canvas.getContext('2d');
    if (!ctx) return { available: false, width: canvas.width, height: canvas.height, error: 'missing 2d context' };
    const width = canvas.width || 0;
    const height = canvas.height || 0;
    if (width <= 0 || height <= 0) return { available: false, width, height, error: 'empty canvas' };
    const image = ctx.getImageData(0, 0, width, height).data;
    let nonBlack = 0;
    let nonTransparent = 0;
    let alphaSum = 0;
    let rgbSum = 0;
    const stride = Math.max(4, Math.floor(image.length / 4096 / 4) * 4);
    let sampled = 0;
    for (let i = 0; i < image.length; i += stride) {
      const r = image[i] || 0;
      const g = image[i + 1] || 0;
      const b = image[i + 2] || 0;
      const a = image[i + 3] || 0;
      if (a > 0) nonTransparent++;
      if (r || g || b) nonBlack++;
      alphaSum += a;
      rgbSum += r + g + b;
      sampled++;
    }
    return {
      available: true,
      width,
      height,
      sampled,
      nonBlack,
      nonTransparent,
      avgAlpha: sampled ? alphaSum / sampled : 0,
      avgRgb: sampled ? rgbSum / sampled : 0,
      looksBlack: nonBlack === 0,
    };
  }).catch(err => ({ available: false, error: err.message }));
}

async function getAudioDiag(page) {
  return page.evaluate(() => {
    if (!globalThis.Module || typeof Module.getAudioDiagState !== 'function') {
      return { available: false, error: 'Module.getAudioDiagState missing' };
    }
    const state = Module.getAudioDiagState();
    const plain = { available: true };
    for (const key of Object.keys(state)) plain[key] = state[key];
    return plain;
  }).catch(err => ({ available: false, error: err.message }));
}

function numericDelta(after, before, key) {
  const a = Number(after && after[key]);
  const b = Number(before && before[key]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return a - b;
}

async function waitForRenderFrameAdvance(page, previousFrameCount, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frameCount = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0).catch(() => 0);
    if (frameCount > previousFrameCount) return frameCount;
    await sleep(100);
  }
  return previousFrameCount;
}

async function waitForTjsWindow(page, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  const script = String.raw`
(function(){
  try {
    if (typeof Window != "Object") return "0";
    if (Window.mainWindow === void) return "0";
    if (Window.mainWindow.primaryLayer === void) return "0";
    return "1";
  } catch(e) {
    return "0";
  }
})()`;
  while (Date.now() < deadline) {
    const ready = await evalTJS(page, script).catch(() => '0');
    if (ready === '1') return true;
    await sleep(250);
  }
  return false;
}

function tjsVideoSample(step, includeLayer = true) {
  return `
    var line = ${JSON.stringify(step)};
    try { line += "|position=" + asText(v.position); } catch(e) { line += "|positionError=" + asText(e); }
    try { line += "|frame=" + asText(v.frame); } catch(e) { line += "|frameError=" + asText(e); }
    try { line += "|numberOfFrame=" + asText(v.numberOfFrame); } catch(e) { line += "|numberOfFrameError=" + asText(e); }
    try { line += "|totalTime=" + asText(v.totalTime); } catch(e) { line += "|totalTimeError=" + asText(e); }
    try { line += "|fps=" + asText(v.fps); } catch(e) { line += "|fpsError=" + asText(e); }
    try { line += "|originalWidth=" + asText(v.originalWidth); } catch(e) { line += "|originalWidthError=" + asText(e); }
    try { line += "|originalHeight=" + asText(v.originalHeight); } catch(e) { line += "|originalHeightError=" + asText(e); }
    try { line += "|visible=" + asText(v.visible); } catch(e) { line += "|visibleError=" + asText(e); }
    try { line += "|mode=" + asText(v.mode); } catch(e) { line += "|modeError=" + asText(e); }
    try { line += "|numberOfAudioStream=" + asText(v.numberOfAudioStream); } catch(e) { line += "|numberOfAudioStreamError=" + asText(e); }
    try { line += "|enabledAudioStream=" + asText(v.enabledAudioStream); } catch(e) { line += "|enabledAudioStreamError=" + asText(e); }
    try { line += "|audioVolume=" + asText(v.audioVolume); } catch(e) { line += "|audioVolumeError=" + asText(e); }
    try { line += "|audioBalance=" + asText(v.audioBalance); } catch(e) { line += "|audioBalanceError=" + asText(e); }
${includeLayer ? `
    if (layer !== void) {
      try { line += "|layerVisible=" + asText(layer.visible); } catch(e) { line += "|layerVisibleError=" + asText(e); }
      try { line += "|layerWidth=" + asText(layer.width); } catch(e) { line += "|layerWidthError=" + asText(e); }
      try { line += "|layerHeight=" + asText(layer.height); } catch(e) { line += "|layerHeightError=" + asText(e); }
      try { line += "|layerImageWidth=" + asText(layer.imageWidth); } catch(e) { line += "|layerImageWidthError=" + asText(e); }
      try { line += "|layerImageHeight=" + asText(layer.imageHeight); } catch(e) { line += "|layerImageHeightError=" + asText(e); }
      try { line += "|samplePixel=" + asText(layer.getMainPixel(32, 32)); } catch(e) { line += "|samplePixelError=" + asText(e); }
      try { line += "|centerPixel=" + asText(layer.getMainPixel(layer.imageWidth / 2, layer.imageHeight / 2)); } catch(e) { line += "|centerPixelError=" + asText(e); }
    }
` : ''}
    lines.add(line);
`;
}

function buildVideoStartTJS(storage) {
  return String.raw`
(function(){
  var lines = [];
  var storage = ${JSON.stringify(storage)};
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };

  try {
    var win = Window.mainWindow;
    var base = win.primaryLayer;
    var oldLayer = (typeof global.__krkrVideoSurveyLayer != "undefined") ? global.__krkrVideoSurveyLayer : void;
    if (oldLayer !== void) {
      try { oldLayer.visible = false; oldLayer.update(0, 0, oldLayer.width, oldLayer.height); } catch(ignore) {}
    }
    var oldOverlay = (typeof global.__krkrVideoSurveyOverlay != "undefined") ? global.__krkrVideoSurveyOverlay : void;
    if (oldOverlay !== void) {
      try { oldOverlay.stop(); } catch(ignoreStop) {}
      try { oldOverlay.close(); } catch(ignoreClose) {}
    }
    var layer = new Layer(win, base);
    global.__krkrVideoSurveyLayer = layer;
    layer.setPos(0, 0);
    layer.setSize(640, 360);
    layer.type = 1;
    layer.face = 1;
    layer.opacity = 255;
    layer.visible = true;
    layer.fillRect(0, 0, 640, 360, 0xff202020);
    layer.update(0, 0, 640, 360);
    layer.bringToFront();
    lines.add("layer.create|ok=1|width=" + asText(layer.width) + "|height=" + asText(layer.height) + "|imageWidth=" + asText(layer.imageWidth) + "|imageHeight=" + asText(layer.imageHeight));

    var v = new VideoOverlay(win);
    global.__krkrVideoSurveyOverlay = v;
    v.mode = vomLayer;
    v.layer1 = layer;
    v.visible = true;
    lines.add("overlay.create|ok=1");
${tjsVideoSample('initial')}
    try { v.open(storage); lines.add("open.call|ok=1|storage=" + storage); }
    catch(e) { lines.add("open.call|error=" + asText(e) + "|storage=" + storage); }
${tjsVideoSample('afterOpen')}
    try { v.play(); lines.add("play.call|ok=1"); }
    catch(e) { lines.add("play.call|error=" + asText(e)); }
${tjsVideoSample('afterPlay')}
    return "OK video_wait_start\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e));
    return "ERR video_wait_start\n" + lines.join("\n");
  }
})()`;
}

const VIDEO_SAMPLE_TJS = String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };

  try {
    var v = (typeof global.__krkrVideoSurveyOverlay != "undefined") ? global.__krkrVideoSurveyOverlay : void;
    var layer = (typeof global.__krkrVideoSurveyLayer != "undefined") ? global.__krkrVideoSurveyLayer : void;
    if (v === void) return "ERR video_wait_sample\nafterWait|error=no-global-overlay";
${tjsVideoSample('sample')}
    return "OK video_wait_sample\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e));
    return "ERR video_wait_sample\n" + lines.join("\n");
  }
})()`;

const VIDEO_STOP_TJS = String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };

  try {
    var v = (typeof global.__krkrVideoSurveyOverlay != "undefined") ? global.__krkrVideoSurveyOverlay : void;
    var layer = (typeof global.__krkrVideoSurveyLayer != "undefined") ? global.__krkrVideoSurveyLayer : void;
    if (v === void) return "ERR video_wait_stop\nafterWait|error=no-global-overlay";
${tjsVideoSample('beforeStop')}
    try { v.stop(); lines.add("stop.call|ok=1"); }
    catch(e) { lines.add("stop.call|error=" + asText(e)); }
${tjsVideoSample('afterStop')}
    try { v.close(); lines.add("close.call|ok=1"); }
    catch(e) { lines.add("close.call|error=" + asText(e)); }
${tjsVideoSample('afterClose')}
    return "OK video_wait_stop\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e));
    return "ERR video_wait_stop\n" + lines.join("\n");
  }
})()`;

function rowValue(phase, step, key) {
  const row = phase.rows.find(item => item.step === step);
  return row ? row.values[key] : undefined;
}

function numeric(value) {
  if (value === undefined || value === null) return NaN;
  return Number(String(value).replace(/^\+/, ''));
}

(async () => {
  const outDir = path.join(RESULT_ROOT, `${RESULT_PREFIX}-${timestampForPath()}`);
  ensureDir(outDir);

  const browser = await launchBrowser({ width: 1280, height: 720 });
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const log = createLogger();
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);
  let server = null;

  try {
    server = await ensureServer(outDir);
    log(`server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);
    log(`launch headed=${headed}`);
    await page.goto(`${SERVER_URL}?survey=video_wait&bringup=0&savedata_seed=0&savedata_create=0&loglevel=${encodeURIComponent(LOGLEVEL)}&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForEvalTJS(page, 60000);
    const tjsWindowReady = await waitForTjsWindow(page, 45000);
    log(`tjsWindowReady=${tjsWindowReady ? 1 : 0}`);

    const engineBefore = await getEngineSnapshot(page);
    const canvasBefore = await getCanvasStats(page);
    const audioBefore = await getAudioDiag(page);
    const startRaw = await evalTJS(page, buildVideoStartTJS(VIDEO_STORAGE));
    await sleep(1800);
    const sampleRaw = await evalTJS(page, VIDEO_SAMPLE_TJS);
    const audioDuring = await getAudioDiag(page);

    const renderBeforeScreenshot = await page.evaluate(() => globalThis.__krkr_render?.frameCount || 0).catch(() => 0);
    await waitForRenderFrameAdvance(page, renderBeforeScreenshot, 8000);
    await sleep(300);
    await saveVisiblePng(page, SCREENSHOT);
    fs.copyFileSync(SCREENSHOT, path.join(outDir, 'frame.png'));
    const screenshotStats = getPngStats(SCREENSHOT);
    const canvasAfterFrame = await getCanvasStats(page);

    await sleep(7500);
    const endedRaw = await evalTJS(page, VIDEO_SAMPLE_TJS);
    const stopRaw = await evalTJS(page, VIDEO_STOP_TJS);
    const audioAfterStop = await getAudioDiag(page);
    const engineAfter = await getEngineSnapshot(page);
    const canvasAfter = await getCanvasStats(page);

    const start = parseTjsTable(startRaw);
    const sample = parseTjsTable(sampleRaw);
    const ended = parseTjsTable(endedRaw);
    const stop = parseTjsTable(stopRaw);
    const startFrame = numeric(rowValue(start, 'afterPlay', 'frame'));
    const sampleFrame = numeric(rowValue(sample, 'sample', 'frame'));
    const samplePosition = numeric(rowValue(sample, 'sample', 'position'));
    const samplePixel = rowValue(sample, 'sample', 'samplePixel');
    const totalFrames = numeric(rowValue(start, 'afterOpen', 'numberOfFrame'));
    const totalTime = numeric(rowValue(start, 'afterOpen', 'totalTime'));
    const originalWidth = numeric(rowValue(start, 'afterOpen', 'originalWidth'));
    const originalHeight = numeric(rowValue(start, 'afterOpen', 'originalHeight'));
    const numberOfAudioStream = numeric(rowValue(start, 'afterOpen', 'numberOfAudioStream'));
    const enabledAudioStream = numeric(rowValue(start, 'afterOpen', 'enabledAudioStream'));
    const sampleLayerImageWidth = numeric(rowValue(sample, 'sample', 'layerImageWidth'));
    const sampleLayerImageHeight = numeric(rowValue(sample, 'sample', 'layerImageHeight'));
    const endedFrame = numeric(rowValue(ended, 'sample', 'frame'));
    const endedPosition = numeric(rowValue(ended, 'sample', 'position'));
    const afterStopFrame = numeric(rowValue(stop, 'afterStop', 'frame'));
    const afterStopPosition = numeric(rowValue(stop, 'afterStop', 'position'));
    const naturalCompleteObserved = consoleEvents.some(line => /\[FFmpeg-VideoPlayer\] Complete:/.test(line));

    const summary = {
      survey: 'video_wait_phase4',
      ok: false,
      storage: VIDEO_STORAGE,
      artifact: ARTIFACT,
      screenshot: SCREENSHOT,
      outDir,
      engineBefore,
      engineAfter,
      canvasBefore,
      canvasAfterFrame,
      canvasAfter,
      screenshotStats,
      phases: [
        { name: 'start', ok: start.ok, rows: start.rows, raw: start.raw },
        { name: 'sample', ok: sample.ok, rows: sample.rows, raw: sample.raw },
        { name: 'ended', ok: ended.ok, rows: ended.rows, raw: ended.raw },
        { name: 'stop', ok: stop.ok, rows: stop.rows, raw: stop.raw },
      ],
      audioDiag: {
        before: audioBefore,
        during: audioDuring,
        afterStop: audioAfterStop,
        deltas: {
          openALCreateStreamCount: numericDelta(audioDuring, audioBefore, 'openALCreateStreamCount'),
          openALAppendBufferCount: numericDelta(audioDuring, audioBefore, 'openALAppendBufferCount'),
          openALAppendBytes: numericDelta(audioDuring, audioBefore, 'openALAppendBytes'),
          openALPlayCount: numericDelta(audioDuring, audioBefore, 'openALPlayCount'),
        },
      },
      acceptance: {
        tjsWindowReady,
        openedRealVideo: start.ok && originalWidth === EXPECT_WIDTH && originalHeight === EXPECT_HEIGHT && totalFrames > 0 && totalTime > 0,
        movieAudioStreamObserved: numberOfAudioStream > 0 && enabledAudioStream >= 0,
        movieAudioQueued: audioDuring.available && numericDelta(audioDuring, audioBefore, 'openALAppendBytes') > 0,
        movieAudioOutputStarted: audioDuring.available && numericDelta(audioDuring, audioBefore, 'openALPlayCount') > 0,
        timeAdvanced: samplePosition > 0,
        frameAdvanced: sampleFrame > startFrame,
        layerReceivedFrame: sampleLayerImageWidth === originalWidth && sampleLayerImageHeight === originalHeight && samplePixel !== undefined && !/Error=/.test(String(samplePixel)),
        screenshotWritten: fs.existsSync(SCREENSHOT) && fs.statSync(SCREENSHOT).size > 0,
        screenshotCapturedForReview: !!(screenshotStats.available && fs.existsSync(SCREENSHOT) && fs.statSync(SCREENSHOT).size > 0),
        naturalCompleteObserved,
        nearEndReached: endedFrame >= sampleFrame && endedPosition >= samplePosition,
        stopResetsClock: afterStopFrame === 0 && afterStopPosition === 0,
      },
      consoleEvents,
      capturedAt: new Date().toISOString(),
    };
    if (!EXPECT_NATURAL_COMPLETE) {
      summary.acceptance.naturalCompleteObserved = true;
      summary.acceptance.naturalCompleteSkipped = true;
    }
    summary.ok = Object.values(summary.acceptance).every(Boolean);

    writeJson(ARTIFACT, summary);
    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`[VIDEO-SURVEY] ${JSON.stringify({
      ok: summary.ok,
      frame: sampleFrame,
      position: samplePosition,
      endedFrame,
      endedPosition,
      canvas: canvasAfterFrame,
      screenshotStats,
      screenshot: SCREENSHOT,
      outDir,
    })}`);
    log(`artifact=${ARTIFACT}`);
    log(`screenshot=${SCREENSHOT}`);

    await finishBrowser(browser);
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    if (summary.ok) {
      log('SUCCESS video wait phase4 captured');
      process.exit(0);
    }
    log('FAIL video wait phase4 failed acceptance');
    process.exit(1);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  }
})();
