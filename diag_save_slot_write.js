#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-save-slot-write-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const SAVE_BUTTON = { x: 824, y: 690, name: 'bt_save' };
const FALLBACK_SLOT01 = { x: 331, y: 144, name: 'save_slot01_submit' };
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
  const m = text.match(/\[INPUT-SDL\] (down|up) raw=\((-?\d+),(-?\d+)\) draw=\((-?\d+),(-?\d+)\)/);
  if (!m) return null;
  return { phase: m[1], rawX: Number(m[2]), rawY: Number(m[3]), drawX: Number(m[4]), drawY: Number(m[5]), text };
}

function parseInputLayer(text) {
  const m = text.match(/\[INPUT-LAYER\] (down|up|click) primary=\((-?\d+),(-?\d+)\) hit=([^ ]+) name=(.*?)(?:\s+capture=|capture=)([^ ]*)/);
  if (!m) return null;
  return { phase: m[1], x: Number(m[2]), y: Number(m[3]), hit: m[4], name: m[5], capture: m[6], text };
}

function isImportantConsole(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/\[TJS-SNIP\]/.test(text)) return /\[TJS-SNIP\] (?:custom|override)\.tjs/.test(text);
  return /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-(?:LOAD|INTERNAL)\]|\[INPUT-(?:SDL|WINDOW|DRAW|LAYER)\]|\[HITTEST-[^\]]+\]|\[MOTION-(?:ACTION|DOWN|FOCUS|CHECK|HIT)\]|\[SYSTEM-ACTION\]|Current\.cmd|saveStruct|Storages|save_ui\.psb|Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|TRACE|EXCEPTION)|PAGE_ERROR/i.test(text);
}

function isFatalLine(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/require layerTreeOwnerInterface interface/i.test(text)) return false;
  return /Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|abort|trap/i.test(text);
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

function parsePipeTable(raw) {
  return String(raw || '').split(/\r?\n/).filter(Boolean).map(line => {
    const parts = line.split('|');
    const step = parts.shift() || '';
    const values = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq === -1) values[part] = '';
      else values[part.slice(0, eq)] = part.slice(eq + 1);
    }
    return { step, values, raw: line };
  });
}

function makeSlotLayoutScript() {
  return String.raw`
(function(){
  var lines = [];
  var dumpPhaseText = "init";
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  var prop = function(obj, key) { try { return obj[key]; } catch(e) { return void; } };
  try {
    dumpPhaseText = "link";
    Plugins.link("motionplayer.dll");
    dumpPhaseText = "resource-manager";
    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
    dumpPhaseText = "load";
    rm.load("save_ui.psb");
    dumpPhaseText = "dump";
    var dump = rm.getResourceDump(-1);
    dumpPhaseText = "header";
    var layouts = prop(dump, "layouts");
    var layoutCount = prop(dump, "layoutCount");
    lines.add("layout.header|asset=save_ui.psb|valid=" + asText(prop(dump, "valid")) + "|layoutCount=" + asText(layoutCount));
    dumpPhaseText = "layouts";
    for (var i = 0; layouts !== void && i < prop(layouts, "count"); i++) {
      dumpPhaseText = "layout#" + i;
      try {
        var layout = layouts[i];
        lines.add(
          "layout.raw" +
          "|asset=save_ui.psb" +
          "|name=" + asText(prop(layout, "name")) +
          "|object=" + asText(prop(layout, "objectName")) +
          "|motion=" + asText(prop(layout, "motionName")) +
          "|contextObject=" + asText(prop(layout, "contextObjectName")) +
          "|contextMotion=" + asText(prop(layout, "contextMotionName")) +
          "|left=" + asText(prop(layout, "left")) +
          "|top=" + asText(prop(layout, "top")) +
          "|width=" + asText(prop(layout, "width")) +
          "|height=" + asText(prop(layout, "height")) +
          "|drawCount=" + asText(prop(layout, "drawCount"))
        );
      } catch(rowError) {
        lines.add("layout.error|asset=save_ui.psb|index=" + i + "|error=" + asText(rowError));
      }
    }
    return "OK\n" + lines.join("\n");
  } catch(e) {
    return "ERR|phase=" + dumpPhaseText + "|error=" + e;
  }
})()`;
}

function parseNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isFiniteRect(item) {
  return Number.isFinite(item.left) && Number.isFinite(item.top) &&
    Number.isFinite(item.width) && Number.isFinite(item.height) &&
    item.width > 0 && item.height > 0;
}

function rectContains(rect, point, inset = 0) {
  return isFiniteRect(rect) &&
    point.x >= rect.left + inset &&
    point.y >= rect.top + inset &&
    point.x <= rect.left + rect.width - inset &&
    point.y <= rect.top + rect.height - inset;
}

function chooseSlotClickPoint(selected, layouts) {
  if (!selected || !isFiniteRect(selected)) return null;
  const obstacles = layouts.filter(item => {
    if (!isFiniteRect(item)) return false;
    if (!/(^|\/)slot01\/(?:base\/)?(?:thumbarea|textarea|infoarea)$/i.test(item.name)) return false;
    if (selected.contextObject && item.contextObject && item.contextObject !== selected.contextObject) return false;
    if (selected.contextMotion && item.contextMotion && item.contextMotion !== selected.contextMotion) return false;
    return true;
  });
  const inset = Math.max(8, Math.min(24, Math.floor(Math.min(selected.width, selected.height) * 0.18)));
  const candidates = [
    { x: selected.centerX, y: selected.centerY, reason: 'layout-center' },
    { x: selected.left + inset, y: selected.top + inset, reason: 'layout-safe-top-left' },
    { x: selected.left + selected.width - inset, y: selected.top + inset, reason: 'layout-safe-top-right' },
    { x: selected.left + inset, y: selected.top + selected.height - inset, reason: 'layout-safe-bottom-left' },
  ];
  return candidates.find(point => rectContains(selected, point, 1)) || null;
}

function selectSlot01(raw) {
  const rows = parsePipeTable(raw);
  const layouts = rows.filter(row => row.step === 'layout.raw').map(row => {
    const v = row.values;
    const left = parseNumber(v.left);
    const top = parseNumber(v.top);
    const width = parseNumber(v.width);
    const height = parseNumber(v.height);
    return {
      name: v.name || '',
      object: v.object || '',
      motion: v.motion || '',
      contextObject: v.contextObject || '',
      contextMotion: v.contextMotion || '',
      left,
      top,
      width,
      height,
      centerX: left !== null && width !== null ? left + width / 2 : null,
      centerY: top !== null && height !== null ? top + height / 2 : null,
      drawCount: parseNumber(v.drawCount),
      raw: row.raw,
    };
  });
  const candidates = layouts
    .filter(item => Number.isFinite(item.centerX) && Number.isFinite(item.centerY) && item.width > 3 && item.height > 3)
    .filter(item => /(^|\/)slot01\/(?:base\/)?area$/i.test(item.name) || /slot\/slot01\/(?:base\/)?area/i.test(item.name))
    .filter(item => /^(SAVE|LOAD)$/i.test(item.contextObject) || !item.contextObject)
    .sort((a, b) => {
      const as = /^SAVE$/i.test(a.contextObject) ? 0 : 1;
      const bs = /^SAVE$/i.test(b.contextObject) ? 0 : 1;
      const abase = /\/base\/area$/i.test(a.name) ? 0 : 1;
      const bbase = /\/base\/area$/i.test(b.name) ? 0 : 1;
      const amotion = /^show$/i.test(a.contextMotion) ? 0 : /^show2$/i.test(a.contextMotion) ? 1 : 2;
      const bmotion = /^show$/i.test(b.contextMotion) ? 0 : /^show2$/i.test(b.contextMotion) ? 1 : 2;
      return as - bs || abase - bbase || amotion - bmotion || a.top - b.top || a.left - b.left;
    });
  const selected = candidates[0] || null;
  const clickPoint = chooseSlotClickPoint(selected, layouts);
  if (selected && clickPoint) {
    selected.clickX = clickPoint.x;
    selected.clickY = clickPoint.y;
    selected.clickReason = clickPoint.reason;
  }
  return {
    ok: /^OK\b/.test(String(raw || '')) && !!selected,
    header: rows.find(row => row.step === 'layout.header')?.values || null,
    selected,
    candidates: candidates.slice(0, 8),
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 20).join('\n'),
  };
}

