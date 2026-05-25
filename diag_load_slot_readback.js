#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-load-slot-readback-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const SAVE_FILES = [
  `${STORAGE_ROOT}/data0001.bmp`,
  `${STORAGE_ROOT}/datasc.ksd`,
  `${STORAGE_ROOT}/datasu.ksd`,
];
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const SAVE_BUTTON = { x: 824, y: 690, name: 'bt_save' };
const LOAD_BUTTON = { x: 876, y: 690, name: 'bt_load' };
const FALLBACK_SLOT01 = { x: 331, y: 144, name: 'slot01_submit' };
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

function chooseSlotClickPoint(selected) {
  if (!selected || !isFiniteRect(selected)) return null;
  const inset = Math.max(8, Math.min(24, Math.floor(Math.min(selected.width, selected.height) * 0.18)));
  const candidates = [
    { x: selected.centerX, y: selected.centerY, reason: 'layout-center' },
    { x: selected.left + inset, y: selected.top + inset, reason: 'layout-safe-top-left' },
    { x: selected.left + selected.width - inset, y: selected.top + inset, reason: 'layout-safe-top-right' },
    { x: selected.left + inset, y: selected.top + selected.height - inset, reason: 'layout-safe-bottom-left' },
  ];
  return candidates.find(point => rectContains(selected, point, 1)) || null;
}

function selectSlot01(raw, preferredContext) {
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
  const preferred = String(preferredContext || '').toUpperCase();
  const candidates = layouts
    .filter(item => Number.isFinite(item.centerX) && Number.isFinite(item.centerY) && item.width > 3 && item.height > 3)
    .filter(item => /(^|\/)slot01\/(?:base\/)?area$/i.test(item.name) || /slot\/slot01\/(?:base\/)?area/i.test(item.name))
    .filter(item => /^(SAVE|LOAD)$/i.test(item.contextObject) || !item.contextObject)
    .sort((a, b) => {
      const ac = String(a.contextObject || '').toUpperCase() === preferred ? 0 : 1;
      const bc = String(b.contextObject || '').toUpperCase() === preferred ? 0 : 1;
      const abase = /\/base\/area$/i.test(a.name) ? 0 : 1;
      const bbase = /\/base\/area$/i.test(b.name) ? 0 : 1;
      const amotion = /^show$/i.test(a.contextMotion) ? 0 : /^show2$/i.test(a.contextMotion) ? 1 : 2;
      const bmotion = /^show$/i.test(b.contextMotion) ? 0 : /^show2$/i.test(b.contextMotion) ? 1 : 2;
      return ac - bc || abase - bbase || amotion - bmotion || a.top - b.top || a.left - b.left;
    });
  const selected = candidates[0] || null;
  const clickPoint = chooseSlotClickPoint(selected);
  if (selected && clickPoint) {
    selected.clickX = clickPoint.x;
    selected.clickY = clickPoint.y;
    selected.clickReason = clickPoint.reason;
  }
  return {
    ok: /^OK\b/.test(String(raw || '')) && !!selected,
    preferredContext,
    header: rows.find(row => row.step === 'layout.header')?.values || null,
    selected,
    candidates: candidates.slice(0, 8),
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 20).join('\n'),
  };
}

