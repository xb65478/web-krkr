#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-config-write-readback-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const TITLE_START = { x: 1084, y: 443, name: 'bt_start' };
const SYSTEM_BUTTON = { x: 1090, y: 690, name: 'bt_system' };
const FALLBACK_TOGGLE_OFF = { x: 119, y: 278, name: 'config_toggle_off_fallback' };
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const ADVANCE_POINTS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const WATCH_TAGS = ['usedb', 'dbstyle', 'fsres', 'fszoom', 'sqscr', 'curmove', 'stayontop', 'scanim', 'glyphanim'];
const WATCH_KAG_FLAGS = ['allskip', 'enterSkipOnReadedLabel', 'afterskip', 'afterauto'];
const WATCH_SCFLAGS = ['allskip', 'enterSkipOnReadedLabel', 'afterskip', 'afterauto'];
const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const RUN_SCRIPT_PROBE = process.argv.includes('--script-probe');
const RUN_LIVE_MOTION_PROBE = process.argv.includes('--live-motion-probe');
const FORCE_SYNC_BEFORE_RELOAD = process.argv.includes('--force-sync');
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

async function launchBrowser() {
  return puppeteer.launch({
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
  if (/\[TJS-REWRITE\]/.test(text)) return true;
  if (/\[TJS-SNIP\]/.test(text)) return /\[TJS-SNIP\] (?:animkaglayer|affinesourcelayer|motionaffinesourcelayer|conductor|custom|override)\.tjs/.test(text);
  return /\[INPUT-(?:SDL|LAYER)\]|\[MOTION-(?:ACTION|DOWN|FOCUS|CHECK|CANDIDATE)\]|\[SYSTEM-ACTION\]|\[KENV\]|\[KRKR-LAUNCH\]|\[config-read\]|Current\.cmd|SystemArgumentInfo|setSysArgMenuItem|updateSysArgMenuItem|config\.psb|syncfs|IDBFS|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|Member .*does not exist|Cannot convert the variable type/i.test(text);
}

function isFatalLine(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/require layerTreeOwnerInterface interface/i.test(text)) return false;
  if (/Member "tryPropGet" does not exist at anonymous/i.test(text)) return false;
  if (/Member "direcr" does not exist(?: at custom\.tjs\(1164\))?/i.test(text)) return false;
  if (/Cannot convert the variable type \(\(void\) to Object\) at anonymous/i.test(text)) return false;
  return /Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR|\babort\b|\btrap\b|wasm trap/i.test(text);
}

async function engineToPage(page, point) {
  return page.evaluate(({ x, y, name }) => {
    const canvas = document.getElementById('canvas');
    const rect = canvas.getBoundingClientRect();
    const style = getComputedStyle(canvas);
    const paddingLeft = parseFloat(style.paddingLeft) || 0;
    const paddingRight = parseFloat(style.paddingRight) || 0;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const contentWidth = rect.width - paddingLeft - paddingRight;
    const contentHeight = rect.height - paddingTop - paddingBottom;
    return {
      name,
      target: { x, y },
      page: {
        x: rect.left + paddingLeft + x * contentWidth / canvas.width,
        y: rect.top + paddingTop + y * contentHeight / canvas.height,
      },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        contentWidth,
        contentHeight,
        paddingLeft,
        paddingTop,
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

async function clickTitleStart(page, events, t0, tag, timeoutMs = 70000) {
  await waitForTitleReady(page, events);
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt++;
    const state = await queryLiveConfigMotionState(page, `title_start_${attempt}`, {
      attempts: 1,
      expectedCharas: ['TITLE', 'TITLE2', 'TITLE_TRIAL'],
      requireButtons: true,
    }).catch(() => null);
    if (state?.ok && state?.header) {
      log(t0, tag, `title state chara=${state.header.chara} motion=${state.header.motion} buttons=${state.buttons.length}`);
    }
    const result = await clickEngine(page, TITLE_START, events, t0, tag, 450);
    if (result.lines.some(line => /\[MOTION-ACTION\].*\bname=bt_start\b/.test(line))) {
      return result;
    }
    log(t0, tag, `bt_start action not observed attempt=${attempt}; retrying after title lock window`);
    await sleep(900);
  }
  throw new Error('Failed to click title bt_start');
}

async function evalTjs(page, code) {
  return page.evaluate(script => {
    if (!globalThis.Module || typeof Module.evalTJS !== 'function') return 'ERR|missing Module.evalTJS';
    return Module.evalTJS(script);
  }, code);
}

function withTimeout(promise, timeoutMs, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)),
  ]);
}

async function waitForEvalTJS(page, timeoutMs = 45000) {
  await page.waitForFunction(() => !!(globalThis.Module && typeof Module.evalTJS === 'function'), {
    timeout: timeoutMs,
    polling: 500,
  });
}