async function collectSlotLayout(browser, suiteT0) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  try {
    log(suiteT0, 'layout', 'collect save_ui.psb slot01 layout in isolated page');
    await page.goto(`${SERVER_URL}?layout_survey=save_slot_write_${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(() => globalThis.Module && typeof Module.evalTJS === 'function', { timeout: 30000 });
    await sleep(1200);
    const raw = await page.evaluate(code => Module.evalTJS(code), makeSlotLayoutScript());
    const selected = selectSlot01(raw);
    log(suiteT0, 'layout', `slot01 ok=${selected.ok} point=${selected.selected ? `${Math.round(selected.selected.centerX)},${Math.round(selected.selected.centerY)}` : 'fallback'}`);
    return selected;
  } finally {
    if (!HEADED) await page.close();
  }
}

async function collectSlotLayoutFromPage(page, suiteT0) {
  log(suiteT0, 'layout', 'collect save_ui.psb slot01 layout in active SAVE page');
  const raw = await page.evaluate(code => Module.evalTJS(code), makeSlotLayoutScript())
    .catch(err => `ERR|error=${err.message || String(err)}`);
  const selected = selectSlot01(raw);
  log(suiteT0, 'layout', `active slot01 ok=${selected.ok} point=${selected.selected ? `${Math.round(selected.selected.centerX)},${Math.round(selected.selected.centerY)}` : 'fallback'}`);
  return selected;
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

async function evalTjsTable(page, script) {
  const raw = await page.evaluate(code => Module.evalTJS(code), script).catch(err => `ERR|error=${err.message || String(err)}`);
  const rows = parsePipeTable(raw);
  return {
    ok: /^OK\b/.test(String(raw || '')),
    raw,
    rows,
  };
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
    else if (old.size !== item.size || old.mtime !== item.mtime) modified.push({ before: old, after: item });
  }
  for (const [p, item] of beforeMap) {
    if (!afterMap.has(p)) removed.push(item);
  }
  return { created, modified, removed };
}

async function enterFirstText(page, events, t0) {
  let foundTarget = false;
  let sawClickWait = false;
  await sleep(19000);
  await clickEngine(page, TITLE_START, events, t0, 'enter', 350);
  const enterDeadline = Date.now() + 30000;
  while (!sawClickWait && !foundTarget && Date.now() < enterDeadline) {
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    sawClickWait = /click_wait\.asd/.test(text);
    await sleep(250);
  }
  log(t0, 'enter', `post-title sawClickWait=${sawClickWait} foundTarget=${foundTarget}`);
  for (let i = 0; i < 90 && !foundTarget; i++) {
    await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0, 'enter', 250);
    if (i % 10 === 9) await page.keyboard.press('Enter');
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    await sleep(250);
  }
  const stable = await waitForTextClickWait(events, events.length, 8000);
  log(t0, 'enter', `text click-wait ${stable ? JSON.stringify(stable) : 'not observed before timeout'}`);
  if (!foundTarget) throw new Error('Failed to reach first text before SAVE slot write');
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
    let layout = await collectSlotLayout(browser, suiteT0);

    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const t0 = Date.now();
    const events = [];
    page.on('console', msg => {
      const text = msg.text();
      const item = { time: Date.now(), type: msg.type(), text, sdl: parseInputSdl(text), layer: parseInputLayer(text) };
      events.push(item);
      if (text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて') || isImportantConsole(text)) {
        const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
        console.log(`[+${elapsed}s][save_write][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'save_write][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?click_trace=1&save_slot_write=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0);
    await syncfs(page, true).catch(() => null);
    const beforeSnapshot = await snapshotStorage(page);
    const beforeCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-before.png');

    const saveStart = events.length;
    const saveClick = await clickEngine(page, SAVE_BUTTON, events, t0, 'save_write', 350);
    await waitUntil(events, saveStart, e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text), 4000);
    await sleep(3500);
    const openCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-open-save.png');
    const slotPoint = layout.selected
      ? {
          x: Math.round(layout.selected.clickX ?? layout.selected.centerX),
          y: Math.round(layout.selected.clickY ?? layout.selected.centerY),
          name: 'save_slot01_submit',
        }
      : FALLBACK_SLOT01;

    const slotStart = events.length;
    const slotClick = await clickEngine(page, slotPoint, events, t0, 'save_write', 7000);
    await sleep(2500);
    const afterClickCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-after-click.png');
    await syncfs(page, false);
    const afterSnapshot = await snapshotStorage(page);
    const bridgeStart = events.length;

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => globalThis.Module && Module.FS && Module.FS.analyzePath('/libsdl/krkrsdl2').exists, {
      timeout: 45000,
    });
    await syncfs(page, true).catch(() => null);
    const reloadSnapshot = await snapshotStorage(page);

    const saveSlice = events.slice(saveStart, slotStart);
    const slotSlice = events.slice(slotStart, bridgeStart);
    const bridgeSlice = events.slice(bridgeStart);
    const afterDiff = diffSnapshots(beforeSnapshot, afterSnapshot);
    const reloadDiff = diffSnapshots(beforeSnapshot, reloadSnapshot);
    const slotMotionAction = slotClick.lines.some(line => /\[MOTION-ACTION\]/.test(line));
    const createdOrModified = afterDiff.created.filter(item => item.type === 'file').length +
      afterDiff.modified.filter(item => item.after.type === 'file').length;
    const persistedCreatedOrModified = reloadDiff.created.filter(item => item.type === 'file').length +
      reloadDiff.modified.filter(item => item.after.type === 'file').length;

    summary = {
      survey: 'save_slot_write',
      ok: false,
      url: SERVER_URL,
      slot: {
        point: slotPoint,
        layoutResolved: !!layout.selected,
        layout,
      },
      storage: {
        root: STORAGE_ROOT,
        before: {
          fileCount: beforeSnapshot.fileCount,
          dirCount: beforeSnapshot.dirCount,
          files: beforeSnapshot.files,
        },
        after: {
          fileCount: afterSnapshot.fileCount,
          dirCount: afterSnapshot.dirCount,
          files: afterSnapshot.files,
        },
        reload: {
          fileCount: reloadSnapshot.fileCount,
          dirCount: reloadSnapshot.dirCount,
          files: reloadSnapshot.files,
        },
        afterDiff,
        reloadDiff,
      },
      commandBridge: {
        used: false,
        reason: 'disabled: this survey requires the SAVE slot click to write through the normal MotionButton path',
        successCommand: null,
        attempts: [],
      },
      clicks: {
        saveButton: compactClick(saveClick),
        slot: compactClick(slotClick),
      },
      canvas: {
        before: beforeCanvas,
        openSave: openCanvas,
        afterClick: afterClickCanvas,
      },
      artifacts: {
        before: '/tmp/krkr-save-slot-before.png',
        openSave: '/tmp/krkr-save-slot-open-save.png',
        afterClick: '/tmp/krkr-save-slot-after-click.png',
      },
      console: {
        saveActionLines: saveSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        slotActionLines: slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        bridgeFatalLines: bridgeSlice.map(e => e.text).filter(isFatalLine),
        fatalLines: events.map(e => e.text).filter(isFatalLine),
      },
      diagnostics: {
        slotClickEmittedAction: slotMotionAction,
        bridgeEmittedFatal: bridgeSlice.map(e => e.text).filter(isFatalLine).length > 0,
      },
      checks: {
        saveQuickMenuDown: saveClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        saveSystemAction: saveSlice.some(e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text)),
        slotLayoutResolved: !!layout.selected,
        slotEngineEventCaptured: slotClick.sdl.length > 0 || slotClick.layers.length > 0,
        slotNoFatal: slotSlice.map(e => e.text).filter(isFatalLine).length === 0,
        slotClickNaturalAction: slotMotionAction,
        fileCreatedOrModified: createdOrModified > 0,
        persistedAfterReload: persistedCreatedOrModified > 0,
        screenshotCaptured: afterClickCanvas.ok,
      },
      capturedAt: new Date().toISOString(),
    };
    summary.ok = Object.values(summary.checks).every(Boolean);
    fs.writeFileSync(ARTIFACT, JSON.stringify(summary, null, 2));
    log(suiteT0, 'diag', `artifact=${ARTIFACT}`);
    if (!HEADED) await page.close();
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }

  if (!summary?.ok) {
    console.error(`[diag] FAIL save slot write checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS save slot write survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