async function collectSlotLayoutOnce(browser, preferredContext, suiteT0, attempt) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  try {
    log(suiteT0, 'layout', `collect save_ui.psb slot01 layout context=${preferredContext} attempt=${attempt}`);
    await page.goto(`${SERVER_URL}?layout_survey=load_slot_readback_${preferredContext}_${attempt}_${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(() => globalThis.Module && typeof Module.evalTJS === 'function', { timeout: 30000 });
    await sleep(1200);
    const raw = await page.evaluate(code => Module.evalTJS(code), makeSlotLayoutScript());
    const selected = selectSlot01(raw, preferredContext);
    const point = selected.selected ? `${Math.round(selected.selected.clickX ?? selected.selected.centerX)},${Math.round(selected.selected.clickY ?? selected.selected.centerY)}` : 'fallback';
    log(suiteT0, 'layout', `slot01 context=${preferredContext} ok=${selected.ok} point=${point}`);
    return selected;
  } finally {
    if (!HEADED) await page.close();
  }
}

async function collectSlotLayout(browser, preferredContext, suiteT0) {
  const attempts = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const selected = await collectSlotLayoutOnce(browser, preferredContext, suiteT0, attempt);
    attempts.push({
      ok: selected.ok,
      rawPreview: selected.rawPreview,
      selected: selected.selected ? {
        name: selected.selected.name,
        contextObject: selected.selected.contextObject,
        contextMotion: selected.selected.contextMotion,
        clickX: selected.selected.clickX,
        clickY: selected.selected.clickY,
      } : null,
    });
    if (selected.selected) {
      selected.attempt = attempt;
      selected.attempts = attempts;
      return selected;
    }
    await sleep(600);
  }
  const fallback = selectSlot01(attempts.at(-1)?.rawPreview || '', preferredContext);
  fallback.attempt = attempts.length;
  fallback.attempts = attempts;
  log(suiteT0, 'layout', `slot01 context=${preferredContext} unresolved after ${attempts.length} attempts; will use fallback click`);
  return fallback;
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

function saveFilesFrom(snapshot) {
  const byPath = new Map((snapshot.files || []).map(item => [item.path, item]));
  return SAVE_FILES.map(pathname => byPath.get(pathname) || { path: pathname, missing: true });
}

function changedSaveFileCount(diff) {
  const isSavePath = item => SAVE_FILES.includes(item.path || item.after?.path);
  return diff.created.filter(isSavePath).length + diff.modified.filter(isSavePath).length;
}

function allSaveFilesExist(snapshot) {
  const byPath = new Map((snapshot.files || []).map(item => [item.path, item]));
  return SAVE_FILES.every(pathname => byPath.has(pathname));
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

function pointFromLayout(layout, name) {
  return layout.selected
    ? {
        x: Math.round(layout.selected.clickX ?? layout.selected.centerX),
        y: Math.round(layout.selected.clickY ?? layout.selected.centerY),
        name,
      }
    : { ...FALLBACK_SLOT01, name };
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
    const saveLayout = await collectSlotLayout(browser, 'SAVE', suiteT0);
    const loadLayout = await collectSlotLayout(browser, 'LOAD', suiteT0);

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
        console.log(`[+${elapsed}s][load_readback][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'load_readback][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?click_trace=1&load_slot_readback=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0, 'enter-save');
    await syncfs(page, true).catch(() => null);
    const beforeSaveSnapshot = await snapshotStorage(page);
    const savedPointState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-before-save.png');

    const saveMenuStart = events.length;
    const saveClick = await clickEngine(page, SAVE_BUTTON, events, t0, 'save', 350);
    await waitUntil(events, saveMenuStart, e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text), 4000);
    await sleep(3500);
    const openSaveState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-open-save.png');

    const saveSlotPoint = pointFromLayout(saveLayout, 'save_slot01_submit');
    const saveSlotStart = events.length;
    const saveSlotClick = await clickEngine(page, saveSlotPoint, events, t0, 'save', 7000);
    await sleep(2500);
    const afterSaveState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-after-save.png');
    await syncfs(page, false);
    const afterSaveSnapshot = await snapshotStorage(page);
    const saveDoneIndex = events.length;

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => globalThis.Module && Module.FS && Module.FS.analyzePath('/libsdl/krkrsdl2').exists, {
      timeout: 45000,
    });
    await syncfs(page, true).catch(() => null);
    const reloadSnapshot = await snapshotStorage(page);

    await enterFirstText(page, events, t0, 'enter-load');
    const beforeAdvanceState = await canvasState(page);
    const advanceEvidence = await advanceAwayFromSavedText(page, events, t0);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-before-load.png');
    const beforeLoadSnapshot = await snapshotStorage(page);

    const loadMenuStart = events.length;
    const loadClick = await clickEngine(page, LOAD_BUTTON, events, t0, 'load', 350);
    await waitUntil(events, loadMenuStart, e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text), 4000);
    await sleep(3500);
    const openLoadState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-open-load.png');

    const loadSlotPoint = pointFromLayout(loadLayout, 'load_slot01_submit');
    const loadSlotStart = events.length;
    const loadSlotClick = await clickEngine(page, loadSlotPoint, events, t0, 'load', 7000);
    await waitUntil(events, loadSlotStart, e => e.text.includes(TARGET_TEXT), 5000);
    await sleep(2500);
    const afterLoadState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-load-slot-after-load.png');
    const afterLoadSnapshot = await snapshotStorage(page);
    const loadDoneIndex = events.length;

    const saveMenuSlice = events.slice(saveMenuStart, saveSlotStart);
    const saveSlotSlice = events.slice(saveSlotStart, saveDoneIndex);
    const loadMenuSlice = events.slice(loadMenuStart, loadSlotStart);
    const loadSlotSlice = events.slice(loadSlotStart, loadDoneIndex);
    const saveDiff = diffSnapshots(beforeSaveSnapshot, afterSaveSnapshot);
    const reloadDiff = diffSnapshots(beforeSaveSnapshot, reloadSnapshot);
    const loadStorageDiff = diffSnapshots(beforeLoadSnapshot, afterLoadSnapshot);
    const saveSlotNaturalAction = saveSlotClick.lines.some(line => /\[MOTION-ACTION\].*Current\.cmd\("select\/0"\)/.test(line));
    const loadSlotNaturalAction = loadSlotClick.lines.some(line => /\[MOTION-ACTION\].*Current\.cmd\("select\/0"\)/.test(line));
    const loadTexts = latestTexts(events, loadSlotStart);

    summary = {
      survey: 'load_slot_readback',
      ok: false,
      url: SERVER_URL,
      slot: {
        savePoint: saveSlotPoint,
        loadPoint: loadSlotPoint,
        saveLayoutResolved: !!saveLayout.selected,
        loadLayoutResolved: !!loadLayout.selected,
        saveLayout,
        loadLayout,
      },
      storage: {
        root: STORAGE_ROOT,
        beforeSave: {
          fileCount: beforeSaveSnapshot.fileCount,
          dirCount: beforeSaveSnapshot.dirCount,
          saveFiles: saveFilesFrom(beforeSaveSnapshot),
        },
        afterSave: {
          fileCount: afterSaveSnapshot.fileCount,
          dirCount: afterSaveSnapshot.dirCount,
          saveFiles: saveFilesFrom(afterSaveSnapshot),
        },
        reload: {
          fileCount: reloadSnapshot.fileCount,
          dirCount: reloadSnapshot.dirCount,
          saveFiles: saveFilesFrom(reloadSnapshot),
        },
        beforeLoad: {
          fileCount: beforeLoadSnapshot.fileCount,
          dirCount: beforeLoadSnapshot.dirCount,
          saveFiles: saveFilesFrom(beforeLoadSnapshot),
        },
        afterLoad: {
          fileCount: afterLoadSnapshot.fileCount,
          dirCount: afterLoadSnapshot.dirCount,
          saveFiles: saveFilesFrom(afterLoadSnapshot),
        },
        saveDiff,
        reloadDiff,
        loadStorageDiff,
      },
      clicks: {
        saveButton: compactClick(saveClick),
        saveSlot: compactClick(saveSlotClick),
        loadButton: compactClick(loadClick),
        loadSlot: compactClick(loadSlotClick),
      },
      screenshots: {
        savedPoint: savedPointState,
        openSave: openSaveState,
        afterSave: afterSaveState,
        beforeAdvance: beforeAdvanceState,
        afterAdvance: advanceEvidence.after,
        openLoad: openLoadState,
        afterLoad: afterLoadState,
      },
      text: {
        target: TARGET_TEXT,
        advanceTexts: advanceEvidence.texts,
        loadTexts,
        loadTargetSeen: loadTexts.some(text => text.includes(TARGET_TEXT)),
      },
      artifacts: {
        beforeSave: '/tmp/krkr-load-slot-before-save.png',
        openSave: '/tmp/krkr-load-slot-open-save.png',
        afterSave: '/tmp/krkr-load-slot-after-save.png',
        beforeLoad: '/tmp/krkr-load-slot-before-load.png',
        openLoad: '/tmp/krkr-load-slot-open-load.png',
        afterLoad: '/tmp/krkr-load-slot-after-load.png',
      },
      console: {
        saveActionLines: saveMenuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        saveSlotActionLines: saveSlotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        loadActionLines: loadMenuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        loadSlotActionLines: loadSlotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        fatalLines: events.map(e => e.text).filter(isFatalLine),
        loadFatalLines: loadSlotSlice.map(e => e.text).filter(isFatalLine),
      },
      checks: {
        saveQuickMenuDown: saveClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        saveSystemAction: saveMenuSlice.some(e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text)),
        saveSlotLayoutResolved: !!saveLayout.selected,
        saveSlotNaturalAction,
        saveCreatedOrModifiedFiles: changedSaveFileCount(saveDiff) > 0,
        savePersistedAfterReload: allSaveFilesExist(reloadSnapshot) && changedSaveFileCount(reloadDiff) > 0,
        loadQuickMenuDown: loadClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        loadSystemAction: loadMenuSlice.some(e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text)),
        loadSlotLayoutResolved: !!loadLayout.selected,
        loadSlotEngineEventCaptured: loadSlotClick.sdl.length > 0 || loadSlotClick.layers.length > 0,
        loadSlotNaturalAction,
        loadNoFatal: loadSlotSlice.map(e => e.text).filter(isFatalLine).length === 0,
        loadKeptSaveFiles: allSaveFilesExist(afterLoadSnapshot),
        afterLoadScreenshotCaptured: afterLoadState.ok,
        loadReturnedToSavedText: loadTexts.some(text => text.includes(TARGET_TEXT)),
      },
      capturedAt: new Date().toISOString(),
    };
    const criticalChecks = {
      saveQuickMenuDown: summary.checks.saveQuickMenuDown,
      saveSystemAction: summary.checks.saveSystemAction,
      saveSlotClickable: summary.checks.saveSlotLayoutResolved || summary.checks.saveSlotNaturalAction,
      saveCreatedOrModifiedFiles: summary.checks.saveCreatedOrModifiedFiles,
      savePersistedAfterReload: summary.checks.savePersistedAfterReload,
      loadQuickMenuDown: summary.checks.loadQuickMenuDown,
      loadSystemAction: summary.checks.loadSystemAction,
      loadSlotClickable: summary.checks.loadSlotLayoutResolved || summary.checks.loadSlotNaturalAction,
      loadSlotEngineEventCaptured: summary.checks.loadSlotEngineEventCaptured,
      loadSlotNaturalAction: summary.checks.loadSlotNaturalAction,
      loadNoFatal: summary.checks.loadNoFatal,
      loadKeptSaveFiles: summary.checks.loadKeptSaveFiles,
      afterLoadScreenshotCaptured: summary.checks.afterLoadScreenshotCaptured,
      loadReturnedToSavedText: summary.checks.loadReturnedToSavedText,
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
    console.error(`[diag] FAIL load slot readback checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS load slot readback survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
