#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-qsave-qload-readback-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const QSAVE_BUTTON = { x: 945, y: 690, name: 'bt_qsave' };
const QLOAD_BUTTON = { x: 1018, y: 690, name: 'bt_qload' };
const QLOAD_CONFIRM_GUESS = { x: 32, y: 38, name: 'qload_confirm_left_guess' };
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const ADVANCE_POINTS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function log(t0, tag, text) {
  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[+${elapsed}s][${tag}] ${text}`);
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

async function ensureServer() {
  if (await probeServer()) return { started: false, process: null };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => process.stdout.write(`[server] ${chunk}`));
  child.stderr.on('data', chunk => process.stderr.write(`[server] ${chunk}`));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await probeServer()) return { started: true, process: child };
    await sleep(250);
  }
  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}`);
}

function parseInputSdl(text) {
  const m = text.match(/\[INPUT-SDL\] (move|down|up) raw=\((-?\d+),(-?\d+)\) draw=\((-?\d+),(-?\d+)\)/);
  if (!m) return null;
  return { phase: m[1], rawX: Number(m[2]), rawY: Number(m[3]), drawX: Number(m[4]), drawY: Number(m[5]), text };
}

function parseInputLayer(text) {
  const m = text.match(/\[INPUT-LAYER\] (move|down|up|click) primary=\((-?\d+),(-?\d+)\) hit=([^ ]+) name=(.*?)(?:\s+capture=|capture=)([^ ]*)/);
  if (!m) return null;
  return { phase: m[1], x: Number(m[2]), y: Number(m[3]), hit: m[4], name: m[5], capture: m[6], text };
}

function parseKenvText(text) {
  const m = text.match(/\[KENV\] gettext .*? text=(.*?) name=/);
  return m ? m[1] : null;
}

function isImportantConsole(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/\[TJS-SNIP\]/.test(text)) return /\[TJS-SNIP\] (?:custom|override)\.tjs/.test(text);
  return /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-(?:LOAD|INTERNAL)\]|\[INPUT-(?:SDL|WINDOW|DRAW|LAYER)\]|\[HITTEST-[^\]]+\]|\[MOTION-(?:ACTION|DOWN|FOCUS|CHECK|HIT)\]|\[SYSTEM-ACTION\]|\[KENV\]|Current\.cmd|saveStruct|loadStruct|Storages|save_ui\.psb|Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|TRACE|EXCEPTION)|PAGE_ERROR/i.test(text);
}

function isFatalLine(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/require layerTreeOwnerInterface interface/i.test(text)) return false;
  return /Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|\babort\b|\btrap\b|wasm trap/i.test(text);
}

async function engineToPage(page, point) {
  return page.evaluate(({ x, y, name }) => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    return {
      name,
      target: { x, y },
      page: {
        x: rect.left + x * rect.width / canvas.width,
        y: rect.top + y * rect.height / canvas.height,
      },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
      },
    };
  }, point);
}

