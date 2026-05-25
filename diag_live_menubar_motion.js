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

async function saveCanvasPng(page, outputPath) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('missing canvas');
    return canvas.toDataURL('image/png');
  });
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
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
      /\[EMOTE-CMDLIST\] emitting STOP command: motion=show chara=TITLE .*storage=title\.psb|ks=title\.ks lbl=\*wait/i.test(e.text)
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
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        contentWidth,
        contentHeight,
      },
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
  if (!foundTarget) throw new Error('Failed to reach first text before menubar probe');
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

function makeLiveMenubarScript(label) {
  const quotedLabel = JSON.stringify(label);
  const dumpLayer = (tag, varName) => String.raw`
    try {
      var mp_${varName} = void;
      var minfo_${varName} = void;
      var storage_${varName} = "void";
      var layerMotionWorking_${varName} = "void";
      var layerSelfPlaying_${varName} = "void";
      var layerMotionPlaying_${varName} = "void";
      var layerVisible_${varName} = "void";
      var resourceStorage_${varName} = "void";
      var resourceChara_${varName} = "void";
      var resourceMotion_${varName} = "void";
      var buttonCount_${varName} = "void";
      var areaCount_${varName} = "void";
      try {
        if (layer_${varName} !== void && (typeof layer_${varName}) == "Object") {
          mp_${varName} = Scripts.tryPropGet(layer_${varName}, "mplayer", void);
          minfo_${varName} = Scripts.tryPropGet(layer_${varName}, "minfo", void);
          storage_${varName} = "" + Scripts.tryPropGet(layer_${varName}, "_motionStorage", "void");
          layerMotionWorking_${varName} = "" + Scripts.tryPropGet(layer_${varName}, "motionWorking", "void");
          layerSelfPlaying_${varName} = "" + Scripts.tryPropGet(layer_${varName}, "_motionPlaying", "void");
          layerMotionPlaying_${varName} = "" + Scripts.tryPropGet(layer_${varName}, "motionPlaying", "void");
          layerVisible_${varName} = "" + Scripts.tryPropGet(layer_${varName}, "visible", "void");
          var bs_${varName} = Scripts.tryPropGet(layer_${varName}, "_motionButtons", void);
          var as_${varName} = Scripts.tryPropGet(layer_${varName}, "_motionAreas", void);
          if (bs_${varName} !== void) buttonCount_${varName} = "" + Scripts.tryPropGet(bs_${varName}, "count", "void");
          if (as_${varName} !== void) areaCount_${varName} = "" + Scripts.tryPropGet(as_${varName}, "count", "void");
        }
      } catch(eLayer_${varName}) {}

      var chara_${varName} = "void";
      var motion_${varName} = "void";
      var playing_${varName} = "void";
      var allplaying_${varName} = "void";
      var playerMotionPlaying_${varName} = "void";
      var animating_${varName} = "void";
      var paused_${varName} = "void";
      var tick_${varName} = "void";
      var frame_${varName} = "void";
      var duration_${varName} = "void";
      var loopTime_${varName} = "void";
      var menuVar_${varName} = "void";
      var stateVar_${varName} = "void";
      var helpVar_${varName} = "void";
      var cmdCount1_${varName} = "void";
      var cmdType1_${varName} = "void";
      var cmdTick1_${varName} = "void";
      var cmdCount2_${varName} = "void";
      var getterBt12_${varName} = "0";
      var getterLeft_${varName} = "void";
      var getterTop_${varName} = "void";
      var frontHit_${varName} = "void";
      var frontName_${varName} = "void";
      var frontObject_${varName} = "void";
      var frontState_${varName} = "void";
      var minfoMotion_${varName} = "void";
      var minfoChara_${varName} = "void";
      try {
        if (minfo_${varName} !== void) {
          minfoMotion_${varName} = "" + Scripts.tryPropGet(minfo_${varName}, "motion", "void");
          minfoChara_${varName} = "" + Scripts.tryPropGet(minfo_${varName}, "chara", "void");
        }
      } catch(eMinfo_${varName}) {}
      try {
        if (mp_${varName} !== void) {
          chara_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "chara", "void");
          motion_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "motion", "void");
          playing_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "playing", "void");
          allplaying_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "allplaying", "void");
          playerMotionPlaying_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "motionPlaying", "void");
          animating_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "animating", "void");
          paused_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "paused", "void");
          tick_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "tickCount", "void");
          loopTime_${varName} = "" + Scripts.tryPropGet(mp_${varName}, "loopTime", "void");
          try { frame_${varName} = "" + mp_${varName}.getCurrentFrame(); } catch(eFrame_${varName}) {}
          try { duration_${varName} = "" + mp_${varName}.getDuration(); } catch(eDur_${varName}) {}
          try { menuVar_${varName} = "" + mp_${varName}.getVariable("menu"); } catch(eMenu_${varName}) {}
          try { stateVar_${varName} = "" + mp_${varName}.getVariable("state"); } catch(eState_${varName}) {}
          try { helpVar_${varName} = "" + mp_${varName}.getVariable("helptext"); } catch(eHelp_${varName}) {}
          try {
            var cmds1_${varName} = mp_${varName}.getCommandList();
            if (cmds1_${varName} !== void) {
              cmdCount1_${varName} = "" + cmds1_${varName}.count;
              if (cmds1_${varName}.count > 0) {
                cmdType1_${varName} = "" + cmds1_${varName}[0].type;
                cmdTick1_${varName} = "" + cmds1_${varName}[0].tick;
              }
            }
          } catch(eCmd1_${varName}) {}
          try {
            var cmds2_${varName} = mp_${varName}.getCommandList();
            if (cmds2_${varName} !== void) cmdCount2_${varName} = "" + cmds2_${varName}.count;
          } catch(eCmd2_${varName}) {}
          try {
            var frontState_${varName} = mp_${varName}.getRendererFrontState();
            if (frontState_${varName} !== void) {
              resourceStorage_${varName} = "" + Scripts.tryPropGet(frontState_${varName}, "resourceStorage", "void");
              resourceChara_${varName} = "" + Scripts.tryPropGet(frontState_${varName}, "chara", "void");
              resourceMotion_${varName} = "" + Scripts.tryPropGet(frontState_${varName}, "motion", "void");
            }
          } catch(eRes_${varName}) {}
          try {
            var getter_${varName} = mp_${varName}.getLayerGetter("bt12");
            if (getter_${varName} !== void) {
              getterBt12_${varName} = "1";
              getterLeft_${varName} = "" + getter_${varName}.left;
              getterTop_${varName} = "" + getter_${varName}.top;
            }
          } catch(eGetter_${varName}) {}
          try {
            var front_${varName} = mp_${varName}.resolveFrontHit(824, 690);
            if (front_${varName} !== void) {
              frontHit_${varName} = "" + front_${varName}.hit;
              frontName_${varName} = "" + front_${varName}.name;
              frontObject_${varName} = "" + front_${varName}.hitObjectName;
              frontState_${varName} = "" + front_${varName}.hitStateName;
            }
          } catch(eFront_${varName}) {}
        }
      } catch(eMp_${varName}) {}
      lines.add(
        "live.layer|label=" + probeLabel + "|tag=${tag}" +
        "|valid=" + (layer_${varName} !== void ? "1" : "0") +
        "|visible=" + layerVisible_${varName} +
        "|motionWorking=" + layerMotionWorking_${varName} +
        "|selfMotionPlaying=" + layerSelfPlaying_${varName} +
        "|motionPlaying=" + layerMotionPlaying_${varName} +
        "|buttonCount=" + buttonCount_${varName} +
        "|areaCount=" + areaCount_${varName} +
        "|storage=" + storage_${varName} +
        "|resourceStorage=" + resourceStorage_${varName} +
        "|resourceChara=" + resourceChara_${varName} +
        "|resourceMotion=" + resourceMotion_${varName} +
        "|mplayer=" + (mp_${varName} !== void ? "1" : "0") +
        "|chara=" + chara_${varName} +
        "|motion=" + motion_${varName} +
        "|playing=" + playing_${varName} +
        "|allplaying=" + allplaying_${varName} +
        "|playerMotionPlaying=" + playerMotionPlaying_${varName} +
        "|animating=" + animating_${varName} +
        "|paused=" + paused_${varName} +
        "|tick=" + tick_${varName} +
        "|frame=" + frame_${varName} +
        "|duration=" + duration_${varName} +
        "|loopTime=" + loopTime_${varName} +
        "|menuVar=" + menuVar_${varName} +
        "|stateVar=" + stateVar_${varName} +
        "|helpVar=" + helpVar_${varName} +
        "|cmdCount1=" + cmdCount1_${varName} +
        "|cmdType1=" + cmdType1_${varName} +
        "|cmdTick1=" + cmdTick1_${varName} +
        "|cmdCount2=" + cmdCount2_${varName} +
        "|getterBt12=" + getterBt12_${varName} +
        "|getterLeft=" + getterLeft_${varName} +
        "|getterTop=" + getterTop_${varName} +
        "|frontHit=" + frontHit_${varName} +
        "|frontName=" + frontName_${varName} +
        "|frontObject=" + frontObject_${varName} +
        "|frontState=" + frontState_${varName} +
        "|minfoMotion=" + minfoMotion_${varName} +
        "|minfoChara=" + minfoChara_${varName}
      );
      try {
        if (mp_${varName} !== void) {
          var __vars_${varName} = [
            "menu", "state", "helptext",
            "bt01/select", "bt02/select", "bt03/select", "bt04/select", "bt05/select", "bt06/select", "bt07/select",
            "bt11/select", "bt12/select", "bt13/select", "bt14/select", "bt15/select", "bt16/select"
          ];
          for (var __vi_${varName} = 0; __vi_${varName} < __vars_${varName}.count; __vi_${varName}++) {
            var __vn_${varName} = __vars_${varName}[__vi_${varName}];
            var __vv_${varName} = "void";
            try { __vv_${varName} = "" + mp_${varName}.getVariable(__vn_${varName}); } catch(eVarDump_${varName}) { __vv_${varName} = "ERR:" + eVarDump_${varName}.message; }
            lines.add("live.var|label=" + probeLabel + "|tag=${tag}|name=" + __vn_${varName} + "|value=" + __vv_${varName});
          }
          var __front_${varName} = void;
          try { __front_${varName} = mp_${varName}.getRendererFrontState(); } catch(eFrontDump_${varName}) {}
          if (__front_${varName} !== void) {
            var __runtimeBuilt_${varName} = "" + Scripts.tryPropGet(__front_${varName}, "drawRuntimeResourceBuilt", "void");
            var __runtimeDrawItems_${varName} = "" + Scripts.tryPropGet(__front_${varName}, "drawRuntimeFrontDrawItemCount", "void");
            var __runtimeRenderItems_${varName} = "" + Scripts.tryPropGet(__front_${varName}, "drawRuntimeRenderMethodItemCount", "void");
            var __rendererCommands_${varName} = "" + Scripts.tryPropGet(__front_${varName}, "rendererCommandCount", "void");
            var __drawRuntimeSource_${varName} = "" + Scripts.tryPropGet(__front_${varName}, "drawRuntimeSource", "void");
            lines.add(
              "live.renderSummary|label=" + probeLabel + "|tag=${tag}" +
              "|runtimeBuilt=" + __runtimeBuilt_${varName} +
              "|runtimeDrawItems=" + __runtimeDrawItems_${varName} +
              "|runtimeRenderItems=" + __runtimeRenderItems_${varName} +
              "|rendererCommands=" + __rendererCommands_${varName} +
              "|drawRuntimeSource=" + __drawRuntimeSource_${varName}
            );
            var __cmds_${varName} = Scripts.tryPropGet(__front_${varName}, "rendererCommandEntries", void);
            if (__cmds_${varName} !== void) {
              var __cmdDumped_${varName} = 0;
              for (var __ci_${varName} = 0; __ci_${varName} < __cmds_${varName}.count && __cmdDumped_${varName} < 24; __ci_${varName}++) {
                var __cmd_${varName} = __cmds_${varName}[__ci_${varName}];
                if (__cmd_${varName} === void) continue;
                var __label_${varName} = "" + Scripts.tryPropGet(__cmd_${varName}, "label", "");
                var __source_${varName} = "" + Scripts.tryPropGet(__cmd_${varName}, "sourceKey", "");
                var __hitObj_${varName} = "" + Scripts.tryPropGet(__cmd_${varName}, "hitObjectName", "");
                var __hitState_${varName} = "" + Scripts.tryPropGet(__cmd_${varName}, "hitStateClass", "");
                var __interesting_${varName} =
                  __label_${varName}.indexOf("bt") >= 0 ||
                  __source_${varName}.indexOf("bt") >= 0 ||
                  __hitObj_${varName}.indexOf("bt") >= 0 ||
                  __label_${varName}.indexOf("menu") >= 0 ||
                  __source_${varName}.indexOf("menu") >= 0;
                if (!__interesting_${varName}) continue;
                lines.add(
                  "live.renderCommand|label=" + probeLabel + "|tag=${tag}" +
                  "|index=" + __ci_${varName} +
                  "|labelPath=" + __label_${varName} +
                  "|sourceKey=" + __source_${varName} +
                  "|hitObject=" + __hitObj_${varName} +
                  "|hitStateClass=" + __hitState_${varName} +
                  "|opacity=" + Scripts.tryPropGet(__cmd_${varName}, "opacity", "void")
                );
                __cmdDumped_${varName}++;
              }
            }
            var __states_${varName} = Scripts.tryPropGet(__front_${varName}, "drawRuntimeFrontObjectStates", void);
            if (__states_${varName} !== void) {
              for (var __si_${varName} = 0; __si_${varName} < __states_${varName}.count && __si_${varName} < 24; __si_${varName}++) {
                var __state_${varName} = __states_${varName}[__si_${varName}];
                if (__state_${varName} === void) continue;
                var __stateObj_${varName} = "" + Scripts.tryPropGet(__state_${varName}, "hitObjectName", "");
                var __statePath_${varName} = "" + Scripts.tryPropGet(__state_${varName}, "hitObjectPath", "");
                if (__stateObj_${varName}.indexOf("bt") < 0 && __statePath_${varName}.indexOf("bt") < 0) continue;
                lines.add(
                  "live.renderState|label=" + probeLabel + "|tag=${tag}" +
                  "|index=" + __si_${varName} +
                  "|hitObject=" + __stateObj_${varName} +
                  "|hitObjectPath=" + __statePath_${varName} +
                  "|hitStateClass=" + Scripts.tryPropGet(__state_${varName}, "hitStateClass", "void") +
                  "|drawItemCount=" + Scripts.tryPropGet(__state_${varName}, "drawItemCount", "void") +
                  "|sourceCount=" + Scripts.tryPropGet(__state_${varName}, "sourceCount", "void")
                );
              }
            }
          }
        }
      } catch(eRenderDump_${varName}) {
        lines.add("live.renderError|label=" + probeLabel + "|tag=${tag}|error=" + (eRenderDump_${varName} !== void && eRenderDump_${varName}.message !== void ? "" + eRenderDump_${varName}.message : "unknown"));
      }
    } catch(eOuter_${varName}) {
      lines.add("live.layer|label=" + probeLabel + "|tag=${tag}|error=" + (eOuter_${varName} !== void && eOuter_${varName}.message !== void ? "" + eOuter_${varName}.message : "unknown"));
    }
`;
  const dumpQuickMenuButton = (name, varName) => String.raw`
    try {
      var qmButton_${varName} = void;
      try { if (qmNames !== void) qmButton_${varName} = Scripts.tryPropGet(qmNames, "${name}", void); } catch(eGetButton_${varName}) {}
      var x_${varName} = "void";
      var y_${varName} = "void";
      var w_${varName} = "void";
      var h_${varName} = "void";
      var visible_${varName} = "void";
      var enabled_${varName} = "void";
      var opacity_${varName} = "void";
      var uiname_${varName} = "void";
      var hasImage_${varName} = "void";
      try {
        if (qmButton_${varName} !== void) {
          x_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "left", "void");
          y_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "top", "void");
          w_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "width", "void");
          h_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "height", "void");
          visible_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "visible", "void");
          enabled_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "enabled", "void");
          opacity_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "opacity", "void");
          uiname_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "uiname", "void");
          hasImage_${varName} = "" + Scripts.tryPropGet(qmButton_${varName}, "hasImage", "void");
        }
      } catch(eButton_${varName}) {}
      lines.add(
        "quickmenu.button|label=" + probeLabel +
        "|name=${name}" +
        "|valid=" + (qmButton_${varName} !== void ? "1" : "0") +
        "|left=" + x_${varName} +
        "|top=" + y_${varName} +
        "|width=" + w_${varName} +
        "|height=" + h_${varName} +
        "|visible=" + visible_${varName} +
        "|enabled=" + enabled_${varName} +
        "|opacity=" + opacity_${varName} +
        "|uiname=" + uiname_${varName} +
        "|hasImage=" + hasImage_${varName}
      );
    } catch(eOuterButton_${varName}) {
      lines.add("quickmenu.button|label=" + probeLabel + "|name=${name}|error=" + (eOuterButton_${varName} !== void && eOuterButton_${varName}.message !== void ? "" + eOuterButton_${varName}.message : "unknown"));
    }
`;
  return String.raw`
(function(){
  var lines = [];
  var probeLabel = ${quotedLabel};
  try {
    var kg = void;
    try { kg = Scripts.tryPropGet(global, "kag", void); } catch(ekg) { kg = void; }
    var cur = void;
    try { if (kg !== void && (typeof kg) == "Object") cur = Scripts.tryPropGet(kg, "current", void); } catch(ecur) { cur = void; }
    var currentNum = "void";
    var currentPage = "void";
    var skipMode = "void";
    var autoMode = "void";
    var clickWaiting = "void";
    var inStable = "void";
    try {
      if (kg !== void && (typeof kg) == "Object") {
        currentNum = "" + Scripts.tryPropGet(kg, "currentNum", "void");
        currentPage = "" + Scripts.tryPropGet(kg, "currentPage", "void");
        skipMode = "" + Scripts.tryPropGet(kg, "skipMode", "void");
        autoMode = "" + Scripts.tryPropGet(kg, "autoMode", "void");
        clickWaiting = "" + Scripts.tryPropGet(kg, "clickWaiting", "void");
        inStable = "" + Scripts.tryPropGet(kg, "inStable", "void");
      }
    } catch(eh) {}
    lines.add(
      "live.header|label=" + probeLabel +
      "|hasKag=" + (kg !== void ? "1" : "0") +
      "|currentNum=" + currentNum +
      "|currentPage=" + currentPage +
      "|skipMode=" + skipMode +
      "|autoMode=" + autoMode +
      "|clickWaiting=" + clickWaiting +
      "|inStable=" + inStable
    );
    var layer_current = cur;
    ${dumpLayer('current', 'current')}
    try {
      var fore = void;
      var back = void;
      var fmsgs = void;
      var bmsgs = void;
      var fcount = "void";
      var bcount = "void";
      try { if (kg !== void && (typeof kg) == "Object") fore = Scripts.tryPropGet(kg, "fore", void); } catch(efore) {}
      try { if (kg !== void && (typeof kg) == "Object") back = Scripts.tryPropGet(kg, "back", void); } catch(eback) {}
      try { if (fore !== void) fmsgs = Scripts.tryPropGet(fore, "messages", void); } catch(efmsgs) {}
      try { if (back !== void) bmsgs = Scripts.tryPropGet(back, "messages", void); } catch(ebmsgs) {}
      try { if (fmsgs !== void) fcount = "" + Scripts.tryPropGet(fmsgs, "count", "void"); } catch(efc) {}
      try { if (bmsgs !== void) bcount = "" + Scripts.tryPropGet(bmsgs, "count", "void"); } catch(ebc) {}
      lines.add("live.messages|label=" + probeLabel + "|foreCount=" + fcount + "|backCount=" + bcount);
      var layer_fore0 = void; try { if (fmsgs !== void && fmsgs.count > 0) layer_fore0 = fmsgs[0]; } catch(ef0) {}
      var layer_back0 = void; try { if (bmsgs !== void && bmsgs.count > 0) layer_back0 = bmsgs[0]; } catch(eb0) {}
      var layer_fore1 = void; try { if (fmsgs !== void && fmsgs.count > 1) layer_fore1 = fmsgs[1]; } catch(ef1) {}
      var layer_back1 = void; try { if (bmsgs !== void && bmsgs.count > 1) layer_back1 = bmsgs[1]; } catch(eb1) {}
      var layer_fore2 = void; try { if (fmsgs !== void && fmsgs.count > 2) layer_fore2 = fmsgs[2]; } catch(ef2) {}
      var layer_back2 = void; try { if (bmsgs !== void && bmsgs.count > 2) layer_back2 = bmsgs[2]; } catch(eb2) {}
      var layer_fore3 = void; try { if (fmsgs !== void && fmsgs.count > 3) layer_fore3 = fmsgs[3]; } catch(ef3) {}
      var layer_back3 = void; try { if (bmsgs !== void && bmsgs.count > 3) layer_back3 = bmsgs[3]; } catch(eb3) {}
      ${dumpLayer('fore0', 'fore0')}
      ${dumpLayer('back0', 'back0')}
      ${dumpLayer('fore1', 'fore1')}
      ${dumpLayer('back1', 'back1')}
      ${dumpLayer('fore2', 'fore2')}
      ${dumpLayer('back2', 'back2')}
      ${dumpLayer('fore3', 'fore3')}
      ${dumpLayer('back3', 'back3')}
    } catch(emsg) {
      lines.add("live.messages|label=" + probeLabel + "|error=" + (emsg !== void && emsg.message !== void ? "" + emsg.message : "unknown"));
    }
    try {
      var qm = void;
      try { if (kg !== void && (typeof kg) == "Object") qm = Scripts.tryPropGet(kg, "QuickMenu", void); } catch(eQuick) { qm = void; }
      var layer_quickmenu = qm;
      ${dumpLayer('quickmenu', 'quickmenu')}
      var qmNames = void;
      try { if (qm !== void) qmNames = Scripts.tryPropGet(qm, "names", void); } catch(eNames) { qmNames = void; }
      var qmVisible = "void";
      var qmShowing = "void";
      var qmEnabled = "void";
      var qmLeft = "void";
      var qmTop = "void";
      var qmWidth = "void";
      var qmHeight = "void";
      var qmOpacity = "void";
      var qmLocked = "void";
      var qmDropdown = "void";
      var qmMoving = "void";
      var qmForceOff = "void";
      var qmHidden = "void";
      try {
        if (qm !== void) {
          qmVisible = "" + Scripts.tryPropGet(qm, "visible", "void");
          qmShowing = "" + Scripts.tryPropGet(qm, "showing", "void");
          qmEnabled = "" + Scripts.tryPropGet(qm, "enabled", "void");
          qmLeft = "" + Scripts.tryPropGet(qm, "left", "void");
          qmTop = "" + Scripts.tryPropGet(qm, "top", "void");
          qmWidth = "" + Scripts.tryPropGet(qm, "width", "void");
          qmHeight = "" + Scripts.tryPropGet(qm, "height", "void");
          qmOpacity = "" + Scripts.tryPropGet(qm, "opacity", "void");
          qmLocked = "" + Scripts.tryPropGet(qm, "locked", "void");
          qmDropdown = "" + Scripts.tryPropGet(qm, "_dropdown", "void");
          qmMoving = "" + Scripts.tryPropGet(qm, "_moving", "void");
          qmForceOff = "" + Scripts.tryPropGet(qm, "_forceOff", "void");
          qmHidden = "" + Scripts.tryPropGet(qm, "_hidden", "void");
        }
      } catch(eQmState) {}
      lines.add(
        "quickmenu.state|label=" + probeLabel +
        "|valid=" + (qm !== void ? "1" : "0") +
        "|visible=" + qmVisible +
        "|showing=" + qmShowing +
        "|enabled=" + qmEnabled +
        "|left=" + qmLeft +
        "|top=" + qmTop +
        "|width=" + qmWidth +
        "|height=" + qmHeight +
        "|opacity=" + qmOpacity +
        "|locked=" + qmLocked +
        "|dropdown=" + qmDropdown +
        "|moving=" + qmMoving +
        "|forceOff=" + qmForceOff +
        "|hidden=" + qmHidden +
        "|names=" + (qmNames !== void ? "1" : "0")
      );
      try {
        var motionButtons = void;
        try { if (qm !== void) motionButtons = Scripts.tryPropGet(qm, "_motionButtons", void); } catch(eMotionButtonsGet) {}
        if (motionButtons !== void) {
          for (var mbi = 0; mbi < motionButtons.count; mbi++) {
            var mb = motionButtons[mbi];
            lines.add(
              "quickmenu.motionButton|label=" + probeLabel +
              "|index=" + mbi +
              "|name=" + (mb !== void ? "" + Scripts.tryPropGet(mb, "name", "void") : "void") +
              "|id=" + (mb !== void ? "" + Scripts.tryPropGet(mb, "id", "void") : "void") +
              "|enabled=" + (mb !== void ? "" + Scripts.tryPropGet(mb, "enabled", "void") : "void")
            );
          }
        }
      } catch(eMotionButtons) {
        lines.add("quickmenu.motionButton|label=" + probeLabel + "|error=" + (eMotionButtons !== void && eMotionButtons.message !== void ? "" + eMotionButtons.message : "unknown"));
      }
      ${dumpQuickMenuButton('lock', 'lock')}
      ${dumpQuickMenuButton('save', 'save')}
      ${dumpQuickMenuButton('load', 'load')}
      ${dumpQuickMenuButton('qsave', 'qsave')}
      ${dumpQuickMenuButton('qload', 'qload')}
      ${dumpQuickMenuButton('option', 'option')}
      ${dumpQuickMenuButton('skip', 'skip')}
      ${dumpQuickMenuButton('auto', 'auto')}
      ${dumpQuickMenuButton('log', 'log')}
    } catch(eqmenu) {
      lines.add("quickmenu.state|label=" + probeLabel + "|error=" + (eqmenu !== void && eqmenu.message !== void ? "" + eqmenu.message : "unknown"));
    }
    return "OK live_menubar\n" + lines.join("\n");
  } catch(e) {
    return "ERR live_menubar|label=" + probeLabel + "|error=" + (e !== void && e.message !== void ? "" + e.message : "unknown");
  }
})()`;
}

