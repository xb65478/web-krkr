const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const TITLE_START = { x: 1153, y: 453, name: 'bt_start' };
const ADVANCE_POINTS = [
  { x: 400, y: 520, name: 'message' },
  { x: 400, y: 300, name: 'center' },
];
const TARGET_TEXT = '知らない風景が、車窓から流れていく。';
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

async function waitForTitleReady(page, events, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const render = globalThis.__krkr_render;
      const canvas = document.getElementById('canvas');
      return !!(render && canvas && canvas.width > 0 && canvas.height > 0);
    }).catch(() => false);
    const titleStable = events.some(e =>
      /\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE2? .*storage=title\.psb|ks=title\.ks lbl=\*wait/i.test(e.text)
    );
    if (ready && titleStable) return;
    await sleep(250);
  }
  throw new Error('Timed out waiting for title-ready frame window');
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
      canvas: { width: canvas.width, height: canvas.height },
    };
  }, point);
}

async function clickEngine(page, point, events, t0, tag, settleMs = 350) {
  const mapped = await engineToPage(page, point);
  log(t0, tag, `click ${point.name} target=(${point.x},${point.y}) page=(${mapped.page.x.toFixed(1)},${mapped.page.y.toFixed(1)})`);
  await page.mouse.move(mapped.page.x, mapped.page.y);
  await sleep(60);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await sleep(settleMs);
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

async function enterFirstText(page, events, t0) {
  let foundTarget = false;
  let sawClickWait = false;
  await waitForTitleReady(page, events);
  await clickEngine(page, TITLE_START, events, t0, 'enter');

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

  const stableStart = events.length;
  const stable = await waitForTextClickWait(events, stableStart, 8000);
  log(t0, 'enter', `text click-wait ${stable ? JSON.stringify(stable) : 'not observed before timeout'}`);
  await sleep(500);
  if (!foundTarget) throw new Error('Failed to reach first text before motion-source probe');
}

function parsePipeTable(raw) {
  const rows = [];
  String(raw || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .forEach(line => {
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

async function evalTjs(page, code) {
  return page.evaluate(script => {
    if (!globalThis.Module || typeof Module.evalTJS !== 'function') {
      return 'ERR|missing Module.evalTJS';
    }
    try {
      return Module.evalTJS(script);
    } catch (err) {
      return `ERR|evalException=${err && err.message ? err.message : String(err)}`;
    }
  }, code);
}

function makeProbeScript(label) {
  return String.raw`
(function(){
  var lines = [];
  var probeLabel = ${JSON.stringify(label)};
  try {
    var kg = Scripts.tryPropGet(global, "kag", void);
    var skipMode = "void"; var autoMode = "void"; var clickWaiting = "void"; var inStable = "void";
    try { if (kg !== void) skipMode = "" + Scripts.tryPropGet(kg, "skipMode", "void"); } catch(eSkip) {}
    try { if (kg !== void) autoMode = "" + Scripts.tryPropGet(kg, "autoMode", "void"); } catch(eAuto) {}
    try { if (kg !== void) clickWaiting = "" + Scripts.tryPropGet(kg, "clickWaiting", "void"); } catch(eClick) {}
    try { if (kg !== void) inStable = "" + Scripts.tryPropGet(kg, "inStable", "void"); } catch(eStable) {}
    lines.add("motion.header|label=" + probeLabel +
      "|hasKag=" + (kg !== void ? "1" : "0") +
      "|skipMode=" + skipMode +
      "|autoMode=" + autoMode +
      "|clickWaiting=" + clickWaiting +
      "|inStable=" + inStable);
    var wo = Scripts.tryPropGet(global, "world_object", void);
    var env = wo !== void ? Scripts.tryPropGet(wo, "env", void) : void;
    var layerList = env !== void ? Scripts.tryPropGet(env, "layerList", void) : void;
    var layerCount = "void";
    try { if (layerList !== void) layerCount = "" + layerList.count; } catch(eCount) {}
    lines.add("motion.env|label=" + probeLabel + "|hasWorld=" + (wo !== void ? "1" : "0") + "|hasEnv=" + (env !== void ? "1" : "0") + "|layerCount=" + layerCount);
    try {
      if (env !== void) {
        var data = env.getImageData("mono_loop");
        var dataStorage = "void"; var dataChara = "void"; var dataMotion = "void"; var dataTick = "void"; var dataSpeed = "void";
        try { if (data !== void) dataStorage = "" + Scripts.tryPropGet(data, "storage", "void"); } catch(eDs) {}
        try { if (data !== void) dataChara = "" + Scripts.tryPropGet(data, "chara", "void"); } catch(eDc) {}
        try { if (data !== void) dataMotion = "" + Scripts.tryPropGet(data, "motion", "void"); } catch(eDm) {}
        try { if (data !== void) dataTick = "" + Scripts.tryPropGet(data, "tickcount", "void"); } catch(eDt) {}
        try { if (data !== void) dataSpeed = "" + Scripts.tryPropGet(data, "speed", "void"); } catch(eDsp) {}
        lines.add("motion.imageData|label=" + probeLabel +
          "|name=mono_loop" +
          "|valid=" + (data !== void ? "1" : "0") +
          "|storage=" + dataStorage +
          "|chara=" + dataChara +
          "|motion=" + dataMotion +
          "|tickcount=" + dataTick +
          "|speed=" + dataSpeed);
      }
    } catch(eData) {
      lines.add("motion.imageData|label=" + probeLabel + "|name=mono_loop|error=" + eData.message);
    }
    if (layerList !== void) {
      var max = layerList.count;
      if (max > 24) max = 24;
      for (var i = 0; i < max; i++) {
        try {
          var lay = layerList[i];
          var name = "void"; var valid = "0"; var show = "void"; var disp = "void"; var imgFile = "void";
          var src = void;
          var target = void;
          var srcValid = "0"; var srcClass = "void"; var srcFilename = "void"; var srcStorage = "void";
          var srcPlaying = "void"; var srcOptions = "void"; var targetValid = "0"; var targetMotionPlaying = "void";
          var mp = void;
          if (lay !== void) {
            valid = "1";
            try { name = "" + Scripts.tryPropGet(lay, "name", "void"); } catch(eName) {}
            try { show = "" + Scripts.tryPropGet(lay, "show", "void"); } catch(eShow) {}
            try { disp = "" + Scripts.tryPropGet(lay, "disp", "void"); } catch(eDisp) {}
            try { imgFile = "" + Scripts.tryPropGet(lay, "imageFile", "void"); } catch(eImg) {}
            try { src = Scripts.tryPropGet(lay, "imageSource", void); } catch(eSrcGet) {}
            srcValid = src !== void ? "1" : "0";
            if (src !== void) {
              try { srcClass = "" + (src instanceof "MotionAffineSourceLayer" ? "MotionAffineSourceLayer" : src instanceof "AffineSourceLayer" ? "AffineSourceLayer" : typeof src); } catch(eClass) {}
              try { srcFilename = "" + Scripts.tryPropGet(src, "filename", "void"); } catch(eSrcFilename) {}
              try { srcStorage = "" + Scripts.tryPropGet(src, "_storage", "void"); } catch(eSrcStorage) {}
              try { srcPlaying = "" + Scripts.tryPropGet(src, "playing", "void"); } catch(eSrcPlaying) {}
              if (srcClass == "MotionAffineSourceLayer") {
                try {
                  var opt = src.getOptions();
                  if (opt !== void) {
                    var optChara = "void"; var optMotion = "void"; var optTick = "void"; var optSpeed = "void";
                    try { optChara = "" + Scripts.tryPropGet(opt, "chara", "void"); } catch(eOptChara) {}
                    try { optMotion = "" + Scripts.tryPropGet(opt, "motion", "void"); } catch(eOptMotion) {}
                    try { optTick = "" + Scripts.tryPropGet(opt, "tickCount", "void"); } catch(eOptTick) {}
                    try { optSpeed = "" + Scripts.tryPropGet(opt, "speed", "void"); } catch(eOptSpeed) {}
                    srcOptions = "chara:" + optChara + ",motion:" + optMotion + ",tick:" + optTick + ",speed:" + optSpeed;
                  }
                } catch(eOpt) {}
              }
              try { mp = Scripts.tryPropGet(src, "_player", void); } catch(eMp) {}
            }
            try {
              var layer = Scripts.tryPropGet(lay, "layer", void);
              target = layer !== void ? Scripts.tryPropGet(layer, "targetLayer", void) : void;
              targetValid = target !== void ? "1" : "0";
              if (target !== void) targetMotionPlaying = "" + Scripts.tryPropGet(target, "motionPlaying", "void");
            } catch(eTarget) {}
          }
          var srcLastTick = "void"; var srcInterval = "void"; var srcLastPlaying = "void";
          var srcOwnerCount = "void"; var srcOwnerDoAffine = "void"; var srcOwnerMotionPlaying = "void";
          var srcOwnerUpdateRegion = "void";
          var targetImageClass = "void"; var targetImagePlaying = "void"; var targetImageStorage = "void";
          var targetPlayerPlaying = "void"; var targetPlayerAllPlaying = "void"; var targetPlayerMotionPlaying = "void";
          var targetPlayerTick = "void"; var targetPlayerFrame = "void"; var targetPlayerDrawTick = "void";
          var targetPlayerBridgeRendered = "void";
          if (mp !== void && src !== void) {
            try { srcLastTick = "" + Scripts.tryPropGet(src, "_lastTick", "void"); } catch(eSrcLastTick) {}
            try { srcInterval = "" + Scripts.tryPropGet(src, "_interval", "void"); } catch(eSrcInterval) {}
            try { srcLastPlaying = "" + Scripts.tryPropGet(src, "_lastPlaying", "void"); } catch(eSrcLastPlaying) {}
            try {
              var owners = Scripts.tryPropGet(src, "_owners", void);
              if (owners !== void) {
                srcOwnerCount = "" + owners.count;
                if (owners.count > 0) {
                  var owner0 = owners[0];
                  try { srcOwnerDoAffine = "" + Scripts.tryPropGet(owner0, "_doAffine", "void"); } catch(eOwnerDoAffine) {}
                  try { srcOwnerMotionPlaying = "" + Scripts.tryPropGet(owner0, "motionPlaying", "void"); } catch(eOwnerMotionPlaying) {}
                  try {
                    var region = Scripts.tryPropGet(owner0, "_updateRegion", void);
                    if (region !== void) srcOwnerUpdateRegion = "count:" + Scripts.tryPropGet(region, "count", "void");
                  } catch(eOwnerRegion) {}
                }
              }
            } catch(eOwners) {}
          }
          try {
            var targetImage = void;
            if (target !== void) targetImage = Scripts.tryPropGet(target, "_image", void);
            if (targetImage !== void) {
              try { targetImageClass = "" + (targetImage instanceof "MotionAffineSourceLayer" ? "MotionAffineSourceLayer" : targetImage instanceof "AffineSourceLayer" ? "AffineSourceLayer" : typeof targetImage); } catch(eTargetImageClass) {}
              try { targetImagePlaying = "" + Scripts.tryPropGet(targetImage, "playing", "void"); } catch(eTargetImagePlaying) {}
              try { targetImageStorage = "" + Scripts.tryPropGet(targetImage, "_storage", "void"); } catch(eTargetImageStorage) {}
              var targetPlayer = void;
              try { targetPlayer = Scripts.tryPropGet(targetImage, "_player", void); } catch(eTargetPlayer) {}
              if (targetPlayer !== void) {
                try { targetPlayerPlaying = "" + Scripts.tryPropGet(targetPlayer, "playing", "void"); } catch(eTargetPlaying) {}
                try { targetPlayerAllPlaying = "" + Scripts.tryPropGet(targetPlayer, "allplaying", "void"); } catch(eTargetAllPlaying) {}
                try { targetPlayerMotionPlaying = "" + Scripts.tryPropGet(targetPlayer, "motionPlaying", "void"); } catch(eTargetMotionPlaying) {}
                try { targetPlayerTick = "" + Scripts.tryPropGet(targetPlayer, "tickCount", "void"); } catch(eTargetTick) {}
                try { targetPlayerFrame = "" + targetPlayer.getCurrentFrame(); } catch(eTargetFrame) {}
                try {
                  var targetState = targetPlayer.getRendererFrontState();
                  if (targetState !== void) {
                    try { targetPlayerDrawTick = "" + Scripts.tryPropGet(targetState, "drawRuntimeTick", "void"); } catch(eTargetDrawTick) {}
                    try { targetPlayerBridgeRendered = "" + Scripts.tryPropGet(targetState, "rendererVisibleBridgeRendered", "void"); } catch(eTargetBridgeRendered) {}
                  }
                } catch(eTargetState) {}
              }
            }
          } catch(eTargetImage) {}
          lines.add(
            "motion.layer|label=" + probeLabel +
            "|index=" + i +
            "|valid=" + valid +
            "|name=" + name +
            "|show=" + show +
            "|disp=" + disp +
            "|imageFile=" + imgFile +
            "|sourceValid=" + srcValid +
            "|sourceClass=" + srcClass +
            "|sourceFilename=" + srcFilename +
            "|sourceStorage=" + srcStorage +
            "|sourcePlaying=" + srcPlaying +
            "|sourceOptions=" + srcOptions +
            "|targetValid=" + targetValid +
            "|targetMotionPlaying=" + targetMotionPlaying +
            "|srcLastTick=" + srcLastTick +
            "|srcInterval=" + srcInterval +
            "|srcLastPlaying=" + srcLastPlaying +
            "|srcOwnerCount=" + srcOwnerCount +
            "|srcOwnerDoAffine=" + srcOwnerDoAffine +
            "|srcOwnerMotionPlaying=" + srcOwnerMotionPlaying +
            "|srcOwnerUpdateRegion=" + srcOwnerUpdateRegion +
            "|targetImageClass=" + targetImageClass +
            "|targetImagePlaying=" + targetImagePlaying +
            "|targetImageStorage=" + targetImageStorage +
            "|targetPlayerPlaying=" + targetPlayerPlaying +
            "|targetPlayerAllPlaying=" + targetPlayerAllPlaying +
            "|targetPlayerMotionPlaying=" + targetPlayerMotionPlaying +
            "|targetPlayerTick=" + targetPlayerTick +
            "|targetPlayerFrame=" + targetPlayerFrame +
            "|targetPlayerDrawTick=" + targetPlayerDrawTick +
            "|targetPlayerBridgeRendered=" + targetPlayerBridgeRendered
          );
          var tag = "layer" + i + ":" + name;
          var chara = "void"; var motion = "void"; var playing = "void"; var allplaying = "void";
          var motionPlaying = "void"; var animating = "void"; var paused = "void";
          var tick = "void"; var frame = "void"; var duration = "void"; var loopTime = "void";
          var resourceStorage = "void"; var resourceChara = "void"; var resourceMotion = "void";
          var drawResult = "void"; var drawTick = "void"; var bridgeRendered = "void";
          if (mp !== void) {
            try { chara = "" + Scripts.tryPropGet(mp, "chara", "void"); } catch(ePc) {}
            try { motion = "" + Scripts.tryPropGet(mp, "motion", "void"); } catch(ePm) {}
            try { playing = "" + Scripts.tryPropGet(mp, "playing", "void"); } catch(ePp) {}
            try { allplaying = "" + Scripts.tryPropGet(mp, "allplaying", "void"); } catch(ePap) {}
            try { motionPlaying = "" + Scripts.tryPropGet(mp, "motionPlaying", "void"); } catch(ePmp) {}
            try { animating = "" + Scripts.tryPropGet(mp, "animating", "void"); } catch(ePa) {}
            try { paused = "" + Scripts.tryPropGet(mp, "paused", "void"); } catch(ePaused) {}
            try { tick = "" + Scripts.tryPropGet(mp, "tickCount", "void"); } catch(ePt) {}
            try { loopTime = "" + Scripts.tryPropGet(mp, "loopTime", "void"); } catch(ePl) {}
            try { frame = "" + mp.getCurrentFrame(); } catch(eFrame) {}
            try { duration = "" + mp.getDuration(); } catch(eDur) {}
            try {
              var st = mp.getRendererFrontState();
              if (st !== void) {
                try { resourceStorage = "" + Scripts.tryPropGet(st, "resourceStorage", "void"); } catch(eSts) {}
                try { resourceChara = "" + Scripts.tryPropGet(st, "chara", "void"); } catch(eStc) {}
                try { resourceMotion = "" + Scripts.tryPropGet(st, "motion", "void"); } catch(eStm) {}
                try { drawResult = "" + Scripts.tryPropGet(st, "lastDrawResult", "void"); } catch(eStdr) {}
                try { drawTick = "" + Scripts.tryPropGet(st, "drawRuntimeTick", "void"); } catch(eStdt) {}
                try { bridgeRendered = "" + Scripts.tryPropGet(st, "rendererVisibleBridgeRendered", "void"); } catch(eStbr) {}
              }
            } catch(eState) {}
          }
          lines.add(
            "motion.player|label=" + probeLabel +
            "|tag=" + tag +
            "|valid=" + (mp !== void ? "1" : "0") +
            "|resourceStorage=" + resourceStorage +
            "|resourceChara=" + resourceChara +
            "|resourceMotion=" + resourceMotion +
            "|chara=" + chara +
            "|motion=" + motion +
            "|playing=" + playing +
            "|allplaying=" + allplaying +
            "|motionPlaying=" + motionPlaying +
            "|animating=" + animating +
            "|paused=" + paused +
            "|tick=" + tick +
            "|frame=" + frame +
            "|duration=" + duration +
            "|loopTime=" + loopTime +
            "|drawResult=" + drawResult +
            "|drawTick=" + drawTick +
            "|bridgeRendered=" + bridgeRendered
          );
        } catch(eLayer) {
          lines.add("motion.layer|label=" + probeLabel + "|index=" + i + "|error=" + eLayer.message);
        }
      }
    }
    try {
      var qm = kg !== void ? Scripts.tryPropGet(kg, "QuickMenu", void) : void;
      var qmp = qm !== void ? Scripts.tryPropGet(qm, "mplayer", void) : void;
      var qmVisible = "void"; var qmShowing = "void"; var qmOpacity = "void"; var qmWorking = "void"; var qmPlaying = "void"; var qmStorage = "void";
      try { if (qm !== void) qmVisible = "" + Scripts.tryPropGet(qm, "visible", "void"); } catch(eQv) {}
      try { if (qm !== void) qmShowing = "" + Scripts.tryPropGet(qm, "showing", "void"); } catch(eQs) {}
      try { if (qm !== void) qmOpacity = "" + Scripts.tryPropGet(qm, "opacity", "void"); } catch(eQo) {}
      try { if (qm !== void) qmWorking = "" + Scripts.tryPropGet(qm, "motionWorking", "void"); } catch(eQw) {}
      try { if (qm !== void) qmPlaying = "" + Scripts.tryPropGet(qm, "motionPlaying", "void"); } catch(eQp) {}
      try { if (qm !== void) qmStorage = "" + Scripts.tryPropGet(qm, "_motionStorage", "void"); } catch(eQst) {}
      lines.add("motion.quickmenu|label=" + probeLabel +
        "|valid=" + (qm !== void ? "1" : "0") +
        "|visible=" + qmVisible +
        "|showing=" + qmShowing +
        "|opacity=" + qmOpacity +
        "|motionWorking=" + qmWorking +
        "|motionPlaying=" + qmPlaying +
        "|storage=" + qmStorage);
      var qChara = "void"; var qMotion = "void"; var qPlaying = "void"; var qAllplaying = "void";
      var qMotionPlaying = "void"; var qAnimating = "void"; var qPaused = "void";
      var qTick = "void"; var qFrame = "void"; var qDuration = "void"; var qLoopTime = "void";
      var qResourceStorage = "void"; var qResourceChara = "void"; var qResourceMotion = "void";
      var qDrawResult = "void"; var qDrawTick = "void"; var qBridgeRendered = "void";
      if (qmp !== void) {
        try { qChara = "" + Scripts.tryPropGet(qmp, "chara", "void"); } catch(eQpc) {}
        try { qMotion = "" + Scripts.tryPropGet(qmp, "motion", "void"); } catch(eQpm) {}
        try { qPlaying = "" + Scripts.tryPropGet(qmp, "playing", "void"); } catch(eQpp) {}
        try { qAllplaying = "" + Scripts.tryPropGet(qmp, "allplaying", "void"); } catch(eQpa) {}
        try { qMotionPlaying = "" + Scripts.tryPropGet(qmp, "motionPlaying", "void"); } catch(eQpmp) {}
        try { qAnimating = "" + Scripts.tryPropGet(qmp, "animating", "void"); } catch(eQanim) {}
        try { qPaused = "" + Scripts.tryPropGet(qmp, "paused", "void"); } catch(eQpaused) {}
        try { qTick = "" + Scripts.tryPropGet(qmp, "tickCount", "void"); } catch(eQtick) {}
        try { qLoopTime = "" + Scripts.tryPropGet(qmp, "loopTime", "void"); } catch(eQloop) {}
        try { qFrame = "" + qmp.getCurrentFrame(); } catch(eQframe) {}
        try { qDuration = "" + qmp.getDuration(); } catch(eQdur) {}
        try {
          var qst = qmp.getRendererFrontState();
          if (qst !== void) {
            try { qResourceStorage = "" + Scripts.tryPropGet(qst, "resourceStorage", "void"); } catch(eQrs) {}
            try { qResourceChara = "" + Scripts.tryPropGet(qst, "chara", "void"); } catch(eQrc) {}
            try { qResourceMotion = "" + Scripts.tryPropGet(qst, "motion", "void"); } catch(eQrm) {}
            try { qDrawResult = "" + Scripts.tryPropGet(qst, "lastDrawResult", "void"); } catch(eQdr) {}
            try { qDrawTick = "" + Scripts.tryPropGet(qst, "drawRuntimeTick", "void"); } catch(eQdt) {}
            try { qBridgeRendered = "" + Scripts.tryPropGet(qst, "rendererVisibleBridgeRendered", "void"); } catch(eQbr) {}
          }
        } catch(eQstate) {}
      }
      lines.add(
        "motion.player|label=" + probeLabel +
        "|tag=quickmenu" +
        "|valid=" + (qmp !== void ? "1" : "0") +
        "|resourceStorage=" + qResourceStorage +
        "|resourceChara=" + qResourceChara +
        "|resourceMotion=" + qResourceMotion +
        "|chara=" + qChara +
        "|motion=" + qMotion +
        "|playing=" + qPlaying +
        "|allplaying=" + qAllplaying +
        "|motionPlaying=" + qMotionPlaying +
        "|animating=" + qAnimating +
        "|paused=" + qPaused +
        "|tick=" + qTick +
        "|frame=" + qFrame +
        "|duration=" + qDuration +
        "|loopTime=" + qLoopTime +
        "|drawResult=" + qDrawResult +
        "|drawTick=" + qDrawTick +
        "|bridgeRendered=" + qBridgeRendered
      );
    } catch(eQm) {
      lines.add("motion.quickmenu|label=" + probeLabel + "|error=" + eQm.message);
    }
    return "OK live_motion_sources\n" + lines.join("\n");
  } catch(e) {
    return "ERR live_motion_sources|label=" + probeLabel + "|error=" + e.message + "\n" + lines.join("\n");
  }
})()`;
}

async function queryMotionSources(page, label) {
  const raw = await evalTjs(page, makeProbeScript(label));
  return { label, ok: /^OK\b/.test(String(raw || '')), raw, rows: parsePipeTable(raw) };
}

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  fs.writeFileSync(outputPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
}

async function captureVisualState(page, label) {
  const path = `/tmp/krkr-live-motion-sources-${label}.png`;
  await saveCanvasPng(page, path);
  const state = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      ok: !!canvas,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      frameCount: globalThis.__krkr_render?.frameCount || 0,
    };
  });
  return { ...state, screenshot: path };
}

(async () => {
  const server = await ensureServer();
  const t0 = Date.now();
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
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const events = [];
  page.on('console', msg => {
    const text = msg.text();
    events.push({ time: Date.now(), type: msg.type(), text });
    if (text.includes(TARGET_TEXT) ||
        /\[EMOTE-(?:PROGRESS|CMDLIST)\]|\[MOTION-ACTION\]|click_wait\.asd|ks=title\.ks lbl=\*wait|mono_loop|TJS-(?:THROW|TRACE|EXCEPTION)/.test(text)) {
      log(t0, msg.type(), text);
    }
  });
  page.on('pageerror', err => {
    events.push({ time: Date.now(), type: 'pageerror', text: err.message });
    log(t0, 'PAGE_ERROR', err.message);
  });

  const results = [];
  try {
    await page.goto(`${SERVER_URL}?click_trace=1&live_motion_sources=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0);

    for (const label of ['after-enter', 'after-700ms', 'after-1700ms', 'after-3200ms']) {
      if (label !== 'after-enter') await sleep(label === 'after-700ms' ? 700 : label === 'after-1700ms' ? 1000 : 1500);
      const query = await queryMotionSources(page, label);
      const visual = await captureVisualState(page, label);
      results.push({ label, query, visual });
      for (const row of query.rows) {
        if (row.step === 'motion.header' ||
            row.step === 'motion.env' ||
            row.step === 'motion.imageData' ||
            row.step === 'motion.quickmenu' ||
            (row.step === 'motion.layer' && /mono_loop|psb|MotionAffineSourceLayer/i.test(row.raw)) ||
            (row.step === 'motion.player' && /mono_loop|main\.psb|quickmenu/i.test(row.raw))) {
          console.log(`[LIVE-MOTION] ${row.raw}`);
        }
      }
      console.log(`[LIVE-SCREENSHOT] ${label} ${visual.screenshot}`);
    }
    fs.writeFileSync('/tmp/krkr-live-motion-sources.json', JSON.stringify(results, null, 2));

    const allRows = results.flatMap(result =>
      result.query.rows.map(row => ({ label: result.label, row }))
    );
    const monoPlayers = allRows.filter(item =>
      item.row.step === 'motion.player' &&
      /mono_loop\.psb/.test(item.row.values.resourceStorage || '')
    );
    const monoSourceLayers = allRows.filter(item =>
      item.row.step === 'motion.layer' &&
      /mono_loop\.psb/.test(item.row.values.targetImageStorage || item.row.values.sourceStorage || '')
    );
    const monoTicks = monoPlayers.map(item => Number(item.row.values.tick)).filter(Number.isFinite);
    const monoTargetTicks = monoSourceLayers
      .map(item => Number(item.row.values.targetPlayerTick))
      .filter(Number.isFinite);
    const monoActive = monoPlayers.some(item =>
      item.row.values.playing === '1' ||
      item.row.values.allplaying === '1' ||
      item.row.values.motionPlaying === '1'
    ) || monoSourceLayers.some(item =>
      item.row.values.targetPlayerPlaying === '1' ||
      item.row.values.targetPlayerAllPlaying === '1' ||
      item.row.values.targetPlayerMotionPlaying === '1'
    );
    const monoTickAdvanced = monoTicks.length >= 2 && Math.max(...monoTicks) > Math.min(...monoTicks);
    const monoTargetTickAdvanced =
      monoTargetTicks.length >= 2 && new Set(monoTargetTicks.map(tick => tick.toFixed(3))).size > 1;
    const summary = {
      monoPlayerCount: monoPlayers.length,
      monoTicks,
      monoTargetTicks,
      monoActive,
      monoTickAdvanced,
      monoTargetTickAdvanced,
      screenshots: results.map(item => item.visual?.screenshot).filter(Boolean),
      outputJson: '/tmp/krkr-live-motion-sources.json',
    };
    console.log(`[LIVE-MOTION-SUMMARY] ${JSON.stringify(summary)}`);
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
