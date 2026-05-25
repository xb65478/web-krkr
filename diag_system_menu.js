#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-system-menu-summary.json';
const TITLE_START = { x: 1084, y: 443, name: 'bt_start' };
const ADVANCE_POINTS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
const CONFIG_TEXT_TAB = { x: 795, y: 23, name: 'bttab_テキスト' };
const CONFIG_TEXT_TAB_ACTION_RE = /\[MOTION-ACTION\].*name=bttab_テキスト(?:\s|$)/;
const SCENARIOS = [
  {
    id: 'save',
    point: { x: 824, y: 690, name: 'bt_save' },
    motion: 'bt12',
    action: 'save',
    asset: 'save_ui.psb',
    probes: [
      { id: 'slot01-hover', kind: 'hover', point: { x: 420, y: 180, name: 'save_slot01_hover' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'] }, note: 'hover first visible save slot without committing a write' },
      { id: 'slot05-hover', kind: 'hover', point: { x: 420, y: 420, name: 'save_slot05_hover' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot05/area', 'slot05/area'], objectEquals: ['area'], motionEquals: ['base'] }, note: 'hover fifth visible save slot from layout, without committing a write' },
      { id: 'slot01-edge-hover', kind: 'hover', point: { x: 620, y: 180, name: 'save_slot01_edge_hover' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'], pointBias: { x: 0.99, y: 0.5 } }, note: 'hover right edge of first save slot to verify hit extent without committing a write' },
      { id: 'slot01-press-dryrun', kind: 'press', point: { x: 331, y: 144, name: 'save_slot01_press_dryrun' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'] }, dryRunSlotAction: true, expectSlotAction: true, note: 'press first save slot through natural MotionButton path with diagnostic dry-run before write' },
      { id: 'page-prev-press', kind: 'press', point: { x: 185, y: 650, name: 'save_page_prev' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/page03/area', 'page03/area'], objectEquals: ['area'], motionEquals: ['bt'] }, dryRunActionPrefixes: ['page03'], note: 'page previous/back press sample with action dry-run to preserve current menu state' },
      { id: 'page-next-press', kind: 'press', point: { x: 1095, y: 650, name: 'save_page_next' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/page04/area', 'page04/area'], objectEquals: ['area'], motionEquals: ['bt'] }, dryRunActionPrefixes: ['page04'], note: 'page next/forward press sample with action dry-run to preserve current menu state' },
      { id: 'page-slider-hover', kind: 'hover', point: { x: 1018, y: 695, name: 'save_page_slider' }, layout: { contextObjectPriority: ['SAVE', 'LOAD'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/slider/disable/area', 'slider/disable/area', 'page/slider/disable/slide_base', 'slider/disable/slide_base'], objectEquals: ['area', 'slide_base'], motionEquals: ['slide'] }, note: 'hover page slider/bar candidate from layout' },
    ],
  },
  {
    id: 'load',
    point: { x: 876, y: 690, name: 'bt_load' },
    motion: 'bt13',
    action: 'load',
    asset: 'save_ui.psb',
    probes: [
      { id: 'slot01-hover', kind: 'hover', point: { x: 420, y: 180, name: 'load_slot01_hover' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'] }, note: 'hover first visible load slot without loading' },
      { id: 'slot05-hover', kind: 'hover', point: { x: 420, y: 420, name: 'load_slot05_hover' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot05/area', 'slot05/area'], objectEquals: ['area'], motionEquals: ['base'] }, note: 'hover fifth visible load slot from layout, without loading' },
      { id: 'slot01-edge-hover', kind: 'hover', point: { x: 620, y: 180, name: 'load_slot01_edge_hover' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'], pointBias: { x: 0.99, y: 0.5 } }, note: 'hover right edge of first load slot to verify hit extent without committing a read' },
      { id: 'slot01-press-dryrun', kind: 'press', point: { x: 331, y: 144, name: 'load_slot01_press_dryrun' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['slot/slot01/area', 'slot01/area'], objectEquals: ['area'], motionEquals: ['base'] }, dryRunSlotAction: true, expectSlotAction: false, note: 'press first load slot through natural MotionButton path with diagnostic dry-run before read' },
      { id: 'page-prev-press', kind: 'press', point: { x: 185, y: 650, name: 'load_page_prev' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/page03/area', 'page03/area'], objectEquals: ['area'], motionEquals: ['bt'] }, dryRunActionPrefixes: ['page03'], note: 'page previous/back press sample with action dry-run to preserve current menu state' },
      { id: 'page-next-press', kind: 'press', point: { x: 1095, y: 650, name: 'load_page_next' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/page04/area', 'page04/area'], objectEquals: ['area'], motionEquals: ['bt'] }, dryRunActionPrefixes: ['page04'], note: 'page next/forward press sample with action dry-run to preserve current menu state' },
      { id: 'page-slider-hover', kind: 'hover', point: { x: 1018, y: 695, name: 'load_page_slider' }, layout: { contextObjectPriority: ['LOAD', 'SAVE'], contextMotionPriority: ['show', 'normal', 'show2', 'hide'], nameEquals: ['page/slider/disable/area', 'slider/disable/area', 'page/slider/disable/slide_base', 'slider/disable/slide_base'], objectEquals: ['area', 'slide_base'], motionEquals: ['slide'] }, note: 'hover page slider/bar candidate from layout' },
    ],
  },
  {
    id: 'system',
    point: { x: 1090, y: 690, name: 'bt_system' },
    motion: 'bt16',
    action: 'option',
    asset: 'config.psb',
    isolatedFrontResolve: false,
    skipIsolatedLayoutCalibration: true,
    probes: [
      { id: 'tab-text-press', kind: 'press', point: { x: 795, y: 23, name: 'config_tab_text' }, layout: { nameIncludes: ['bttab_テキスト'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, note: 'switch to CONFIG_TEXT through click-first tab path before text controls' },
      { id: 'toggle-unread-press-dryrun', kind: 'press', ensureConfigText: true, point: { x: 436, y: 234, name: 'config_toggle_unread_press_dryrun' }, valueName: 'kag.allskip', valuePoints: { 0: { x: 436, y: 234, name: 'config_toggle_unread_off_dryrun' }, 1: { x: 326, y: 234, name: 'config_toggle_unread_on_dryrun' } }, layout: { contextObjectPriority: ['CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'], nameIncludes: ['tg_未読スキップ', 'offarea'], objectEquals: ['offarea'], motionEquals: ['toggle', 'select'] }, dryRunActionPrefixes: ['tg_'], note: 'press 未読スキップ toggle through natural MotionValue path with dry-run' },
      { id: 'toggle-read-press-dryrun', kind: 'press', ensureConfigText: true, point: { x: 436, y: 306, name: 'config_toggle_read_press_dryrun' }, valueName: 'kag.enterSkipOnReadedLabel', valuePoints: { 0: { x: 436, y: 306, name: 'config_toggle_read_off_dryrun' }, 1: { x: 326, y: 306, name: 'config_toggle_read_on_dryrun' } }, layout: { contextObjectPriority: ['CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'], nameIncludes: ['tg_既読スキップ', 'offarea'], objectEquals: ['offarea'], motionEquals: ['toggle', 'select'] }, dryRunActionPrefixes: ['tg_'], note: 'press 既読スキップ toggle through natural MotionValue path with dry-run' },
      { id: 'slider-text-drag-dryrun', kind: 'drag', ensureConfigText: true, point: { x: 520, y: 90, name: 'config_slider_text_drag_dryrun' }, dragTo: { x: 600, y: 90, name: 'config_slider_text_drag_target' }, layout: { contextObjectPriority: ['CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'], nameIncludes: ['sld_テキスト速度', 'area'], objectEquals: ['area'], motionEquals: ['slide'] }, dryRunActionPrefixes: ['sld_'], note: 'drag text speed slider through natural MotionValue path with dry-run without committing value' },
      { id: 'slider-auto-drag-dryrun', kind: 'drag', ensureConfigText: true, point: { x: 520, y: 162, name: 'config_slider_auto_drag_dryrun' }, dragTo: { x: 600, y: 162, name: 'config_slider_auto_drag_target' }, layout: { contextObjectPriority: ['CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'], nameIncludes: ['sld_オート速度', 'area'], objectEquals: ['area'], motionEquals: ['slide'] }, dryRunActionPrefixes: ['sld_'], note: 'drag auto speed slider through natural MotionValue path with dry-run without committing value' },
      { id: 'tab-display-press', kind: 'press', ensureConfigText: true, point: { x: 717, y: 23, name: 'config_tab_display' }, layout: { nameIncludes: ['bttab_画面表示'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, dryRunActionPrefixes: ['bttab_'], note: 'config display tab press sample from layout' },
      { id: 'tab-sound-press', kind: 'press', ensureConfigText: true, point: { x: 873, y: 23, name: 'config_tab_sound' }, layout: { nameIncludes: ['bttab_サウンド'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, dryRunActionPrefixes: ['bttab_'], note: 'config sound tab press sample from layout' },
      { id: 'system-back-press-dryrun', kind: 'press', ensureConfigText: true, point: { x: 934, y: 679, name: 'config_system_back_press_dryrun' }, layout: { nameEquals: ['btsys_BACK/area', 'btsys_BACK'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, dryRunActionPrefixes: ['btsys_BACK'], note: 'press bottom back button with dry-run before leaving SYSTEM' },
      { id: 'system-title-press-dryrun', kind: 'press', ensureConfigText: true, point: { x: 1045, y: 679, name: 'config_system_title_press_dryrun' }, layout: { nameEquals: ['btsys_TITLE/area', 'btsys_TITLE'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, dryRunActionPrefixes: ['btsys_TITLE'], note: 'press bottom title button with dry-run before title confirmation/navigation' },
      { id: 'system-reset-press-dryrun', kind: 'press', ensureConfigText: true, point: { x: 1155, y: 679, name: 'config_system_reset_press_dryrun' }, layout: { nameEquals: ['btsys_RESET/area', 'btsys_RESET'], objectEquals: ['area'], motionEquals: ['bt'], contextObjectPriority: ['CONFIG_SCREEN', 'CONFIG_TEXT'], contextMotionPriority: ['show', 'show2', 'normal', 'hide'] }, dryRunActionPrefixes: ['btsys_RESET'], note: 'press bottom reset button with dry-run before default reset dialog' },
    ],
  },
];
const FILTER_IDS = process.argv
  .filter(arg => /^--scenario=/.test(arg))
  .flatMap(arg => arg.slice('--scenario='.length).split(',').map(item => item.trim()).filter(Boolean));
const OPEN_ONLY = process.argv.includes('--open-only');
const RETURN_ONLY = process.argv.includes('--return-only');
const RUN_PROBES = !OPEN_ONLY && !RETURN_ONLY;
const SCRIPT_SNIPPET_DUMP = process.argv.includes('--script-snippet-dump');
const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const NON_BLOCKING_CHECKS = new Set(['returnStable', 'quickMenuDown']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForTitleReady(page, events, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    const titleDrawn = events.some(e =>
      /visibleRenderBridge rasterized path=title\.psb|Player\.draw loaded layer image: title\.psb|\[GFX-LOAD\].*title\.psb|TVPCreateStream: .*title\.psb|ks=title\.ks lbl=\*wait/i.test(e.text)
    );
    if (ready && titleDrawn) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
}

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
  if (await probeServer()) {
    return { started: false, process: null };
  }
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => process.stdout.write(`[server] ${chunk}`));
  child.stderr.on('data', chunk => process.stderr.write(`[server] ${chunk}`));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await probeServer()) {
      return { started: true, process: child };
    }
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

async function evalTjs(page, code) {
  return page.evaluate(script => {
    if (!globalThis.Module || typeof Module.evalTJS !== 'function') return 'ERR|missing Module.evalTJS';
    return Module.evalTJS(script);
  }, code);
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
        var rawName = void;
        var rawVarname = void;
        var rawDisable = void;
        var rawMax = void;
        var valueName = "void";
        try { rawName = scripts.tryPropGet(button, "name", void); } catch(ename) { rawName = void; }
        try { rawVarname = scripts.tryPropGet(button, "varname", void); } catch(evarname) { rawVarname = void; }
        try { rawDisable = scripts.tryPropGet(button, "disable", void); } catch(edisable) { rawDisable = void; }
        try { rawMax = scripts.tryPropGet(button, "max", void); } catch(emax) { rawMax = void; }
        try {
          var vi = scripts.tryPropGet(button, "valueInfo", void);
          if (vi !== void) {
            var rawValueName = scripts.tryPropGet(vi, "valuename", void);
            if (rawValueName !== void) valueName = "" + rawValueName;
          }
        } catch(evi) {}
        lines.add(
          "motion.button" +
          "|index=" + i +
          "|name=" + (rawName === void ? "void" : "" + rawName) +
          "|varname=" + (rawVarname === void ? "void" : "" + rawVarname) +
          "|disable=" + (rawDisable === void ? "void" : "" + rawDisable) +
          "|max=" + (rawMax === void ? "void" : "" + rawMax) +
          "|valueName=" + valueName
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
    .map(row => ({
      index: parseNumber(row.values.index),
      name: row.values.name || '',
      varname: row.values.varname || '',
      disable: row.values.disable || 'void',
      max: row.values.max || 'void',
      valueName: row.values.valueName || 'void',
      raw: row.raw,
    }));
  return {
    ok: /^OK\b/.test(String(raw || '')),
    wait: /^WAIT\b/.test(String(raw || '')),
    header: rows.find(row => row.step === 'motion.header')?.values || null,
    buttons,
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 32).join('\n'),
  };
}

async function queryLiveConfigMotionState(page, label, options = {}) {
  let last = null;
  const attempts = options.attempts || 3;
  const expectedCharas = options.expectedCharas || ['CONFIG_SCREEN'];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const raw = await evalTjs(page, makeLiveConfigMotionStateScript(label)).catch(err => `ERR|${err.message || String(err)}`);
    last = liveConfigMotionStateFromRaw(raw);
    if (
      last.ok &&
      last.header &&
      expectedCharas.includes(last.header.chara) &&
      (!options.requireButtons || (last.buttons || []).length > 0)
    ) return last;
    await sleep(350);
  }
  return last;
}

async function waitForConfigMotionState(page, label, expectedCharas, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await queryLiveConfigMotionState(page, label, {
      attempts: 1,
      expectedCharas,
      requireButtons: true,
    });
    if (last.ok && last.header && expectedCharas.includes(last.header.chara) && (last.buttons || []).length > 0) {
      return last;
    }
    await sleep(350);
  }
  return last;
}

function isConfigChara(chara) {
  return /^CONFIG_/.test(String(chara || ''));
}

function normalizeBinaryValue(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'true') return 1;
  if (text === 'false') return 0;
  const numeric = Number(text.replace(/^\+/, ''));
  if (!Number.isFinite(numeric)) return null;
  return numeric !== 0 ? 1 : 0;
}

async function queryTjsScalar(page, expression) {
  const raw = await evalTjs(page, `(function(){ try { var v = ${expression}; return "OK|value=" + v; } catch(e) { return "ERR|message=" + (e !== void && e.message !== void ? e.message : "" + e); } })()`)
    .catch(err => `ERR|message=${err.message || String(err)}`);
  const row = parsePipeTable(raw)[0];
  return {
    ok: row?.step === 'OK',
    value: row?.values?.value,
    raw: String(raw || ''),
  };
}

async function ensureSystemConfigText(page, events, scenario, t0, tag) {
  const current = await queryLiveConfigMotionState(page, `${tag}_precheck`, {
    attempts: 1,
    expectedCharas: ['CONFIG_TEXT', 'CONFIG_SCREEN', 'CONFIG_SOUND', 'CONFIG_SHORT'],
    requireButtons: true,
  });
  if (current?.ok && current.header?.chara === 'CONFIG_TEXT') {
    return { ok: true, reopened: false, state: current };
  }
  if (!current?.ok || !isConfigChara(current.header?.chara)) {
    const openStart = events.length;
    log(t0, tag, `reopen SYSTEM before probe from chara=${current?.header?.chara || 'none'}`);
    await clickEngine(page, scenario.point, events, t0, `${tag}:open-system`);
    await waitUntil(events, openStart, e => new RegExp(`\\[SYSTEM-ACTION\\].*name=${scenario.action}\\b`).test(e.text), 4000);
    await waitForMenuRendered(page, events, openStart, scenario, t0, `${tag}:open-system`);
    await sleep(900);
  }
  const setup = await clickConfigTextTab(page, events, t0, tag);
  return {
    ok: !setup.error && setup.state?.ok && setup.state?.header?.chara === 'CONFIG_TEXT',
    reopened: !current?.ok || !isConfigChara(current.header?.chara),
    state: setup.state,
    error: setup.error || null,
  };
}

async function prepareProbe(page, events, scenario, probe, suiteT0) {
  let prepared = probe;
  if (probe.ensureConfigText) {
    await setMotionActionDryRun(page, { enabled: false, trace: false }).catch(() => false);
    const ready = await ensureSystemConfigText(page, events, scenario, suiteT0, `${scenario.id}:${probe.id}:ready`);
    prepared = {
      ...prepared,
      preflight: {
        ...(prepared.preflight || {}),
        configText: {
          ok: ready.ok,
          reopened: ready.reopened,
          chara: ready.state?.header?.chara || null,
          error: ready.error || null,
        },
      },
    };
  }
  if (prepared.valueName && prepared.valuePoints) {
    const scalar = await queryTjsScalar(page, prepared.valueName);
    const current = normalizeBinaryValue(scalar.value);
    const target = current === 0 ? 1 : (current === 1 ? 0 : null);
    const selectedPoint = target !== null ? prepared.valuePoints[target] : null;
    if (selectedPoint) {
      log(
        suiteT0,
        `${scenario.id}:${probe.id}:ready`,
        `valuePoint ${prepared.valueName} current=${current} target=${target} point=(${selectedPoint.x},${selectedPoint.y})`
      );
      prepared = {
        ...prepared,
        point: { ...selectedPoint },
        valuePoint: {
          valueName: prepared.valueName,
          current,
          target,
          raw: scalar.raw,
        },
      };
    } else {
      prepared = {
        ...prepared,
        valuePoint: {
          valueName: prepared.valueName,
          current,
          target,
          raw: scalar.raw,
          error: 'no selectable value point',
        },
      };
    }
  }
  return prepared;
}

async function clickConfigTextTab(page, events, t0, tag) {
  let last = null;
  let lastState = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const current = await queryLiveConfigMotionState(page, 'text_tab_precheck', {
      attempts: 1,
      expectedCharas: ['CONFIG_TEXT'],
      requireButtons: true,
    });
    if (current?.ok && current?.header?.chara === 'CONFIG_TEXT' && (current.buttons || []).length > 0) {
      return { result: { mapped: null, sdl: [], layers: [], lines: ['already CONFIG_TEXT'] }, state: current };
    }
    const start = events.length;
    last = await pressEngine(page, CONFIG_TEXT_TAB, events, t0, `${tag}:tab-text`, async () => {});
    const action = last.lines.some(line => CONFIG_TEXT_TAB_ACTION_RE.test(line)) ||
      !!(await waitUntil(events, start, e => CONFIG_TEXT_TAB_ACTION_RE.test(e.text), 2200));
    lastState = action
      ? await waitForConfigMotionState(page, 'after_text_tab', ['CONFIG_TEXT'], 9000)
      : await queryLiveConfigMotionState(page, 'after_text_tab_no_action', {
          attempts: 1,
          expectedCharas: ['CONFIG_TEXT'],
          requireButtons: true,
        });
    if (action && lastState?.ok && lastState?.header?.chara === 'CONFIG_TEXT') {
      return { result: last, state: lastState };
    }
    log(t0, `${tag}:tab-text`, `CONFIG_TEXT not ready attempt=${attempt} action=${action} chara=${lastState?.header?.chara || 'none'}; retrying`);
    await sleep(900);
  }
  return { result: last, state: lastState, error: 'Failed to switch SYSTEM config page to CONFIG_TEXT' };
}

function isImportantConsole(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/\[TJS-SNIP\]/.test(text)) {
    return /\[TJS-SNIP\] (?:custom|override)\.tjs/.test(text);
  }
  return /\[PERF\]|\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-(?:LOAD|INTERNAL)\]|\[INPUT-(?:SDL|WINDOW|DRAW|LAYER)\]|\[MOTION-(?:ACTION|ACTION-DRYRUN|DOWN|FOCUS|CHECK|HIT|CANDIDATE)\]|\[SYSTEM-ACTION\]|\[TJS-LOAD\] (?:custom|override)\.tjs|Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|TRACE|EXCEPTION)|save_ui\.psb|config\.psb|drawItemText|SystemArgumentInfo/i.test(text);
}

function isFatalMenuLine(text) {
  if (/TJS-THROW.*Out of Rectangle/i.test(text)) return false;
  if (/require layerTreeOwnerInterface interface/i.test(text)) return false;
  if (/Member "tryPropGet" does not exist at anonymous/i.test(text)) return false;
  if (/Member "direcr" does not exist(?: at custom\.tjs\(1164\))?/i.test(text)) return false;
  if (/Cannot convert the variable type \(\(void\) to Object\) at anonymous/i.test(text)) return false;
  if (/Cannot convert the variable type \(\(int\)0 to Object\)/i.test(text)) return false;
  return /Member .*does not exist|Cannot convert the variable type|TJS-(?:THROW|EXCEPTION)|PAGE_ERROR/i.test(text);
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
      },
    };
  }, point);
}

async function installDomInputCapture(page) {
  await page.evaluate(() => {
    if (globalThis.__krkrMenuDomCaptureInstalled) return;
    globalThis.__krkrMenuDomCaptureInstalled = true;
    globalThis.__krkrMenuDomEvents = [];
    const canvas = document.getElementById('canvas');
    if (!canvas) return;
    const capture = event => {
      const rect = canvas.getBoundingClientRect();
      const sx = canvas.width / rect.width;
      const sy = canvas.height / rect.height;
      globalThis.__krkrMenuDomEvents.push({
        type: event.type,
        pageX: event.clientX,
        pageY: event.clientY,
        canvasX: Math.round((event.clientX - rect.left) * sx),
        canvasY: Math.round((event.clientY - rect.top) * sy),
        button: event.button,
        buttons: event.buttons,
        time: performance.now(),
      });
      if (globalThis.__krkrMenuDomEvents.length > 2000) {
        globalThis.__krkrMenuDomEvents.splice(0, globalThis.__krkrMenuDomEvents.length - 2000);
      }
    };
    ['mousemove', 'mousedown', 'mouseup', 'click'].forEach(type => {
      canvas.addEventListener(type, capture, true);
    });
  });
}

async function getDomEventCount(page) {
  return page.evaluate(() => (globalThis.__krkrMenuDomEvents || []).length).catch(() => 0);
}

async function getDomEvents(page, startIndex) {
  return page.evaluate(start => (globalThis.__krkrMenuDomEvents || []).slice(start), startIndex).catch(() => []);
}

async function clickEngine(page, point, events, t0, tag) {
  const mapped = await engineToPage(page, point);
  const startIndex = events.length;
  log(t0, tag, `click ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(60);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await sleep(350);

  const slice = events.slice(startIndex);
  return {
    mapped,
    sdl: slice.map(e => e.sdl).filter(Boolean),
    layers: slice.map(e => e.layer).filter(Boolean),
    lines: slice.map(e => e.text),
  };
}

async function hoverEngine(page, point, events, t0, tag) {
  const mapped = await engineToPage(page, point);
  const startIndex = events.length;
  log(t0, tag, `hover ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(550);
  await waitUntil(events, startIndex, e => {
    const sdl = e.sdl;
    const layer = e.layer;
    if (sdl && sdl.drawX === point.x && sdl.drawY === point.y && sdl.phase === 'move') return true;
    if (layer && layer.x === point.x && layer.y === point.y && layer.phase === 'move') return true;
    return false;
  }, 7000);

  const slice = events.slice(startIndex);
  return {
    mapped,
    sdl: slice.map(e => e.sdl).filter(Boolean),
    layers: slice.map(e => e.layer).filter(Boolean),
    lines: slice.map(e => e.text),
  };
}

async function pressEngine(page, point, events, t0, tag, onDown) {
  const mapped = await engineToPage(page, point);
  const startIndex = events.length;
  log(t0, tag, `press ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(80);
  await page.mouse.down({ button: 'left' });
  await sleep(250);
  const downEventEndIndex = events.length;
  if (onDown) await onDown();
  await page.mouse.up({ button: 'left' });
  await sleep(650);
  await waitUntil(events, startIndex, e => /\[MOTION-ACTION(?:-DRYRUN)?\]/.test(e.text), 2500);
  await waitUntil(events, startIndex, e => {
    const sdl = e.sdl;
    const layer = e.layer;
    if (sdl && sdl.drawX === point.x && sdl.drawY === point.y) return true;
    if (layer && layer.x === point.x && layer.y === point.y) return true;
    return false;
  }, 1800);
  await waitUntil(events, startIndex, e => {
    const sdl = e.sdl;
    const layer = e.layer;
    if (sdl && sdl.drawX === point.x && sdl.drawY === point.y && sdl.phase === 'up') return true;
    if (layer && layer.x === point.x && layer.y === point.y && layer.phase === 'up') return true;
    return false;
  }, 1800);

  const slice = events.slice(startIndex);
  const downSlice = events.slice(startIndex, downEventEndIndex);
  return {
    mapped,
    sdl: slice.map(e => e.sdl).filter(Boolean),
    layers: slice.map(e => e.layer).filter(Boolean),
    downSdl: downSlice.map(e => e.sdl).filter(Boolean),
    downLayers: downSlice.map(e => e.layer).filter(Boolean),
    lines: slice.map(e => e.text),
  };
}

async function dragEngine(page, point, targetPoint, events, t0, tag, onDown) {
  const mapped = await engineToPage(page, point);
  const targetMapped = await engineToPage(page, targetPoint);
  const startIndex = events.length;
  log(
    t0,
    tag,
    `drag ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)}) ` +
      `to=(${targetPoint.x},${targetPoint.y}) pageTo=(${targetMapped.page.x.toFixed(1)},${targetMapped.page.y.toFixed(1)})`
  );
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(80);
  await page.mouse.down({ button: 'left' });
  await sleep(120);
  const downEventEndIndex = events.length;
  if (onDown) await onDown();
  await page.mouse.move(targetMapped.page.x, targetMapped.page.y, { steps: 8 });
  await sleep(250);
  await page.mouse.up({ button: 'left' });
  await sleep(650);
  await waitUntil(events, startIndex, e => /\[MOTION-ACTION(?:-DRYRUN)?\]/.test(e.text), 3000);
  await waitUntil(events, startIndex, e => {
    const sdl = e.sdl;
    const layer = e.layer;
    if (sdl && sdl.drawX === point.x && sdl.drawY === point.y && sdl.phase === 'down') return true;
    if (layer && layer.x === point.x && layer.y === point.y && layer.phase === 'down') return true;
    return false;
  }, 1800);
  await waitUntil(events, startIndex, e => {
    const sdl = e.sdl;
    const layer = e.layer;
    if (sdl && sdl.drawX === targetPoint.x && sdl.drawY === targetPoint.y && sdl.phase === 'up') return true;
    if (layer && layer.x === targetPoint.x && layer.y === targetPoint.y && layer.phase === 'up') return true;
    return false;
  }, 1800);

  const slice = events.slice(startIndex);
  const downSlice = events.slice(startIndex, downEventEndIndex);
  return {
    mapped,
    targetMapped,
    sdl: slice.map(e => e.sdl).filter(Boolean),
    layers: slice.map(e => e.layer).filter(Boolean),
    downSdl: downSlice.map(e => e.sdl).filter(Boolean),
    downLayers: downSlice.map(e => e.layer).filter(Boolean),
    lines: slice.map(e => e.text),
  };
}

async function waitForTextClickWait(events, startIndex, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const slice = events.slice(startIndex);
    const loopCount = slice.filter(e => /click_wait\.asd.*lbl=\*loop/.test(e.text)).length;
    const stableWin = slice.some(e => /\[RCH-WIN\].*clickWaiting=1/.test(e.text));
    const stableWin2 = slice.some(e => /\[RCH-WIN2\].*inStable=1/.test(e.text));
    if (loopCount >= 4 || (stableWin && stableWin2)) {
      return { loopCount, stableWin, stableWin2 };
    }
    await sleep(50);
  }
  return null;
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

async function clickTitleStart(page, events, t0, tag) {
  await waitForTitleReady(page, events);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = await clickEngine(page, TITLE_START, events, t0, tag);
    if (result.lines.some(line => /\[MOTION-ACTION\].*\bname=bt_start\b/.test(line))) {
      return result;
    }
    log(t0, tag, `bt_start action not observed attempt=${attempt}; retrying after title lock window`);
    await sleep(900);
  }
  return null;
}

async function setMotionActionDryRun(page, options = {}) {
  const enabled = !!options.enabled;
  const trace = Object.prototype.hasOwnProperty.call(options, 'trace') ? !!options.trace : enabled;
  const slotOnly = !!options.slotOnly;
  const prefixes = Array.isArray(options.prefixes) ? options.prefixes.filter(Boolean) : [];
  const prefixList = JSON.stringify(prefixes.join(','));
  const raw = await evalTjs(page, `(function(){ global.__krkrDiagDryRunSlotAction = ${enabled && slotOnly ? 'true' : 'false'}; global.__krkrDiagTraceSlotButtons = ${trace ? 'true' : 'false'}; global.__krkrDiagDryRunMotionActionPrefixes = ${enabled ? prefixList : '""'}; return "OK"; })()`)
    .catch(err => `ERR|${err.message || String(err)}`);
  return /^OK\b/.test(String(raw || ''));
}

function aggregateDryRunConfig(probes) {
  const prefixes = [];
  let slotOnly = false;
  for (const probe of probes || []) {
    if (probe?.dryRunSlotAction) slotOnly = true;
    for (const prefix of (probe?.dryRunActionPrefixes || [])) {
      if (prefix && !prefixes.includes(prefix)) prefixes.push(prefix);
    }
  }
  return {
    enabled: slotOnly || prefixes.length > 0,
    trace: true,
    slotOnly,
    prefixes,
  };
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

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
}

async function waitForMenuRendered(page, events, startIndex, scenario, suiteT0, tag) {
  const deadline = Date.now() + 35000;
  let lastState = null;
  let assetSeen = false;
  let actionSeen = false;
  while (Date.now() < deadline) {
    const slice = events.slice(startIndex);
    assetSeen = slice.some(e =>
      new RegExp(`(?:visibleRenderBridge rasterized path=|Player\\.draw loaded layer image:|LOAD-IMG|GFX-LOAD|TVPLoadGraphic).*${scenario.asset}`, 'i').test(e.text)
    );
    actionSeen = slice.some(e =>
      new RegExp(`\\[SYSTEM-ACTION\\].*name=${scenario.action}\\b`).test(e.text) ||
      new RegExp(`\\[MOTION-ACTION\\].*name=${scenario.motion}\\b`).test(e.text)
    );
    lastState = await canvasState(page);
    if ((assetSeen || actionSeen) && lastState.ok) {
      log(suiteT0, tag, `menu render ready asset=${scenario.asset} assetSeen=${assetSeen} actionSeen=${actionSeen}`);
      return { state: lastState, assetSeen, actionSeen, timedOut: false };
    }
    await sleep(assetSeen ? 350 : 700);
  }
  log(suiteT0, tag, `menu render wait timed out asset=${scenario.asset} assetSeen=${assetSeen} actionSeen=${actionSeen}`);
  return { state: lastState || await canvasState(page), assetSeen, actionSeen, timedOut: true };
}

function summarizeSlice(slice, scenario) {
  return {
    actionLines: slice.map(e => e.text).filter(line => /\[MOTION-(?:ACTION|ACTION-DRYRUN|DOWN|FOCUS|CHECK|CANDIDATE)\]|\[SYSTEM-ACTION\]/.test(line)),
    assetLines: slice.map(e => e.text).filter(line => new RegExp(`${scenario.asset}|motionload`, 'i').test(line)),
    fatalLines: slice.map(e => e.text).filter(isFatalMenuLine),
    systemLines: slice.map(e => e.text).filter(line => /\[INPUT-LAYER\]|\[MOTION-(?:ACTION|ACTION-DRYRUN|DOWN|FOCUS|CHECK|CANDIDATE)\]|\[SYSTEM-ACTION\]|TJS-(?:THROW|EXCEPTION)|Member .*does not exist|Cannot convert the variable type|drawItemText|SystemArgumentInfo/i.test(line)),
  };
}

function motionActionName(line) {
  const m = String(line || '').match(/\[MOTION-ACTION(?:-DRYRUN)?\].*?\bname=([^ ]+)/);
  return m ? m[1] : '';
}

function parseMotionLineFields(line) {
  const fields = {};
  const re = /\b([A-Za-z][A-Za-z0-9_]*)=([^ ]*)/g;
  let m;
  while ((m = re.exec(String(line || '')))) {
    fields[m[1]] = m[2];
  }
  return fields;
}

function motionActionNameHasPrefix(line, prefixes) {
  const name = motionActionName(line);
  if (!name) return false;
  const list = (prefixes || []).filter(Boolean);
  return list.length === 0 || list.some(prefix => name.startsWith(prefix));
}

function frontResolveFromMotionLine(line) {
  const fields = parseMotionLineFields(line);
  const hasLiveResolve = Object.keys(fields).some(key => key.startsWith('frontResolve'));
  if (!hasLiveResolve) return null;
  return {
    hit: fields.frontResolveHit,
    name: fields.frontResolveName,
    object: fields.frontResolveObject,
    hitObjectName: fields.frontResolveObject,
    objectPath: fields.frontResolveObjectPath,
    state: fields.frontResolveState,
    statePath: fields.frontResolveStatePath,
    role: fields.frontResolveRole,
    semanticResolveMode: fields.frontResolveSemanticMode,
    semanticName: fields.frontResolveSemanticName,
    semanticObject: fields.frontResolveSemanticObject,
    semanticObjectName: fields.frontResolveSemanticObject,
    semanticObjectPath: fields.frontResolveSemanticObjectPath,
    semanticState: fields.frontResolveSemanticState,
    semanticStatePath: fields.frontResolveSemanticStatePath,
    semanticRole: fields.frontResolveSemanticRole,
    pointHitObjectStateCount: parseNumber(fields.frontResolvePointHitObjectStateCount),
    pointDrawObjectStateCount: parseNumber(fields.frontResolvePointDrawObjectStateCount),
    hitAreaCandidate: fields.frontResolveHitAreaCandidate,
    hitAreaObject: fields.frontResolveHitAreaObject,
    error: fields.frontResolveError,
    missing: fields.frontResolve,
  };
}

function resolveNamesForCorrelation(resolve) {
  if (!resolve) return [];
  return [
    resolve.name,
    resolve.object,
    resolve.hitObjectName,
    resolve.objectPath,
    resolve.semanticName,
    resolve.semanticObject,
    resolve.semanticObjectName,
    resolve.semanticObjectPath,
    resolve.hitAreaObject,
    resolve.hitAreaCandidate,
  ].filter(Boolean).map(value => String(value)).filter(value => value !== 'void');
}

function motionActionLineMatchesFrontResolve(line, frontResolve) {
  const actionName = motionActionName(line);
  if (!actionName || !frontResolve) return false;
  const candidates = resolveNamesForCorrelation(frontResolve);
  return candidates.some(candidate =>
    actionName === candidate ||
    actionName.startsWith(`${candidate}/`) ||
    candidate.startsWith(`${actionName}/`) ||
    candidate.startsWith(`${actionName}1/`) ||
    candidate.startsWith(`${actionName}0/`)
  );
}

function motionActionLineMatchesLiveFrontResolve(line) {
  return motionActionLineMatchesFrontResolve(line, frontResolveFromMotionLine(line));
}

function motionLineMatchesExpectedFrontResolve(line, expectedResolve) {
  const liveResolve = frontResolveFromMotionLine(line);
  if (!liveResolve || !expectedResolve) return false;
  const liveNames = resolveNamesForCorrelation(liveResolve);
  const expectedNames = resolveNamesForCorrelation(expectedResolve);
  if (liveNames.some(live => expectedNames.some(expected =>
    live === expected || live.startsWith(`${expected}/`) || expected.startsWith(`${live}/`)
  ))) {
    return true;
  }
  const expectedMode = String(expectedResolve.semanticResolveMode || '');
  return expectedMode !== '' &&
    expectedMode !== 'void' &&
    expectedMode === String(liveResolve.semanticResolveMode || '') &&
    String(expectedResolve.semanticObjectPath || '') !== '' &&
    String(expectedResolve.semanticObjectPath || '') === String(liveResolve.semanticObjectPath || '');
}

function compactProbe(probe) {
  return {
    id: probe.id,
    kind: probe.kind,
    point: probe.point,
    targetPage: probe.targetPage,
    layoutSource: compactLayoutSource(probe.layoutSource),
    frontResolve: compactFrontResolve(probe.frontResolve),
    domEvents: probe.domEvents,
    sdl: probe.sdl,
    downSdl: probe.downSdl,
    layers: probe.layers,
    downLayers: probe.downLayers,
    fatalCount: probe.fatalLines.length,
    actionLines: probe.actionLines,
    slotAction: probe.slotAction,
    liveFrontResolve: probe.liveFrontResolve,
    preflight: probe.preflight,
    valuePoint: probe.valuePoint,
    canvas: probe.canvas,
    localCanvas: probe.localCanvas,
    frameDelta: probe.frameDelta,
    checks: probe.checks,
  };
}

function compactFrontResolve(resolve) {
  if (!resolve) return null;
  return {
    ok: resolve.ok,
    hit: resolve.hit,
    name: resolve.name,
    object: resolve.object || resolve.hitObjectName,
    objectPath: resolve.objectPath,
    state: resolve.state,
    stateClass: resolve.stateClass,
    stateGroup: resolve.stateGroup,
    statePath: resolve.statePath,
    part: resolve.part,
    role: resolve.role,
    proxy: resolve.proxy,
    overlap: resolve.overlap,
    frontHitShapeCount: resolve.frontHitShapeCount,
    frontHitObjectStateCount: resolve.frontHitObjectStateCount,
    pointHitObjectStateCount: resolve.pointHitObjectStateCount,
    pointDrawObjectStateCount: resolve.pointDrawObjectStateCount,
    candidateSampleCount: resolve.candidateSampleCount,
    semanticResolveMode: resolve.semanticResolveMode,
    semanticName: resolve.semanticName,
    semanticObject: resolve.semanticObject || resolve.semanticObjectName,
    semanticObjectPath: resolve.semanticObjectPath,
    semanticState: resolve.semanticState,
    semanticStateClass: resolve.semanticStateClass,
    semanticStateGroup: resolve.semanticStateGroup,
    semanticStatePath: resolve.semanticStatePath,
    semanticPart: resolve.semanticPart,
    semanticRole: resolve.semanticRole,
    semanticProxy: resolve.semanticProxy,
    firstCandidate: resolve.firstCandidate,
    firstCandidateObject: resolve.firstCandidateObject,
    firstCandidateRole: resolve.firstCandidateRole,
    hitAreaCandidate: resolve.hitAreaCandidate,
    hitAreaObject: resolve.hitAreaObject,
    hitAreaRole: resolve.hitAreaRole,
    chara: resolve.chara,
    motion: resolve.motion,
    point: resolve.point,
    error: resolve.error,
  };
}

function compactLayoutSource(source) {
  if (!source) return null;
  return {
    resolved: source.resolved,
    fallback: source.fallback,
    reason: source.reason,
    selected: source.selected,
    candidateCount: source.candidateCount,
    fallbackPoint: source.fallbackPoint,
  };
}

function compactLayout(layout) {
  if (!layout) return null;
  return {
    name: layout.name,
    object: layout.object,
    motion: layout.motion,
    contextObject: layout.contextObject,
    contextMotion: layout.contextMotion,
    context: `${layout.contextObject}/${layout.contextMotion}`,
    left: layout.left,
    top: layout.top,
    width: layout.width,
    height: layout.height,
    centerX: layout.centerX,
    centerY: layout.centerY,
    drawCount: layout.drawCount,
    score: layout.score,
  };
}

function engineEventAtPoint(result, point, phases) {
  const wanted = new Set(phases);
  const tol = 12;
  const match = (x, y) => Math.abs(x - point.x) <= tol && Math.abs(y - point.y) <= tol;
  const sdl = (result.sdl || []).some(e => match(e.drawX, e.drawY) && wanted.has(e.phase));
  const layer = (result.layers || []).some(e => match(e.x, e.y) && wanted.has(e.phase));
  if (!sdl && !layer && process.env.KRKR_DIAG_DEBUG === '1') {
    console.log(`[DEBUG] engineEventAtPoint failed! point=${point.x},${point.y} tol=${tol}`);
    console.log(`[DEBUG] SDL events:`, (result.sdl || []).map(e => `${e.phase} at ${e.drawX},${e.drawY}`));
  }
  return sdl || layer;
}

function motionActivityAtPoint(lines, point) {
  return (lines || []).some(line => {
    const fields = parseMotionLineFields(line);
    const x = parseNumber(fields.x);
    const y = parseNumber(fields.y);
    return Number.isFinite(x) && Number.isFinite(y) &&
      Math.abs(x - point.x) <= 12 &&
      Math.abs(y - point.y) <= 12;
  });
}

function compactLayoutCalibration(calibration) {
  if (!calibration) return null;
  return {
    ok: calibration.ok,
    header: calibration.header,
    layoutCount: calibration.layoutCount,
    rawLayoutRows: calibration.rawLayoutRows,
    rawPreview: calibration.rawPreview,
    frontResolveRawPreview: calibration.frontResolveRawPreview,
    probes: calibration.probes,
    candidates: calibration.candidates,
    generatedProbes: calibration.generatedProbes?.map(probe => ({
      id: probe.id,
      kind: probe.kind,
      point: probe.point,
      layoutSource: compactLayoutSource(probe.layoutSource),
      frontResolve: compactFrontResolve(probe.frontResolve),
    })),
    checks: calibration.checks,
  };
}

function compactLiveConfigMotionState(state) {
  if (!state) return null;
  return {
    ok: state.ok,
    wait: state.wait,
    header: state.header,
    buttonCount: state.buttons?.length || 0,
    buttons: (state.buttons || []).slice(0, 12),
    rawPreview: state.rawPreview,
  };
}

function compactProbeClickResult(result) {
  if (!result) return null;
  return {
    page: result.mapped ? {
      x: Number(result.mapped.page.x.toFixed(2)),
      y: Number(result.mapped.page.y.toFixed(2)),
    } : null,
    sdl: (result.sdl || []).map(e => ({
      phase: e.phase,
      rawX: e.rawX,
      rawY: e.rawY,
      drawX: e.drawX,
      drawY: e.drawY,
    })),
    layers: (result.layers || []).map(e => ({
      phase: e.phase,
      x: e.x,
      y: e.y,
      hit: e.hit,
      name: e.name,
      capture: e.capture,
    })),
    actionLines: (result.lines || []).filter(line => /\[MOTION-(?:ACTION|DOWN|FOCUS|CHECK|CANDIDATE)\]|\[SYSTEM-ACTION\]/.test(line)),
  };
}

function compactScenarioSummary(summary) {
  return {
    id: summary.id,
    action: summary.action,
    asset: summary.asset,
    frames: summary.frames,
    canvas: summary.canvas,
    artifacts: summary.artifacts,
    checks: summary.checks,
    diagnostics: summary.diagnostics,
    layoutCalibration: compactLayoutCalibration(summary.layoutCalibration),
    configTextSetup: summary.configTextSetup,
    click: {
      actionLines: summary.click.actionLines,
      fatalLines: summary.click.fatalLines,
    },
    probes: summary.probes.map(compactProbe),
    returnAttempt: {
      fatalLines: summary.returnAttempt.fatalLines,
      actionLines: summary.returnAttempt.actionLines,
    },
    ok: summary.ok,
    blockingOk: summary.blockingOk,
    warnings: summary.warnings,
  };
}

function blockingChecksPassed(checks) {
  return Object.entries(checks).every(([name, passed]) => passed || NON_BLOCKING_CHECKS.has(name));
}

function checkWarnings(checks) {
  return Object.entries(checks)
    .filter(([name, passed]) => !passed && NON_BLOCKING_CHECKS.has(name))
    .map(([name]) => name);
}

async function runInternalProbe(page, events, scenario, probe, index, suiteT0) {
  probe = await prepareProbe(page, events, scenario, probe, suiteT0);
  await setMotionActionDryRun(page, {
    enabled: !!probe.dryRunSlotAction || (probe.dryRunActionPrefixes || []).length > 0,
    trace: true,
    slotOnly: !!probe.dryRunSlotAction,
    prefixes: probe.dryRunActionPrefixes || [],
  });
  const maxAttempts = (probe.kind === 'press' || probe.kind === 'drag') ? 3 : 1;
  let lastProbe = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastProbe = await runInternalProbeOnce(page, events, scenario, probe, index, suiteT0, attempt);
    if (!lastProbe.checks.motionLocked && (!lastProbe.slotAction?.dryRunRequested || lastProbe.checks.motionPressDryRun)) {
      return lastProbe;
    }
    if (attempt < maxAttempts) {
      log(suiteT0, `${scenario.id}:${probe.id}`, `probe retry attempt=${attempt} locked=${lastProbe.checks.motionLocked} dryRun=${lastProbe.checks.motionPressDryRun}`);
      await waitForConfigMotionState(page, `probe_retry_${probe.id}_${attempt}`, ['CONFIG_TEXT', 'CONFIG_SCREEN'], 4000).catch(() => null);
      await sleep(900);
    }
  }
  return lastProbe;
}

async function runInternalProbeOnce(page, events, scenario, probe, index, suiteT0, attempt) {
  const beforeState = await canvasState(page);
  const startIndex = events.length;
  const domStartIndex = await getDomEventCount(page);
  const dryRunRequested = !!probe.dryRunSlotAction || ((probe.dryRunActionPrefixes || []).length > 0);
  const dryRunEnabled = dryRunRequested;
  let downState = null;
  let downScreenshotPath = null;
  let result;
  let probeError = null;
  try {
    if (probe.kind === 'hover') {
      result = await hoverEngine(page, probe.point, events, suiteT0, `${scenario.id}:${probe.id}`);
    } else if (probe.kind === 'press') {
      result = await pressEngine(page, probe.point, events, suiteT0, `${scenario.id}:${probe.id}`, async () => {
        downState = await canvasState(page);
        downScreenshotPath = `/tmp/krkr-system-menu-probe-${scenario.id}-${String(index + 1).padStart(2, '0')}-${probe.id}-attempt${attempt}-press.png`;
        await saveCanvasPng(page, downScreenshotPath);
      });
    } else if (probe.kind === 'drag') {
      result = await dragEngine(page, probe.point, probe.dragTo || probe.point, events, suiteT0, `${scenario.id}:${probe.id}`, async () => {
        downState = await canvasState(page);
        downScreenshotPath = `/tmp/krkr-system-menu-probe-${scenario.id}-${String(index + 1).padStart(2, '0')}-${probe.id}-attempt${attempt}-press.png`;
        await saveCanvasPng(page, downScreenshotPath);
      });
    } else {
      result = await clickEngine(page, probe.point, events, suiteT0, `${scenario.id}:${probe.id}`);
    }
  } catch (err) {
    probeError = err;
  }
  await sleep(probe.kind === 'hover' ? 350 : 900);
  if (probeError) throw probeError;
  const afterState = await canvasState(page);
  const domEvents = await getDomEvents(page, domStartIndex);
  const slice = events.slice(startIndex);
  const sliceSummary = summarizeSlice(slice, scenario);
  const slotMotionDown = slice.some(e => /\[MOTION-DOWN\]/.test(e.text)) ||
    result.sdl.some(e => e.phase === 'down' && e.drawX === probe.point.x && e.drawY === probe.point.y);
  const slotMotionFocus = slice.some(e => /\[MOTION-FOCUS\].*\bname=slot/i.test(e.text));
  const slotMotionCheck = slice.some(e => /\[MOTION-CHECK\].*\bname=slot.*\bcontains=true/i.test(e.text)) ||
    slice.some(e => /\[MOTION-CANDIDATE\].*\bname=slot.*\bhit=1\b/i.test(e.text));
  const slotActionDryRun = slice.some(e => /\[MOTION-ACTION-DRYRUN\].*\bname=slot/i.test(e.text));
  const motionActionDryRun = slice.some(e => /\[MOTION-ACTION-DRYRUN\]/.test(e.text));
  const slotAction = slice.some(e => /\[MOTION-ACTION\].*\bname=slot/i.test(e.text));
  const motionActionLines = sliceSummary.actionLines.filter(line => /\[MOTION-ACTION(?:-DRYRUN)?\]/.test(line));
  const motionActionDryRunMatches = motionActionLines.some(line =>
    /\[MOTION-ACTION-DRYRUN\]/.test(line) &&
    motionActionNameHasPrefix(line, probe.dryRunActionPrefixes || [])
  );
  const liveResolveLines = sliceSummary.actionLines.filter(line => /frontResolve(?:Hit|SemanticMode|Name|Object|Error)=/.test(line));
  const motionActivityHit = motionActivityAtPoint(sliceSummary.actionLines, probe.point);
  const eventPhases = probe.kind === 'hover' ? ['move'] : ['down', 'up'];
  const motionActionLiveResolveLines = motionActionLines.filter(line => frontResolveFromMotionLine(line));
  const frontResolveHit = probe.frontResolve?.hit === '1' || probe.frontResolve?.hit === true;
  const frontResolveActionGap = probe.kind === 'press' && probe.expectSlotAction !== false && frontResolveHit && motionActionLines.length === 0;
  const frontResolveActionCorrelated = motionActionLines.length === 0 ||
    motionActionLines.some(line => motionActionLineMatchesFrontResolve(line, probe.frontResolve));
  const liveFrontResolveObserved = liveResolveLines.length > 0;
  const liveFrontResolveHit = liveResolveLines.some(line => {
    const resolve = frontResolveFromMotionLine(line);
    return resolve?.hit === '1' || resolve?.hit === 'true' || resolve?.hit === true;
  });
  const liveFrontResolveActionCorrelated = motionActionLines.length === 0 ||
    motionActionLines.some(line =>
      motionActionLineMatchesLiveFrontResolve(line) ||
      motionLineMatchesExpectedFrontResolve(line, probe.frontResolve)
    );
  const motionLocked = sliceSummary.actionLines.some(line => /\[MOTION-DOWN\].*\block=1\b/.test(line));
  const screenshotPath = `/tmp/krkr-system-menu-probe-${scenario.id}-${String(index + 1).padStart(2, '0')}-${probe.id}-attempt${attempt}.png`;
  await saveCanvasPng(page, screenshotPath);
  return {
    id: probe.id,
    kind: probe.kind,
    attempt,
    note: probe.note,
    point: probe.point,
    layoutSource: probe.layoutSource,
    frontResolve: probe.frontResolve,
    preflight: probe.preflight,
    valuePoint: probe.valuePoint,
    page: {
      x: Number(result.mapped.page.x.toFixed(2)),
      y: Number(result.mapped.page.y.toFixed(2)),
    },
    targetPage: result.targetMapped ? {
      x: Number(result.targetMapped.page.x.toFixed(2)),
      y: Number(result.targetMapped.page.y.toFixed(2)),
    } : null,
    sdl: result.sdl.map(e => ({
      phase: e.phase,
      rawX: e.rawX,
      rawY: e.rawY,
      drawX: e.drawX,
      drawY: e.drawY,
    })),
    downSdl: (result.downSdl || []).map(e => ({
      phase: e.phase,
      rawX: e.rawX,
      rawY: e.rawY,
      drawX: e.drawX,
      drawY: e.drawY,
    })),
    layers: result.layers.map(e => ({
      phase: e.phase,
      x: e.x,
      y: e.y,
      hit: e.hit,
      name: e.name,
      capture: e.capture,
    })),
    downLayers: (result.downLayers || []).map(e => ({
      phase: e.phase,
      x: e.x,
      y: e.y,
      hit: e.hit,
      name: e.name,
      capture: e.capture,
    })),
    domEvents: {
      count: domEvents.length,
      types: domEvents.reduce((acc, event) => {
        acc[event.type] = (acc[event.type] || 0) + 1;
        return acc;
      }, {}),
      events: domEvents.slice(0, 12),
    },
    actionLines: sliceSummary.actionLines,
    assetLines: sliceSummary.assetLines,
    fatalLines: sliceSummary.fatalLines,
    systemLines: sliceSummary.systemLines,
    slotAction: {
      dryRunRequested,
      dryRunSlotRequested: !!probe.dryRunSlotAction,
      dryRunEnabled,
      dryRunActionPrefixes: probe.dryRunActionPrefixes || [],
      motionDown: slotMotionDown,
      motionFocus: slotMotionFocus,
      motionCheckContains: slotMotionCheck,
      motionAction: slotAction,
      dryRunAction: slotActionDryRun,
      anyDryRunAction: motionActionDryRun,
    },
    liveFrontResolve: {
      observed: liveFrontResolveObserved,
      hit: liveFrontResolveHit,
      actionLineCount: motionActionLiveResolveLines.length,
      actionCorrelated: liveFrontResolveActionCorrelated,
      sample: liveResolveLines.slice(0, 4).map(line => ({
        line,
        resolve: frontResolveFromMotionLine(line),
      })),
    },
    screenshots: {
      before: beforeState,
      down: downState,
      after: afterState,
    },
    frameDelta: (afterState.frameCount || 0) - (beforeState.frameCount || 0),
    screenshotPath,
    downScreenshotPath,
    checks: {
      noFatal: sliceSummary.fatalLines.length === 0,
      domEventCaptured: domEvents.length > 0,
      engineEventCaptured: result.sdl.length > 0 || result.layers.length > 0 || motionActivityHit,
      engineEventAtTarget: motionActivityHit || engineEventAtPoint(result, probe.point, eventPhases),
      eventCaptured: domEvents.length > 0 && (motionActivityHit || engineEventAtPoint(result, probe.point, eventPhases)),
      frontResolveHit,
      frontResolveActionGap,
      frontResolveActionCorrelated,
      liveFrontResolveObserved,
      liveFrontResolveHit,
      liveFrontResolveActionCorrelated,
      motionLocked,
      slotPressDryRun: !probe.expectSlotAction || (dryRunEnabled && slotMotionDown && slotMotionFocus && slotMotionCheck && slotAction && slotActionDryRun),
      motionPressDryRun: !dryRunRequested || (dryRunEnabled && slotMotionDown && motionActionDryRunMatches),
      screenshotCaptured: afterState.ok,
    },
  };
}

function makeLayoutInterestSpec(scenario) {
  const exact = new Set();
  const includes = new Set();
  const regexSegmentGroups = [];
  const seenRegexGroupKeys = new Set();
  const pushRegexSegments = segments => {
    const normalized = (segments || []).map(value => String(value)).filter(Boolean);
    if (!normalized.length) return;
    const key = normalized.join('\u0001');
    if (seenRegexGroupKeys.has(key)) return;
    seenRegexGroupKeys.add(key);
    regexSegmentGroups.push(normalized);
  };
  for (const probe of scenario.probes || []) {
    const layout = probe.layout || {};
    for (const value of layout.nameEquals || []) exact.add(String(value));
    for (const value of layout.nameIncludes || []) includes.add(String(value));
    if (layout.nameRegex) {
      const pattern = String(layout.nameRegex);
      const body = pattern.replace(/^\^/, '').replace(/\$$/, '');
      const segments = [];
      let current = '';
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === '\\' && i + 1 < body.length) {
          current += body[i + 1];
          i++;
          continue;
        }
        if (ch === '.' && i + 1 < body.length && (body[i + 1] === '*' || body[i + 1] === '+')) {
          if (current) segments.push(current);
          current = '';
          i++;
          continue;
        }
        if ('^$*+?()[]{}|'.includes(ch)) {
          if (current) segments.push(current);
          current = '';
          continue;
        }
        current += ch;
      }
      if (current) segments.push(current);
      pushRegexSegments(segments);
    }
  }
  return {
    exact: [...exact],
    includes: [...includes],
    regexSegmentGroups,
  };
}

function makeLayoutCalibrationScript(scenario) {
  const interest = makeLayoutInterestSpec(scenario);
  const nameMatchConditions = [
    ...interest.exact.map(value => `if (nameText == ${JSON.stringify(value)}) return true;`),
    ...interest.includes.map(value => `if (nameText.indexOf(${JSON.stringify(value)}) >= 0) return true;`),
    ...interest.regexSegmentGroups.map(segments =>
      `if (${segments.map(value => `nameText.indexOf(${JSON.stringify(value)}) >= 0`).join(' && ')}) return true;`
    ),
  ].join('\n    ');
  return String.raw`
(function(){
  var lines = [];
  var dumpPhaseText = "init";
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  var maxRows = 256;
  var prop = function(obj, key) {
    try { return obj[key]; } catch(e) { return void; }
  };
  var nameLooksRelevant = function(name) {
    var nameText = "" + (name === void ? "" : name);
    if (nameText == "" || nameText == "void") return false;
    ` + nameMatchConditions + String.raw`
    return false;
  };
  try {
    dumpPhaseText = "link";
    Plugins.link("motionplayer.dll");
    dumpPhaseText = "resource-manager";
    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
    dumpPhaseText = "load";
    rm.load("` + scenario.asset + String.raw`");
    dumpPhaseText = "dump";
    var dump = rm.getResourceDump(-1);
    dumpPhaseText = "header";
    lines.add("layout.header|asset=` + scenario.asset + String.raw`|valid=" + asText(dump.valid) + "|layoutCount=" + asText(dump.layoutCount));
    dumpPhaseText = "layouts";
    var matched = 0;
    for (var i = 0; dump.layouts !== void && i < dump.layouts.count; i++) {
      dumpPhaseText = "layout#" + i;
      try {
        var layout = dump.layouts[i];
        var ln = asText(prop(layout, "name"));
        if (nameLooksRelevant(ln)) {
          matched++;
          if (ln.indexOf("bttab_") >= 0) lines.add("BTTAB_FOUND: " + ln + " ctx=" + asText(prop(layout, "contextObjectName")));
          lines.add(
            "layout.raw" +
            "|asset=` + scenario.asset + String.raw`" +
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
          if (matched >= maxRows) {
            lines.add("layout.truncated|asset=` + scenario.asset + String.raw`|matched=" + matched + "|limit=" + maxRows);
            break;
          }
        }
      } catch(rowError) {
        lines.add("layout.error|asset=` + scenario.asset + String.raw`|index=" + i + "|error=" + asText(rowError));
      }
    }
    return "OK\n" + lines.join("\n");
  } catch(e) {
    return "ERR|phase=" + dumpPhaseText + "|error=" + e;
  }
})()
`;
}

function tjsString(value) {
  return JSON.stringify(String(value ?? ''));
}

function frontResolveContextForProbe(scenario, probe) {
  const selected = probe.layoutSource?.selected || {};
  const contextParts = String(selected.context || '').split('/');
  const spec = probe.layout || {};
  return {
    chara: selected.contextObject || contextParts[0] || spec.contextObjectPriority?.[0] || scenario.id.toUpperCase(),
    motion: selected.contextMotion || contextParts[1] || spec.contextMotionPriority?.[0] || 'show',
  };
}

function makeFrontResolveScript(scenario, probes) {
  const entries = probes.map(probe => ({
    id: probe.id,
    asset: scenario.asset,
    point: probe.point,
    ...frontResolveContextForProbe(scenario, probe),
  }));
  const body = entries.map(entry => String.raw`
    try {
      var p = new Motion.Player(rm);
      p.load(` + tjsString(entry.asset) + String.raw`);
      p.chara = ` + tjsString(entry.chara) + String.raw`;
      p.motion = ` + tjsString(entry.motion) + String.raw`;
      var resolved = p.resolveFrontHit(` + Number(entry.point.x) + String.raw`, ` + Number(entry.point.y) + String.raw`);
      var firstCandidate = resolved.candidates !== void && resolved.candidates.count > 0 ? resolved.candidates[0] : void;
      var hitAreaCandidate = void;
      if (resolved.candidates !== void) {
        for (var ci = 0; ci < resolved.candidates.count; ci++) {
          var candidate = resolved.candidates[ci];
          if (candidate.hitRole == "hit-area") {
            hitAreaCandidate = candidate;
            break;
          }
        }
      }
      lines.add(
        "resolve.raw" +
        "|probe=" + ` + tjsString(entry.id) + String.raw` +
        "|asset=" + asText(` + tjsString(entry.asset) + String.raw`) +
        "|chara=" + asText(p.chara) +
        "|motion=" + asText(p.motion) +
        "|x=" + asText(` + Number(entry.point.x) + String.raw`) +
        "|y=" + asText(` + Number(entry.point.y) + String.raw`) +
        "|frontHitShapeCount=" + asText(resolved.frontHitShapeCount) +
        "|frontHitObjectStateCount=" + asText(resolved.frontHitObjectStateCount) +
        "|pointHitObjectStateCount=" + asText(resolved.pointHitObjectStateCount) +
        "|pointDrawObjectStateCount=" + asText(resolved.pointDrawObjectStateCount) +
        "|hit=" + asText(resolved.hit) +
        "|name=" + asText(resolved.name) +
        "|object=" + asText(resolved.hitObjectName) +
        "|objectPath=" + asText(resolved.hitObjectPath) +
        "|state=" + asText(resolved.hitStateName) +
        "|stateClass=" + asText(resolved.hitStateClass) +
        "|stateGroup=" + asText(resolved.hitStateGroup) +
        "|statePath=" + asText(resolved.hitStatePath) +
        "|part=" + asText(resolved.hitPartName) +
        "|role=" + asText(resolved.hitRole) +
        "|proxy=" + asText(resolved.layoutProxy) +
        "|overlap=" + asText(resolved.overlapCount) +
        "|candidateSampleCount=" + asText(resolved.candidateSampleCount) +
        "|semanticResolveMode=" + asText(resolved.semanticResolveMode) +
        "|semanticName=" + asText(resolved.semanticName) +
        "|semanticObject=" + asText(resolved.semanticObjectName) +
        "|semanticObjectPath=" + asText(resolved.semanticObjectPath) +
        "|semanticState=" + asText(resolved.semanticStateName) +
        "|semanticStateClass=" + asText(resolved.semanticStateClass) +
        "|semanticStateGroup=" + asText(resolved.semanticStateGroup) +
        "|semanticStatePath=" + asText(resolved.semanticStatePath) +
        "|semanticPart=" + asText(resolved.semanticPartName) +
        "|semanticRole=" + asText(resolved.semanticRole) +
        "|semanticProxy=" + asText(resolved.semanticLayoutProxy) +
        "|firstCandidate=" + asText(firstCandidate !== void ? firstCandidate.name : "void") +
        "|firstCandidateObject=" + asText(firstCandidate !== void ? firstCandidate.hitObjectName : "void") +
        "|firstCandidateRole=" + asText(firstCandidate !== void ? firstCandidate.hitRole : "void") +
        "|hitAreaCandidate=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.name : "void") +
        "|hitAreaObject=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.hitObjectName : "void") +
        "|hitAreaRole=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.hitRole : "void")
      );
    } catch(resolveError) {
      lines.add("resolve.error|probe=" + ` + tjsString(entry.id) + String.raw` + "|error=" + asText(resolveError));
    }
`).join('\n');
  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  try {
    Plugins.link("motionplayer.dll");
    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
` + body + String.raw`
    return "OK\n" + lines.join("\n");
  } catch(e) {
    return "ERR|error=" + asText(e);
  }
})()
`;
}

function parseNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseLayoutRows(rows) {
  return rows
    .filter(row => row.step === 'layout.raw')
    .map(row => {
      const values = row.values;
      const layout = {
        asset: values.asset,
        name: values.name || '',
        object: values.object || '',
        motion: values.motion || '',
        contextObject: values.contextObject || '',
        contextMotion: values.contextMotion || '',
        left: parseNumber(values.left),
        top: parseNumber(values.top),
        width: parseNumber(values.width),
        height: parseNumber(values.height),
        centerX: parseNumber(values.centerX),
        centerY: parseNumber(values.centerY),
        drawCount: parseNumber(values.drawCount),
      };
      if (layout.centerX === null && layout.left !== null && layout.width !== null) {
        layout.centerX = layout.left + layout.width / 2;
      }
      if (layout.centerY === null && layout.top !== null && layout.height !== null) {
        layout.centerY = layout.top + layout.height / 2;
      }
      return layout;
    });
}

function parseFrontResolveRows(rows) {
  const byProbe = {};
  rows.forEach(row => {
    const probe = row.values?.probe;
    if (!probe) return;
    if (row.step === 'resolve.error') {
      byProbe[probe] = {
        ok: false,
        error: row.values.error || row.raw,
      };
      return;
    }
    if (row.step !== 'resolve.raw') return;
    byProbe[probe] = {
      ok: true,
      hit: row.values.hit,
      name: row.values.name,
      object: row.values.object,
      hitObjectName: row.values.object,
      objectPath: row.values.objectPath,
      state: row.values.state,
      stateClass: row.values.stateClass,
      stateGroup: row.values.stateGroup,
      statePath: row.values.statePath,
      part: row.values.part,
      role: row.values.role,
      proxy: row.values.proxy,
      overlap: parseNumber(row.values.overlap),
      frontHitShapeCount: parseNumber(row.values.frontHitShapeCount),
      frontHitObjectStateCount: parseNumber(row.values.frontHitObjectStateCount),
      pointHitObjectStateCount: parseNumber(row.values.pointHitObjectStateCount),
      pointDrawObjectStateCount: parseNumber(row.values.pointDrawObjectStateCount),
      candidateSampleCount: parseNumber(row.values.candidateSampleCount),
      semanticResolveMode: row.values.semanticResolveMode,
      semanticName: row.values.semanticName,
      semanticObject: row.values.semanticObject,
      semanticObjectName: row.values.semanticObject,
      semanticObjectPath: row.values.semanticObjectPath,
      semanticState: row.values.semanticState,
      semanticStateClass: row.values.semanticStateClass,
      semanticStateGroup: row.values.semanticStateGroup,
      semanticStatePath: row.values.semanticStatePath,
      semanticPart: row.values.semanticPart,
      semanticRole: row.values.semanticRole,
      semanticProxy: row.values.semanticProxy,
      firstCandidate: row.values.firstCandidate,
      firstCandidateObject: row.values.firstCandidateObject,
      firstCandidateRole: row.values.firstCandidateRole,
      hitAreaCandidate: row.values.hitAreaCandidate,
      hitAreaObject: row.values.hitAreaObject,
      hitAreaRole: row.values.hitAreaRole,
      chara: row.values.chara,
      motion: row.values.motion,
      point: {
        x: parseNumber(row.values.x),
        y: parseNumber(row.values.y),
      },
    };
  });
  return byProbe;
}

function lowerList(values) {
  return (values || []).map(value => String(value).toLowerCase());
}

function fieldMatches(value, wanted) {
  if (!wanted || wanted.length === 0) return true;
  return lowerList(wanted).includes(String(value || '').toLowerCase());
}

function layoutNameMatches(layout, spec) {
  const name = String(layout.name || '');
  const lowerName = name.toLowerCase();
  if (spec.nameEquals && !fieldMatches(name, spec.nameEquals)) return false;
  if (spec.objectEquals && !fieldMatches(layout.object, spec.objectEquals)) return false;
  if (spec.motionEquals && !fieldMatches(layout.motion, spec.motionEquals)) return false;
  if (spec.contextObjectPriority && !fieldMatches(layout.contextObject, spec.contextObjectPriority)) return false;
  if (spec.contextMotionPriority && !fieldMatches(layout.contextMotion, spec.contextMotionPriority)) return false;
  if (spec.nameIncludes) {
    const needles = Array.isArray(spec.nameIncludes) ? spec.nameIncludes : [spec.nameIncludes];
    if (!needles.every(needle => lowerName.includes(String(needle).toLowerCase()))) return false;
  }
  if (spec.nameRegex && !(new RegExp(spec.nameRegex, 'i')).test(name)) return false;
  return true;
}

function isUsableLayoutRect(layout) {
  if (![layout.left, layout.top, layout.width, layout.height, layout.centerX, layout.centerY].every(Number.isFinite)) return false;
  if (layout.width <= 3 || layout.height <= 3) return false;
  const area = layout.width * layout.height;
  if (area <= 16 || area >= 500000) return false;
  return layout.left < 1280 && layout.top < 720 &&
    layout.left + layout.width > 0 && layout.top + layout.height > 0 &&
    layout.centerX >= 0 && layout.centerX <= 1280 &&
    layout.centerY >= 0 && layout.centerY <= 720;
}

function priorityScore(value, priority, weight) {
  if (!priority || priority.length === 0) return 0;
  const idx = lowerList(priority).indexOf(String(value || '').toLowerCase());
  return idx >= 0 ? weight - idx * Math.max(1, Math.floor(weight / 20)) : 0;
}

function scoreLayout(layout, spec) {
  let score = 0;
  score += priorityScore(layout.contextObject, spec.contextObjectPriority, 5000);
  score += priorityScore(layout.contextMotion, spec.contextMotionPriority, 2000);
  score += priorityScore(layout.name, spec.nameEquals, 10000);
  score += priorityScore(layout.object, spec.objectEquals, 1200);
  score += priorityScore(layout.motion, spec.motionEquals, 800);
  if (/\/area$/i.test(layout.name)) score += 220;
  if (/area$/i.test(layout.object)) score += 120;
  if (/^(show|normal|show2|hide)$/i.test(layout.contextMotion)) score += 50;
  if (layout.left >= 0 && layout.top >= 0) score += 100;
  const area = layout.width * layout.height;
  if (area > 0) score -= Math.min(400, area / 2500);
  return score;
}

function selectLayoutForProbe(layouts, probe) {
  const spec = probe.layout;
  if (!spec) {
    return {
      resolved: false,
      fallback: true,
      reason: 'probe has no layout selector',
      selected: null,
      candidates: [],
      candidateCount: 0,
    };
  }
  const candidates = layouts
    .filter(isUsableLayoutRect)
    .filter(layout => layoutNameMatches(layout, spec))
    .map(layout => ({ ...layout, score: scoreLayout(layout, spec) }))
    .sort((a, b) => b.score - a.score || a.top - b.top || a.left - b.left);
  const selected = candidates[0] || null;
  return {
    resolved: !!selected,
    fallback: !selected,
    reason: selected ? 'layout selector matched' : 'layout selector did not match; using fallback point',
    selected,
    candidates: candidates.slice(0, 8),
    candidateCount: candidates.length,
  };
}

function makeLayoutDrivenProbes(scenario, layouts) {
  return (scenario.probes || []).map(probe => {
    const selected = selectLayoutForProbe(layouts, probe);
    if (!selected.selected) {
      return {
        ...probe,
        point: { ...probe.point },
        layoutSource: {
          ...selected,
          selected: null,
          candidates: selected.candidates.map(compactLayout),
        },
      };
    }
    const layout = selected.selected;
    const bias = probe.layout?.pointBias || {};
    const biasX = Number.isFinite(bias.x) ? bias.x : 0.5;
    const biasY = Number.isFinite(bias.y) ? bias.y : 0.5;
    const point = {
      x: Math.round(layout.left + layout.width * Math.max(0, Math.min(1, biasX))),
      y: Math.round(layout.top + layout.height * Math.max(0, Math.min(1, biasY))),
      name: probe.point?.name || probe.id,
    };
    return {
      ...probe,
      point,
      layoutSource: {
        ...selected,
        selected: compactLayout(layout),
        candidates: selected.candidates.map(compactLayout),
        fallbackPoint: probe.point,
      },
    };
  });
}

async function collectLayoutCalibration(page, scenario) {
  const raw = await evalTjs(page, makeLayoutCalibrationScript(scenario)).catch(err => `ERR|${err.message}`);
  const rows = parsePipeTable(raw);
  const layouts = parseLayoutRows(rows);
  const generatedProbes = makeLayoutDrivenProbes(scenario, layouts);
  const collectFrontResolve = scenario.isolatedFrontResolve !== false;
  const frontResolveRaw = collectFrontResolve && generatedProbes.length
    ? await evalTjs(page, makeFrontResolveScript(scenario, generatedProbes)).catch(err => `ERR|${err.message}`)
    : 'SKIPPED|frontResolveDisabled';
  const frontResolveRows = parsePipeTable(frontResolveRaw);
  const frontResolveByProbe = parseFrontResolveRows(frontResolveRows);
  const generatedProbesWithResolve = generatedProbes.map(probe => ({
    ...probe,
    frontResolve: frontResolveByProbe[probe.id] || null,
  }));
  const candidates = generatedProbes.flatMap(probe =>
    (probe.layoutSource?.candidates || []).map(candidate => ({
      probe: probe.id,
      point: probe.point.name,
      ...candidate,
    }))
  );
  const unresolved = generatedProbes.filter(probe => probe.layout && !probe.layoutSource?.resolved);
  return {
    ok: /^OK\b/.test(String(raw || '')),
    rawPreview: String(raw || '').split(/\r?\n/).slice(0, 20).join('\n'),
    frontResolveRawPreview: String(frontResolveRaw || '').split(/\r?\n/).slice(0, 20).join('\n'),
    header: rows.find(row => row.step === 'layout.header')?.values || null,
    layoutCount: layouts.length,
    rawLayoutRows: layouts.length,
    probes: generatedProbesWithResolve.map(probe => ({
      id: probe.id,
      point: probe.point,
      layoutResolved: !!probe.layoutSource?.resolved,
      selected: probe.layoutSource?.selected || null,
      frontResolve: compactFrontResolve(probe.frontResolve),
      candidateCount: probe.layoutSource?.candidateCount || 0,
    })),
    candidates,
    generatedProbes: generatedProbesWithResolve,
    checks: {
      allLayoutProbesResolved: unresolved.length === 0,
      allFrontResolveCollected: generatedProbesWithResolve.every(probe =>
        !probe.layoutSource?.resolved || probe.frontResolve?.hit === '1' || probe.frontResolve?.hit === true
      ),
      unresolved: unresolved.map(probe => probe.id),
    },
  };
}

function makeCoordinateProbeCalibration(scenario) {
  const generatedProbes = (scenario.probes || []).map(probe => ({
    ...probe,
    point: { ...probe.point },
    layoutSource: probe.layout ? {
      resolved: false,
      fallback: true,
      reason: 'isolated layout calibration skipped; using verified click-first coordinate probe',
      selected: null,
      candidates: [],
      candidateCount: 0,
      fallbackPoint: probe.point,
    } : null,
    frontResolve: null,
  }));
  return {
    ok: true,
    rawPreview: 'SKIPPED|coordinateProbeMode',
    frontResolveRawPreview: 'SKIPPED|coordinateProbeMode',
    header: { asset: scenario.asset, mode: 'coordinate-probe' },
    layoutCount: 0,
    rawLayoutRows: 0,
    probes: generatedProbes.map(probe => ({
      id: probe.id,
      point: probe.point,
      layoutResolved: false,
      selected: null,
      frontResolve: null,
      candidateCount: 0,
    })),
    candidates: [],
    generatedProbes,
    checks: {
      allLayoutProbesResolved: true,
      allFrontResolveCollected: true,
      coordinateProbeMode: true,
      isolatedLayoutCalibrationSkipped: true,
      unresolved: [],
    },
  };
}

async function collectIsolatedLayoutCalibration(browser, scenario, index, suiteT0) {
  if (scenario.skipIsolatedLayoutCalibration) {
    log(suiteT0, `layout:${scenario.id}`, 'skipping isolated layout survey; using verified click-first coordinate probes');
    return makeCoordinateProbeCalibration(scenario);
  }
  let lastResult = null;
  for (let pageAttempt = 1; pageAttempt <= 3; pageAttempt++) {
    const result = await collectIsolatedLayoutCalibrationAttempt(browser, scenario, index, suiteT0, pageAttempt);
    lastResult = result;
    if (result.ok && result.checks?.allLayoutProbesResolved) return result;
    await sleep(700);
  }
  return lastResult;
}

async function collectIsolatedLayoutCalibrationAttempt(browser, scenario, index, suiteT0, pageAttempt) {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const tag = `layout:${scenario.id}`;
  const layoutEvents = [];
  page.on('console', msg => {
    const text = msg.text();
    layoutEvents.push({ text, type: msg.type(), time: Date.now() });
    if (isImportantConsole(text)) {
      const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
      console.log(`[+${elapsed}s][${tag}][${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => {
    log(suiteT0, `${tag}][PAGE_ERROR`, err.message);
  });

  try {
    log(suiteT0, tag, `isolated layout survey index=${index + 1} pageAttempt=${pageAttempt}`);
    await page.goto(`${SERVER_URL}?loglevel=2&layout_survey=${Date.now()}_${scenario.id}_${pageAttempt}${SCRIPT_SNIPPET_DUMP ? '&script_snippet_dump=1' : ''}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(() => globalThis.Module && typeof Module.evalTJS === 'function', {
      timeout: 30000,
    });
    await waitForTitleReady(page, layoutEvents);
    let result = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      result = await collectLayoutCalibration(page, scenario);
      const resolved = !!result.checks?.allLayoutProbesResolved;
      log(suiteT0, tag, `pageAttempt=${pageAttempt} attempt=${attempt} ok=${result.ok} resolved=${resolved} candidates=${result.candidates.length}`);
      if (result.ok && resolved) break;
      await sleep(600);
    }
    return result;
  } catch (err) {
    const rawPreview = `ERR|${err.message}`;
    log(suiteT0, tag, rawPreview);
    return {
      ok: false,
      rawPreview,
      header: null,
      layoutCount: 0,
      rawLayoutRows: 0,
      probes: [],
      candidates: [],
      generatedProbes: [],
      checks: {
        allLayoutProbesResolved: false,
        unresolved: (scenario.probes || []).filter(probe => probe.layout).map(probe => probe.id),
      },
    };
  } finally {
    if (!HEADED) await page.close();
  }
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

  for (let i = 0; i < 90 && !foundTarget; i++) {
    await clickEngine(page, ADVANCE_POINTS[i % ADVANCE_POINTS.length], events, t0, tag);
    if (i % 10 === 9) await page.keyboard.press('Enter');
    const text = events.map(e => e.text).join('\n');
    foundTarget = text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて');
    await sleep(250);
  }

  const stableStart = events.length;
  const stable = await waitForTextClickWait(events, stableStart, 8000);
  log(t0, tag, `text click-wait ${stable ? JSON.stringify(stable) : 'not observed before timeout'}`);
  await sleep(500);
  if (!foundTarget) throw new Error('Failed to reach first text before menu click');
}

async function runScenario(browser, scenario, index, suiteT0, layoutCalibration) {
  const scenarioForRun = {
    ...scenario,
    probes: RUN_PROBES ? (layoutCalibration?.generatedProbes || scenario.probes || []) : [],
  };
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const t0 = Date.now();
  const events = [];
  const tag = scenario.id;

  page.on('console', msg => {
    const text = msg.text();
    const item = {
      scenario: scenarioForRun.id,
      time: Date.now(),
      type: msg.type(),
      text,
      sdl: parseInputSdl(text),
      layer: parseInputLayer(text),
    };
    events.push(item);
    if (text.includes(TARGET_TEXT) || text.includes('知らない風景') || text.includes('車窓から流れて') || isImportantConsole(text)) {
      const elapsed = ((Date.now() - suiteT0) / 1000).toFixed(2);
      console.log(`[+${elapsed}s][${tag}][${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => {
    const text = `[PAGE_ERROR] ${err.message}`;
    events.push({ scenario: scenarioForRun.id, time: Date.now(), type: 'pageerror', text });
    log(suiteT0, `${tag}][PAGE_ERROR`, err.message);
  });

  try {
    log(suiteT0, tag, `launch headed=${HEADED} index=${index + 1}/${SCENARIOS.length}`);
    await page.goto(`${SERVER_URL}?loglevel=2&click_trace=1&system_menu_survey=${Date.now()}_${scenarioForRun.id}${SCRIPT_SNIPPET_DUMP ? '&script_snippet_dump=1' : ''}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await installDomInputCapture(page);

    await enterFirstText(page, events, suiteT0, tag);
    const beforePath = `/tmp/krkr-system-menu-before-${scenarioForRun.id}.png`;
    const openPath = `/tmp/krkr-system-menu-open-${scenarioForRun.id}.png`;
    const returnPath = `/tmp/krkr-system-menu-return-${scenarioForRun.id}.png`;
    await saveCanvasPng(page, beforePath);
    const beforeState = await canvasState(page);
    const beforeFrame = beforeState.frameCount || 0;

    const clickStart = events.length;
    const clickResult = await clickEngine(page, scenarioForRun.point, events, suiteT0, tag);
    await waitUntil(events, clickStart, e => new RegExp(`\\[SYSTEM-ACTION\\].*name=${scenarioForRun.action}\\b`).test(e.text), 4000);
    await sleep(1800);
    const renderWait = await waitForMenuRendered(page, events, clickStart, scenarioForRun, suiteT0, tag);
    const openState = renderWait.state;
    await saveCanvasPng(page, openPath);
    const openAfterArtifactState = await canvasState(page);
    await sleep(1500);
    const openEnd = events.length;

    let configTextSetup = null;
    let probesForRun = scenarioForRun.probes || [];
    if (RUN_PROBES && scenarioForRun.id === 'system') {
      const setupStart = events.length;
      await setMotionActionDryRun(page, { enabled: false, trace: false }).catch(() => false);
      const setup = await clickConfigTextTab(page, events, suiteT0, tag);
      const setupSlice = events.slice(setupStart);
      const setupSummary = summarizeSlice(setupSlice, scenarioForRun);
      configTextSetup = {
        ok: !setup.error && setup.state?.ok && setup.state?.header?.chara === 'CONFIG_TEXT',
        error: setup.error || null,
        state: compactLiveConfigMotionState(setup.state),
        click: compactProbeClickResult(setup.result),
        actionObserved: setupSlice.some(e => CONFIG_TEXT_TAB_ACTION_RE.test(e.text)) ||
          (setup.result?.lines || []).some(line => CONFIG_TEXT_TAB_ACTION_RE.test(line)) ||
          (setup.result?.lines || []).includes('already CONFIG_TEXT'),
        fatalLines: setupSummary.fatalLines,
      };
      probesForRun = probesForRun.filter(probe => probe.id !== 'tab-text-press');
    }

    const probes = [];
    for (let i = 0; i < probesForRun.length; i++) {
      const probe = probesForRun[i];
      const dryRunConfig = {
        enabled: !!probe.dryRunSlotAction || (probe.dryRunActionPrefixes || []).length > 0,
        trace: true,
        slotOnly: !!probe.dryRunSlotAction,
        prefixes: probe.dryRunActionPrefixes || [],
      };
      await setMotionActionDryRun(page, dryRunConfig);
      try {
        probes.push(await runInternalProbe(page, events, scenarioForRun, probe, i, suiteT0));
      } finally {
        await setMotionActionDryRun(page, { enabled: false, trace: false }).catch(() => false);
      }
    }

    const returnStart = events.length;
    const returnState = OPEN_ONLY ? openState : await (async () => {
      if (RETURN_ONLY) await sleep(6500);
      await page.keyboard.press('Escape');
      await sleep(1500);
      const state = await canvasState(page);
      await saveCanvasPng(page, returnPath);
      return state;
    })();

    const clickSlice = events.slice(clickStart, openEnd);
    const returnSlice = events.slice(returnStart);
    const clickSummary = summarizeSlice(clickSlice, scenarioForRun);
    const returnSummary = summarizeSlice(returnSlice, scenarioForRun);
    const expectedSlotActionProbes = probes.filter(probe => probe.slotAction?.dryRunSlotRequested);
    const expectedDryRunActionProbes = probes.filter(probe => probe.slotAction?.dryRunRequested);
    const checks = {
      quickMenuDown: clickResult.layers.some(layer => layer.phase === 'down' && layer.name === 'QuickMenu'),
      motionAction: clickSummary.actionLines.some(line => new RegExp(`\\[MOTION-ACTION\\].*name=${scenarioForRun.motion}\\b`).test(line)),
      systemAction: clickSummary.actionLines.some(line => new RegExp(`\\[SYSTEM-ACTION\\].*name=${scenarioForRun.action}\\b`).test(line)),
      noFatalAfterOpen: clickSummary.fatalLines.length === 0,
      openScreenshotCaptured: openState.ok,
    };
    if (!OPEN_ONLY) {
      Object.assign(checks, {
        returnNoFatal: returnSummary.fatalLines.length === 0,
        returnScreenshotCaptured: returnState.ok,
      });
      if (RUN_PROBES) {
        Object.assign(checks, {
          probesNoFatal: probes.every(probe => probe.checks.noFatal),
          probesCaptured: probes.length > 0 && probes.every(probe => probe.checks.eventCaptured),
          configTextTabMotionAction: !configTextSetup || configTextSetup.actionObserved,
          configTextPageReady: !configTextSetup || configTextSetup.ok,
          configTextSetupNoFatal: !configTextSetup || configTextSetup.fatalLines.length === 0,
          slotPressDryRun: expectedSlotActionProbes.length === 0 ||
            expectedSlotActionProbes.every(probe => probe.checks.slotPressDryRun),
          motionPressDryRun: expectedDryRunActionProbes.length === 0 ||
            expectedDryRunActionProbes.every(probe => probe.checks.motionPressDryRun),
          layoutCalibrationCollected: !!layoutCalibration,
          layoutDrivenProbesResolved: !!layoutCalibration?.checks?.allLayoutProbesResolved,
          liveFrontResolveActionObserved: probes.every(probe =>
            !probe.actionLines.some(line => /\[MOTION-ACTION(?:-DRYRUN)?\]/.test(line)) ||
            probe.liveFrontResolve?.actionLineCount > 0
          ),
          liveFrontResolveActionCorrelated: probes.every(probe => probe.checks.liveFrontResolveActionCorrelated),
        });
      }
    }
    const summary = {
      id: scenario.id,
      mode: OPEN_ONLY ? 'open-only' : (RETURN_ONLY ? 'return-only' : 'survey'),
      point: scenarioForRun.point,
      motion: scenarioForRun.motion,
      action: scenarioForRun.action,
      asset: scenarioForRun.asset,
      page: {
        x: Number(clickResult.mapped.page.x.toFixed(2)),
        y: Number(clickResult.mapped.page.y.toFixed(2)),
      },
      sdl: clickResult.sdl.map(e => ({
        phase: e.phase,
        rawX: e.rawX,
        rawY: e.rawY,
        drawX: e.drawX,
        drawY: e.drawY,
      })),
      layers: clickResult.layers.map(e => ({
        phase: e.phase,
        x: e.x,
        y: e.y,
        hit: e.hit,
        name: e.name,
        capture: e.capture,
      })),
      frames: {
        before: beforeFrame,
        open: openState.frameCount || 0,
        return: returnState.frameCount || 0,
        openDelta: (openState.frameCount || 0) - beforeFrame,
        returnDelta: (returnState.frameCount || 0) - (openState.frameCount || 0),
      },
      screenshots: {
        before: beforeState,
        open: openState,
        openAfterArtifact: openAfterArtifactState,
        return: returnState,
      },
      artifacts: { beforePath, openPath, returnPath: OPEN_ONLY ? null : returnPath },
      layoutCalibration,
      configTextSetup,
      click: clickSummary,
      probes,
      returnAttempt: returnSummary,
      scriptSnips: events
        .map(e => e.text)
        .filter(line => /\[TJS-SNIP\] (?:custom|override)\.tjs/.test(line))
        .slice(0, 80),
      diagnostics: {
        probeScreenshotCapturedCount: probes.filter(probe => probe.checks.screenshotCaptured).length,
        probeCount: probes.length,
        frontResolveHitCount: probes.filter(probe => probe.checks.frontResolveHit).length,
        frontResolveActionGapCount: probes.filter(probe => probe.checks.frontResolveActionGap).length,
        frontResolveActionCorrelatedCount: probes.filter(probe => probe.checks.frontResolveActionCorrelated).length,
        liveFrontResolveObservedCount: probes.filter(probe => probe.checks.liveFrontResolveObserved).length,
        liveFrontResolveHitCount: probes.filter(probe => probe.checks.liveFrontResolveHit).length,
        liveFrontResolveActionCorrelatedCount: probes.filter(probe => probe.checks.liveFrontResolveActionCorrelated).length,
        layoutCandidateCount: layoutCalibration?.candidates?.length || 0,
        layoutDrivenProbeCount: probes.filter(probe => probe.layoutSource?.resolved).length,
        layoutFallbackProbeCount: probes.filter(probe => probe.layoutSource?.fallback).length,
        menuRenderWait: renderWait,
      },
      checks,
    };
    summary.warnings = checkWarnings(summary.checks);
    summary.blockingOk = blockingChecksPassed(summary.checks);
    summary.ok = summary.blockingOk;
    console.log(`[SYSTEM-MENU-SUMMARY] ${JSON.stringify(compactScenarioSummary(summary))}`);
    return summary;
  } finally {
    if (!HEADED) await page.close();
  }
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

  const summaries = [];
  try {
    const scenarios = FILTER_IDS.length
      ? SCENARIOS.filter(item => FILTER_IDS.includes(item.id))
      : SCENARIOS;
    if (!scenarios.length) throw new Error(`No scenarios selected for ${FILTER_IDS.join(',')}`);
    const layoutCalibrationById = {};
    if (RUN_PROBES) {
      for (let i = 0; i < scenarios.length; i++) {
        layoutCalibrationById[scenarios[i].id] = await collectIsolatedLayoutCalibration(browser, scenarios[i], i, suiteT0);
      }
    }
    for (let i = 0; i < scenarios.length; i++) {
      summaries.push(await runScenario(browser, scenarios[i], i, suiteT0, layoutCalibrationById[scenarios[i].id]));
    }
    fs.writeFileSync(ARTIFACT, JSON.stringify({
      survey: OPEN_ONLY ? 'system_menu_open_only' : (RETURN_ONLY ? 'system_menu_return_only' : 'system_menu'),
      ok: summaries.every(item => item.ok),
      scenarios: summaries,
      capturedAt: new Date().toISOString(),
    }, null, 2));
    log(suiteT0, 'diag', `artifact=${ARTIFACT}`);
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }

  const failed = summaries.filter(item => !item.ok);
  if (failed.length) {
    for (const item of failed) {
      console.error(`[diag] FAIL ${item.id} checks=${JSON.stringify(item.checks)} fatal=${JSON.stringify(item.click.fatalLines)}`);
    }
    process.exit(1);
  }
  log(suiteT0, 'diag', `SUCCESS system menu ${OPEN_ONLY ? 'open-only' : (RETURN_ONLY ? 'return-only' : 'survey')} passed`);
})().catch(err => {
  console.error(err.stack || err.message);
  process.exit(1);
});