async function waitForTitleReady(page, events, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      const moduleReady = !!(globalThis.Module && typeof Module.evalTJS === 'function');
      return !!(moduleReady && render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    const titleStable = events.some(e =>
      /\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|visibleRenderBridge rasterized path=title\.psb|Player\.draw loaded layer image: title\.psb|\[GFX-LOAD\].*title\.psb|TVPCreateStream: .*title\.psb|ks=title\.ks lbl=\*wait/i.test(e.text)
    );
    if (ready && titleStable) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
}

async function waitForFs(page, timeoutMs = 45000) {
  await page.waitForFunction(root => {
    try {
      return !!(
        globalThis.Module &&
        Module.FS &&
        Module.FS.analyzePath(root).exists &&
        Module.FS.isDir(Module.FS.stat(root).mode)
      );
    } catch (_) {
      return false;
    }
  }, { timeout: timeoutMs, polling: 500 }, STORAGE_ROOT);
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

async function setMotionDiagTrace(page, enabled) {
  const raw = await evalTjs(page, `(function(){ global.__krkrDiagTraceSlotButtons = ${enabled ? 'true' : 'false'}; return "OK"; })()`)
    .catch(err => `ERR|${err.message || String(err)}`);
  return /^OK\b/.test(String(raw || ''));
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

async function snapshotStorage(page) {
  return page.evaluate(root => {
    const FS = Module.FS;
    const hashBytes = bytes => {
      let hash = 2166136261 >>> 0;
      for (let i = 0; i < bytes.length; i++) {
        hash ^= bytes[i];
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return `0x${hash.toString(16).padStart(8, '0')}`;
    };
    const inspectKsdFields = bytes => {
      const fields = {};
      try {
        const text = new TextDecoder('utf-16le').decode(bytes);
        for (const key of ['allskip', 'enterSkipOnReadedLabel', 'afterskip', 'afterauto']) {
          const m = text.match(new RegExp(`"${key}"\\s*=>\\s*([^,\\]\\r\\n]+)`));
          if (m) fields[key] = m[1].trim();
        }
      } catch (_) {}
      return fields;
    };
    const files = [];
    const walk = dir => {
      let names = [];
      try { names = FS.readdir(dir); } catch (_) { return; }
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
        if (!isDir && st.size <= 2 * 1024 * 1024) {
          try {
            const bytes = FS.readFile(p);
            item.hash = hashBytes(bytes);
            if (/datas[cu]\.ksd$/i.test(p)) item.ksdFields = inspectKsdFields(bytes);
          } catch (err) {
            item.hashError = err.message || String(err);
          }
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
  for (const [pathname, item] of afterMap) {
    const old = beforeMap.get(pathname);
    if (!old) created.push(item);
    else if (old.size !== item.size || old.mtime !== item.mtime || old.hash !== item.hash) {
      modified.push({ before: old, after: item });
    }
  }
  for (const [pathname, item] of beforeMap) {
    if (!afterMap.has(pathname)) removed.push(item);
  }
  return { created, modified, removed };
}

function compactStorage(snapshot) {
  return {
    root: snapshot.root,
    fileCount: snapshot.fileCount,
    dirCount: snapshot.dirCount,
    files: (snapshot.files || []).filter(item =>
      item.type === 'file' &&
      (/\.cfu$|\.kep$|config|env|datas[cu]\.ksd|savecheck|storage-survey/i.test(item.path) ||
        !/data\d{4}\.bmp|data_quick_\d+\.bmp/i.test(item.path))
    ),
  };
}

function changedFilePaths(diff) {
  return [
    ...diff.created.map(item => item.path),
    ...diff.modified.map(item => item.after.path),
    ...diff.removed.map(item => item.path),
  ].sort();
}

function storageContentPersistedAfterReload(storageDiff, reloadStorage) {
  const reloadByPath = new Map((reloadStorage.files || []).map(item => [item.path, item]));
  const changedAfterUi = [
    ...storageDiff.created,
    ...storageDiff.modified.map(item => item.after),
  ].filter(item => item && item.type === 'file');
  if (!changedAfterUi.length) return false;
  return changedAfterUi.every(afterUi => {
    const afterReload = reloadByPath.get(afterUi.path);
    return !!afterReload &&
      afterReload.type === afterUi.type &&
      afterReload.size === afterUi.size &&
      afterReload.hash === afterUi.hash;
  });
}

function systemVariableFieldsPersistedAfterReload(storageDiff, reloadStorage) {
  const reloadByPath = new Map((reloadStorage.files || []).map(item => [item.path, item]));
  const changedAfterUi = [
    ...storageDiff.created,
    ...storageDiff.modified.map(item => item.after),
  ].filter(item => item && item.type === 'file' && /datas[cu]\.ksd$/i.test(item.path));
  const withFields = changedAfterUi.filter(item => item.ksdFields && Object.keys(item.ksdFields).length > 0);
  if (!withFields.length) return false;
  return withFields.every(afterUi => {
    const afterReload = reloadByPath.get(afterUi.path);
    if (!afterReload || afterReload.type !== afterUi.type || !afterReload.ksdFields) return false;
    return Object.entries(afterUi.ksdFields).every(([key, value]) => afterReload.ksdFields[key] === value);
  });
}

function parsePipeTable(raw) {
  const rows = [];
  String(raw || '').split(/\r?\n/).filter(Boolean).forEach(line => {
    const parts = line.split('|');
    const step = parts.shift() || '';
    const values = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq === -1) values[part] = '';
      else values[part.slice(0, eq)] = part.slice(eq + 1);
    }
    rows.push({ step, values, raw: line });
  });
  return rows;
}

function parseNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function motionActionNameRe(name) {
  return new RegExp(`\\[MOTION-ACTION\\].*name=${escapeRegExp(name)}(?:\\s|$)`);
}

function makeConfigLayoutScript() {
  return String.raw`
(function(){
  var lines = [];
  var phase = "init";
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  var prop = function(obj, key) { try { return obj[key]; } catch(e) { return void; } };
  try {
    phase = "link";
    Plugins.link("motionplayer.dll");
    phase = "resource-manager";
    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
    phase = "load";
    rm.load("config.psb");
    phase = "dump";
    var dump = rm.getResourceDump(-1);
    lines.add("layout.header|asset=config.psb|valid=" + asText(prop(dump, "valid")) + "|layoutCount=" + asText(prop(dump, "layoutCount")));
    phase = "layouts";
    for (var i = 0; dump.layouts !== void && i < dump.layouts.count; i++) {
      try {
        var layout = dump.layouts[i];
        lines.add(
          "layout.raw" +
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
        lines.add("layout.error|index=" + i + "|error=" + asText(rowError));
      }
    }
    return "OK config_layout\n" + lines.join("\n");
  } catch(e) {
    return "ERR|phase=" + phase + "|error=" + e;
  }
})()`;
}

function parseLayout(raw) {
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
  return {
    ok: /^OK\b/.test(String(raw || '')),
    header: rows.find(row => row.step === 'layout.header')?.values || null,
    layouts,
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 24).join('\n'),
  };
}

function isUsableRect(item) {
  return [item.left, item.top, item.width, item.height, item.centerX, item.centerY].every(Number.isFinite) &&
    item.width > 3 && item.height > 3 &&
    item.left < 1280 && item.top < 720 &&
    item.left + item.width > 0 && item.top + item.height > 0 &&
    item.centerX >= 0 && item.centerX <= 1280 &&
    item.centerY >= 0 && item.centerY <= 720;
}

function compactLayout(item) {
  if (!item) return null;
  return {
    name: item.name,
    object: item.object,
    motion: item.motion,
    contextObject: item.contextObject,
    contextMotion: item.contextMotion,
    left: item.left,
    top: item.top,
    width: item.width,
    height: item.height,
    centerX: item.centerX,
    centerY: item.centerY,
    drawCount: item.drawCount,
    groupKey: item.groupKey,
  };
}

function compactLiveButton(button) {
  if (!button) return null;
  return {
    index: button.index,
    name: button.name,
    varname: button.varname,
    value: button.value,
    numericValue: button.numericValue,
    max: button.max,
    numericMax: button.numericMax,
    disable: button.disable,
    changeType: button.changeType,
    expType: button.expType,
    valueName: button.valueName,
    setfuncType: button.setfuncType,
    getfuncType: button.getfuncType,
  };
}

const PREFERRED_CONFIG_TOGGLE_GROUPS = [
  // First entries are the user-validated SYSTEM toggles and persist through datasc.ksd.
  'tg_未読スキップ',                 // kag.allskip -> scflags.allskip
  'tg_既読スキップ',                 // kag.enterSkipOnReadedLabel -> scflags.enterSkipOnReadedLabel
  'tg_選択肢後スキップ',             // kag.afterskip -> scflags.afterskip
  'tg_選択肢後オート',               // kag.afterauto -> scflags.afterauto
  // These names come from config.motioninfo and map to Current.sysarg* setters / .cfu.
  'tg_背景アニメ',                  // sysargBgAnim -> -scanim
  'tg_マウスカーソル自動移動',      // sysargCurmove -> -curmove
  'tg_ゲーム画面を常に手前に表示',  // sysargStayontop -> -stayontop
  'tg_画面切り替え',                // sysargSquare -> -sqscr
];
const P1_CONFIG_TOGGLE_GROUPS = new Set([
  'tg_未読スキップ',
  'tg_既読スキップ',
]);
const TEXT_TAB_POINT = { x: 795, y: 23, name: 'bttab_テキスト' };
const TEXT_TAB_ACTION_RE = /\[MOTION-ACTION\].*name=bttab_テキスト(?:\s|$)/;

const CONFIG_TOGGLE_SYSARG_BY_GROUP = new Map([
  ['tg_背景アニメ', 'scanim'],
  ['tg_マウスカーソル自動移動', 'curmove'],
  ['tg_ゲーム画面を常に手前に表示', 'stayontop'],
  ['tg_画面切り替え', 'sqscr'],
]);

const CONFIG_TOGGLE_KAG_FLAG_BY_GROUP = new Map([
  ['tg_未読スキップ', 'allskip'],
  ['tg_既読スキップ', 'enterSkipOnReadedLabel'],
  ['tg_選択肢後スキップ', 'afterskip'],
  ['tg_選択肢後オート', 'afterauto'],
]);

function toggleGroupKey(layout) {
  let name = String(layout.name || '');
  name = name.replace(/^(slot|page)\//i, '');
  name = name.replace(/\/bg\/(?:onarea|offarea)$/i, '');
  name = name.replace(/\/(?:onarea|offarea)$/i, '');
  return name || String(layout.object || '');
}

function parseMotionNumber(value) {
  if (value === undefined || value === null || value === '' || value === 'void') return null;
  const n = Number(String(value));
  return Number.isFinite(n) ? n : null;
}

function normalizeBinaryValue(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'true') return 1;
  if (text === 'false') return 0;
  const numeric = Number(text.replace(/^\+/, ''));
  if (!Number.isFinite(numeric)) return null;
  return numeric !== 0 ? 1 : 0;
}

function runtimeKagValueForGroup(runtimeState, groupKey) {
  const tag = CONFIG_TOGGLE_KAG_FLAG_BY_GROUP.get(groupKey || '');
  if (!tag) return { tag: null, value: undefined, source: null, numeric: null };
  const kagValue = runtimeState?.kag?.[tag];
  if (kagValue !== undefined && kagValue !== 'void' && !/^ERR:/i.test(String(kagValue))) {
    return { tag, value: kagValue, source: 'kag', numeric: normalizeBinaryValue(kagValue) };
  }
  const scValue = runtimeState?.scflags?.[tag];
  if (scValue !== undefined && scValue !== 'void' && !/^ERR:/i.test(String(scValue))) {
    return { tag, value: scValue, source: 'scflags', numeric: normalizeBinaryValue(scValue) };
  }
  return { tag, value: kagValue ?? scValue, source: null, numeric: null };
}

function findLiveButtonForGroup(liveMotionState, groupKey) {
  const buttons = liveMotionState?.buttons || [];
  const keys = new Set([
    groupKey,
    String(groupKey || '').replace(/\/bt$/i, ''),
    String(groupKey || '').replace(/^page\//i, '').replace(/^slot\//i, ''),
  ]);
  return buttons.find(button => keys.has(button.name) && button.disable !== '1') ||
    buttons.find(button => keys.has(button.name)) ||
    null;
}

function buildToggleGroups(layoutInfo, liveMotionState) {
  const candidates = layoutInfo.layouts
    .filter(isUsableRect)
    .filter(item => item.width <= 260 && item.height <= 90)
    .filter(item => /^(CONFIG_SCREEN|CONFIG_TEXT)$/i.test(item.contextObject) || !item.contextObject)
    .filter(item => /^(show|normal|show2|hide)$/i.test(item.contextMotion) || !item.contextMotion)
    .filter(item => /(?:^|\/)(?:onarea|offarea)$/i.test(item.name) || /^(?:onarea|offarea)$/i.test(item.object))
    .filter(item => /^(toggle|select)$/i.test(item.motion) || /\/(?:onarea|offarea)$/i.test(item.name))
    .map(item => ({ ...item, groupKey: toggleGroupKey(item) }))
    .sort((a, b) => a.top - b.top || a.left - b.left || a.name.localeCompare(b.name));

  const groups = [];
  for (const item of candidates) {
    let group = groups.find(existing => existing.key === item.groupKey);
    if (!group) {
      group = { key: item.groupKey, items: [], off: null, on: null, live: null };
      groups.push(group);
    }
    group.items.push(item);
    if (/offarea/i.test(item.name) || /^offarea$/i.test(item.object)) group.off = group.off || item;
    if (/onarea/i.test(item.name) || /^onarea$/i.test(item.object)) group.on = group.on || item;
  }
  for (const group of groups) {
    group.live = findLiveButtonForGroup(liveMotionState, group.key);
  }
  return { candidates, groups };
}

function selectConfigToggle(layoutInfo, liveMotionState, runtimeState = null) {
  const { candidates, groups } = buildToggleGroups(layoutInfo, liveMotionState);
  const p1Groups = groups.filter(group => P1_CONFIG_TOGGLE_GROUPS.has(group.key));
  const groupsForSelection = p1Groups.length ? p1Groups : groups;
  const scoredGroups = groupsForSelection
    .map(group => {
      const runtimeValue = runtimeKagValueForGroup(runtimeState, group.key);
      const state = runtimeValue.numeric !== null ? runtimeValue.numeric : parseMotionNumber(group.live?.value);
      const max = parseMotionNumber(group.live?.max);
      const preferredIndex = PREFERRED_CONFIG_TOGGLE_GROUPS.indexOf(group.key);
      return {
        group,
        state,
        max,
        runtimeValue,
        score: (group.live ? 100 : 0) +
          (state !== null ? 40 : 0) +
          (runtimeValue.numeric !== null ? 80 : 0) +
          (group.off && group.on ? 20 : 0) +
          (max === 1 ? 10 : 0) +
          (group.live?.disable === '1' ? -200 : 0) +
          (preferredIndex >= 0 ? 1000 - preferredIndex : 0),
      };
    })
    .sort((a, b) => b.score - a.score || a.group.items[0].top - b.group.items[0].top || a.group.items[0].left - b.group.items[0].left);

  const selectedInfo =
    scoredGroups.find(item => item.group.live && item.state !== null && item.group.off && item.group.on) ||
    scoredGroups.find(item => item.group.off && item.group.on) ||
    scoredGroups.find(item => item.group.off || item.group.on) ||
    null;
  const selectedGroup = selectedInfo?.group || null;
  let preferredSide = 'on';
  if (selectedInfo?.state !== null && selectedInfo?.state !== undefined) {
    preferredSide = selectedInfo.state <= 0 ? 'on' : 'off';
  } else if (selectedGroup?.on && selectedGroup?.off) {
    const liveName = String(selectedGroup.live?.name || selectedGroup.key || '');
    if (PREFERRED_CONFIG_TOGGLE_GROUPS.includes(liveName) || PREFERRED_CONFIG_TOGGLE_GROUPS.includes(selectedGroup.key)) {
      preferredSide = 'off';
    }
  }
  const selected = selectedGroup ? (selectedGroup[preferredSide] || selectedGroup.on || selectedGroup.off) : null;

  if (!selected) {
    return {
      ok: false,
      point: { ...FALLBACK_TOGGLE_OFF },
      selected: null,
      candidates: candidates.slice(0, 16).map(compactLayout),
      groups: groups.slice(0, 12).map(group => ({
        key: group.key,
        off: compactLayout(group.off),
        on: compactLayout(group.on),
        itemCount: group.items.length,
        live: compactLiveButton(group.live),
      })),
      reason: 'no config toggle layout matched; using fallback point',
      preferredSide,
      liveState: selectedInfo?.state ?? null,
      runtimeValue: selectedInfo?.runtimeValue || null,
    };
  }
  const point = {
    x: Math.round(selected.centerX),
    y: Math.round(selected.centerY),
    name: `config_toggle_${selectedGroup.key}_${preferredSide}`,
  };
  return {
    ok: true,
    point,
    selected: compactLayout(selected),
    selectedGroup: selectedGroup.key,
    selectedLiveButton: compactLiveButton(selectedGroup.live),
    liveState: selectedInfo?.state ?? null,
    liveMax: selectedInfo?.max ?? null,
    runtimeValue: selectedInfo?.runtimeValue || null,
    candidates: candidates.slice(0, 16).map(compactLayout),
    groups: groups.slice(0, 12).map(group => ({
      key: group.key,
      off: compactLayout(group.off),
      on: compactLayout(group.on),
      itemCount: group.items.length,
      live: compactLiveButton(group.live),
    })),
    reason: selectedInfo?.runtimeValue?.numeric !== null
      ? 'selected config toggle layout and clicked the side opposite to current kag/scflags value'
      : selectedGroup.live
      ? 'selected live config toggle layout and clicked the side opposite to current state when safely observable'
      : 'selected config toggle layout without live state; defaulted to preferred side',
    preferredSide,
  };
}

async function collectConfigLayout(browser, t0) {
  let last = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    try {
      log(t0, 'layout', `collect config.psb attempt=${attempt}`);
      await page.goto(`${SERVER_URL}?loglevel=2&layout_survey=config_write_${attempt}_${Date.now()}`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await waitForEvalTJS(page, 30000);
      await sleep(1200);
      const raw = await withTimeout(evalTjs(page, makeConfigLayoutScript()), 12000, 'config layout eval');
      const parsed = parseLayout(raw);
      last = { ...parsed, raw };
      if (parsed.ok && parsed.layouts.length > 0) {
        log(t0, 'layout', `config layout ok rows=${parsed.layouts.length}`);
        return last;
      }
    } catch (err) {
      last = {
        ok: false,
        header: null,
        layouts: [],
        rawPreview: `ERR layout attempt ${attempt}: ${err.message || String(err)}`,
        raw: `ERR|attempt=${attempt}|error=${err.message || String(err)}`,
      };
      log(t0, 'layout', `config layout attempt=${attempt} failed: ${err.message || String(err)}`);
    } finally {
      if (!HEADED) await page.close();
    }
    await sleep(600);
  }
  return last || { ok: false, header: null, layouts: [], rawPreview: 'no layout result', raw: '' };
}

function makeRuntimeStateScript(label) {
  const tagsLiteral = '[' + WATCH_TAGS.map(tag => JSON.stringify(tag)).join(',') + ']';
  const kagFlagsLiteral = '[' + WATCH_KAG_FLAGS.map(tag => JSON.stringify(tag)).join(',') + ']';
  const scflagsLiteral = '[' + WATCH_SCFLAGS.map(tag => JSON.stringify(tag)).join(',') + ']';
  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  try {
    var scripts = void;
    try { scripts = Scripts; } catch(noScripts) { return "WAIT config_state|label=` + label + String.raw`|reason=no-Scripts"; }
    try { scripts.tryPropGet; } catch(noTryPropGet) { return "WAIT config_state|label=` + label + String.raw`|reason=no-tryPropGet"; }
    var sys = void;
    var sysInfo = void;
    var setSysArg = void;
    var updateSysArg = void;
    var kg = void;
    var sc = void;
    var sf = void;
    try { sys = scripts.tryPropGet(global, "System", void); } catch(esys) { sys = void; }
    try { sysInfo = scripts.tryPropGet(global, "SystemArgumentInfo", void); } catch(einfo) { sysInfo = void; }
    try { setSysArg = scripts.tryPropGet(global, "setSysArgMenuItem", void); } catch(eset) { setSysArg = void; }
    try { updateSysArg = scripts.tryPropGet(global, "updateSysArgMenuItem", void); } catch(eupdate) { updateSysArg = void; }
    try { kg = scripts.tryPropGet(global, "kag", void); } catch(ekag) { kg = void; }
    try { sc = kg !== void && (typeof kg) == "Object" ? scripts.tryPropGet(kg, "scflags", void) : void; } catch(esc) { sc = void; }
    try { sf = kg !== void && (typeof kg) == "Object" ? scripts.tryPropGet(kg, "sflags", void) : void; } catch(esf) { sf = void; }
    lines.add(
      "state.header|label=` + label + String.raw`" +
      "|typeofSystem=" + (sys === void ? "undefined" : typeof sys) +
      "|typeofSystemArgumentInfo=" + (sysInfo === void ? "undefined" : typeof sysInfo) +
      "|typeofSetSysArgMenuItem=" + (setSysArg === void ? "undefined" : typeof setSysArg) +
      "|typeofUpdateSysArgMenuItem=" + (updateSysArg === void ? "undefined" : typeof updateSysArg) +
      "|typeofKag=" + (kg === void ? "undefined" : typeof kg) +
      "|typeofScflags=" + (sc === void ? "undefined" : typeof sc) +
      "|typeofSflags=" + (sf === void ? "undefined" : typeof sf)
    );
    var tags = ` + tagsLiteral + String.raw`;
    for (var i = 0; i < tags.count; i++) {
      var tag = tags[i];
      var value = "ERR";
      try {
        var getArgument = void;
        try {
          if (sys !== void && (typeof sys) == "Object") getArgument = scripts.tryPropGet(sys, "getArgument", void);
        } catch(eget) {
          getArgument = void;
        }
        if ((typeof getArgument) == "Object") {
          var v = sys.getArgument("-" + tag);
          value = (v === void) ? "void" : ("" + v);
        } else {
          value = "ERR:missing System.getArgument";
        }
      } catch(ea) {
        value = "ERR:" + ea.message;
      }
      var hasInfo = "0";
      var infoType = "void";
      var infoMenu = "void";
      var infoGroup = "void";
      try {
        var info = void;
        try {
          if (sysInfo !== void && (typeof sysInfo) == "Object") info = scripts.tryPropGet(sysInfo, tag, void);
        } catch(einfoGet) {
          info = void;
        }
        if (info !== void) {
          hasInfo = "1";
          var rawType = void;
          var rawMenu = void;
          var rawGroup = void;
          try { rawType = scripts.tryPropGet(info, "type", void); } catch(etype) { rawType = void; }
          try { rawMenu = scripts.tryPropGet(info, "menu", void); } catch(emenu) { rawMenu = void; }
          try { rawGroup = scripts.tryPropGet(info, "group", void); } catch(egroup) { rawGroup = void; }
          if (rawType !== void) infoType = "" + rawType;
          if (rawMenu !== void) infoMenu = "" + rawMenu;
          if (rawGroup !== void) infoGroup = "" + rawGroup;
        }
      } catch(ei) {
        hasInfo = "ERR:" + ei.message;
      }
      lines.add("arg|tag=" + tag + "|value=" + value + "|info=" + hasInfo + "|type=" + infoType + "|menu=" + infoMenu + "|group=" + infoGroup);
    }
    var kagFlags = ` + kagFlagsLiteral + String.raw`;
    for (var ki = 0; ki < kagFlags.count; ki++) {
      var ktag = kagFlags[ki];
      var kval = "void";
      try {
        if (kg !== void && (typeof kg) == "Object") kval = asText(scripts.tryPropGet(kg, ktag, void));
      } catch(ekv) {
        kval = "ERR:" + ekv.message;
      }
      lines.add("kag|tag=" + ktag + "|value=" + kval);
    }
    var scFlags = ` + scflagsLiteral + String.raw`;
    for (var si = 0; si < scFlags.count; si++) {
      var stag = scFlags[si];
      var sval = "void";
      try {
        if (sc !== void && (typeof sc) == "Object") sval = asText(scripts.tryPropGet(sc, stag, void));
      } catch(escv) {
        sval = "ERR:" + escv.message;
      }
      lines.add("scflag|tag=" + stag + "|value=" + sval);
    }
    return "OK config_state\n" + lines.join("\n");
  } catch(e) {
    return "ERR|label=` + label + String.raw`|error=" + e.message + "|" + e;
  }
})()`;
}

function runtimeStateFromRaw(raw) {
  const rows = parsePipeTable(raw);
  const args = {};
  const kag = {};
  const scflags = {};
  for (const row of rows) {
    if (row.step === 'arg' && row.values.tag) args[row.values.tag] = row.values.value;
    if (row.step === 'kag' && row.values.tag) kag[row.values.tag] = row.values.value;
    if (row.step === 'scflag' && row.values.tag) scflags[row.values.tag] = row.values.value;
  }
  return {
    ok: /^OK\b/.test(String(raw || '')),
    wait: /^WAIT\b/.test(String(raw || '')),
    header: rows.find(row => row.step === 'state.header')?.values || null,
    args,
    kag,
    scflags,
    rows,
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 40).join('\n'),
  };
}

async function queryRuntimeState(page, label, options = {}) {
  let last = null;
  const attempts = options.attempts || 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const raw = await evalTjs(page, makeRuntimeStateScript(label)).catch(err => `ERR|${err.message || String(err)}`);
    last = runtimeStateFromRaw(raw);
    const runtimeReady = last.ok && last.header && last.header.typeofKag !== 'undefined';
    const expectedArgReady = !options.expectedArg ||
      options.expectedValue === undefined ||
      last.args?.[options.expectedArg] === options.expectedValue;
    const expectedKagReady = !options.expectedKag ||
      options.expectedKagValue === undefined ||
      last.kag?.[options.expectedKag] === options.expectedKagValue ||
      last.scflags?.[options.expectedKag] === options.expectedKagValue;
    if (runtimeReady && expectedArgReady && expectedKagReady) return last;
    await sleep(500);
  }
  return last;
}

function makeLiveConfigMotionStateScript(label) {
  return String.raw`
(function(){
  var lines = [];
  try {
    var scripts = void;
    try { scripts = Scripts; } catch(noScripts) { return "WAIT config_motion_state|label=` + label + String.raw`|reason=no-Scripts"; }
    try { scripts.tryPropGet; } catch(noTryPropGet) { return "WAIT config_motion_state|label=` + label + String.raw`|reason=no-tryPropGet"; }
    var kg = void;
    var cur = void;
    try { kg = scripts.tryPropGet(global, "kag", void); } catch(ekg) { kg = void; }
    try {
      if (kg !== void && (typeof kg) == "Object") cur = scripts.tryPropGet(kg, "current", void);
    } catch(ecur) {
      cur = void;
    }
    var currentChara = "void";
    var currentMotion = "void";
    var buttons = [];
    try {
      var mp = void;
      try {
        if (cur !== void && (typeof cur) == "Object") mp = scripts.tryPropGet(cur, "mplayer", void);
      } catch(empGet) {
        mp = void;
      }
      if (mp !== void) {
        var rawChara = void;
        var rawMotion = void;
        try { rawChara = scripts.tryPropGet(mp, "chara", void); } catch(echara) { rawChara = void; }
        try { rawMotion = scripts.tryPropGet(mp, "motion", void); } catch(emotion) { rawMotion = void; }
        if (rawChara !== void) currentChara = "" + rawChara;
        if (rawMotion !== void) currentMotion = "" + rawMotion;
      }
    } catch(ecm) {
      currentChara = "ERR:" + (ecm !== void ? ecm.message : "unknown");
    }
    try {
      if (cur !== void && (typeof cur) == "Object") {
        var rawButtons = scripts.tryPropGet(cur, "_motionButtons", void);
        if (rawButtons !== void) buttons = rawButtons;
      }
    } catch(eb) {
      lines.add("motion.error|phase=buttons|error=" + (eb !== void ? "" + eb.message : "unknown"));
    }
    var buttonCount = 0;
    try {
      if (buttons !== void && (typeof buttons) == "Object") {
        var rawCount = scripts.tryPropGet(buttons, "count", 0);
        if (rawCount !== void) buttonCount = rawCount;
      }
    } catch(ecount) {
      buttonCount = 0;
    }
    lines.add("motion.header|label=` + label + String.raw`|chara=" + currentChara + "|motion=" + currentMotion + "|count=" + (buttonCount === void ? "void" : "" + buttonCount));
    for (var i = 0; buttons !== void && i < buttonCount; i++) {
      var button = buttons[i];
      if (button === void) continue;
      try {
        var varname = "void";
        var rawVarname = void;
        try { rawVarname = scripts.tryPropGet(button, "varname", void); } catch(evarname) { rawVarname = void; }
        if (rawVarname !== void) varname = "" + rawVarname;
        var value = "void";
        var rawValue = void;
        var rawState = void;
        var rawNamedValue = void;
        try { rawValue = scripts.tryPropGet(button, "value", void); } catch(evalue) { rawValue = void; }
        try { rawState = scripts.tryPropGet(button, "state", void); } catch(estate) { rawState = void; }
        try {
          if (varname != "void") rawNamedValue = scripts.tryPropGet(button, varname, void);
        } catch(enamed) {
          rawNamedValue = void;
        }
        if (rawValue !== void) value = "" + rawValue;
        else if (rawState !== void) value = "" + rawState;
        else if (rawNamedValue !== void) value = "" + rawNamedValue;
        var max = "void";
        var rawMax = void;
        var rawDisable = void;
        var rawChange = void;
        var rawExp = void;
        try { rawMax = scripts.tryPropGet(button, "max", void); } catch(emax) { rawMax = void; }
        try { rawDisable = scripts.tryPropGet(button, "disable", void); } catch(edisable) { rawDisable = void; }
        try { rawChange = scripts.tryPropGet(button, "change", void); } catch(echange) { rawChange = void; }
        try { rawExp = scripts.tryPropGet(button, "exp", void); } catch(eexp) { rawExp = void; }
        if (rawMax !== void) max = "" + rawMax;
        var disable = rawDisable !== void ? ("" + rawDisable) : "void";
        var changeType = rawChange === void ? "void" : typeof rawChange;
        var expType = rawExp === void ? "void" : typeof rawExp;
        var valueName = "void";
        var setfuncType = "void";
        var getfuncType = "void";
        try {
          var vi = void;
          try { vi = scripts.tryPropGet(button, "valueInfo", void); } catch(eviGet) { vi = void; }
          if (vi !== void) {
            var rawValueName = void;
            var rawSetFunc = void;
            var rawGetFunc = void;
            try { rawValueName = scripts.tryPropGet(vi, "valuename", void); } catch(evname) { rawValueName = void; }
            try { rawSetFunc = scripts.tryPropGet(vi, "setfunc", void); } catch(esetfunc) { rawSetFunc = void; }
            try { rawGetFunc = scripts.tryPropGet(vi, "getfunc", void); } catch(egetfunc) { rawGetFunc = void; }
            if (rawValueName !== void) valueName = "" + rawValueName;
            setfuncType = rawSetFunc === void ? "void" : typeof rawSetFunc;
            getfuncType = rawGetFunc === void ? "void" : typeof rawGetFunc;
          }
        } catch(evi) {}
        var rawName = void;
        try { rawName = scripts.tryPropGet(button, "name", void); } catch(ename) { rawName = void; }
        lines.add(
          "motion.button" +
          "|index=" + i +
          "|name=" + (rawName === void ? "void" : "" + rawName) +
          "|class=" + (typeof button) +
          "|varname=" + varname +
          "|value=" + value +
          "|max=" + max +
          "|disable=" + disable +
          "|changeType=" + changeType +
          "|expType=" + expType +
          "|valueName=" + valueName +
          "|setfuncType=" + setfuncType +
          "|getfuncType=" + getfuncType
        );
      } catch(ei) {
        lines.add("motion.error|phase=row|index=" + i + "|error=" + (ei !== void ? "" + ei.message : "unknown"));
      }
    }
    return "OK config_motion_state\n" + lines.join("\n");
  } catch(e) {
    return "ERR|label=` + label + String.raw`|error=" + (e !== void && e.message !== void ? "" + e.message : "unknown") + "|" + (e === void ? "void" : "" + e);
  }
})()`;
}

function liveConfigMotionStateFromRaw(raw) {
  const rows = parsePipeTable(raw);
  const buttons = rows
    .filter(row => row.step === 'motion.button')
    .map(row => {
      const v = row.values;
      return {
        index: parseNumber(v.index),
        name: v.name || '',
        className: v.class || '',
        varname: v.varname || '',
        value: v.value || 'void',
        numericValue: parseMotionNumber(v.value),
        max: v.max || 'void',
        numericMax: parseMotionNumber(v.max),
        disable: v.disable || 'void',
        changeType: v.changeType || 'void',
        expType: v.expType || 'void',
        valueName: v.valueName || 'void',
        setfuncType: v.setfuncType || 'void',
        getfuncType: v.getfuncType || 'void',
        raw: row.raw,
      };
    });
  return {
    ok: /^OK\b/.test(String(raw || '')),
    wait: /^WAIT\b/.test(String(raw || '')),
    header: rows.find(row => row.step === 'motion.header')?.values || null,
    buttons,
    rows,
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 40).join('\n'),
  };
}

async function queryLiveConfigMotionState(page, label, options = {}) {
  let last = null;
  const attempts = options.attempts || 3;
  const expectedCharas = options.expectedCharas || ['CONFIG_SCREEN'];
  const allowedMotions = options.allowedMotions || null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const raw = await evalTjs(page, makeLiveConfigMotionStateScript(label)).catch(err => `ERR|${err.message || String(err)}`);
    last = liveConfigMotionStateFromRaw(raw);
    const motionReady = !allowedMotions || allowedMotions.includes(last.header?.motion || '');
    if (
      last.ok &&
      last.header &&
      expectedCharas.includes(last.header.chara) &&
      motionReady &&
      (!options.requireButtons || (last.buttons || []).length > 0)
    ) return last;
    await sleep(350);
  }
  return last;
}

async function waitForConfigMotionState(page, label, expectedCharas, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  const allowedMotions = expectedCharas.includes('CONFIG_TEXT')
    ? ['show', 'show2', 'normal']
    : ['show', 'show2', 'normal'];
  while (Date.now() < deadline) {
    last = await queryLiveConfigMotionState(page, label, {
      attempts: 1,
      expectedCharas,
      allowedMotions,
      requireButtons: true,
    });
    if (
      last.ok &&
      last.header &&
      expectedCharas.includes(last.header.chara) &&
      allowedMotions.includes(last.header.motion || '') &&
      (last.buttons || []).length > 0
    ) {
      return last;
    }
    await sleep(350);
  }
  return last;
}

async function clickConfigTextTab(page, events, t0) {
  let last = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const current = await queryLiveConfigMotionState(page, 'text_tab_precheck', {
      attempts: 1,
      expectedCharas: ['CONFIG_TEXT'],
      allowedMotions: ['show', 'show2', 'normal'],
      requireButtons: true,
    });
    if (current?.ok && current?.header?.chara === 'CONFIG_TEXT' && (current.buttons || []).length > 0) {
      return { mapped: null, sdl: [], layers: [], lines: ['already CONFIG_TEXT'] };
    }
    const start = events.length;
    last = await clickEngine(page, TEXT_TAB_POINT, events, t0, 'tab', 700);
    const action = last.lines.some(line => TEXT_TAB_ACTION_RE.test(line)) ||
      !!(await waitUntil(events, start, e => TEXT_TAB_ACTION_RE.test(e.text), 1800));
    const state = action
      ? await waitForConfigMotionState(page, 'after_text_tab', ['CONFIG_TEXT'], 8000)
      : null;
    if (action && state?.ok && state?.header?.chara === 'CONFIG_TEXT') {
      return last;
    }
    log(t0, 'tab', `bttab_テキスト action/CONFIG_TEXT not ready attempt=${attempt}; retrying`);
    await sleep(900);
  }
  throw new Error('Failed to switch SYSTEM config page to CONFIG_TEXT');
}

async function clickConfigToggleWithRetry(page, point, expectedName, events, t0) {
  const actionRe = motionActionNameRe(expectedName);
  let last = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    await waitForConfigMotionState(page, `toggle_precheck_${attempt}`, ['CONFIG_TEXT'], 8000);
    const start = events.length;
    last = await clickEngine(page, point, events, t0, 'toggle', 900);
    const action = last.lines.some(line => actionRe.test(line)) ||
      !!(await waitUntil(events, start, e => actionRe.test(e.text), 1800));
    if (action) return last;
    log(t0, 'toggle', `${expectedName} action not observed attempt=${attempt}; retrying after config lock window`);
    await sleep(900);
  }
  return last;
}

function makeScriptProbeScript() {
  return String.raw`
(function(){
  var lines = [];
  try {
    var scripts = void;
    try { scripts = Scripts; } catch(noScripts) { return "WAIT config_script_probe|reason=no-Scripts"; }
    try { scripts.tryPropGet; } catch(noTryPropGet) { return "WAIT config_script_probe|reason=no-tryPropGet"; }
    var sys = scripts.tryPropGet(global, "System", void);
    var setItem = scripts.tryPropGet(global, "setSysArgMenuItem", void);
    if (sys === void || (typeof sys) != "Object") return "WAIT config_script_probe|reason=no-System";
    if (setItem === void || (typeof setItem) != "Object") return "WAIT config_script_probe|reason=no-setSysArgMenuItem";
    var oldValue = "void";
    var oldRaw = System.getArgument("-usedb");
    if (oldRaw !== void) oldValue = "" + oldRaw;
    var nextValue = (oldValue == "yes") ? "no" : "yes";
    lines.add("script.before|tag=usedb|value=" + oldValue);
    try {
      setSysArgMenuItem("usedb", nextValue);
      lines.add("script.set|ok=1|tag=usedb|value=" + nextValue);
    } catch(es) {
      lines.add("script.set|ok=0|error=" + es.message);
    }
    var afterValue = "void";
    var afterRaw = System.getArgument("-usedb");
    if (afterRaw !== void) afterValue = "" + afterRaw;
    lines.add("script.after|tag=usedb|value=" + afterValue);
    try {
      if (oldValue != "void") setSysArgMenuItem("usedb", oldValue);
      lines.add("script.restore|ok=1|tag=usedb|value=" + oldValue);
    } catch(er) {
      lines.add("script.restore|ok=0|error=" + er.message);
    }
    return "OK config_script_probe\n" + lines.join("\n");
  } catch(e) {
    return "ERR|error=" + e.message + "|" + e;
  }
})()`;
}

async function enterFirstText(page, events, t0, tag) {
  let foundTarget = false;
  let sawClickWait = false;

  await clickTitleStart(page, events, t0, tag);
  const enterDeadline = Date.now() + 30000;
  while (!sawClickWait && !foundTarget && Date.now() < enterDeadline) {
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    sawClickWait = /click_wait\.asd/.test(text);
    await sleep(250);
  }
  log(t0, tag, `post-title sawClickWait=${sawClickWait} foundTarget=${foundTarget}`);
  if (sawClickWait && !foundTarget) {
    await sleep(600);
  }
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

function compactClick(result) {
  return {
    page: {
      x: Number(result.mapped.page.x.toFixed(2)),
      y: Number(result.mapped.page.y.toFixed(2)),
    },
    sdl: result.sdl.map(e => ({ phase: e.phase, rawX: e.rawX, rawY: e.rawY, drawX: e.drawX, drawY: e.drawY })),
    layers: result.layers.map(e => ({ phase: e.phase, x: e.x, y: e.y, hit: e.hit, name: e.name, capture: e.capture })),
    actionLines: result.lines.filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|Current\.cmd|setSysArgMenuItem/.test(line)),
    fatalLines: result.lines.filter(isFatalLine),
    textLines: result.lines.map(parseKenvText).filter(Boolean),
  };
}

function argsChanged(before, after) {
  const changed = [];
  for (const tag of WATCH_TAGS) {
    const oldValue = before?.args?.[tag];
    const newValue = after?.args?.[tag];
    if (oldValue !== undefined && newValue !== undefined && oldValue !== newValue) {
      changed.push({ tag, before: oldValue, after: newValue });
    }
  }
  return changed;
}

function argsPersisted(afterUi, afterReload) {
  const persisted = [];
  for (const tag of WATCH_TAGS) {
    const value = afterUi?.args?.[tag];
    if (value !== undefined && afterReload?.args?.[tag] === value) {
      persisted.push({ tag, value });
    }
  }
  return persisted;
}

function changedArgForToggle(toggleSelection, changedArgs) {
  const tag = CONFIG_TOGGLE_SYSARG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
  if (!tag) return null;
  return changedArgs.find(item => item.tag === tag) || null;
}

function reloadArgChangeForToggle(toggleSelection, beforeState, reloadState) {
  const tag = CONFIG_TOGGLE_SYSARG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
  if (!tag) return null;
  const before = beforeState?.args?.[tag];
  const after = reloadState?.args?.[tag];
  if (before === undefined || after === undefined || before === after) return null;
  return { tag, before, after };
}

function selectedArgPersistedAfterReload(selectedSysArgChange, reloadState) {
  if (!selectedSysArgChange?.tag) return false;
  return reloadState?.args?.[selectedSysArgChange.tag] === selectedSysArgChange.after;
}

function kagFlagsChanged(before, after) {
  const changed = [];
  for (const tag of WATCH_KAG_FLAGS) {
    const oldValue = before?.kag?.[tag];
    const newValue = after?.kag?.[tag];
    if (oldValue !== undefined && newValue !== undefined && oldValue !== newValue) {
      changed.push({ tag, before: oldValue, after: newValue, source: 'kag' });
    }
  }
  return changed;
}

function scflagsChanged(before, after) {
  const changed = [];
  for (const tag of WATCH_SCFLAGS) {
    const oldValue = before?.scflags?.[tag];
    const newValue = after?.scflags?.[tag];
    if (oldValue !== undefined && newValue !== undefined && oldValue !== newValue) {
      changed.push({ tag, before: oldValue, after: newValue, source: 'scflags' });
    }
  }
  return changed;
}

function selectedKagFlagChangeForToggle(toggleSelection, beforeState, afterState) {
  const tag = CONFIG_TOGGLE_KAG_FLAG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
  if (!tag) return null;
  const before = beforeState?.kag?.[tag];
  const after = afterState?.kag?.[tag];
  if (before === undefined || after === undefined || before === after) return null;
  return { tag, before, after, source: 'kag' };
}

function selectedScflagChangeForToggle(toggleSelection, beforeState, afterState) {
  const tag = CONFIG_TOGGLE_KAG_FLAG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
  if (!tag) return null;
  const before = beforeState?.scflags?.[tag];
  const after = afterState?.scflags?.[tag];
  if (before === undefined || after === undefined || before === after) return null;
  return { tag, before, after, source: 'scflags' };
}

function didSelectedKagFlagPersistAfterReload(selectedChange, reloadState) {
  if (!selectedChange?.tag) return false;
  return reloadState?.kag?.[selectedChange.tag] === selectedChange.after ||
    reloadState?.scflags?.[selectedChange.tag] === selectedChange.after;
}

(async () => {
  const suiteT0 = Date.now();
  const server = await ensureServer();
  let browser = await launchBrowser();

  let summary = null;
  try {
    const layoutInfo = await collectConfigLayout(browser, suiteT0);
    if (!HEADED) {
      await browser.close();
      browser = await launchBrowser();
    }
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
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
        console.log(`[+${elapsed}s][config_write][${msg.type()}] ${text}`);
      }
    });
    page.on('pageerror', err => {
      const text = `[PAGE_ERROR] ${err.message}`;
      events.push({ time: Date.now(), type: 'pageerror', text });
      log(suiteT0, 'config_write][PAGE_ERROR', err.message);
    });

    await page.goto(`${SERVER_URL}?loglevel=2&click_trace=1&config_write_readback=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForEvalTJS(page, 45000);
    await waitForFs(page, 45000);
    await enterFirstText(page, events, suiteT0, 'enter');
    await syncfs(page, true).catch(() => null);

    const beforeState = await queryRuntimeState(page, 'before_ui');
    const beforeCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-config-write-before-system.png');
    await setMotionDiagTrace(page, true).catch(() => false);

    const openStart = events.length;
    const systemClick = await clickEngine(page, SYSTEM_BUTTON, events, suiteT0, 'system', 500);
    await waitUntil(events, openStart, e => /\[SYSTEM-ACTION\].*name=option\b/.test(e.text), 4000);
    await waitForConfigMotionState(page, 'after_system_open', ['CONFIG_SCREEN'], 10000);
    const openCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-config-write-open-system.png');

    const tabStart = events.length;
    const textTabClick = await clickConfigTextTab(page, events, suiteT0);
    const textTabState = await waitForConfigMotionState(page, 'before_toggle_text_page', ['CONFIG_TEXT'], 10000);

    const beforeMotionState = RUN_LIVE_MOTION_PROBE
      ? await queryLiveConfigMotionState(page, 'before_toggle', {
          attempts: 6,
          expectedCharas: ['CONFIG_TEXT'],
          requireButtons: true,
        })
      : {
          skipped: true,
          ok: false,
          header: null,
          buttons: [],
          rows: [],
          rawPreview: 'skipped; pass --live-motion-probe to inspect live _motionButtons',
        };
    const toggleSelection = selectConfigToggle(layoutInfo, beforeMotionState, beforeState);
    const beforeStorage = await snapshotStorage(page);
    if (!toggleSelection.ok || !P1_CONFIG_TOGGLE_GROUPS.has(toggleSelection.selectedGroup)) {
      throw new Error(`P1.5 expected a text-page kag/scflags toggle, got ${toggleSelection.selectedGroup || 'none'}`);
    }
    const uiStart = events.length;
    const toggleClick = await clickConfigToggleWithRetry(
      page,
      toggleSelection.point,
      toggleSelection.selectedGroup,
      events,
      suiteT0
    );
    await waitUntil(events, uiStart, e => /\[MOTION-ACTION\]/.test(e.text), 2500);
    await sleep(1200);
    const afterUiState = await queryRuntimeState(page, 'after_ui');
    const afterMotionState = RUN_LIVE_MOTION_PROBE
      ? await queryLiveConfigMotionState(page, 'after_toggle', {
          attempts: 6,
          expectedCharas: ['CONFIG_TEXT'],
          requireButtons: true,
        })
      : {
          skipped: true,
          ok: false,
          header: null,
          buttons: [],
          rows: [],
          rawPreview: 'skipped; pass --live-motion-probe to inspect live _motionButtons',
        };
    const afterUiCanvas = await canvasState(page);
    await saveCanvasPng(page, '/tmp/krkr-config-write-after-toggle.png');
    if (FORCE_SYNC_BEFORE_RELOAD) {
      await syncfs(page, false).catch(() => null);
    }
    const afterUiStorage = await snapshotStorage(page);
    const changedArgs = argsChanged(beforeState, afterUiState);
    const selectedSysArgChange = changedArgForToggle(toggleSelection, changedArgs);

    const uiDoneIndex = events.length;
    await page.keyboard.press('Escape').catch(() => null);
    await sleep(800);

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForEvalTJS(page, 45000);
    await waitForFs(page, 45000);
    await syncfs(page, true).catch(() => null);
    await sleep(800);
    const expectedReloadTag = CONFIG_TOGGLE_SYSARG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
    const expectedReloadValue = expectedReloadTag
      ? changedArgs.find(item => item.tag === expectedReloadTag)?.after
      : undefined;
    const expectedReloadKagTag = CONFIG_TOGGLE_KAG_FLAG_BY_GROUP.get(toggleSelection?.selectedGroup || '');
    const expectedReloadKagValue = expectedReloadKagTag
      ? (selectedKagFlagChangeForToggle(toggleSelection, beforeState, afterUiState)?.after ||
          selectedScflagChangeForToggle(toggleSelection, beforeState, afterUiState)?.after)
      : undefined;
    const reloadState = await queryRuntimeState(page, 'after_reload', {
      attempts: 8,
      expectedArg: expectedReloadTag,
      expectedValue: expectedReloadValue,
      expectedKag: expectedReloadKagTag,
      expectedKagValue: expectedReloadKagValue,
    });
    const reloadStorage = await snapshotStorage(page);

    let scriptProbe = { skipped: true, reason: 'pass --script-probe to exercise setSysArgMenuItem directly; not counted as UI write' };
    if (RUN_SCRIPT_PROBE) {
      const beforeScriptStorage = await snapshotStorage(page);
      const raw = await evalTjs(page, makeScriptProbeScript()).catch(err => `ERR|${err.message || String(err)}`);
      await syncfs(page, false).catch(() => null);
      const afterScriptStorage = await snapshotStorage(page);
      scriptProbe = {
        skipped: false,
        ok: /^OK\b/.test(String(raw || '')),
        raw,
        rows: parsePipeTable(raw),
        storageDiff: diffSnapshots(beforeScriptStorage, afterScriptStorage),
      };
    }

    const openSlice = events.slice(openStart, tabStart);
    const tabSlice = events.slice(tabStart, uiStart);
    const uiSlice = events.slice(uiStart, uiDoneIndex);
    const storageDiff = diffSnapshots(beforeStorage, afterUiStorage);
    const reloadDiffFromBefore = diffSnapshots(beforeStorage, reloadStorage);
    const storagePersistedAfterReload = storageContentPersistedAfterReload(storageDiff, reloadStorage);
    const systemVariableFieldsPersisted = systemVariableFieldsPersistedAfterReload(storageDiff, reloadStorage);
    const persistedArgs = argsPersisted(afterUiState, reloadState);
    const changedKagFlags = kagFlagsChanged(beforeState, afterUiState);
    const changedScflags = scflagsChanged(beforeState, afterUiState);
    const beforeButton = beforeMotionState?.buttons?.find(button => button.name === toggleSelection.selectedGroup) || null;
    const afterButton = afterMotionState?.buttons?.find(button => button.name === toggleSelection.selectedGroup) || null;
    const motionChanged = beforeButton && afterButton && beforeButton.value !== afterButton.value;
    const selectedReloadArgChange = reloadArgChangeForToggle(toggleSelection, beforeState, reloadState);
    const selectedSysArgPersistedAfterReload =
      selectedArgPersistedAfterReload(selectedSysArgChange, reloadState) ||
      !!selectedReloadArgChange;
    const selectedKagFlagChange = selectedKagFlagChangeForToggle(toggleSelection, beforeState, afterUiState);
    const selectedScflagChange = selectedScflagChangeForToggle(toggleSelection, beforeState, afterUiState);
    const selectedReloadKagFlagChange = selectedKagFlagChangeForToggle(toggleSelection, beforeState, reloadState);
    const selectedReloadScflagChange = selectedScflagChangeForToggle(toggleSelection, beforeState, reloadState);
    const selectedKagFlagPersisted =
      didSelectedKagFlagPersistAfterReload(selectedKagFlagChange || selectedScflagChange, reloadState) ||
      !!selectedReloadKagFlagChange ||
      !!selectedReloadScflagChange;
    const toggleMotionStateChanged = !!motionChanged ||
      !!selectedSysArgChange ||
      !!selectedReloadArgChange ||
      !!selectedKagFlagChange ||
      !!selectedScflagChange ||
      !!selectedReloadKagFlagChange ||
      !!selectedReloadScflagChange;
    const uiActionLines = uiSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[MOTION-DOWN\]|\[MOTION-FOCUS\]|\[MOTION-CHECK\]|\[MOTION-CANDIDATE\]|Current\.cmd|setSysArgMenuItem/.test(line));
    const textDuringUi = uiSlice.map(e => parseKenvText(e.text)).filter(Boolean);

    summary = {
      survey: 'config_write_readback',
      ok: false,
      url: SERVER_URL,
      target: {
        tags: WATCH_TAGS,
        toggle: toggleSelection,
      },
      layout: {
        ok: layoutInfo.ok,
        header: layoutInfo.header,
        rowCount: layoutInfo.layouts.length,
        rawPreview: layoutInfo.rawPreview,
      },
      runtime: {
        before: beforeState,
        afterUi: afterUiState,
        afterReload: reloadState,
        changedArgs,
        changedKagFlags,
        changedScflags,
        persistedArgs,
      },
      motion: {
        before: beforeMotionState,
        afterUi: afterMotionState,
        selectedBefore: compactLiveButton(beforeButton),
        selectedAfter: compactLiveButton(afterButton),
        liveChanged: !!motionChanged,
        selectedSysArgChange,
        selectedReloadArgChange,
        selectedSysArgPersistedAfterReload,
        selectedKagFlagChange,
        selectedScflagChange,
        selectedReloadKagFlagChange,
        selectedReloadScflagChange,
        selectedKagFlagPersistedAfterReload: selectedKagFlagPersisted,
        changed: toggleMotionStateChanged,
      },
      storage: {
        before: compactStorage(beforeStorage),
        afterUi: compactStorage(afterUiStorage),
        afterReload: compactStorage(reloadStorage),
        uiDiff: storageDiff,
        reloadDiffFromBefore,
        changedPaths: changedFilePaths(storageDiff),
        reloadChangedPaths: changedFilePaths(reloadDiffFromBefore),
      },
      clicks: {
        systemButton: compactClick(systemClick),
        textTab: compactClick(textTabClick),
        toggle: compactClick(toggleClick),
      },
      console: {
        openActionLines: openSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        tabActionLines: tabSlice.map(e => e.text).filter(line => /\[MOTION-ACTION\]|\[SYSTEM-ACTION\]/.test(line)),
        uiActionLines,
        uiFatalLines: uiSlice.map(e => e.text).filter(isFatalLine),
        allFatalLines: events.map(e => e.text).filter(isFatalLine),
        textDuringUi,
      },
      screenshots: {
        before: beforeCanvas,
        open: openCanvas,
        afterUi: afterUiCanvas,
      },
      artifacts: {
        beforeSystem: '/tmp/krkr-config-write-before-system.png',
        openSystem: '/tmp/krkr-config-write-open-system.png',
        afterToggle: '/tmp/krkr-config-write-after-toggle.png',
        summary: ARTIFACT,
      },
      scriptProbe,
      sync: {
        forcedBeforeReload: FORCE_SYNC_BEFORE_RELOAD,
        mode: FORCE_SYNC_BEFORE_RELOAD ? 'diagnostic-forced-sync' : 'manual-like-natural-sync',
      },
      checks: {
        layoutCollected: layoutInfo.ok && layoutInfo.layouts.length > 0,
        toggleLayoutResolved: toggleSelection.ok,
        quickMenuDown: systemClick.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
        systemMotionAction: openSlice.some(e => /\[MOTION-ACTION\].*name=bt16\b/.test(e.text)),
        systemActionOption: openSlice.some(e => /\[SYSTEM-ACTION\].*name=option\b/.test(e.text)),
        textTabMotionAction: tabSlice.some(e => TEXT_TAB_ACTION_RE.test(e.text)),
        textPageReady: textTabState?.ok && textTabState?.header?.chara === 'CONFIG_TEXT',
        openScreenshotCaptured: openCanvas.ok,
        toggleEngineEventCaptured: toggleClick.sdl.length > 0 || toggleClick.layers.length > 0 || uiSlice.some(e => /\[MOTION-DOWN\]/.test(e.text)),
        toggleEngineEventAtTarget: toggleClick.sdl.some(e => e.drawX === toggleSelection.point.x && e.drawY === toggleSelection.point.y) ||
          toggleClick.layers.some(e => e.x === toggleSelection.point.x && e.y === toggleSelection.point.y) ||
          uiSlice.some(e => new RegExp(`\\[MOTION-DOWN\\].*x=${toggleSelection.point.x}\\b.*y=${toggleSelection.point.y}\\b`).test(e.text)),
        toggleNaturalMotionAction: uiSlice.some(e => /\[MOTION-ACTION\]/.test(e.text)),
        toggleMotionStateChanged,
        noUiFatal: uiSlice.map(e => e.text).filter(isFatalLine).length === 0,
        noGlobalFatal: events.map(e => e.text).filter(isFatalLine).length === 0,
        argChangedByUi: changedArgs.length > 0 || !!selectedReloadArgChange,
        selectedArgChangedByUi: !!selectedSysArgChange || !!selectedReloadArgChange,
        kagFlagChangedByUi: changedKagFlags.length > 0 || changedScflags.length > 0 ||
          !!selectedReloadKagFlagChange || !!selectedReloadScflagChange,
        selectedKagFlagChangedByUi: !!selectedKagFlagChange ||
          !!selectedScflagChange ||
          !!selectedReloadKagFlagChange ||
          !!selectedReloadScflagChange,
        storageChangedByUi: changedFilePaths(storageDiff).length > 0,
        reloadObserved: !!reloadState?.ok,
        argPersistedAfterReload: selectedSysArgPersistedAfterReload,
        kagFlagPersistedAfterReload: selectedKagFlagPersisted,
        storagePersistedAfterReload,
        systemVariableFieldsPersistedAfterReload: systemVariableFieldsPersisted,
        uiDidNotAdvanceText: textDuringUi.length === 0,
        afterUiScreenshotCaptured: afterUiCanvas.ok,
      },
      capturedAt: new Date().toISOString(),
    };

    summary.checks.critical = {
      layoutCollected: summary.checks.layoutCollected,
      toggleLayoutResolved: summary.checks.toggleLayoutResolved,
      quickMenuDownOrSystemAction: summary.checks.quickMenuDown || (summary.checks.systemMotionAction && summary.checks.systemActionOption),
      systemMotionAction: summary.checks.systemMotionAction,
      systemActionOption: summary.checks.systemActionOption,
      textTabMotionAction: summary.checks.textTabMotionAction,
      textPageReady: summary.checks.textPageReady,
      openScreenshotCaptured: summary.checks.openScreenshotCaptured,
      toggleEngineEventCaptured: summary.checks.toggleEngineEventCaptured,
      toggleEngineEventAtTarget: summary.checks.toggleEngineEventAtTarget,
      toggleMotionStateChanged: summary.checks.toggleMotionStateChanged,
      noUiFatal: summary.checks.noUiFatal,
      uiDidNotAdvanceText: summary.checks.uiDidNotAdvanceText,
      changedByUi: summary.checks.argChangedByUi || summary.checks.kagFlagChangedByUi || summary.checks.storageChangedByUi,
      persistedAfterReload: summary.checks.argPersistedAfterReload ||
        summary.checks.kagFlagPersistedAfterReload ||
        summary.checks.storagePersistedAfterReload ||
        summary.checks.systemVariableFieldsPersistedAfterReload,
      afterUiScreenshotCaptured: summary.checks.afterUiScreenshotCaptured,
    };
    summary.ok = Object.values(summary.checks.critical).every(Boolean);
    fs.writeFileSync(ARTIFACT, JSON.stringify(summary, null, 2));
    log(suiteT0, 'diag', `artifact=${ARTIFACT}`);
    if (!HEADED) await page.close();
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }

  if (!summary?.ok) {
    console.error(`[diag] FAIL config write readback checks=${JSON.stringify(summary?.checks || {})}`);
    process.exit(1);
  }
  log(suiteT0, 'diag', 'SUCCESS config write readback survey passed');
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
