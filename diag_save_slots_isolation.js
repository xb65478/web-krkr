#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-save-slots-isolation-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const COMMON_SAVE_FILES = [
  `${STORAGE_ROOT}/datasc.ksd`,
  `${STORAGE_ROOT}/datasu.ksd`,
];
const SLOTS = [
  { number: 1, label: 'slot01', selectIndex: 0, targetText: '知らない風景が、車窓から流れていく。' },
  { number: 2, label: 'slot02', selectIndex: 1, targetText: '窓の外には、キラキラと太陽の光に照らされた大海。' },
];
const KNOWN_SAVE_FILES = [
  `${STORAGE_ROOT}/data0001.bmp`,
  `${STORAGE_ROOT}/data0002.bmp`,
  ...COMMON_SAVE_FILES,
];
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const SAVE_BUTTON = { x: 824, y: 690, name: 'bt_save' };
const LOAD_BUTTON = { x: 876, y: 690, name: 'bt_load' };
const FALLBACK_SLOT_X = 331;
const FALLBACK_SLOT_Y = 144;
const FALLBACK_SLOT_STEP_Y = 114;
const OVERWRITE_CONFIRM_GUESS = { x: 32, y: 38, name: 'overwrite_confirm_left_guess' };
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const SLOT02_TEXT = '窓の外には、キラキラと太陽の光に照らされた大海。';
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
  return text.includes(TARGET_TEXT) || text.includes(SLOT02_TEXT) ||
    /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-(?:LOAD|INTERNAL)\]|\[INPUT-(?:SDL|WINDOW|DRAW|LAYER)\]|\[HITTEST-[^\]]+\]|\[MOTION-(?:ACTION|DOWN|FOCUS|CHECK|HIT)\]|\[SYSTEM-ACTION\]|\[KENV\]|Current\.cmd|saveStruct|loadStruct|Storages|save_ui\.psb|Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|TRACE|EXCEPTION)|PAGE_ERROR/i.test(text);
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

function slotFile(slot) {
  return `${STORAGE_ROOT}/data${String(slot.number).padStart(4, '0')}.bmp`;
}

function slotSelectPattern(slot) {
  return new RegExp(`\\[MOTION-ACTION\\].*Current\\.cmd\\("select\\/${slot.selectIndex}"\\)`);
}

function fallbackPointForSlot(slot, name) {
  return {
    x: FALLBACK_SLOT_X,
    y: FALLBACK_SLOT_Y + (slot.number - 1) * FALLBACK_SLOT_STEP_Y,
    name,
  };
}

function selectSlotLayout(raw, preferredContext, slot) {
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
  const slotPathPattern = new RegExp(`(^|/)${slot.label}/(?:base/)?area$`, 'i');
  const scopedSlotPathPattern = new RegExp(`slot/${slot.label}/(?:base/)?area`, 'i');
  const candidates = layouts
    .filter(item => Number.isFinite(item.centerX) && Number.isFinite(item.centerY) && item.width > 3 && item.height > 3)
    .filter(item => slotPathPattern.test(item.name) || scopedSlotPathPattern.test(item.name))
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
    slot,
    header: rows.find(row => row.step === 'layout.header')?.values || null,
    selected,
    candidates: candidates.slice(0, 8),
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 20).join('\n'),
  };
}

