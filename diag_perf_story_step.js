#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const {
  createLogger,
  finishBrowser,
  headed,
  launchBrowser,
  sleep,
  waitForEvalTJS,
  writeJson,
} = require('./diag_survey_common');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const RESULT_ROOT = path.join(ROOT, 'diag-results');
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const GAME_CLICKS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const STEP_COUNT = Number(process.env.PERF_STORY_STEPS || 10);
const STEP_OBSERVE_MS = Number(process.env.PERF_STORY_STEP_OBSERVE_MS || 900);
const TITLE_READY_TIMEOUT_MS = Number(process.env.PERF_STORY_TITLE_READY_MS || 35_000);
const ENTER_STORY_TIMEOUT_MS = Number(process.env.PERF_STORY_ENTER_MS || 30_000);
const CONSOLE_PATTERN = /\[PERF\]|\[IDBFS-SYNC\]|\[SYSVAR-SAVE\]|\[KAG-TEXT\]|click_wait\.asd|ks=title\.ks lbl=\*wait|title\.game|\*game|TJS-(?:THROW|EXCEPTION)|Member.*does not exist|PAGE_ERROR/i;
const MILESTONE_PATTERN = /\[KAG-TEXT\]|click_wait\.asd|ks=title\.ks lbl=\*wait|title\.game|\*game|\[MOTION-ACTION|TJS-(?:THROW|EXCEPTION)|Member.*does not exist|PAGE_ERROR|\[IDBFS-SYNC\]|\[SYSVAR-SAVE\]|emote\.resource\.load path=(?:title|main)\.psb|gfx\.load path=(?:title|main)\.psb/i;
const TITLE_TO_STORY_PATTERN = /ks=title\.ks lbl=\*game|ks=custom\.ks lbl=\*title_game|ks=start\.ks lbl=\*start|\[MOTION-ACTION(?:-ROUTE)?\].*name=bt_start.*target=\*game|kagenvplayer\.tjs|mono_loop\.psb|click_wait\.asd|\[KAG-TEXT\]|\[PSB-NATIVE\].*\.scn/i;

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
  if (await probeServer()) return { started: false, process: null, logPath: null };

  const logPath = path.join(outDir, 'server.log');
  const logFile = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logFile);
  child.stderr.pipe(logFile);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await probeServer()) return { started: true, process: child, logPath };
    await sleep(250);
  }
  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}. See ${logPath}`);
}

async function waitForTitleReady(page, isTitleStable, timeoutMs = 45_000, options = {}) {
  const throwOnTimeout = options.throwOnTimeout !== false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0 && Number(render.frameCount || 0) > 0);
    }).catch(() => false);
    if (ready && isTitleStable()) return true;
    await sleep(250);
  }
  if (throwOnTimeout) throw new Error('Timed out waiting for title-ready frame window');
  return false;
}

async function engineToPage(page, point) {
  return page.evaluate(({ x, y, name }) => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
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

async function clickEnginePoint(page, point) {
  const mapped = await engineToPage(page, point);
  await page.mouse.move(mapped.x, mapped.y);
  await sleep(40);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  return mapped;
}

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
}

async function getPerfSnapshot(page) {
  return page.evaluate(() => {
    function clone(value) {
      if (value === undefined || value === null) return value;
      return JSON.parse(JSON.stringify(value));
    }
    const r = globalThis.__krkr_render || {};
    let audio = { available: false };
    try {
      if (globalThis.Module && typeof Module.getAudioDiagState === 'function') {
        audio = Module.getAudioDiagState();
        audio.available = true;
      }
    } catch (e) {
      audio = { available: false, error: e.message || String(e) };
    }
    const savedata = globalThis.__krkrSavedataSyncState || {};
    return {
      at: Date.now(),
      render: {
        w: r.w,
        h: r.h,
        frameCount: r.frameCount || 0,
        lastFrameAgo: r.lastFrame ? Date.now() - r.lastFrame : null,
        pixelFormat: r.pixelFormat,
        surface: clone(r.surface || {}),
        perf: clone(r.perf || {}),
      },
      audio,
      savedata: {
        pending: !!savedata.pending,
        inProgress: !!savedata.inProgress,
        requestCount: Number(savedata.requestCount || 0),
        startCount: Number(savedata.startCount || 0),
        finishCount: Number(savedata.finishCount || 0),
        totalCostMs: Number(savedata.totalCostMs || 0),
        lastCostMs: Number(savedata.lastCostMs || 0),
        lastDelayMs: Number(savedata.lastDelayMs || 0),
        lastRequestAt: Number(savedata.lastRequestAt || 0),
        lastStartAt: Number(savedata.lastStartAt || 0),
        lastFinishAt: Number(savedata.lastFinishAt || 0),
        history: clone(savedata.history || []),
      },
    };
  }).catch(err => ({ error: err.message }));
}

function numberValue(obj, name) {
  return Number(obj && obj[name] || 0);
}

function parsePerfFields(line) {
  const fields = {};
  const pattern = /([A-Za-z0-9_.-]+)=("[^"]*"|'[^']*'|[^ \t]+)/g;
  let match;
  while ((match = pattern.exec(line))) {
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[match[1]] = value;
  }
  return fields;
}

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function resourcePathFromFields(fields) {
  return fields.normalized_key || fields.normalized || fields.path || '(unknown)';
}

function ensureResourceBucket(map, key) {
  if (!map.has(key)) {
    map.set(key, {
      path: key,
      loadCount: 0,
      miss: 0,
      hit: 0,
      managerHit: 0,
      globalHit: 0,
      otherHit: 0,
      gfxMiss: 0,
      gfxHit: 0,
      readCount: 0,
      parseCount: 0,
      readBytes: 0,
      loadBytesOnMiss: 0,
      maxBytes: 0,
      readMs: 0,
      parseMs: 0,
      loadTotalMs: 0,
      gfxTotalMs: 0,
      gfxInternalMs: 0,
      keys: new Set(),
      rawPaths: new Set(),
      examples: [],
    });
  }
  return map.get(key);
}

function finalizeResourceBucket(bucket) {
  return {
    ...bucket,
    keys: Array.from(bucket.keys).slice(0, 12),
    rawPaths: Array.from(bucket.rawPaths).slice(0, 12),
    examples: bucket.examples.slice(0, 8),
  };
}

function summarizeResourcePerfLines(lines) {
  const byPath = new Map();
  for (const line of lines) {
    if (!/\[PERF\]/.test(line)) continue;
    const fields = parsePerfFields(line);
    if (/\[PERF\] emote\.resource\.load\b/.test(line)) {
      const key = resourcePathFromFields(fields);
      const bucket = ensureResourceBucket(byPath, key);
      const cache = fields.cache || 'unknown';
      const bytes = toNumber(fields.bytes);
      bucket.loadCount += 1;
      bucket.maxBytes = Math.max(bucket.maxBytes, bytes);
      bucket.loadTotalMs += toNumber(fields.total_ms);
      if (fields.normalized_key) bucket.keys.add(fields.normalized_key);
      if (fields.path) bucket.rawPaths.add(fields.path);
      if (cache === 'miss') {
        bucket.miss += 1;
        bucket.loadBytesOnMiss += bytes;
      } else if (cache === 'manager-hit') {
        bucket.managerHit += 1;
        bucket.hit += 1;
      } else if (cache === 'global-hit') {
        bucket.globalHit += 1;
        bucket.hit += 1;
      } else if (cache === 'hit') {
        bucket.otherHit += 1;
        bucket.hit += 1;
      }
      if (bucket.examples.length < 8) bucket.examples.push(line);
    } else if (/\[PERF\] emote\.psb\.read\b/.test(line)) {
      const key = resourcePathFromFields(fields);
      const bucket = ensureResourceBucket(byPath, key);
      bucket.readCount += 1;
      bucket.readBytes += toNumber(fields.bytes);
      bucket.maxBytes = Math.max(bucket.maxBytes, toNumber(fields.bytes));
      bucket.readMs += toNumber(fields.total_ms);
      if (fields.path) bucket.rawPaths.add(fields.path);
      if (bucket.examples.length < 8) bucket.examples.push(line);
    } else if (/\[PERF\] emote\.psb\.parse\b/.test(line)) {
      const key = resourcePathFromFields(fields);
      const bucket = ensureResourceBucket(byPath, key);
      bucket.parseCount += 1;
      bucket.parseMs += toNumber(fields.total_ms);
      bucket.maxBytes = Math.max(bucket.maxBytes, toNumber(fields.bytes));
      if (fields.path) bucket.rawPaths.add(fields.path);
      if (bucket.examples.length < 8) bucket.examples.push(line);
    } else if (/\[PERF\] gfx\.load\b|\[PERF\] psb\.gfx\.load\b/.test(line)) {
      const key = resourcePathFromFields(fields);
      const bucket = ensureResourceBucket(byPath, key);
      const cache = fields.cache || 'unknown';
      if (cache === 'miss') bucket.gfxMiss += 1;
      if (cache === 'hit') bucket.gfxHit += 1;
      bucket.gfxTotalMs += toNumber(fields.total_ms);
      bucket.gfxInternalMs += toNumber(fields.internal_ms);
      if (fields.normalized) bucket.keys.add(fields.normalized);
      if (fields.path) bucket.rawPaths.add(fields.path);
      if (bucket.examples.length < 8) bucket.examples.push(line);
    }
  }
  const items = Array.from(byPath.values())
    .map(finalizeResourceBucket)
    .sort((a, b) => (b.loadBytesOnMiss + b.readBytes) - (a.loadBytesOnMiss + a.readBytes) ||
      b.loadTotalMs - a.loadTotalMs);
  return {
    totalPaths: items.length,
    repeatedColdLoads: items.filter(item => item.miss > 1),
    byPath: items,
  };
}

function numericDelta(before, after, pathParts) {
  let a = before;
  let b = after;
  for (const part of pathParts) {
    a = a && a[part];
    b = b && b[part];
  }
  return Number(b || 0) - Number(a || 0);
}

function audioDeltas(before, after) {
  const names = [
    'ffmpegWaveOpenCount',
    'ffmpegWaveRenderCallCount',
    'ffmpegWaveRenderedSamples',
    'ffmpegWaveRenderedBytes',
    'openALCreateStreamCount',
    'openALAppendBufferCount',
    'openALAppendBytes',
    'openALPlayCount',
    'openALAppendBufferMs',
    'openALLowQueuedCount',
    'wasmPumpTriggerCount',
    'wasmPumpFillBufferCount',
    'wasmPumpTriggerMs',
    'wasmPumpFillBufferMs',
    'wasmPumpDecodeCount',
    'wasmPumpDecodeMs',
    'wasmPumpReadL2Count',
    'wasmPumpReadL2Ms',
    'wasmPumpAppendMs',
    'wasmPumpLowL2RemainCount',
  ];
  return Object.fromEntries(names.map(name => [name, numberValue(after.audio, name) - numberValue(before.audio, name)]));
}

function stepDelta(before, after) {
  return {
    frameCount: numericDelta(before, after, ['render', 'frameCount']),
    canvasFrameCount: numericDelta(before, after, ['render', 'perf', 'canvas', 'frameCount']),
    canvasBytes: numericDelta(before, after, ['render', 'perf', 'canvas', 'totalBytes']),
    canvasLongFrames: numericDelta(before, after, ['render', 'perf', 'canvas', 'longFrameCount']),
    canvasDroppedFrames: numericDelta(before, after, ['render', 'perf', 'canvas', 'droppedFrameCount']),
    sdlFrameCount: numericDelta(before, after, ['render', 'perf', 'sdl', 'frameCount']),
    sdlBytes: numericDelta(before, after, ['render', 'perf', 'sdl', 'totalBytes']),
    sdlLongFrames: numericDelta(before, after, ['render', 'perf', 'sdl', 'longFrameCount']),
    sdlDroppedFrames: numericDelta(before, after, ['render', 'perf', 'sdl', 'droppedFrameCount']),
    savedataRequests: numericDelta(before, after, ['savedata', 'requestCount']),
    savedataStarts: numericDelta(before, after, ['savedata', 'startCount']),
    savedataFinishes: numericDelta(before, after, ['savedata', 'finishCount']),
    savedataCostMs: numericDelta(before, after, ['savedata', 'totalCostMs']),
    audio: audioDeltas(before, after),
  };
}

function selectFrameSamples(perf) {
  if (Array.isArray(perf.canvas?.samples) && perf.canvas.samples.length) {
    return { source: 'canvas', samples: perf.canvas.samples };
  }
  if (Array.isArray(perf.sdl?.samples) && perf.sdl.samples.length) {
    return { source: 'sdl', samples: perf.sdl.samples };
  }
  return { source: 'none', samples: [] };
}

function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[idx];
}

function summarizePresentPerfSnapshot(snapshot) {
  const perf = snapshot?.render?.perf || {};
  const source = perf.sdl ? 'sdl' : (perf.canvas ? 'canvas' : 'none');
  const present = source === 'sdl' ? perf.sdl : (source === 'canvas' ? perf.canvas : {});
  const samples = Array.isArray(present?.samples) ? present.samples : [];
  const sampleIntervals = samples.map(s => Number(s.intervalMs || 0)).filter(Number.isFinite);
  const frameCount = Number(present?.frameCount || 0);
  const totalBytes = Number(present?.totalBytes || 0);
  const fullFrameCount = Number(present?.fullFrameCount || samples.filter(s => Number(s.fullFrame || 0) === 1).length);
  const fullReasons = present?.fullReasons || samples.reduce((acc, s) => {
    if (Number(s.fullFrame || 0) === 1) {
      const key = s.fullReason || 'unknown';
      acc[key] = (acc[key] || 0) + 1;
    }
    return acc;
  }, {});
  return {
    source,
    frameCount,
    totalBytes,
    totalUploadedMB: totalBytes / (1024 * 1024),
    fullFrameCount,
    fullFrameRatio: frameCount > 0 ? fullFrameCount / frameCount : 0,
    lastFullFrame: Number(present?.lastFullFrame || 0),
    lastFullReason: present?.lastFullReason || snapshot?.render?.surface?.fullReason || null,
    fullReasons,
    maxIntervalMs: Number(present?.maxIntervalMs || (sampleIntervals.length ? Math.max(...sampleIntervals) : 0)),
    p95FrameGapMs: percentile(sampleIntervals, 0.95),
    longFrameCount: Number(present?.longFrameCount || 0),
    droppedFrameCount: Number(present?.droppedFrameCount || 0),
    maxUpdateMs: Number(present?.maxUpdateMs || 0),
    maxCopyMs: Number(present?.maxCopyMs || 0),
    maxPresentMs: Number(present?.maxPresentMs || 0),
    maxTotalMs: Number(present?.maxTotalMs || present?.maxTotalJsMs || 0),
  };
}

function summarizeSavedataPhase(before, after) {
  return {
    requestCount: numericDelta(before, after, ['savedata', 'requestCount']),
    startCount: numericDelta(before, after, ['savedata', 'startCount']),
    finishCount: numericDelta(before, after, ['savedata', 'finishCount']),
    totalCostMs: numericDelta(before, after, ['savedata', 'totalCostMs']),
  };
}

function summarizeFrameGaps(before, after) {
  const afterPerf = after.render?.perf || {};
  const selected = selectFrameSamples(afterPerf);
  const afterSamples = selected.samples;
  const beforeFrame = before.render?.frameCount || 0;
  const samples = afterSamples.filter(s => Number(s.frame || 0) > beforeFrame);
  const gaps = samples.map(s => Number(s.intervalMs || 0)).filter(Number.isFinite);
  gaps.sort((a, b) => a - b);
  const percentile = p => {
    if (!gaps.length) return 0;
    const idx = Math.min(gaps.length - 1, Math.ceil(gaps.length * p) - 1);
    return gaps[idx];
  };
  return {
    sampleCount: samples.length,
    maxFrameGapMs: gaps.length ? gaps[gaps.length - 1] : 0,
    p95FrameGapMs: percentile(0.95),
    maxCanvasJsMs: samples.reduce((m, s) => Math.max(m, Number(s.totalJsMs || 0)), 0),
    maxCanvasPutMs: samples.reduce((m, s) => Math.max(m, Number(s.putMs || 0)), 0),
    maxCanvasSetMs: samples.reduce((m, s) => Math.max(m, Number(s.setMs || 0)), 0),
    maxCanvasConvertMs: samples.reduce((m, s) => Math.max(m, Number(s.convertMs || 0)), 0),
    maxSdlUpdateMs: samples.reduce((m, s) => Math.max(m, Number(s.updateMs || 0)), 0),
    maxSdlCopyMs: samples.reduce((m, s) => Math.max(m, Number(s.copyMs || 0)), 0),
    maxSdlPresentMs: samples.reduce((m, s) => Math.max(m, Number(s.presentMs || 0)), 0),
    maxSdlTotalMs: samples.reduce((m, s) => Math.max(m, Number(s.totalMs || 0)), 0),
    fullFrameSamples: samples.filter(s => Number(s.fullFrame || 0) === 1).length,
    copiedDirectSamples: samples.filter(s => Number(s.copiedDirect || 0) === 1).length,
    source: selected.source,
  };
}

function summarizeNetwork(events, startIndex) {
  const slice = events.slice(startIndex);
  const xp3 = slice.filter(e => /\.xp3/i.test(e.url || ''));
  const byUrl = new Map();
  for (const e of xp3) {
    const key = e.url || '';
    const prev = byUrl.get(key) || {
      url: key,
      count: 0,
      methods: new Set(),
      statuses: new Set(),
      failed: 0,
      ranges: new Set(),
    };
    prev.count += 1;
    if (e.method) prev.methods.add(e.method);
    if (e.status) prev.statuses.add(String(e.status));
    if (e.failure) prev.failed += 1;
    if (e.range) prev.ranges.add(e.range);
    byUrl.set(key, prev);
  }
  return {
    totalEvents: slice.length,
    xp3Events: xp3.length,
    xp3ByUrl: Array.from(byUrl.values()).map(v => ({
      url: v.url,
      count: v.count,
      methods: Array.from(v.methods),
      statuses: Array.from(v.statuses),
      failed: v.failed,
      ranges: Array.from(v.ranges).slice(0, 8),
    })),
  };
}

function latestTexts(events, startIndex) {
  return events.slice(startIndex)
    .filter(e => /\[KAG-TEXT\]/.test(e.text))
    .map(e => e.text)
    .slice(-8);
}

function titleReadyFromEvents(events) {
  return events.some(e =>
    /\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb/i.test(e.text) ||
    /ks=title\.ks lbl=\*wait/i.test(e.text) ||
    /ResourceManager\.load: title\.psb/i.test(e.text) ||
    /\[PERF\] emote\.(?:resource\.load|psb\.read|psb\.parse|layout\.build) path=title\.psb/i.test(e.text) ||
    /\[PERF\] psb\.gfx\.load path=title\.psb/i.test(e.text) ||
    /Player\.draw loaded layer image: title\.psb/i.test(e.text) ||
    /visibleRenderBridge .*path=title\.psb/i.test(e.text)
  );
}

async function waitUntil(events, startIndex, predicate, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (events.slice(startIndex).some(predicate)) return true;
    await sleep(intervalMs);
  }
  return false;
}

async function enterStory(page, events, milestones, log) {
  const titleReady = await waitForTitleReady(page, () => titleReadyFromEvents(events), 12_000, { throwOnTimeout: false });
  if (!titleReady) {
    log('title-ready soft timeout inside enterStory; clicking bt_start against current rendered frame');
  }
  const titleClickStart = events.length;
  let titleEntered = false;
  for (let attempt = 1; attempt <= 4 && !titleEntered; attempt += 1) {
    const startClick = await clickEnginePoint(page, TITLE_START);
    const text = `click ${TITLE_START.name} attempt=${attempt} page=(${startClick.x.toFixed(1)},${startClick.y.toFixed(1)})`;
    log(text);
    milestones.push({ time: Date.now(), type: 'diag', text });
    titleEntered = await waitUntil(events, titleClickStart, e => TITLE_TO_STORY_PATTERN.test(e.text), 1600, 100);
  }
  if (!titleEntered) {
    log('title start click did not emit a known route marker; continuing advance clicks for failure evidence');
  }

  const enterDeadline = Date.now() + ENTER_STORY_TIMEOUT_MS;
  let advanceClicks = 0;
  while (Date.now() < enterDeadline) {
    const textBlob = events.map(e => e.text).join('\n');
    if (textBlob.includes(TARGET_TEXT) || textBlob.includes('知らない風景') || textBlob.includes('車窓から流れて')) {
      return { ok: true, advanceClicks };
    }
    const point = GAME_CLICKS[advanceClicks % GAME_CLICKS.length];
    const click = await clickEnginePoint(page, point);
    advanceClicks += 1;
    if (advanceClicks <= 12 || advanceClicks % 10 === 0) {
      const text = `advance-to-first #${advanceClicks} ${point.name} page=(${click.x.toFixed(1)},${click.y.toFixed(1)})`;
      log(text);
      milestones.push({ time: Date.now(), type: 'diag', text });
    }
    if (advanceClicks % 10 === 0) await page.keyboard.press('Enter');
    await sleep(450);
  }
  return { ok: false, advanceClicks };
}

