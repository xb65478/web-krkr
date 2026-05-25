#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-save-slot-clear-readback-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const SLOT_FILE = `${STORAGE_ROOT}/data0001.bmp`;
const COMMON_SAVE_FILES = [
  `${STORAGE_ROOT}/datasc.ksd`,
  `${STORAGE_ROOT}/datasu.ksd`,
];
const SAVE_FILES = [SLOT_FILE, ...COMMON_SAVE_FILES];
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const SAVE_BUTTON = { x: 824, y: 690, name: 'bt_save' };
const LOAD_BUTTON = { x: 876, y: 690, name: 'bt_load' };
const FALLBACK_SLOT01 = { x: 331, y: 144, name: 'slot01_submit' };
const FALLBACK_SLOT01_CLEAR = { x: 558, y: 173, name: 'slot01_clear' };
const YES_CONFIRM_GUESS = { x: 32, y: 38, name: 'confirm_left_yes_guess' };
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const AWAY_TEXT = '窓の外には、キラキラと太陽の光に照らされた大海。';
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
  return text.includes(TARGET_TEXT) || text.includes(AWAY_TEXT) ||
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

function chooseClickPoint(selected) {
  if (!selected || !isFiniteRect(selected)) return null;
  const inset = Math.max(4, Math.min(14, Math.floor(Math.min(selected.width, selected.height) * 0.2)));
  const candidates = [
    { x: selected.centerX, y: selected.centerY, reason: 'layout-center' },
    { x: selected.left + inset, y: selected.top + inset, reason: 'layout-safe-top-left' },
    { x: selected.left + selected.width - inset, y: selected.top + inset, reason: 'layout-safe-top-right' },
    { x: selected.left + inset, y: selected.top + selected.height - inset, reason: 'layout-safe-bottom-left' },
  ];
  return candidates.find(point => rectContains(selected, point, 1)) || null;
}

