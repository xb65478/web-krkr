#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const OUT_JSON = '/tmp/krkr-title-visual-state.json';
const OUT_PNG = '/tmp/krkr-title-visual-state.png';
const HEADED = process.env.HEADLESS === 'false' || process.argv.includes('--headed');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

function parsePipeTable(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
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

async function waitForTitleReady(page, events, timeoutMs = 45000) {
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

function buildTitleProbeScript() {
  return String.raw`
(function(){
  var lines = [];
  try {
    var kg = void;
    try { kg = Scripts.tryPropGet(global, "kag", void); } catch(eKg) {}
    lines.add("header|hasKag=" + (kg !== void ? "1" : "0") +
      "|stable=" + (kg !== void ? Scripts.tryPropGet(kg, "inStable", "void") : "void") +
      "|clickWaiting=" + (kg !== void ? Scripts.tryPropGet(kg, "clickWaiting", "void") : "void"));
    try {
      Plugins.link("motionplayer.dll");
      var rm = new Motion.ResourceManager(Window.mainWindow, 1);
      rm.load("title.psb");
      var p = new Motion.Player(rm);
      p.load("title.psb");
      p.chara = "TITLE";
      p.motion = "show";
      p.meshDivisionRatio = 2.0;
      p.progress(0);
      var before = p.getRendererFrontState();
      lines.add("isolated.before" +
        "|resourceStorage=" + Scripts.tryPropGet(before, "resourceStorage", "void") +
        "|chara=" + Scripts.tryPropGet(before, "chara", "void") +
        "|motion=" + Scripts.tryPropGet(before, "motion", "void") +
        "|layoutCount=" + Scripts.tryPropGet(before, "layoutCount", "void") +
        "|frontDrawItemCount=" + Scripts.tryPropGet(before, "frontDrawItemCount", "void") +
        "|drawRuntimeFrontDrawItemCount=" + Scripts.tryPropGet(before, "drawRuntimeFrontDrawItemCount", "void") +
        "|drawRuntimeRenderMethodItemCount=" + Scripts.tryPropGet(before, "drawRuntimeRenderMethodItemCount", "void") +
        "|rendererCommandCount=" + Scripts.tryPropGet(before, "rendererCommandCount", "void"));
      var baseLayer = Window.mainWindow.primaryLayer;
      var drawLayer = new Layer(Window.mainWindow, baseLayer);
      drawLayer.setPos(0, 0);
      drawLayer.setSize(1280, 720);
      drawLayer.visible = true;
      p.draw(drawLayer);
      var after = p.getRendererFrontState();
      lines.add("isolated.after" +
        "|resourceStorage=" + Scripts.tryPropGet(after, "resourceStorage", "void") +
        "|chara=" + Scripts.tryPropGet(after, "chara", "void") +
        "|motion=" + Scripts.tryPropGet(after, "motion", "void") +
        "|tick=" + Scripts.tryPropGet(after, "tickCount", "void") +
        "|drawRuntimeTick=" + Scripts.tryPropGet(after, "drawRuntimeTick", "void") +
        "|lastDrawResult=" + Scripts.tryPropGet(after, "lastDrawResult", "void") +
        "|runtimeBuilt=" + Scripts.tryPropGet(after, "drawRuntimeResourceBuilt", "void") +
        "|runtimeSource=" + Scripts.tryPropGet(after, "drawRuntimeSource", "void") +
        "|layoutCount=" + Scripts.tryPropGet(after, "layoutCount", "void") +
        "|frontDrawItemCount=" + Scripts.tryPropGet(after, "frontDrawItemCount", "void") +
        "|drawRuntimeFrontDrawItemCount=" + Scripts.tryPropGet(after, "drawRuntimeFrontDrawItemCount", "void") +
        "|drawRuntimeRenderMethodItemCount=" + Scripts.tryPropGet(after, "drawRuntimeRenderMethodItemCount", "void") +
        "|rendererCommandCount=" + Scripts.tryPropGet(after, "rendererCommandCount", "void") +
        "|rendererVisibleBridgeRendered=" + Scripts.tryPropGet(after, "rendererVisibleBridgeRendered", "void") +
        "|rendererVisibleBridgeSource=" + Scripts.tryPropGet(after, "rendererVisibleBridgeSource", "void") +
        "|rendererVisibleBridgeMismatchKind=" + Scripts.tryPropGet(after, "rendererVisibleBridgeMismatchKind", "void") +
        "|rendererVisibleBridgeStaticSnapshotItemCount=" + Scripts.tryPropGet(after, "rendererVisibleBridgeStaticSnapshotItemCount", "void") +
        "|rendererVisibleBridgeStaticFirstItemSample=" + Scripts.tryPropGet(after, "rendererVisibleBridgeStaticFirstItemSample", "void") +
        "|rendererVisibleBridgeStaticLastItemSample=" + Scripts.tryPropGet(after, "rendererVisibleBridgeStaticLastItemSample", "void"));
      var cmdsIso = Scripts.tryPropGet(after, "rendererCommandEntries", void);
      var cmdCountIso = 0;
      try { if (cmdsIso !== void) cmdCountIso = cmdsIso.count; } catch(eIsoCmdCount) {}
      lines.add("isolated.commands|count=" + cmdCountIso);
      for (var ici = 0; ici < cmdCountIso && ici < 80; ici++) {
        try {
          var icmd = cmdsIso[ici];
          lines.add("isolated.command|index=" + ici +
            "|drawItemIndex=" + Scripts.tryPropGet(icmd, "drawItemIndex", "void") +
            "|drawOrder=" + Scripts.tryPropGet(icmd, "drawOrder", "void") +
            "|sourceIndex=" + Scripts.tryPropGet(icmd, "sourceIndex", "void") +
            "|renderMethodItemIndex=" + Scripts.tryPropGet(icmd, "renderMethodItemIndex", "void") +
            "|label=" + Scripts.tryPropGet(icmd, "label", "void") +
            "|sourceKey=" + Scripts.tryPropGet(icmd, "sourceKey", "void") +
            "|type=" + Scripts.tryPropGet(icmd, "type", "void") +
            "|isFromLayout=" + Scripts.tryPropGet(icmd, "isFromLayout", "void") +
            "|isFromNestedMotion=" + Scripts.tryPropGet(icmd, "isFromNestedMotion", "void") +
            "|originX=" + Scripts.tryPropGet(icmd, "originX", "void") +
            "|originY=" + Scripts.tryPropGet(icmd, "originY", "void") +
            "|width=" + Scripts.tryPropGet(icmd, "width", "void") +
            "|height=" + Scripts.tryPropGet(icmd, "height", "void") +
            "|opacity=" + Scripts.tryPropGet(icmd, "opacity", "void") +
            "|surfaceCount=" + Scripts.tryPropGet(icmd, "surfaceCount", "void"));
        } catch(eIsoCmd) {
          lines.add("isolated.command|index=" + ici + "|error=" + eIsoCmd.message);
        }
      }
      var drawItemsIso = Scripts.tryPropGet(after, "drawRuntimeFrontDrawItems", void);
      var drawItemCountIso = 0;
      try { if (drawItemsIso !== void) drawItemCountIso = drawItemsIso.count; } catch(eIsoDrawItemCount) {}
      lines.add("isolated.drawItems|count=" + drawItemCountIso);
      for (var idi = 0; idi < drawItemCountIso && idi < 30; idi++) {
        try {
          var ditem = drawItemsIso[idi];
          lines.add("isolated.drawItem|index=" + idi +
            "|sourceIndex=" + Scripts.tryPropGet(ditem, "sourceIndex", "void") +
            "|renderMethodItemIndex=" + Scripts.tryPropGet(ditem, "renderMethodItemIndex", "void") +
            "|name=" + Scripts.tryPropGet(ditem, "name", "void") +
            "|sourceKey=" + Scripts.tryPropGet(ditem, "sourceKey", "void") +
            "|object=" + Scripts.tryPropGet(ditem, "hitObjectName", "void") +
            "|path=" + Scripts.tryPropGet(ditem, "hitObjectPath", "void") +
            "|state=" + Scripts.tryPropGet(ditem, "hitStateClass", "void") +
            "|role=" + Scripts.tryPropGet(ditem, "hitRole", "void") +
            "|priority=" + Scripts.tryPropGet(ditem, "hitPriority", "void"));
        } catch(eIsoDrawItem) {
          lines.add("isolated.drawItem|index=" + idi + "|error=" + eIsoDrawItem.message);
        }
      }
      try { drawLayer.visible = false; drawLayer.update(0, 0, drawLayer.width, drawLayer.height); } catch(eHide) {}
      try { invalidate drawLayer; } catch(eInvalidateLayer) {}
    } catch(eIsolated) {
      lines.add("isolated.error|message=" + eIsolated.message);
    }

    var wo = void;
    var env = void;
    var layerList = void;
    try { wo = Scripts.tryPropGet(global, "world_object", void); } catch(eWo) {}
    try { if (wo !== void) env = Scripts.tryPropGet(wo, "env", void); } catch(eEnv) {}
    try { if (env !== void) layerList = Scripts.tryPropGet(env, "layerList", void); } catch(eLayerList) {}
    var layerCount = 0;
    try { if (layerList !== void) layerCount = layerList.count; } catch(eLayerCount) {}
    lines.add("layers|count=" + layerCount);
    for (var i = 0; i < layerCount && i < 64; i++) {
      try {
        var lay = layerList[i];
        var src = void;
        var mp = void;
        var sourceClass = "void";
        try { src = Scripts.tryPropGet(lay, "imageSource", void); } catch(eSrc) {}
        try { mp = Scripts.tryPropGet(lay, "mplayer", void); } catch(eMpLayer) {}
        try { if (mp === void && src !== void) mp = Scripts.tryPropGet(src, "_player", void); } catch(eMpSrc) {}
        try { if (src !== void) sourceClass = "" + Scripts.tryPropGet(src, "className", "void"); } catch(eSrcClass) {}
        lines.add("layer|index=" + i +
          "|name=" + Scripts.tryPropGet(lay, "name", "void") +
          "|show=" + Scripts.tryPropGet(lay, "show", "void") +
          "|visible=" + Scripts.tryPropGet(lay, "visible", "void") +
          "|opacity=" + Scripts.tryPropGet(lay, "opacity", "void") +
          "|left=" + Scripts.tryPropGet(lay, "left", "void") +
          "|top=" + Scripts.tryPropGet(lay, "top", "void") +
          "|width=" + Scripts.tryPropGet(lay, "width", "void") +
          "|height=" + Scripts.tryPropGet(lay, "height", "void") +
          "|imageFile=" + Scripts.tryPropGet(lay, "imageFile", "void") +
          "|sourceClass=" + sourceClass +
          "|sourceFilename=" + (src !== void ? Scripts.tryPropGet(src, "filename", "void") : "void") +
          "|sourceStorage=" + (src !== void ? Scripts.tryPropGet(src, "_storage", "void") : "void") +
          "|hasPlayer=" + (mp !== void ? "1" : "0"));
        if (mp !== void) {
          lines.add("layer.player|index=" + i +
            "|valid=1" +
            "|chara=" + Scripts.tryPropGet(mp, "chara", "void") +
            "|motion=" + Scripts.tryPropGet(mp, "motion", "void") +
            "|playing=" + Scripts.tryPropGet(mp, "playing", "void") +
            "|allplaying=" + Scripts.tryPropGet(mp, "allplaying", "void") +
            "|motionPlaying=" + Scripts.tryPropGet(mp, "motionPlaying", "void") +
            "|tickCount=" + Scripts.tryPropGet(mp, "tickCount", "void") +
            "|loopTime=" + Scripts.tryPropGet(mp, "loopTime", "void"));
          var st = void;
          try { st = mp.getRendererFrontState(); } catch(eStateCall) {
            lines.add("layer.player.state|index=" + i + "|error=" + eStateCall.message);
          }
          if (st !== void) {
            lines.add("layer.player.state|index=" + i +
              "|resourceStorage=" + Scripts.tryPropGet(st, "resourceStorage", "void") +
              "|resourceParsed=" + Scripts.tryPropGet(st, "resourceParsed", "void") +
              "|chara=" + Scripts.tryPropGet(st, "chara", "void") +
              "|motion=" + Scripts.tryPropGet(st, "motion", "void") +
              "|tick=" + Scripts.tryPropGet(st, "tickCount", "void") +
              "|drawRuntimeTick=" + Scripts.tryPropGet(st, "drawRuntimeTick", "void") +
              "|lastDrawResult=" + Scripts.tryPropGet(st, "lastDrawResult", "void") +
              "|runtimeBuilt=" + Scripts.tryPropGet(st, "drawRuntimeResourceBuilt", "void") +
              "|runtimeSource=" + Scripts.tryPropGet(st, "drawRuntimeSource", "void") +
              "|layoutCount=" + Scripts.tryPropGet(st, "layoutCount", "void") +
              "|frontDrawItemCount=" + Scripts.tryPropGet(st, "frontDrawItemCount", "void") +
              "|drawRuntimeFrontDrawItemCount=" + Scripts.tryPropGet(st, "drawRuntimeFrontDrawItemCount", "void") +
              "|drawRuntimeRenderMethodItemCount=" + Scripts.tryPropGet(st, "drawRuntimeRenderMethodItemCount", "void") +
              "|rendererCommandCount=" + Scripts.tryPropGet(st, "rendererCommandCount", "void") +
              "|rendererVisibleBridgeRendered=" + Scripts.tryPropGet(st, "rendererVisibleBridgeRendered", "void") +
              "|rendererVisibleBridgeSource=" + Scripts.tryPropGet(st, "rendererVisibleBridgeSource", "void") +
              "|rendererVisibleBridgeMismatchKind=" + Scripts.tryPropGet(st, "rendererVisibleBridgeMismatchKind", "void") +
              "|rendererCommandMismatchKind=" + Scripts.tryPropGet(st, "rendererCommandMismatchKind", "void") +
              "|rendererConsumerSource=" + Scripts.tryPropGet(st, "rendererConsumerSource", "void"));
            var sem = void;
            try { sem = Scripts.tryPropGet(st, "motionRenderMethodSemantics", void); } catch(eSem) {}
            if (sem !== void) {
              lines.add("layer.player.renderSemantics|index=" + i +
                "|totalItems=" + Scripts.tryPropGet(sem, "totalItems", "void") +
                "|layoutMergeCount=" + Scripts.tryPropGet(sem, "layoutMergeCount", "void") +
                "|drawItemType1Count=" + Scripts.tryPropGet(sem, "drawItemType1Count", "void") +
                "|drawItemType2Count=" + Scripts.tryPropGet(sem, "drawItemType2Count", "void") +
                "|nestedMotionRenderPassCount=" + Scripts.tryPropGet(sem, "nestedMotionRenderPassCount", "void") +
                "|linkedCommandCount=" + Scripts.tryPropGet(sem, "linkedCommandCount", "void") +
                "|linkedLayoutCount=" + Scripts.tryPropGet(sem, "linkedLayoutCount", "void") +
                "|rendererCommandSource=" + Scripts.tryPropGet(sem, "rendererCommandSource", "void") +
                "|rendererCommandConsumedIR=" + Scripts.tryPropGet(sem, "rendererCommandConsumedIR", "void") +
                "|consumedType1CommandCount=" + Scripts.tryPropGet(sem, "consumedType1CommandCount", "void") +
                "|consumedType2CommandCount=" + Scripts.tryPropGet(sem, "consumedType2CommandCount", "void") +
                "|consumedType3CommandCount=" + Scripts.tryPropGet(sem, "consumedType3CommandCount", "void"));
            }
            var items = void;
            var itemCount = 0;
            try { items = Scripts.tryPropGet(st, "drawRuntimeFrontDrawItems", void); } catch(eItems) {}
            try { if (items !== void) itemCount = items.count; } catch(eItemsCount) {}
            lines.add("layer.player.state.runtimeItems|index=" + i + "|count=" + itemCount);
            for (var ri = 0; ri < itemCount && ri < 120; ri++) {
              try {
                var item = items[ri];
                lines.add("layer.player.state.runtimeItem|layerIndex=" + i +
                  "|index=" + ri +
                  "|name=" + Scripts.tryPropGet(item, "name", "void") +
                  "|sourceKey=" + Scripts.tryPropGet(item, "sourceKey", "void") +
                  "|left=" + Scripts.tryPropGet(item, "left", "void") +
                  "|top=" + Scripts.tryPropGet(item, "top", "void") +
                  "|width=" + Scripts.tryPropGet(item, "width", "void") +
                  "|height=" + Scripts.tryPropGet(item, "height", "void") +
                  "|opacity=" + Scripts.tryPropGet(item, "opacity", "void") +
                  "|frontDrawCandidate=" + Scripts.tryPropGet(item, "frontDrawCandidate", "void") +
                  "|hitObjectName=" + Scripts.tryPropGet(item, "hitObjectName", "void") +
                  "|hitStateName=" + Scripts.tryPropGet(item, "hitStateName", "void") +
                  "|hitStateClass=" + Scripts.tryPropGet(item, "hitStateClass", "void") +
                  "|renderMethodItemIndex=" + Scripts.tryPropGet(item, "renderMethodItemIndex", "void"));
              } catch(eItemDump) {
                lines.add("layer.player.state.runtimeItem|layerIndex=" + i + "|index=" + ri + "|error=" + eItemDump.message);
              }
            }
            var cmds = void;
            var cmdCount = 0;
            try { cmds = Scripts.tryPropGet(st, "rendererCommandEntries", void); } catch(eCmds) {}
            try { if (cmds !== void) cmdCount = cmds.count; } catch(eCmdCount) {}
            lines.add("layer.player.state.commands|index=" + i + "|count=" + cmdCount);
            for (var ci = 0; ci < cmdCount && ci < 120; ci++) {
              try {
                var cmd = cmds[ci];
                lines.add("layer.player.state.command|layerIndex=" + i +
                  "|index=" + ci +
                  "|label=" + Scripts.tryPropGet(cmd, "label", "void") +
                  "|sourceKey=" + Scripts.tryPropGet(cmd, "sourceKey", "void") +
                  "|type=" + Scripts.tryPropGet(cmd, "type", "void") +
                  "|isFromLayout=" + Scripts.tryPropGet(cmd, "isFromLayout", "void") +
                  "|isFromNestedMotion=" + Scripts.tryPropGet(cmd, "isFromNestedMotion", "void") +
                  "|originX=" + Scripts.tryPropGet(cmd, "originX", "void") +
                  "|originY=" + Scripts.tryPropGet(cmd, "originY", "void") +
                  "|width=" + Scripts.tryPropGet(cmd, "width", "void") +
                  "|height=" + Scripts.tryPropGet(cmd, "height", "void") +
                  "|opacity=" + Scripts.tryPropGet(cmd, "opacity", "void") +
                  "|surfaceCount=" + Scripts.tryPropGet(cmd, "surfaceCount", "void") +
                  "|surfaceFirstType=" + Scripts.tryPropGet(cmd, "surfaceFirstType", "void") +
                  "|surfaceFirstOpacity=" + Scripts.tryPropGet(cmd, "surfaceFirstOpacity", "void") +
                  "|surfaceFirstOriginX=" + Scripts.tryPropGet(cmd, "surfaceFirstOriginX", "void") +
                  "|surfaceFirstOriginY=" + Scripts.tryPropGet(cmd, "surfaceFirstOriginY", "void") +
                  "|surfaceFirstWidth=" + Scripts.tryPropGet(cmd, "surfaceFirstWidth", "void") +
                  "|surfaceFirstHeight=" + Scripts.tryPropGet(cmd, "surfaceFirstHeight", "void") +
                  "|surfaceFirstM03=" + Scripts.tryPropGet(cmd, "surfaceFirstM03", "void") +
                  "|surfaceFirstM13=" + Scripts.tryPropGet(cmd, "surfaceFirstM13", "void"));
              } catch(eCmdDump) {
                lines.add("layer.player.state.command|layerIndex=" + i + "|index=" + ci + "|error=" + eCmdDump.message);
              }
            }
          }
        }
      } catch(eLayerDump) {
        lines.add("layer|index=" + i + "|error=" + eLayerDump.message);
      }
    }
  } catch(e) {
    lines.add("error|message=" + e.message);
  }
  return "OK title_visual_state\n" + lines.join("\n");
})()`;
}

async function getCanvasState(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    return {
      ok: !!canvas,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      frameCount: globalThis.__krkr_render?.frameCount || 0,
    };
  });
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
    if (/\[EMOTE-CMDLIST\]|\[emoteplayer\] visibleRenderBridge|title\.psb|PSB-GFX|PAGE_ERROR|TJS-(?:TRACE|THROW|EXCEPTION)/i.test(text)) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
      console.log(`[+${elapsed}s][${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', err => {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[+${elapsed}s][PAGE_ERROR] ${err.message}`);
    events.push({ time: Date.now(), type: 'pageerror', text: err.message });
  });

  try {
    await page.goto(`${SERVER_URL}?title_visual_state=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForTitleReady(page, events);
    await sleep(500);
    const raw = await evalTjs(page, buildTitleProbeScript());
    const rows = parsePipeTable(raw);
    const canvasState = await getCanvasState(page);
    await page.screenshot({ path: OUT_PNG });
    const result = { raw, rows, canvasState, screenshot: OUT_PNG };
    fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 2));
    for (const row of rows) {
      if (row.step === 'header' ||
          row.step === 'layers' ||
          row.step === 'layer' ||
          row.step === 'layer.player' ||
          row.step === 'layer.player.state' ||
          row.step === 'layer.player.state.runtimeItems' ||
          row.step === 'layer.player.state.commands' ||
          (/title\/|start_|load_|extra_|config_|exit_|menu_bg|TITLE|bt_start/i.test(row.raw))) {
        console.log(`[TITLE-STATE] ${row.raw}`);
      }
    }
    console.log(`[TITLE-SCREENSHOT] ${OUT_PNG}`);
    console.log(`[TITLE-OUTPUT] ${OUT_JSON} ${OUT_PNG}`);
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