async function collectSlotLayoutOnce(browser, preferredContext, slot, suiteT0, attempt) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  try {
    log(suiteT0, 'layout', `collect save_ui.psb ${slot.label} layout context=${preferredContext} attempt=${attempt}`);
    await page.goto(`${SERVER_URL}?layout_survey=save_slots_isolation_${preferredContext}_${slot.label}_${attempt}_${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(() => globalThis.Module && typeof Module.evalTJS === 'function', { timeout: 30000 });
    await sleep(1200);
    const raw = await page.evaluate(code => Module.evalTJS(code), makeSlotLayoutScript());
    const selected = selectSlotLayout(raw, preferredContext, slot);
    const point = selected.selected ? `${Math.round(selected.selected.clickX ?? selected.selected.centerX)},${Math.round(selected.selected.clickY ?? selected.selected.centerY)}` : 'fallback';
    log(suiteT0, 'layout', `${slot.label} context=${preferredContext} ok=${selected.ok} point=${point}`);
    return selected;
  } finally {
    if (!HEADED) await page.close();
  }
}

async function collectSlotLayout(browser, preferredContext, slot, suiteT0) {
  const attempts = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const selected = await collectSlotLayoutOnce(browser, preferredContext, slot, suiteT0, attempt);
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
  const fallback = selectSlotLayout(attempts.at(-1)?.rawPreview || '', preferredContext, slot);
  fallback.attempt = attempts.length;
  fallback.attempts = attempts;
  log(suiteT0, 'layout', `${slot.label} context=${preferredContext} unresolved after ${attempts.length} attempts; will use fallback click`);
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

function saveFilesFrom(snapshot) {
  const byPath = new Map((snapshot.files || []).map(item => [item.path, item]));
  return KNOWN_SAVE_FILES.map(pathname => byPath.get(pathname) || { path: pathname, missing: true });
}

function changedSaveFileCount(diff, paths = KNOWN_SAVE_FILES) {
  const isSavePath = item => paths.includes(item.path || item.after?.path);
  return diff.created.filter(isSavePath).length + diff.modified.filter(isSavePath).length;
}

function pathsExist(snapshot, paths) {
  const byPath = new Map((snapshot.files || []).map(item => [item.path, item]));
  return paths.every(pathname => byPath.has(pathname));
}

function allSlotFilesExist(snapshot) {
  return pathsExist(snapshot, SLOTS.map(slotFile));
}

function fileFromSnapshot(snapshot, pathname) {
  return new Map((snapshot.files || []).map(item => [item.path, item])).get(pathname) || null;
}

function fileHash(snapshot, pathname) {
  return fileFromSnapshot(snapshot, pathname)?.hash || null;
}

function changedPath(diff, pathname) {
  return diff.created.some(item => item.path === pathname) ||
    diff.modified.some(item => item.after?.path === pathname);
}

function compactStorage(snapshot) {
  return {
    fileCount: snapshot.fileCount,
    dirCount: snapshot.dirCount,
    saveFiles: saveFilesFrom(snapshot),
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

async function advanceToSlot02Text(page, events, t0) {
  const startIndex = events.length;
  const before = await canvasState(page);
  for (let i = 0; i < 12; i++) {
    await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0, 'advance', 450);
    if (i === 3 || i === 6) await page.keyboard.press('Enter');
    await sleep(300);
    const texts = latestTexts(events, startIndex);
    if (texts.some(text => text.includes(SLOT02_TEXT))) break;
  }
  await sleep(900);
  const after = await canvasState(page);
  return {
    texts: latestTexts(events, startIndex),
    before,
    after,
  };
}

async function saveSlot(page, events, t0, saveLayout, slot, tag, prefix) {
  const saveMenuStart = events.length;
  const saveClick = await clickEngine(page, SAVE_BUTTON, events, t0, tag, 350);
  await waitUntil(events, saveMenuStart, e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text), 4000);
  await sleep(3500);
  const openState = await canvasState(page);
  await saveCanvasPng(page, `/tmp/${prefix}-open-save.png`);

  const saveSlotPoint = pointFromLayout(saveLayout, slot, `${tag}_${slot.label}_submit`);
  const saveSlotStart = events.length;
  const saveSlotClick = await clickEngine(page, saveSlotPoint, events, t0, tag, 7000);
  await sleep(2500);
  const afterState = await canvasState(page);
  await saveCanvasPng(page, `/tmp/${prefix}-after-save.png`);
  await syncfs(page, false);
  const doneIndex = events.length;
  return {
    point: saveSlotPoint,
    menuStart: saveMenuStart,
    slotStart: saveSlotStart,
    doneIndex,
    openState,
    afterState,
    saveClick,
    saveSlotClick,
    menuSlice: events.slice(saveMenuStart, saveSlotStart),
    slotSlice: events.slice(saveSlotStart, doneIndex),
    naturalAction: saveSlotClick.lines.some(line => slotSelectPattern(slot).test(line)),
  };
}

async function returnFromSaveMenu(page, events, t0, tag, outputPath) {
  const startIndex = events.length;
  log(t0, tag, 'press Escape to return from save menu');
  await page.keyboard.press('Escape');
  await sleep(1600);
  const state = await canvasState(page);
  await saveCanvasPng(page, outputPath);
  const slice = events.slice(startIndex);
  return {
    state,
    actionLines: slice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
    fatalLines: slice.map(e => e.text).filter(isFatalLine),
    screenshotCaptured: state.ok,
  };
}

async function confirmOverwriteIfNeeded(page, events, t0, saveSlotPoint, beforeSnapshot, currentSnapshot, prefix, watchedPaths = KNOWN_SAVE_FILES) {
  const beforeDiff = diffSnapshots(beforeSnapshot, currentSnapshot);
  if (changedSaveFileCount(beforeDiff, watchedPaths) > 0) {
    return {
      attempted: false,
      reason: 'slot click already changed save files',
      beforeDiff,
      afterDiff: beforeDiff,
      changed: true,
      attempts: [],
    };
  }

  await saveCanvasPng(page, `/tmp/${prefix}-before-confirm.png`);
  const attempts = [];
  const tryAttempt = async (name, action) => {
    const startIndex = events.length;
    log(t0, 'overwrite-confirm', name);
    await action();
    await sleep(1800);
    await syncfs(page, false).catch(() => null);
    const snapshot = await snapshotStorage(page);
    const diff = diffSnapshots(beforeSnapshot, snapshot);
    const slice = events.slice(startIndex);
    const attempt = {
      name,
      diff,
      changed: changedSaveFileCount(diff, watchedPaths) > 0,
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
  if (!result.attempt.changed) {
    await clickEngine(page, saveSlotPoint, events, t0, 'overwrite-confirm-reopen', 900);
    result = await tryAttempt('click left confirm guess', async () => {
      await clickEngine(page, OVERWRITE_CONFIRM_GUESS, events, t0, 'overwrite-confirm', 900);
    });
    latestSnapshot = result.snapshot;
  }

  await saveCanvasPng(page, `/tmp/${prefix}-after-confirm.png`);
  const afterState = await canvasState(page);
  const afterDiff = diffSnapshots(beforeSnapshot, latestSnapshot);
  return {
    attempted: true,
    reason: 'slot click did not change save files',
    beforeDiff,
    afterDiff,
    changed: changedSaveFileCount(afterDiff, watchedPaths) > 0,
    attempts,
    afterState,
    snapshot: latestSnapshot,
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

function pointFromLayout(layout, slot, name) {
  return layout.selected
    ? {
        x: Math.round(layout.selected.clickX ?? layout.selected.centerX),
        y: Math.round(layout.selected.clickY ?? layout.selected.centerY),
        name,
      }
    : fallbackPointForSlot(slot, name);
}

async function reloadAndPopulate(page) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => globalThis.Module && Module.FS && Module.FS.analyzePath('/libsdl/krkrsdl2').exists, {
    timeout: 45000,
  });
  await syncfs(page, true).catch(() => null);
}

async function loadSlot(page, events, t0, loadLayout, slot, tag, prefix, expectedText) {
  const loadMenuStart = events.length;
  const loadClick = await clickEngine(page, LOAD_BUTTON, events, t0, tag, 350);
  await waitUntil(events, loadMenuStart, e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text), 4000);
  await sleep(3500);
  const openState = await canvasState(page);
  await saveCanvasPng(page, `/tmp/${prefix}-open-load.png`);

  const loadSlotPoint = pointFromLayout(loadLayout, slot, `${tag}_${slot.label}_submit`);
  const loadSlotStart = events.length;
  const loadSlotClick = await clickEngine(page, loadSlotPoint, events, t0, tag, 7000);
  await waitUntil(events, loadSlotStart, e => e.text.includes(expectedText), 7000);
  await sleep(2500);
  const afterState = await canvasState(page);
  await saveCanvasPng(page, `/tmp/${prefix}-after-load.png`);
  const doneIndex = events.length;
  const slotSlice = events.slice(loadSlotStart, doneIndex);
  const loadTexts = latestTexts(events, loadSlotStart);
  const naturalAction =
    loadSlotClick.lines.some(line => slotSelectPattern(slot).test(line)) ||
    slotSlice.some(e => slotSelectPattern(slot).test(e.text));
  return {
    point: loadSlotPoint,
    menuStart: loadMenuStart,
    slotStart: loadSlotStart,
    doneIndex,
    openState,
    afterState,
    loadClick,
    loadSlotClick,
    menuSlice: events.slice(loadMenuStart, loadSlotStart),
    slotSlice,
    loadTexts,
    naturalAction,
    returnedToExpectedText: loadTexts.some(text => text.includes(expectedText)),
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
    const slot01 = SLOTS[0];
    const slot02 = SLOTS[1];
    const saveLayouts = {
      slot01: await collectSlotLayout(browser, 'SAVE', slot01, suiteT0),
      slot02: await collectSlotLayout(browser, 'SAVE', slot02, suiteT0),
    };
    const loadLayouts = {
      slot01: await collectSlotLayout(browser, 'LOAD', slot01, suiteT0),
      slot02: await collectSlotLayout(browser, 'LOAD', slot02, suiteT0),
    };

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
      if (text.includes(TARGET_TEXT) || text.includes(SLOT02_TEXT) || isImportantConsole(text)) {
        const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
        console.log(`[+${elapsed}s][slots_isolation][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'slots_isolation][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?click_trace=1&save_slots_isolation=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0, 'enter-slot01-save');
    await syncfs(page, true).catch(() => null);
    const beforeSlot01Snapshot = await snapshotStorage(page);
    const slot01TextState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slots-isolation-before-slot01-save.png');

    const slot01Save = await saveSlot(page, events, t0, saveLayouts.slot01, slot01, 'save-slot01', 'krkr-save-slots-isolation-slot01');
    const afterSlot01ClickSnapshot = await snapshotStorage(page);
    const slot01Confirm = await confirmOverwriteIfNeeded(
      page,
      events,
      t0,
      slot01Save.point,
      beforeSlot01Snapshot,
      afterSlot01ClickSnapshot,
      'krkr-save-slots-isolation-slot01',
      [slotFile(slot01), ...COMMON_SAVE_FILES]
    );
    const afterSlot01SaveSnapshot = slot01Confirm.snapshot || afterSlot01ClickSnapshot;
    const returnAfterSlot01Save = await returnFromSaveMenu(
      page,
      events,
      t0,
      'return-slot01',
      '/tmp/krkr-save-slots-isolation-after-slot01-return.png'
    );

    const advanceEvidence = await advanceToSlot02Text(page, events, t0);
    const slot02TextState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slots-isolation-before-slot02-save.png');
    const beforeSlot02Snapshot = await snapshotStorage(page);
    const slot01HashBeforeSlot02 = fileHash(beforeSlot02Snapshot, slotFile(slot01));

    const slot02Save = await saveSlot(page, events, t0, saveLayouts.slot02, slot02, 'save-slot02', 'krkr-save-slots-isolation-slot02');
    const afterSlot02ClickSnapshot = await snapshotStorage(page);
    const slot02Confirm = await confirmOverwriteIfNeeded(
      page,
      events,
      t0,
      slot02Save.point,
      beforeSlot02Snapshot,
      afterSlot02ClickSnapshot,
      'krkr-save-slots-isolation-slot02',
      [slotFile(slot02), ...COMMON_SAVE_FILES]
    );
    const afterSlot02SaveSnapshot = slot02Confirm.snapshot || afterSlot02ClickSnapshot;
    const slot01HashAfterSlot02 = fileHash(afterSlot02SaveSnapshot, slotFile(slot01));

    await reloadAndPopulate(page);
    const reloadSnapshot = await snapshotStorage(page);

    await enterFirstText(page, events, t0, 'enter-load-slot01');
    await saveCanvasPng(page, '/tmp/krkr-save-slots-isolation-before-load-slot01.png');
    const beforeLoadSlot01Snapshot = await snapshotStorage(page);
    const slot01Load = await loadSlot(page, events, t0, loadLayouts.slot01, slot01, 'load-slot01', 'krkr-save-slots-isolation-load-slot01', slot01.targetText);
    const afterLoadSlot01Snapshot = await snapshotStorage(page);

    await reloadAndPopulate(page);
    await enterFirstText(page, events, t0, 'enter-load-slot02');
    await saveCanvasPng(page, '/tmp/krkr-save-slots-isolation-before-load-slot02.png');
    const beforeLoadSlot02Snapshot = await snapshotStorage(page);
    const slot02Load = await loadSlot(page, events, t0, loadLayouts.slot02, slot02, 'load-slot02', 'krkr-save-slots-isolation-load-slot02', slot02.targetText);
    const afterLoadSlot02Snapshot = await snapshotStorage(page);

    const slot01SaveDiff = diffSnapshots(beforeSlot01Snapshot, afterSlot01SaveSnapshot);
    const slot02SaveDiff = diffSnapshots(beforeSlot02Snapshot, afterSlot02SaveSnapshot);
    const reloadDiff = diffSnapshots(afterSlot02SaveSnapshot, reloadSnapshot);
    const loadSlot01Diff = diffSnapshots(beforeLoadSlot01Snapshot, afterLoadSlot01Snapshot);
    const loadSlot02Diff = diffSnapshots(beforeLoadSlot02Snapshot, afterLoadSlot02Snapshot);

    summary = {
      survey: 'save_slots_isolation',
      ok: false,
      url: SERVER_URL,
      slots: SLOTS,
      layout: { save: saveLayouts, load: loadLayouts },
      points: {
        saveSlot01: slot01Save.point,
        saveSlot02: slot02Save.point,
        loadSlot01: slot01Load.point,
        loadSlot02: slot02Load.point,
      },
      storage: {
        root: STORAGE_ROOT,
        beforeSlot01: compactStorage(beforeSlot01Snapshot),
        afterSlot01: compactStorage(afterSlot01SaveSnapshot),
        beforeSlot02: compactStorage(beforeSlot02Snapshot),
        afterSlot02: compactStorage(afterSlot02SaveSnapshot),
        reload: compactStorage(reloadSnapshot),
        beforeLoadSlot01: compactStorage(beforeLoadSlot01Snapshot),
        afterLoadSlot01: compactStorage(afterLoadSlot01Snapshot),
        beforeLoadSlot02: compactStorage(beforeLoadSlot02Snapshot),
        afterLoadSlot02: compactStorage(afterLoadSlot02Snapshot),
        slotFiles: {
          slot01: slotFile(slot01),
          slot02: slotFile(slot02),
          common: COMMON_SAVE_FILES,
        },
        hashes: {
          slot01BeforeSlot02: slot01HashBeforeSlot02,
          slot01AfterSlot02: slot01HashAfterSlot02,
          slot01Reload: fileHash(reloadSnapshot, slotFile(slot01)),
          slot02Reload: fileHash(reloadSnapshot, slotFile(slot02)),
        },
        diffs: {
          slot01Save: slot01SaveDiff,
          slot02Save: slot02SaveDiff,
          reload: reloadDiff,
          loadSlot01: loadSlot01Diff,
          loadSlot02: loadSlot02Diff,
        },
      },
      clicks: {
        slot01SaveButton: compactClick(slot01Save.saveClick),
        slot01SaveSlot: compactClick(slot01Save.saveSlotClick),
        slot02SaveButton: compactClick(slot02Save.saveClick),
        slot02SaveSlot: compactClick(slot02Save.saveSlotClick),
        slot01Confirm,
        slot02Confirm,
        slot01LoadButton: compactClick(slot01Load.loadClick),
        slot01LoadSlot: compactClick(slot01Load.loadSlotClick),
        slot02LoadButton: compactClick(slot02Load.loadClick),
        slot02LoadSlot: compactClick(slot02Load.loadSlotClick),
      },
      screenshots: {
        slot01Text: slot01TextState,
        slot01OpenSave: slot01Save.openState,
        afterSlot01Save: slot01Save.afterState,
        afterSlot01Return: returnAfterSlot01Save.state,
        slot02Text: slot02TextState,
        slot02OpenSave: slot02Save.openState,
        afterSlot02Save: slot02Save.afterState,
        slot01OpenLoad: slot01Load.openState,
        afterSlot01Load: slot01Load.afterState,
        slot02OpenLoad: slot02Load.openState,
        afterSlot02Load: slot02Load.afterState,
      },
      text: {
        slot01Target: slot01.targetText,
        slot02Target: slot02.targetText,
        advanceTexts: advanceEvidence.texts,
        slot01LoadTexts: slot01Load.loadTexts,
        slot02LoadTexts: slot02Load.loadTexts,
      },
      artifacts: {
        beforeSlot01Save: '/tmp/krkr-save-slots-isolation-before-slot01-save.png',
        slot01OpenSave: '/tmp/krkr-save-slots-isolation-slot01-open-save.png',
        slot01AfterSave: '/tmp/krkr-save-slots-isolation-slot01-after-save.png',
        slot01BeforeConfirm: '/tmp/krkr-save-slots-isolation-slot01-before-confirm.png',
        slot01AfterConfirm: '/tmp/krkr-save-slots-isolation-slot01-after-confirm.png',
        afterSlot01Return: '/tmp/krkr-save-slots-isolation-after-slot01-return.png',
        beforeSlot02Save: '/tmp/krkr-save-slots-isolation-before-slot02-save.png',
        slot02OpenSave: '/tmp/krkr-save-slots-isolation-slot02-open-save.png',
        slot02AfterSave: '/tmp/krkr-save-slots-isolation-slot02-after-save.png',
        slot02BeforeConfirm: '/tmp/krkr-save-slots-isolation-slot02-before-confirm.png',
        slot02AfterConfirm: '/tmp/krkr-save-slots-isolation-slot02-after-confirm.png',
        beforeLoadSlot01: '/tmp/krkr-save-slots-isolation-before-load-slot01.png',
        slot01OpenLoad: '/tmp/krkr-save-slots-isolation-load-slot01-open-load.png',
        slot01AfterLoad: '/tmp/krkr-save-slots-isolation-load-slot01-after-load.png',
        beforeLoadSlot02: '/tmp/krkr-save-slots-isolation-before-load-slot02.png',
        slot02OpenLoad: '/tmp/krkr-save-slots-isolation-load-slot02-open-load.png',
        slot02AfterLoad: '/tmp/krkr-save-slots-isolation-load-slot02-after-load.png',
      },
      console: {
        slot01SaveActionLines: slot01Save.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        slot01SaveSlotActionLines: slot01Save.slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        slot02SaveActionLines: slot02Save.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        slot02SaveSlotActionLines: slot02Save.slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        slot01LoadActionLines: slot01Load.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        slot01LoadSlotActionLines: slot01Load.slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        slot02LoadActionLines: slot02Load.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        slot02LoadSlotActionLines: slot02Load.slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        fatalLines: events.map(e => e.text).filter(isFatalLine),
      },
      checks: {
        slot01SaveQuickMenuDown: slot01Save.saveClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        slot01SaveSystemAction: slot01Save.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text)),
        slot01SaveClickable: !!saveLayouts.slot01.selected || slot01Save.naturalAction,
        slot01SaveNaturalAction: slot01Save.naturalAction,
        slot01FileCreatedOrModified: changedPath(slot01SaveDiff, slotFile(slot01)),
        slot01FileExistsAfterSave: pathsExist(afterSlot01SaveSnapshot, [slotFile(slot01)]),
        returnedFromSlot01Save: returnAfterSlot01Save.screenshotCaptured && returnAfterSlot01Save.fatalLines.length === 0,
        advancedToSlot02Text: advanceEvidence.texts.some(text => text.includes(slot02.targetText)),
        slot02SaveQuickMenuDown: slot02Save.saveClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        slot02SaveSystemAction: slot02Save.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text)),
        slot02SaveClickable: !!saveLayouts.slot02.selected || slot02Save.naturalAction,
        slot02SaveNaturalAction: slot02Save.naturalAction,
        slot02FileCreatedOrModified: changedPath(slot02SaveDiff, slotFile(slot02)),
        slot02FileExistsAfterSave: pathsExist(afterSlot02SaveSnapshot, [slotFile(slot02)]),
        slot01HashPreservedBySlot02Save: !!slot01HashBeforeSlot02 && slot01HashBeforeSlot02 === slot01HashAfterSlot02,
        bothSlotFilesPersistedAfterReload: allSlotFilesExist(reloadSnapshot),
        slot01LoadQuickMenuDown: slot01Load.loadClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        slot01LoadSystemAction: slot01Load.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text)),
        slot01LoadClickable: !!loadLayouts.slot01.selected || slot01Load.naturalAction,
        slot01LoadNaturalAction: slot01Load.naturalAction,
        slot01ReturnedToSavedText: slot01Load.returnedToExpectedText,
        slot01DidNotReturnSlot02Text: !slot01Load.loadTexts.some(text => text.includes(slot02.targetText)),
        slot02LoadQuickMenuDown: slot02Load.loadClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        slot02LoadSystemAction: slot02Load.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text)),
        slot02LoadClickable: !!loadLayouts.slot02.selected || slot02Load.naturalAction,
        slot02LoadNaturalAction: slot02Load.naturalAction,
        slot02ReturnedToSavedText: slot02Load.returnedToExpectedText,
        loadNoFatal: slot01Load.slotSlice.concat(slot02Load.slotSlice).map(e => e.text).filter(isFatalLine).length === 0,
        afterLoadScreenshotsCaptured: slot01Load.afterState.ok && slot02Load.afterState.ok,
      },
      capturedAt: new Date().toISOString(),
    };
    const criticalChecks = {
      slot01SaveQuickMenuDown: summary.checks.slot01SaveQuickMenuDown,
      slot01SaveSystemAction: summary.checks.slot01SaveSystemAction,
      slot01SaveClickable: summary.checks.slot01SaveClickable,
      slot01SaveNaturalAction: summary.checks.slot01SaveNaturalAction,
      slot01FileExistsAfterSave: summary.checks.slot01FileExistsAfterSave,
      returnedFromSlot01Save: summary.checks.returnedFromSlot01Save,
      advancedToSlot02Text: summary.checks.advancedToSlot02Text,
      slot02SaveQuickMenuDown: summary.checks.slot02SaveQuickMenuDown,
      slot02SaveSystemAction: summary.checks.slot02SaveSystemAction,
      slot02SaveClickable: summary.checks.slot02SaveClickable,
      slot02SaveNaturalAction: summary.checks.slot02SaveNaturalAction,
      slot02FileCreatedOrModified: summary.checks.slot02FileCreatedOrModified,
      slot02FileExistsAfterSave: summary.checks.slot02FileExistsAfterSave,
      slot01HashPreservedBySlot02Save: summary.checks.slot01HashPreservedBySlot02Save,
      bothSlotFilesPersistedAfterReload: summary.checks.bothSlotFilesPersistedAfterReload,
      slot01LoadQuickMenuDown: summary.checks.slot01LoadQuickMenuDown,
      slot01LoadSystemAction: summary.checks.slot01LoadSystemAction,
      slot01LoadClickable: summary.checks.slot01LoadClickable,
      slot01LoadNaturalAction: summary.checks.slot01LoadNaturalAction,
      slot01ReturnedToSavedText: summary.checks.slot01ReturnedToSavedText,
      slot01DidNotReturnSlot02Text: summary.checks.slot01DidNotReturnSlot02Text,
      slot02LoadQuickMenuDown: summary.checks.slot02LoadQuickMenuDown,
      slot02LoadSystemAction: summary.checks.slot02LoadSystemAction,
      slot02LoadClickable: summary.checks.slot02LoadClickable,
      slot02LoadNaturalAction: summary.checks.slot02LoadNaturalAction,
      slot02ReturnedToSavedText: summary.checks.slot02ReturnedToSavedText,
      loadNoFatal: summary.checks.loadNoFatal,
      afterLoadScreenshotsCaptured: summary.checks.afterLoadScreenshotsCaptured,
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
    console.error(`[diag] FAIL save slots isolation checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS save slots isolation survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