function layoutRows(raw) {
  return parsePipeTable(raw).filter(row => row.step === 'layout.raw').map(row => {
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
}

function selectSlot01(raw, preferredContext) {
  const rows = parsePipeTable(raw);
  const preferred = String(preferredContext || '').toUpperCase();
  const candidates = layoutRows(raw)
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
  const clickPoint = chooseClickPoint(selected);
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

function selectSlot01Clear(raw, preferredContext) {
  const rows = parsePipeTable(raw);
  const preferred = String(preferredContext || '').toUpperCase();
  const candidates = layoutRows(raw)
    .filter(item => Number.isFinite(item.centerX) && Number.isFinite(item.centerY) && item.width > 3 && item.height > 3)
    .filter(item => /(^|\/)slot01\/clear\/(?:bt\/)?area$/i.test(item.name) || /slot\/slot01\/clear\/(?:bt\/)?area/i.test(item.name))
    .filter(item => /^(SAVE|LOAD)$/i.test(item.contextObject) || !item.contextObject)
    .sort((a, b) => {
      const ac = String(a.contextObject || '').toUpperCase() === preferred ? 0 : 1;
      const bc = String(b.contextObject || '').toUpperCase() === preferred ? 0 : 1;
      const abt = /^bt$/i.test(a.motion) ? 0 : /^select$/i.test(a.motion) ? 1 : 2;
      const bbt = /^bt$/i.test(b.motion) ? 0 : /^select$/i.test(b.motion) ? 1 : 2;
      const amotion = /^show$/i.test(a.contextMotion) ? 0 : /^show2$/i.test(a.contextMotion) ? 1 : 2;
      const bmotion = /^show$/i.test(b.contextMotion) ? 0 : /^show2$/i.test(b.contextMotion) ? 1 : 2;
      return ac - bc || abt - bbt || amotion - bmotion || a.top - b.top || a.left - b.left;
    });
  const selected = candidates[0] || null;
  const clickPoint = chooseClickPoint(selected);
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

async function collectLayoutOnce(browser, preferredContext, suiteT0, attempt) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  try {
    log(suiteT0, 'layout', `collect save_ui.psb slot01/clear layout context=${preferredContext} attempt=${attempt}`);
    await page.goto(`${SERVER_URL}?layout_survey=save_slot_clear_${preferredContext}_${attempt}_${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(() => globalThis.Module && typeof Module.evalTJS === 'function', { timeout: 30000 });
    await sleep(1200);
    const raw = await page.evaluate(code => Module.evalTJS(code), makeSlotLayoutScript());
    const slot = selectSlot01(raw, preferredContext);
    const clear = selectSlot01Clear(raw, preferredContext);
    const slotPoint = slot.selected ? `${Math.round(slot.selected.clickX ?? slot.selected.centerX)},${Math.round(slot.selected.clickY ?? slot.selected.centerY)}` : 'fallback';
    const clearPoint = clear.selected ? `${Math.round(clear.selected.clickX ?? clear.selected.centerX)},${Math.round(clear.selected.clickY ?? clear.selected.centerY)}` : 'fallback';
    log(suiteT0, 'layout', `slot01 context=${preferredContext} ok=${slot.ok} point=${slotPoint}; clear ok=${clear.ok} point=${clearPoint}`);
    return { raw, slot, clear };
  } finally {
    if (!HEADED) await page.close();
  }
}

async function collectLayout(browser, preferredContext, suiteT0) {
  const attempts = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const selected = await collectLayoutOnce(browser, preferredContext, suiteT0, attempt);
    attempts.push({
      slotOk: selected.slot.ok,
      clearOk: selected.clear.ok,
      slot: selected.slot.selected ? {
        name: selected.slot.selected.name,
        contextObject: selected.slot.selected.contextObject,
        contextMotion: selected.slot.selected.contextMotion,
        clickX: selected.slot.selected.clickX,
        clickY: selected.slot.selected.clickY,
      } : null,
      clear: selected.clear.selected ? {
        name: selected.clear.selected.name,
        contextObject: selected.clear.selected.contextObject,
        contextMotion: selected.clear.selected.contextMotion,
        clickX: selected.clear.selected.clickX,
        clickY: selected.clear.selected.clickY,
      } : null,
    });
    if (selected.slot.selected || selected.clear.selected) {
      selected.attempt = attempt;
      selected.attempts = attempts;
      return selected;
    }
    await sleep(600);
  }
  const fallback = await collectLayoutOnce(browser, preferredContext, suiteT0, attempts.length + 1);
  fallback.attempt = attempts.length + 1;
  fallback.attempts = attempts;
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

function fileFromSnapshot(snapshot, pathname) {
  return new Map((snapshot.files || []).map(item => [item.path, item])).get(pathname) || null;
}

function pathExists(snapshot, pathname) {
  return !!fileFromSnapshot(snapshot, pathname);
}

function changedPath(diff, pathname) {
  return diff.created.some(item => item.path === pathname) ||
    diff.modified.some(item => item.after?.path === pathname) ||
    diff.removed.some(item => item.path === pathname);
}

function changedSaveFileCount(diff) {
  const isSavePath = item => SAVE_FILES.includes(item.path || item.after?.path);
  return diff.created.filter(isSavePath).length +
    diff.modified.filter(isSavePath).length +
    diff.removed.filter(isSavePath).length;
}

function saveFilesFrom(snapshot) {
  const byPath = new Map((snapshot.files || []).map(item => [item.path, item]));
  return SAVE_FILES.map(pathname => byPath.get(pathname) || { path: pathname, missing: true });
}

function compactStorage(snapshot) {
  return {
    fileCount: snapshot.fileCount,
    dirCount: snapshot.dirCount,
    saveFiles: saveFilesFrom(snapshot),
  };
}

function deleteEffect(beforeSnapshot, afterSnapshot) {
  const diff = diffSnapshots(beforeSnapshot, afterSnapshot);
  const slotRemoved = pathExists(beforeSnapshot, SLOT_FILE) && !pathExists(afterSnapshot, SLOT_FILE);
  const commonModified = COMMON_SAVE_FILES.some(pathname => changedPath(diff, pathname));
  return {
    diff,
    slotRemoved,
    commonModified,
    changedSaveFileCount: changedSaveFileCount(diff),
    changed: slotRemoved || commonModified,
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
    if (texts.some(text => text.includes(AWAY_TEXT))) break;
  }
  await sleep(900);
  const after = await canvasState(page);
  return {
    texts: latestTexts(events, startIndex),
    before,
    after,
  };
}

function pointFromLayout(layout, fallback, name) {
  return layout.selected
    ? {
        x: Math.round(layout.selected.clickX ?? layout.selected.centerX),
        y: Math.round(layout.selected.clickY ?? layout.selected.centerY),
        name,
      }
    : { ...fallback, name };
}

async function openMenu(page, events, t0, button, actionName, tag, outputPath) {
  const startIndex = events.length;
  const buttonClick = await clickEngine(page, button, events, t0, tag, 350);
  await waitUntil(events, startIndex, e => new RegExp(`\\[SYSTEM-ACTION\\].*name=${actionName}\\b`).test(e.text), 4000);
  await sleep(3500);
  const openState = await canvasState(page);
  await saveCanvasPng(page, outputPath);
  return {
    startIndex,
    doneIndex: events.length,
    buttonClick,
    openState,
    menuSlice: events.slice(startIndex),
  };
}

async function saveSlot01(page, events, t0, saveLayout, prefix) {
  const saveMenu = await openMenu(page, events, t0, SAVE_BUTTON, 'save', 'save-slot01', `/tmp/${prefix}-open-save.png`);
  const saveSlotPoint = pointFromLayout(saveLayout.slot, FALLBACK_SLOT01, 'save_slot01_submit');
  const slotStart = events.length;
  const saveSlotClick = await clickEngine(page, saveSlotPoint, events, t0, 'save-slot01', 7000);
  await sleep(2500);
  const afterState = await canvasState(page);
  await saveCanvasPng(page, `/tmp/${prefix}-after-save.png`);
  await syncfs(page, false).catch(() => null);
  const doneIndex = events.length;
  return {
    point: saveSlotPoint,
    menu: saveMenu,
    slotStart,
    doneIndex,
    afterState,
    saveSlotClick,
    slotSlice: events.slice(slotStart, doneIndex),
    naturalAction: saveSlotClick.lines.some(line => /\[MOTION-ACTION\].*Current\.cmd\("select\/0"\)/.test(line)),
  };
}

async function returnFromMenu(page, events, t0, tag, outputPath) {
  const startIndex = events.length;
  log(t0, tag, 'press Escape');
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

async function confirmSaveOverwriteIfNeeded(page, events, t0, saveSlotPoint, beforeSnapshot, currentSnapshot, prefix) {
  const beforeDiff = diffSnapshots(beforeSnapshot, currentSnapshot);
  if (changedSaveFileCount(beforeDiff) > 0 || pathExists(currentSnapshot, SLOT_FILE)) {
    return {
      attempted: false,
      reason: changedSaveFileCount(beforeDiff) > 0 ? 'slot click already changed save files' : 'slot file already present after slot click',
      beforeDiff,
      afterDiff: beforeDiff,
      changed: changedSaveFileCount(beforeDiff) > 0,
      snapshot: currentSnapshot,
      attempts: [],
    };
  }

  await saveCanvasPng(page, `/tmp/${prefix}-before-save-confirm.png`);
  const attempts = [];
  const tryAttempt = async (name, action) => {
    const startIndex = events.length;
    log(t0, 'save-confirm', name);
    await action();
    await sleep(1800);
    await syncfs(page, false).catch(() => null);
    const snapshot = await snapshotStorage(page);
    const diff = diffSnapshots(beforeSnapshot, snapshot);
    const slice = events.slice(startIndex);
    const attempt = {
      name,
      diff,
      changed: changedSaveFileCount(diff) > 0 || pathExists(snapshot, SLOT_FILE),
      actionLines: slice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
      fatalLines: slice.map(e => e.text).filter(isFatalLine),
    };
    attempts.push(attempt);
    return { snapshot, attempt };
  };

  let result = await tryAttempt('keyboard ArrowLeft+Enter', async () => {
    await page.keyboard.press('ArrowLeft');
    await sleep(150);
    await page.keyboard.press('Enter');
  });
  if (!result.attempt.changed) {
    await clickEngine(page, saveSlotPoint, events, t0, 'save-confirm-reopen', 900);
    result = await tryAttempt('click left confirm guess', async () => {
      await clickEngine(page, YES_CONFIRM_GUESS, events, t0, 'save-confirm', 900);
    });
  }

  await saveCanvasPng(page, `/tmp/${prefix}-after-save-confirm.png`);
  return {
    attempted: true,
    reason: 'slot click did not write until confirmation',
    beforeDiff,
    afterDiff: diffSnapshots(beforeSnapshot, result.snapshot),
    changed: changedSaveFileCount(diffSnapshots(beforeSnapshot, result.snapshot)) > 0 || pathExists(result.snapshot, SLOT_FILE),
    snapshot: result.snapshot,
    attempts,
  };
}

async function confirmDeleteIfNeeded(page, events, t0, beforeSnapshot, currentSnapshot, prefix) {
  const firstEffect = deleteEffect(beforeSnapshot, currentSnapshot);
  if (firstEffect.changed && !pathExists(currentSnapshot, SLOT_FILE)) {
    return {
      attempted: false,
      reason: 'clear click already deleted slot',
      beforeEffect: firstEffect,
      afterEffect: firstEffect,
      snapshot: currentSnapshot,
      attempts: [],
    };
  }

  await saveCanvasPng(page, `/tmp/${prefix}-before-delete-confirm.png`);
  const attempts = [];
  const tryAttempt = async (name, action) => {
    const startIndex = events.length;
    log(t0, 'delete-confirm', name);
    await action();
    await sleep(2200);
    await syncfs(page, false).catch(() => null);
    const snapshot = await snapshotStorage(page);
    const effect = deleteEffect(beforeSnapshot, snapshot);
    const slice = events.slice(startIndex);
    const attempt = {
      name,
      effect,
      deleted: effect.slotRemoved && !pathExists(snapshot, SLOT_FILE),
      actionLines: slice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
      fatalLines: slice.map(e => e.text).filter(isFatalLine),
    };
    attempts.push(attempt);
    return { snapshot, attempt };
  };

  let result = await tryAttempt('keyboard ArrowLeft+Enter', async () => {
    await page.keyboard.press('ArrowLeft');
    await sleep(150);
    await page.keyboard.press('Enter');
  });
  if (!result.attempt.deleted) {
    result = await tryAttempt('click left confirm guess', async () => {
      await clickEngine(page, YES_CONFIRM_GUESS, events, t0, 'delete-confirm', 900);
    });
  }

  await saveCanvasPng(page, `/tmp/${prefix}-after-delete-confirm.png`);
  return {
    attempted: true,
    reason: 'clear opened confirmation before delete',
    beforeEffect: firstEffect,
    afterEffect: deleteEffect(beforeSnapshot, result.snapshot),
    snapshot: result.snapshot,
    attempts,
  };
}

async function reloadAndPopulate(page) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => globalThis.Module && Module.FS && Module.FS.analyzePath('/libsdl/krkrsdl2').exists, {
    timeout: 45000,
  });
  await syncfs(page, true).catch(() => null);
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
    const saveLayout = await collectLayout(browser, 'SAVE', suiteT0);
    const loadLayout = await collectLayout(browser, 'LOAD', suiteT0);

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
      if (text.includes(TARGET_TEXT) || text.includes(AWAY_TEXT) || isImportantConsole(text)) {
        const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
        console.log(`[+${elapsed}s][clear_readback][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'clear_readback][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?click_trace=1&save_slot_clear_readback=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0, 'enter-save');
    await syncfs(page, true).catch(() => null);
    const beforeSaveSnapshot = await snapshotStorage(page);
    const savedTextState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-clear-before-save.png');

    const save = await saveSlot01(page, events, t0, saveLayout, 'krkr-save-slot-clear-save');
    const afterSaveSlotSnapshot = await snapshotStorage(page);
    const saveConfirm = await confirmSaveOverwriteIfNeeded(
      page,
      events,
      t0,
      save.point,
      beforeSaveSnapshot,
      afterSaveSlotSnapshot,
      'krkr-save-slot-clear-save'
    );
    const afterSaveSnapshot = saveConfirm.snapshot || afterSaveSlotSnapshot;
    const returnAfterSave = await returnFromMenu(
      page,
      events,
      t0,
      'return-save',
      '/tmp/krkr-save-slot-clear-after-save-return.png'
    );

    await reloadAndPopulate(page);
    const reloadAfterSaveSnapshot = await snapshotStorage(page);

    await enterFirstText(page, events, t0, 'enter-clear');
    const beforeClearOpenSnapshot = await snapshotStorage(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-clear-before-clear.png');
    const clearMenu = await openMenu(page, events, t0, LOAD_BUTTON, 'load', 'open-load-clear', '/tmp/krkr-save-slot-clear-open-load-before-clear.png');
    const beforeClearSnapshot = await snapshotStorage(page);
    const clearPoint = pointFromLayout(loadLayout.clear, FALLBACK_SLOT01_CLEAR, 'load_slot01_clear');
    const clearStart = events.length;
    const clearClick = await clickEngine(page, clearPoint, events, t0, 'clear-slot01', 2500);
    await sleep(1800);
    await syncfs(page, false).catch(() => null);
    const afterClearClickSnapshot = await snapshotStorage(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-clear-after-clear-click.png');
    const deleteConfirm = await confirmDeleteIfNeeded(
      page,
      events,
      t0,
      beforeClearSnapshot,
      afterClearClickSnapshot,
      'krkr-save-slot-clear'
    );
    const afterClearSnapshot = deleteConfirm.snapshot || afterClearClickSnapshot;
    const afterClearState = await canvasState(page);
    const clearDoneIndex = events.length;

    await reloadAndPopulate(page);
    const reloadAfterClearSnapshot = await snapshotStorage(page);

    await enterFirstText(page, events, t0, 'enter-after-clear-load');
    const advanceAfterClear = await advanceAwayFromSavedText(page, events, t0);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-clear-before-deleted-load.png');
    const deletedLoadMenu = await openMenu(page, events, t0, LOAD_BUTTON, 'load', 'open-load-after-clear', '/tmp/krkr-save-slot-clear-open-load-after-clear.png');
    const deletedLoadPoint = pointFromLayout(loadLayout.slot, FALLBACK_SLOT01, 'load_deleted_slot01_submit');
    const deletedLoadStart = events.length;
    const deletedLoadClick = await clickEngine(page, deletedLoadPoint, events, t0, 'load-deleted-slot01', 4500);
    await waitUntil(events, deletedLoadStart, e => e.text.includes(TARGET_TEXT), 2500);
    await sleep(1400);
    const afterDeletedLoadState = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-save-slot-clear-after-deleted-load-click.png');
    const afterDeletedLoadSnapshot = await snapshotStorage(page);
    const deletedLoadDoneIndex = events.length;

    const saveDiff = diffSnapshots(beforeSaveSnapshot, afterSaveSnapshot);
    const saveReloadDiff = diffSnapshots(afterSaveSnapshot, reloadAfterSaveSnapshot);
    const clearDiff = diffSnapshots(beforeClearSnapshot, afterClearSnapshot);
    const clearReloadDiff = diffSnapshots(afterClearSnapshot, reloadAfterClearSnapshot);
    const clearSlice = events.slice(clearStart, clearDoneIndex);
    const deletedLoadSlice = events.slice(deletedLoadStart, deletedLoadDoneIndex);
    const deletedLoadTexts = latestTexts(events, deletedLoadStart);
    const clearRemoveAction = clearSlice.some(e => /\[MOTION-ACTION\].*Current\.cmd\("remove\/0"\)/.test(e.text));
    const deletedLoadSelectAction = deletedLoadSlice.some(e => /\[MOTION-ACTION\].*Current\.cmd\("select\/0"\)/.test(e.text));
    const clearEffect = deleteEffect(beforeClearSnapshot, afterClearSnapshot);
    const clearReloadEffect = deleteEffect(beforeClearSnapshot, reloadAfterClearSnapshot);

    summary = {
      survey: 'save_slot_clear_readback',
      ok: false,
      url: SERVER_URL,
      layout: {
        save: saveLayout,
        load: loadLayout,
      },
      points: {
        saveSlot01: save.point,
        clearSlot01: clearPoint,
        deletedLoadSlot01: deletedLoadPoint,
      },
      storage: {
        root: STORAGE_ROOT,
        beforeSave: compactStorage(beforeSaveSnapshot),
        afterSave: compactStorage(afterSaveSnapshot),
        reloadAfterSave: compactStorage(reloadAfterSaveSnapshot),
        beforeClearOpen: compactStorage(beforeClearOpenSnapshot),
        beforeClear: compactStorage(beforeClearSnapshot),
        afterClearClick: compactStorage(afterClearClickSnapshot),
        afterClear: compactStorage(afterClearSnapshot),
        reloadAfterClear: compactStorage(reloadAfterClearSnapshot),
        afterDeletedLoad: compactStorage(afterDeletedLoadSnapshot),
        saveDiff,
        saveReloadDiff,
        clearDiff,
        clearReloadDiff,
        clearEffect,
        clearReloadEffect,
      },
      clicks: {
        saveButton: compactClick(save.menu.buttonClick),
        saveSlot: compactClick(save.saveSlotClick),
        saveConfirm,
        clearLoadButton: compactClick(clearMenu.buttonClick),
        clearButton: compactClick(clearClick),
        deleteConfirm,
        deletedLoadButton: compactClick(deletedLoadMenu.buttonClick),
        deletedLoadSlot: compactClick(deletedLoadClick),
      },
      screenshots: {
        savedText: savedTextState,
        saveOpen: save.menu.openState,
        afterSave: save.afterState,
        afterSaveReturn: returnAfterSave.state,
        clearOpen: clearMenu.openState,
        afterClear: afterClearState,
        afterClearAdvance: advanceAfterClear.after,
        deletedLoadOpen: deletedLoadMenu.openState,
        afterDeletedLoad: afterDeletedLoadState,
      },
      text: {
        target: TARGET_TEXT,
        away: AWAY_TEXT,
        advanceAfterClearTexts: advanceAfterClear.texts,
        deletedLoadTexts,
        deletedLoadReturnedToClearedSave: deletedLoadTexts.some(text => text.includes(TARGET_TEXT)),
        deletedLoadStayedAway: advanceAfterClear.texts.some(text => text.includes(AWAY_TEXT)) &&
          !deletedLoadTexts.some(text => text.includes(TARGET_TEXT)),
      },
      artifacts: {
        beforeSave: '/tmp/krkr-save-slot-clear-before-save.png',
        saveOpen: '/tmp/krkr-save-slot-clear-save-open-save.png',
        afterSave: '/tmp/krkr-save-slot-clear-save-after-save.png',
        beforeSaveConfirm: '/tmp/krkr-save-slot-clear-save-before-save-confirm.png',
        afterSaveConfirm: '/tmp/krkr-save-slot-clear-save-after-save-confirm.png',
        afterSaveReturn: '/tmp/krkr-save-slot-clear-after-save-return.png',
        beforeClear: '/tmp/krkr-save-slot-clear-before-clear.png',
        clearOpen: '/tmp/krkr-save-slot-clear-open-load-before-clear.png',
        afterClearClick: '/tmp/krkr-save-slot-clear-after-clear-click.png',
        beforeDeleteConfirm: '/tmp/krkr-save-slot-clear-before-delete-confirm.png',
        afterDeleteConfirm: '/tmp/krkr-save-slot-clear-after-delete-confirm.png',
        beforeDeletedLoad: '/tmp/krkr-save-slot-clear-before-deleted-load.png',
        deletedLoadOpen: '/tmp/krkr-save-slot-clear-open-load-after-clear.png',
        afterDeletedLoad: '/tmp/krkr-save-slot-clear-after-deleted-load-click.png',
      },
      console: {
        saveActionLines: save.menu.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        saveSlotActionLines: save.slotSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        returnAfterSaveActionLines: returnAfterSave.actionLines,
        clearOpenActionLines: clearMenu.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        clearActionLines: clearSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        deleteConfirmAttempts: deleteConfirm.attempts,
        deletedLoadActionLines: deletedLoadMenu.menuSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        deletedLoadSlotActionLines: deletedLoadSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd/.test(line)),
        fatalLines: events.map(e => e.text).filter(isFatalLine),
      },
      checks: {
        saveQuickMenuDown: save.menu.buttonClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        saveSystemAction: save.menu.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=save\b/.test(e.text)),
        saveSlotClickable: !!saveLayout.slot.selected || save.naturalAction,
        saveSlotNaturalAction: save.naturalAction,
        slotFileExistsAfterSave: pathExists(afterSaveSnapshot, SLOT_FILE),
        slotFilePersistedAfterSaveReload: pathExists(reloadAfterSaveSnapshot, SLOT_FILE),
        returnedFromSave: returnAfterSave.screenshotCaptured && returnAfterSave.fatalLines.length === 0,
        clearLoadQuickMenuDown: clearMenu.buttonClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        clearLoadSystemAction: clearMenu.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text)),
        clearButtonClickable: !!loadLayout.clear.selected || clearClick.lines.some(line => /remove\/0/.test(line)),
        clearButtonNaturalAction: clearRemoveAction,
        deleteConfirmAttempted: deleteConfirm.attempted,
        deleteConfirmedYes: deleteConfirm.attempts.some(attempt => attempt.actionLines.some(line => /\[MOTION-ACTION\].*name=yes\b/.test(line))),
        slotFileRemovedAfterClear: !pathExists(afterClearSnapshot, SLOT_FILE),
        clearModifiedMetadata: COMMON_SAVE_FILES.some(pathname => changedPath(clearDiff, pathname)),
        clearChangedStorage: clearEffect.changed,
        clearPersistedAfterReload: !pathExists(reloadAfterClearSnapshot, SLOT_FILE),
        advancedAwayAfterClear: advanceAfterClear.texts.some(text => text.includes(AWAY_TEXT)),
        deletedLoadQuickMenuDown: deletedLoadMenu.buttonClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        deletedLoadSystemAction: deletedLoadMenu.menuSlice.some(e => /\[SYSTEM-ACTION\].*name=load\b/.test(e.text)),
        deletedLoadNoSelectAction: !deletedLoadSelectAction,
        deletedLoadDidNotReturnClearedSave: !deletedLoadTexts.some(text => text.includes(TARGET_TEXT)),
        deletedLoadKeptSlotMissing: !pathExists(afterDeletedLoadSnapshot, SLOT_FILE),
        clearNoFatal: clearSlice.map(e => e.text).filter(isFatalLine).length === 0,
        deletedLoadNoFatal: deletedLoadSlice.map(e => e.text).filter(isFatalLine).length === 0,
        afterDeletedLoadScreenshotCaptured: afterDeletedLoadState.ok,
      },
      capturedAt: new Date().toISOString(),
    };

    const criticalChecks = {
      saveQuickMenuDown: summary.checks.saveQuickMenuDown,
      saveSystemAction: summary.checks.saveSystemAction,
      saveSlotClickable: summary.checks.saveSlotClickable,
      saveSlotNaturalAction: summary.checks.saveSlotNaturalAction,
      slotFileExistsAfterSave: summary.checks.slotFileExistsAfterSave,
      slotFilePersistedAfterSaveReload: summary.checks.slotFilePersistedAfterSaveReload,
      returnedFromSave: summary.checks.returnedFromSave,
      clearLoadQuickMenuDown: summary.checks.clearLoadQuickMenuDown,
      clearLoadSystemAction: summary.checks.clearLoadSystemAction,
      clearButtonClickable: summary.checks.clearButtonClickable,
      clearButtonNaturalAction: summary.checks.clearButtonNaturalAction,
      deleteConfirmAttempted: summary.checks.deleteConfirmAttempted,
      deleteConfirmedYes: summary.checks.deleteConfirmedYes,
      slotFileRemovedAfterClear: summary.checks.slotFileRemovedAfterClear,
      clearChangedStorage: summary.checks.clearChangedStorage,
      clearPersistedAfterReload: summary.checks.clearPersistedAfterReload,
      advancedAwayAfterClear: summary.checks.advancedAwayAfterClear,
      deletedLoadQuickMenuDown: summary.checks.deletedLoadQuickMenuDown,
      deletedLoadSystemAction: summary.checks.deletedLoadSystemAction,
      deletedLoadNoSelectAction: summary.checks.deletedLoadNoSelectAction,
      deletedLoadDidNotReturnClearedSave: summary.checks.deletedLoadDidNotReturnClearedSave,
      deletedLoadKeptSlotMissing: summary.checks.deletedLoadKeptSlotMissing,
      clearNoFatal: summary.checks.clearNoFatal,
      deletedLoadNoFatal: summary.checks.deletedLoadNoFatal,
      afterDeletedLoadScreenshotCaptured: summary.checks.afterDeletedLoadScreenshotCaptured,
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
    console.error(`[diag] FAIL save slot clear readback checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS save slot clear readback survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