async function clickEngine(page, point, events, t0, tag, settleMs = 500) {
  const mapped = await engineToPage(page, point);
  const startIndex = events.length;
  log(t0, tag, `click ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(60);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await sleep(settleMs);
  const slice = events.slice(startIndex);
  return {
    mapped,
    sdl: slice.map(e => e.sdl).filter(Boolean),
    layers: slice.map(e => e.layer).filter(Boolean),
    lines: slice.map(e => e.text),
  };
}

async function waitUntil(events, startIndex, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = events.slice(startIndex).find(predicate);
    if (found) return found;
    await sleep(50);
  }
  return null;
}

async function waitForTextClickWait(events, startIndex, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const slice = events.slice(startIndex);
    const loopCount = slice.filter(e => /click_wait\.asd.*lbl=\*loop/.test(e.text)).length;
    const stableWin = slice.some(e => /\[RCH-WIN\].*clickWaiting=1/.test(e.text));
    const stableWin2 = slice.some(e => /\[RCH-WIN2\].*inStable=1/.test(e.text));
    if (loopCount >= 4 || (stableWin && stableWin2)) return { loopCount, stableWin, stableWin2 };
    await sleep(50);
  }
  return null;
}

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  fs.writeFileSync(outputPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

async function canvasState(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      ok: !!canvas,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      frameCount: globalThis.__krkr_render?.frameCount || 0,
    };
  });
}

async function syncfs(page, populate) {
  return page.evaluate(populateFlag => new Promise((resolve, reject) => {
    const fsApi = Module && Module.FS;
    if (!fsApi || typeof fsApi.syncfs !== 'function') {
      reject(new Error('Module.FS.syncfs is not available'));
      return;
    }
    fsApi.syncfs(populateFlag, err => {
      if (err) reject(new Error(String(err)));
      else resolve(true);
    });
  }), populate);
}

async function snapshotStorage(page) {
  return page.evaluate(root => {
    const FS = Module.FS;
    const hashBytes = data => {
      let hash = 2166136261 >>> 0;
      for (let i = 0; i < data.length; i++) {
        hash ^= data[i];
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return `0x${hash.toString(16).padStart(8, '0')}`;
    };
    const files = [];
    const walk = dir => {
      let names = [];
      try { names = FS.readdir(dir); } catch (err) { return; }
      for (const name of names) {
        if (name === '.' || name === '..') continue;
        const p = `${dir}/${name}`.replace(/\/+/g, '/');
        let st = null;
        try { st = FS.stat(p); } catch (_) { continue; }
        const isDir = FS.isDir(st.mode);
        const item = {
          path: p,
          type: isDir ? 'dir' : 'file',
          size: isDir ? 0 : st.size,
          mtime: st.mtime instanceof Date ? st.mtime.toISOString() : String(st.mtime),
        };
        if (!isDir) {
          try { item.hash = hashBytes(FS.readFile(p)); } catch (_) {}
        }
        files.push(item);
        if (isDir) walk(p);
      }
    };
    walk(root);
    files.sort((a, b) => a.path.localeCompare(b.path));
    return {
      root,
      files,
      fileCount: files.filter(item => item.type === 'file').length,
      dirCount: files.filter(item => item.type === 'dir').length,
    };
  }, STORAGE_ROOT);
}

function diffSnapshots(before, after) {
  const beforeMap = new Map((before.files || []).map(item => [item.path, item]));
  const afterMap = new Map((after.files || []).map(item => [item.path, item]));
  const created = [];
  const modified = [];
  const removed = [];
  for (const [p, item] of afterMap) {
    const old = beforeMap.get(p);
    if (!old) created.push(item);
    else if (old.size !== item.size || old.mtime !== item.mtime || old.hash !== item.hash) modified.push({ before: old, after: item });
  }
  for (const [p, item] of beforeMap) {
    if (!afterMap.has(p)) removed.push(item);
  }
  return { created, modified, removed };
}

function changedPathSet(diff) {
  const paths = new Set();
  for (const item of diff.created || []) paths.add(item.path);
  for (const item of diff.modified || []) paths.add(item.after?.path || item.path);
  for (const item of diff.removed || []) paths.add(item.path);
  return paths;
}

function changedFileCount(diff) {
  return (diff.created || []).filter(item => item.type === 'file').length +
    (diff.modified || []).filter(item => (item.after || item).type === 'file').length;
}

function changedFiles(diff) {
  return {
    created: (diff.created || []).filter(item => item.type === 'file'),
    modified: (diff.modified || []).filter(item => item.after?.type === 'file'),
    removed: (diff.removed || []).filter(item => item.type === 'file'),
  };
}

function changedFilesPersisted(saveDiff, reloadDiff) {
  const savePaths = changedPathSet(saveDiff);
  if (!savePaths.size) return false;
  const reloadPaths = changedPathSet(reloadDiff);
  for (const pathName of savePaths) {
    if (!reloadPaths.has(pathName)) return false;
  }
  return true;
}

function compactStorage(snapshot) {
  return {
    fileCount: snapshot.fileCount,
    dirCount: snapshot.dirCount,
    files: (snapshot.files || []).filter(item => item.type === 'file'),
  };
}

function latestTexts(events, startIndex = 0) {
  return events.slice(startIndex).map(e => parseKenvText(e.text)).filter(Boolean);
}

async function enterFirstText(page, events, t0, tag) {
  let foundTarget = false;
  let sawClickWait = false;
  await sleep(19000);
  await clickEngine(page, TITLE_START, events, t0, tag, 350);
  const enterDeadline = Date.now() + 30000;
  while (!sawClickWait && !foundTarget && Date.now() < enterDeadline) {
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    sawClickWait = /click_wait\.asd/.test(text);
    await sleep(250);
  }
  log(t0, tag, `post-title sawClickWait=${sawClickWait} foundTarget=${foundTarget}`);
  for (let i = 0; i < 90 && !foundTarget; i++) {
    await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0, tag, 250);
    if (i % 10 === 9) await page.keyboard.press('Enter');
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    await sleep(250);
  }
  const stable = await waitForTextClickWait(events, events.length, 8000);
  log(t0, tag, `text click-wait ${stable ? JSON.stringify(stable) : 'not observed before timeout'}`);
  if (!foundTarget) throw new Error('Failed to reach first text');
}

async function advanceAwayFromSavedText(page, events, t0) {
  const startIndex = events.length;
  const before = await canvasState(page);
  for (let i = 0; i < 8; i++) {
    await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0, 'advance', 450);
    if (i === 3 || i === 6) await page.keyboard.press('Enter');
    await sleep(300);
    const texts = latestTexts(events, startIndex);
    if (texts.some(text => text && text !== TARGET_TEXT)) break;
  }
  await sleep(900);
  const after = await canvasState(page);
  return {
    texts: latestTexts(events, startIndex),
    before,
    after,
  };
}

function compactClick(result) {
  return {
    page: { x: Number(result.mapped.page.x.toFixed(2)), y: Number(result.mapped.page.y.toFixed(2)) },
    sdl: result.sdl.map(e => ({ phase: e.phase, rawX: e.rawX, rawY: e.rawY, drawX: e.drawX, drawY: e.drawY })),
    layers: result.layers.map(e => ({ phase: e.phase, x: e.x, y: e.y, hit: e.hit, name: e.name, capture: e.capture })),
    actionLines: result.lines.filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
    fatalLines: result.lines.filter(isFatalLine),
  };
}

async function confirmQloadIfNeeded(page, events, t0, qloadStart, beforeQloadSnapshot, currentSnapshot) {
  const beforeTexts = latestTexts(events, qloadStart);
  const beforeDiff = diffSnapshots(beforeQloadSnapshot, currentSnapshot);
  if (beforeTexts.some(text => text.includes(TARGET_TEXT))) {
    return {
      attempted: false,
      reason: 'qload already returned to saved text',
      beforeDiff,
      afterDiff: beforeDiff,
      attempts: [],
      snapshot: currentSnapshot,
      texts: beforeTexts,
    };
  }

  await saveCanvasPng(page, '/tmp/krkr-qsave-qload-before-confirm.png');
  const attempts = [];
  const tryAttempt = async (name, action) => {
    const startIndex = events.length;
    log(t0, 'qload-confirm', name);
    await action();
    await waitUntil(events, startIndex, e => e.text.includes(TARGET_TEXT), 7000);
    await sleep(2200);
    await syncfs(page, false).catch(() => null);
    const snapshot = await snapshotStorage(page);
    const diff = diffSnapshots(beforeQloadSnapshot, snapshot);
    const texts = latestTexts(events, startIndex);
    const slice = events.slice(startIndex);
    const attempt = {
      name,
      returnedToSavedText: texts.some(text => text.includes(TARGET_TEXT)),
      texts,
      diff,
      actionLines: slice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
      fatalLines: slice.map(e => e.text).filter(isFatalLine),
    };
    attempts.push(attempt);
    return { snapshot, attempt };
  };

  let latestSnapshot = currentSnapshot;
  let result = await tryAttempt('keyboard ArrowLeft+Enter', async () => {
    await page.keyboard.press('ArrowLeft');
    await sleep(150);
    await page.keyboard.press('Enter');
  });
  latestSnapshot = result.snapshot;
  if (!result.attempt.returnedToSavedText) {
    result = await tryAttempt('click left confirm guess', async () => {
      await clickEngine(page, QLOAD_CONFIRM_GUESS, events, t0, 'qload-confirm', 900);
    });
    latestSnapshot = result.snapshot;
  }

  await saveCanvasPng(page, '/tmp/krkr-qsave-qload-after-confirm.png');
  const afterState = await canvasState(page);
  const afterTexts = latestTexts(events, qloadStart);
  return {
    attempted: true,
    reason: 'qload opened confirmation before restore',
    beforeDiff,
    afterDiff: diffSnapshots(beforeQloadSnapshot, latestSnapshot),
    attempts,
    afterState,
    snapshot: latestSnapshot,
    texts: afterTexts,
  };
}

(async () => {
  const suiteT0 = Date.now();
  const server = await ensureServer();
  const browser = await puppeteer.launch({
    headless: HEADED ? false : true,
    defaultViewport: { width: 1280, height: 720 },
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

  let summary = null;
  try {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const t0 = Date.now();
    const events = [];
    page.on('console', msg => {
      const text = msg.text();
      const item = {
        time: Date.now(),
        type: msg.type(),
        text,
        sdl: parseInputSdl(text),
        layer: parseInputLayer(text),
      };
      events.push(item);
      if (text.includes(TARGET_TEXT) || isImportantConsole(text)) {
        const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
        console.log(`[+${elapsed}s][qsave_qload][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'qsave_qload][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?click_trace=1&qsave_qload_readback=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0, 'enter-qsave');
    await syncfs(page, true).catch(() => null);
    const beforeQsaveSnapshot = await snapshotStorage(page);
    const savedPointState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-qsave-qload-before-qsave.png');

    const qsaveStart = events.length;
    const qsaveClick = await clickEngine(page, QSAVE_BUTTON, events, t0, 'qsave', 7000);
    await waitUntil(events, qsaveStart, e => /\[SYSTEM-ACTION\].*name=qsave\b/.test(e.text), 4000);
    await sleep(2500);
    await syncfs(page, false);
    const afterQsaveSnapshot = await snapshotStorage(page);
    const afterQsaveState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-qsave-qload-after-qsave.png');
    const qsaveDoneIndex = events.length;

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => globalThis.Module && Module.FS && Module.FS.analyzePath('/libsdl/krkrsdl2').exists, {
      timeout: 45000,
    });
    await syncfs(page, true).catch(() => null);
    const reloadSnapshot = await snapshotStorage(page);

    await enterFirstText(page, events, t0, 'enter-qload');
    const beforeAdvanceState = await canvasState(page);
    const advanceEvidence = await advanceAwayFromSavedText(page, events, t0);
    await saveCanvasPng(page, '/tmp/krkr-qsave-qload-before-qload.png');
    const beforeQloadSnapshot = await snapshotStorage(page);

    const qloadStart = events.length;
    const qloadClick = await clickEngine(page, QLOAD_BUTTON, events, t0, 'qload', 7000);
    await waitUntil(events, qloadStart, e => e.text.includes(TARGET_TEXT), 7000);
    await sleep(2500);
    let afterQloadState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-qsave-qload-after-qload.png');
    let afterQloadSnapshot = await snapshotStorage(page);
    const qloadConfirm = await confirmQloadIfNeeded(page, events, t0, qloadStart, beforeQloadSnapshot, afterQloadSnapshot);
    afterQloadSnapshot = qloadConfirm.snapshot || afterQloadSnapshot;
    afterQloadState = qloadConfirm.afterState || afterQloadState;
    const qloadDoneIndex = events.length;

    const qsaveSlice = events.slice(qsaveStart, qsaveDoneIndex);
    const qloadSlice = events.slice(qloadStart, qloadDoneIndex);
    const qsaveDiff = diffSnapshots(beforeQsaveSnapshot, afterQsaveSnapshot);
    const reloadDiff = diffSnapshots(beforeQsaveSnapshot, reloadSnapshot);
    const qloadStorageDiff = diffSnapshots(beforeQloadSnapshot, afterQloadSnapshot);
    const qloadTexts = qloadConfirm.texts || latestTexts(events, qloadStart);
    const qsaveChangedFiles = changedFiles(qsaveDiff);
    const reloadChangedFiles = changedFiles(reloadDiff);

    summary = {
      survey: 'qsave_qload_readback',
      ok: false,
      url: SERVER_URL,
      storage: {
        root: STORAGE_ROOT,
        beforeQsave: compactStorage(beforeQsaveSnapshot),
        afterQsave: compactStorage(afterQsaveSnapshot),
        reload: compactStorage(reloadSnapshot),
        beforeQload: compactStorage(beforeQloadSnapshot),
        afterQload: compactStorage(afterQloadSnapshot),
        qsaveDiff,
        reloadDiff,
        qloadStorageDiff,
        qsaveChangedFiles,
        reloadChangedFiles,
        qloadConfirmDiff: qloadConfirm.afterDiff,
      },
      clicks: {
        qsaveButton: compactClick(qsaveClick),
        qloadButton: compactClick(qloadClick),
        qloadConfirm,
      },
      screenshots: {
        savedPoint: savedPointState,
        afterQsave: afterQsaveState,
        beforeAdvance: beforeAdvanceState,
        afterAdvance: advanceEvidence.after,
        afterQload: afterQloadState,
      },
      text: {
        target: TARGET_TEXT,
        advanceTexts: advanceEvidence.texts,
        qloadTexts,
        qloadTargetSeen: qloadTexts.some(text => text.includes(TARGET_TEXT)),
      },
      artifacts: {
        beforeQsave: '/tmp/krkr-qsave-qload-before-qsave.png',
        afterQsave: '/tmp/krkr-qsave-qload-after-qsave.png',
        beforeQload: '/tmp/krkr-qsave-qload-before-qload.png',
        afterQload: '/tmp/krkr-qsave-qload-after-qload.png',
        beforeQloadConfirm: '/tmp/krkr-qsave-qload-before-confirm.png',
        afterQloadConfirm: '/tmp/krkr-qsave-qload-after-confirm.png',
      },
      console: {
        qsaveActionLines: qsaveSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        qloadActionLines: qloadSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        fatalLines: events.map(e => e.text).filter(isFatalLine),
        qloadFatalLines: qloadSlice.map(e => e.text).filter(isFatalLine),
      },
      checks: {
        qsaveQuickMenuDown: qsaveClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        qsaveMotionAction: qsaveSlice.some(e => /\[MOTION-ACTION\].*name=bt14\b/.test(e.text)),
        qsaveSystemAction: qsaveSlice.some(e => /\[SYSTEM-ACTION\].*name=qsave\b/.test(e.text)),
        qsaveCreatedOrModifiedFiles: changedFileCount(qsaveDiff) > 0,
        qsavePersistedAfterReload: changedFilesPersisted(qsaveDiff, reloadDiff),
        qloadQuickMenuDown: qloadClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        qloadMotionAction: qloadSlice.some(e => /\[MOTION-ACTION\].*name=bt15\b/.test(e.text)),
        qloadSystemAction: qloadSlice.some(e => /\[SYSTEM-ACTION\].*name=qload\b/.test(e.text)),
        qloadConfirmAttempted: qloadConfirm.attempted,
        qloadEngineEventCaptured: qloadClick.sdl.length > 0 || qloadClick.layers.length > 0,
        advancedAwayFromSavedText: advanceEvidence.texts.some(text => text && !text.includes(TARGET_TEXT)),
        qloadNoFatal: qloadSlice.map(e => e.text).filter(isFatalLine).length === 0,
        afterQloadScreenshotCaptured: afterQloadState.ok,
        qloadReturnedToSavedText: qloadTexts.some(text => text.includes(TARGET_TEXT)),
      },
      capturedAt: new Date().toISOString(),
    };
    const criticalChecks = {
      qsaveQuickMenuDown: summary.checks.qsaveQuickMenuDown,
      qsaveMotionAction: summary.checks.qsaveMotionAction,
      qsaveSystemAction: summary.checks.qsaveSystemAction,
      qsaveCreatedOrModifiedFiles: summary.checks.qsaveCreatedOrModifiedFiles,
      qsavePersistedAfterReload: summary.checks.qsavePersistedAfterReload,
      qloadQuickMenuDown: summary.checks.qloadQuickMenuDown,
      qloadMotionAction: summary.checks.qloadMotionAction,
      qloadSystemAction: summary.checks.qloadSystemAction,
      qloadEngineEventCaptured: summary.checks.qloadEngineEventCaptured,
      advancedAwayFromSavedText: summary.checks.advancedAwayFromSavedText,
      qloadNoFatal: summary.checks.qloadNoFatal,
      afterQloadScreenshotCaptured: summary.checks.afterQloadScreenshotCaptured,
      qloadReturnedToSavedText: summary.checks.qloadReturnedToSavedText,
    };
    summary.checks.critical = criticalChecks;
    summary.ok = Object.values(criticalChecks).every(Boolean);
    fs.writeFileSync(ARTIFACT, JSON.stringify(summary, null, 2));
    log(suiteT0, 'diag', `artifact=${ARTIFACT}`);
    if (!HEADED) await page.close();
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }

  if (!summary?.ok) {
    console.error(`[diag] FAIL qsave/qload readback checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS qsave/qload readback survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