async function queryLive(page, label) {
  const raw = await evalTjs(page, makeLiveMenubarScript(label));
  const rows = parsePipeTable(raw);
  return {
    label,
    ok: /^OK\b/.test(String(raw || '')),
    rows,
    raw,
  };
}

async function captureVisualState(page, label) {
  const path = `/tmp/krkr-live-menubar-${label}.png`;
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
        /\[EMOTE-(?:PROGRESS|CMDLIST)\]|\[MOTION-ACTION\]|\[SYSTEM-ACTION\]|click_wait\.asd|ks=title\.ks lbl=\*wait|TJS-(?:THROW|TRACE|EXCEPTION)/.test(text)) {
      log(t0, msg.type(), text);
    }
  });
  page.on('pageerror', err => {
    events.push({ time: Date.now(), type: 'pageerror', text: err.message });
    log(t0, 'PAGE_ERROR', err.message);
  });

  const results = [];
  try {
    await page.goto(`${SERVER_URL}?click_trace=1&live_menubar=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await enterFirstText(page, events, t0);
    await saveCanvasPng(page, '/tmp/krkr-live-menubar-before.png');

    for (const label of ['after-enter', 'after-700ms', 'after-1700ms', 'after-3200ms']) {
      if (label !== 'after-enter') await sleep(label === 'after-700ms' ? 700 : label === 'after-1700ms' ? 1000 : 1500);
      const query = await queryLive(page, label);
      const visual = await captureVisualState(page, label);
      results.push({ label, query, visual });
      const liveRows = query.rows.filter(row =>
        (row.step === 'live.layer' && /^(current|fore0|fore1|quickmenu)$/.test(row.values.tag || '')) ||
        (row.step === 'live.var' && row.values.tag === 'quickmenu') ||
        (row.step === 'live.renderSummary' && row.values.tag === 'quickmenu') ||
        (row.step === 'live.renderCommand' && row.values.tag === 'quickmenu') ||
        (row.step === 'live.renderState' && row.values.tag === 'quickmenu') ||
        (row.step === 'live.renderError' && row.values.tag === 'quickmenu') ||
        row.step === 'quickmenu.state' ||
        row.step === 'quickmenu.names' ||
        row.step === 'quickmenu.motionButton'
      );
      for (const row of liveRows) console.log(`[LIVE-MENUBAR] ${row.raw}`);
      console.log(`[LIVE-SCREENSHOT] ${label} ${visual.screenshot}`);
    }

    await saveCanvasPng(page, '/tmp/krkr-live-menubar-after.png');
    fs.writeFileSync('/tmp/krkr-live-menubar-motion.json', JSON.stringify(results, null, 2));

    const quickRows = results
      .flatMap(item => item.query.rows.map(row => ({ label: item.label, row })))
      .filter(item => item.row.step === 'live.layer' && item.row.values.tag === 'quickmenu');
    const motionRows = quickRows.filter(item => item.row.values.mplayer === '1');
    const tickValues = motionRows.map(item => Number(item.row.values.tick)).filter(Number.isFinite);
    const hasTickAdvance = tickValues.length >= 2 && Math.max(...tickValues) > Math.min(...tickValues);
    const active = motionRows.some(item =>
      item.row.values.playing === '1' ||
      item.row.values.allplaying === '1' ||
      item.row.values.playerMotionPlaying === '1' ||
      item.row.values.motionPlaying === '1'
    );
    const hasMainResource = motionRows.some(item => item.row.values.resourceStorage === 'main.psb');
    const hasExpectedChara = motionRows.some(item => item.row.values.chara === 'MSGWIN' && item.row.values.minfoChara === 'MSGWIN');
    const summary = {
      hasMainResource,
      hasExpectedChara,
      active,
      tickValues,
      hasTickAdvance,
      screenshots: results.map(item => item.visual?.screenshot).filter(Boolean),
      outputJson: '/tmp/krkr-live-menubar-motion.json',
    };
    console.log(`[LIVE-SUMMARY] ${JSON.stringify(summary)}`);

    if (!hasMainResource) throw new Error('QuickMenu player is not bound to main.psb');
    if (!hasExpectedChara) throw new Error('QuickMenu player is not bound to MSGWIN chara');
  } finally {
    if (!HEADED) await browser.close();
    if (server.started && server.process) server.process.kill('SIGTERM');
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