async function captureFailureArtifacts(page, outDir, label) {
  const artifacts = {
    snapshot: null,
    screenshot: null,
    screenshotError: null,
  };
  try {
    artifacts.snapshot = await getPerfSnapshot(page);
  } catch (err) {
    artifacts.snapshot = { error: err.message || String(err) };
  }
  try {
    const png = path.join(outDir, `${label}.png`);
    await saveCanvasPng(page, png);
    artifacts.screenshot = png;
  } catch (err) {
    artifacts.screenshotError = err.message || String(err);
  }
  return artifacts;
}

(async () => {
  const outDir = path.join(RESULT_ROOT, `perf-story-step-${timestampForPath()}`);
  ensureDir(outDir);
  const log = createLogger();
  let server = null;
  const browser = await launchBrowser({ width: 960, height: 720 });
  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const events = [];
  const milestones = [];
  const networkEvents = [];
  let titleStable = false;
  let stage = 'init';
  let baseline = null;
  let finalSnapshot = null;
  let steps = [];
  let enterStoryBefore = null;
  let enterStoryAfter = null;

  page.on('console', msg => {
    const text = msg.text();
    const event = { time: Date.now(), type: msg.type(), text };
    events.push(event);
    if (events.length > 4000) events.shift();
    if (MILESTONE_PATTERN.test(text)) {
      milestones.push(event);
      if (milestones.length > 1000) milestones.shift();
    }
    if (/\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|ks=title\.ks lbl=\*wait/i.test(text)) {
      titleStable = true;
    }
    if (CONSOLE_PATTERN.test(text)) {
      log(`[${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => {
    const text = `[PAGE_ERROR] ${err.message}`;
    const event = { time: Date.now(), type: 'pageerror', text };
    events.push(event);
    milestones.push(event);
    log(text);
  });
  page.on('request', req => {
    const headers = req.headers();
    networkEvents.push({
      time: Date.now(),
      event: 'request',
      method: req.method(),
      url: req.url(),
      range: headers.range || '',
    });
  });
  page.on('response', res => {
    const req = res.request();
    networkEvents.push({
      time: Date.now(),
      event: 'response',
      method: req.method(),
      url: res.url(),
      status: res.status(),
      range: req.headers().range || '',
    });
  });
  page.on('requestfailed', req => {
    networkEvents.push({
      time: Date.now(),
      event: 'requestfailed',
      method: req.method(),
      url: req.url(),
      range: req.headers().range || '',
      failure: req.failure()?.errorText || 'unknown',
    });
  });

  try {
    stage = 'server';
    server = await ensureServer(outDir);
    log(`server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);
    log(`launch headed=${headed}`);
    const url = `${SERVER_URL}?krkr_perf=1&loglevel=2&t=${Date.now()}`;
    log(`url=${url}`);
    stage = 'page.goto';
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    stage = 'title-ready';
    try {
      await waitForTitleReady(page, () => titleStable || titleReadyFromEvents(events), TITLE_READY_TIMEOUT_MS);
    } catch (err) {
      log(`title-ready fallback: ${err.message}`);
      await waitForEvalTJS(page, 30_000);
    }

    stage = 'enter-story';
    enterStoryBefore = await getPerfSnapshot(page);
    const enterStoryEventIndex = events.length;
    const enter = await enterStory(page, events, milestones, log);
    await sleep(1200);
    enterStoryAfter = await getPerfSnapshot(page);
    if (!enter.ok) throw new Error('Failed to reach first story text');

    stage = 'baseline';
    const beforeScreenshot = path.join(outDir, 'before-first-click.png');
    await saveCanvasPng(page, beforeScreenshot);
    baseline = await getPerfSnapshot(page);

    stage = 'story-steps';
    for (let i = 0; i < STEP_COUNT; i += 1) {
      const point = GAME_CLICKS[i % GAME_CLICKS.length];
      const beforeEventIndex = events.length;
      const beforeNetworkIndex = networkEvents.length;
      const before = await getPerfSnapshot(page);
      const clickStartedAt = Date.now();
      const mapped = await clickEnginePoint(page, point);
      await sleep(STEP_OBSERVE_MS);
      const after = await getPerfSnapshot(page);
      const consoleSlice = events.slice(beforeEventIndex);
      const perfLines = consoleSlice.map(e => e.text).filter(text => /\[PERF\]/.test(text));
      const savedataLines = consoleSlice.map(e => e.text).filter(text => /\[IDBFS-SYNC\]|\[SYSVAR-SAVE\]/.test(text));
      const delta = stepDelta(before, after);
      const frameGaps = summarizeFrameGaps(before, after);
      const network = summarizeNetwork(networkEvents, beforeNetworkIndex);
      const textLines = latestTexts(events, beforeEventIndex);
      const step = {
        index: i + 1,
        point,
        pagePoint: { x: mapped.x, y: mapped.y },
        clickStartedAt,
        observeMs: STEP_OBSERVE_MS,
        before,
        after,
        delta,
        frameGaps,
        perfLines,
        savedataLines,
        network,
        textLines,
      };
      steps.push(step);
      log(`step=${i + 1} frames=${delta.frameCount} p95_gap=${frameGaps.p95FrameGapMs.toFixed(1)} max_gap=${frameGaps.maxFrameGapMs.toFixed(1)} savedata_req=${delta.savedataRequests} audio_low=${delta.audio.wasmPumpLowL2RemainCount}`);
    }

    const afterScreenshot = path.join(outDir, 'after-step-10.png');
    await saveCanvasPng(page, afterScreenshot);
    finalSnapshot = await getPerfSnapshot(page);
    const allFrameGaps = steps.map(s => s.frameGaps.p95FrameGapMs).filter(Number.isFinite);
    const maxP95FrameGapMs = allFrameGaps.length ? Math.max(...allFrameGaps) : 0;
    const maxFrameGapMs = steps.reduce((m, s) => Math.max(m, s.frameGaps.maxFrameGapMs || 0), 0);
    const unexpectedSavedataSyncSteps = steps
      .filter(s => s.delta.savedataStarts > 0 || s.delta.savedataRequests > 0)
      .map(s => s.index);
    const repeatedColdGfxLoads = steps.flatMap(s => s.perfLines)
      .filter(line => /\[PERF\] gfx\.load .*cache=miss/.test(line));
    const allPerfLines = events.map(e => e.text).filter(text => /\[PERF\]/.test(text));
    const resourceSummary = summarizeResourcePerfLines(allPerfLines);
    const presentSummary = summarizePresentPerfSnapshot(finalSnapshot);
    const enterStorySavedata = summarizeSavedataPhase(enterStoryBefore, enterStoryAfter);
    const acceptance = {
      reachedFirstText: enter.ok,
      stepCount: steps.length === STEP_COUNT,
      screenshotsExist: fs.existsSync(beforeScreenshot) && fs.existsSync(afterScreenshot),
      perfFrameSamples: steps.some(s => s.frameGaps.sampleCount > 0),
      audioDiagAvailable: finalSnapshot.audio?.available === true,
      savedataDiagAvailable: finalSnapshot.savedata && typeof finalSnapshot.savedata.requestCount === 'number',
      noUnexpectedSavedataSync: unexpectedSavedataSyncSteps.length === 0,
    };
    const ok = acceptance.reachedFirstText &&
      acceptance.stepCount &&
      acceptance.screenshotsExist &&
      acceptance.perfFrameSamples &&
      acceptance.audioDiagAvailable &&
      acceptance.savedataDiagAvailable;

    const summary = {
      survey: 'perf_story_step',
      ok,
      acceptance,
      url,
      outDir,
      server: {
        started: !!server.started,
        logPath: server.logPath,
      },
      navigation: {
        titleStart: TITLE_START,
        gameClicks: GAME_CLICKS,
        targetText: TARGET_TEXT,
        enter,
      },
      screenshots: {
        beforeFirstClick: beforeScreenshot,
        afterStep10: afterScreenshot,
      },
      baseline,
      finalSnapshot,
      aggregate: {
        stepCount: steps.length,
        maxP95FrameGapMs,
        maxFrameGapMs,
        unexpectedSavedataSyncSteps,
        repeatedColdGfxLoadCount: repeatedColdGfxLoads.length,
        repeatedColdGfxLoads: repeatedColdGfxLoads.slice(0, 80),
        totalXp3Events: steps.reduce((sum, s) => sum + s.network.xp3Events, 0),
        totalSavedataRequests: steps.reduce((sum, s) => sum + s.delta.savedataRequests, 0),
        totalSavedataStarts: steps.reduce((sum, s) => sum + s.delta.savedataStarts, 0),
        totalAudioLowL2Remain: steps.reduce((sum, s) => sum + (s.delta.audio.wasmPumpLowL2RemainCount || 0), 0),
        totalOpenALLowQueued: steps.reduce((sum, s) => sum + (s.delta.audio.openALLowQueuedCount || 0), 0),
        enterStorySavedata,
        resourceSummary,
        presentSummary,
      },
      steps,
      milestones,
      consolePerfLines: events.map(e => e.text).filter(text => /\[PERF\]/.test(text)).slice(-300),
      fatalLines: events.map(e => e.text).filter(text =>
        /Member .*does not exist|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|\babort\b|\btrap\b|wasm trap/i.test(text)
      ),
      capturedAt: new Date().toISOString(),
    };

    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`summary=${path.join(outDir, 'summary.json')}`);
    log(ok ? 'SUCCESS perf story step captured' : 'FAIL perf story step structural acceptance failed');
    await finishBrowser(browser);
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(ok ? 0 : 1);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    const artifacts = await captureFailureArtifacts(page, outDir, 'failure');
    const failurePerfLines = events.map(e => e.text).filter(text => /\[PERF\]/.test(text));
    const failureSnapshot = artifacts.snapshot || finalSnapshot;
    const failureSummary = {
      survey: 'perf_story_step',
      ok: false,
      stage,
      error: err.stack || err.message || String(err),
      outDir,
      artifacts,
      baseline,
      finalSnapshot,
      partialSteps: steps,
      aggregate: {
        eventCount: events.length,
        networkEventCount: networkEvents.length,
        perfLineCount: events.filter(e => /\[PERF\]/.test(e.text)).length,
        savedataLineCount: events.filter(e => /\[IDBFS-SYNC\]|\[SYSVAR-SAVE\]/.test(e.text)).length,
        enterStorySavedata: enterStoryBefore && enterStoryAfter
          ? summarizeSavedataPhase(enterStoryBefore, enterStoryAfter)
          : null,
        resourceSummary: summarizeResourcePerfLines(failurePerfLines),
        presentSummary: summarizePresentPerfSnapshot(failureSnapshot),
      },
      events: events.slice(-800),
      milestones,
      networkEvents: networkEvents.slice(-200),
      consolePerfLines: events.map(e => e.text).filter(text => /\[PERF\]/.test(text)).slice(-300),
      fatalLines: events.map(e => e.text).filter(text =>
        /Member .*does not exist|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|\babort\b|\btrap\b|wasm trap/i.test(text)
      ),
      capturedAt: new Date().toISOString(),
    };
    writeJson(path.join(outDir, 'summary.json'), failureSummary);
    if (!headed) await browser.close();
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  }
})();
