#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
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

async function evalTjs(page, code) {
  return page.evaluate(script => {
    if (!globalThis.Module || typeof Module.evalTJS !== 'function') {
      return 'ERR|missing Module.evalTJS';
    }
    try {
      return Module.evalTJS(script);
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      const parts = [`ERR|evalException=${message}`];
      for (const key of ['name', 'stack', 'fileName', 'lineNumber', 'columnNumber', 'line', 'column']) {
        const value = err && err[key];
        if (value !== undefined && value !== null && String(value)) {
          parts.push(`${key}=${String(value).replace(/\r?\n/g, ' ')}`);
        }
      }
      return parts.join('|');
    }
  }, code);
}

async function waitForEngine(page, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      return !!(
        globalThis.Module &&
        typeof Module.evalTJS === 'function' &&
        globalThis.__krkr_render &&
        __krkr_render.frameCount > 0
      );
    }).catch(() => false);
    if (ready) return;
    await sleep(500);
  }
  throw new Error('Timed out waiting for Module.evalTJS and first rendered frame');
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

function tjsString(value) {
  return JSON.stringify(String(value ?? ''));
}

function buildTjsScript() {
  const buttonPoints = [
    { name: 'menu', x: 830, y: 690 },
    { name: 'bt11', x: 764, y: 690 },
    { name: 'bt12', x: 824, y: 690 },
    { name: 'bt13', x: 876, y: 690 },
    { name: 'bt14', x: 945, y: 690 },
    { name: 'bt15', x: 1018, y: 690 },
    { name: 'bt16', x: 1090, y: 690 },
  ];
  const snapshots = [
    { tag: 'baseline', menu: null, state: null },
    { tag: 'menu0_state0', menu: 0, state: 0 },
    { tag: 'menu1_state1', menu: 1, state: 1 },
    { tag: 'menu2_state0', menu: 2, state: 0 },
    { tag: 'menu3_state0', menu: 3, state: 0 },
  ];

  const snapshotBlocks = snapshots.map(snapshot => {
    const sets = [];
    if (snapshot.menu !== null) sets.push(`p.setVariable("menu", ${snapshot.menu});`);
    if (snapshot.state !== null) sets.push(`p.setVariable("state", ${snapshot.state});`);
    sets.push('p.setVariable("helptext", 0);');
    sets.push('p.setVariable("bt11/select", 0);');
    sets.push('p.setVariable("bt12/select", 0);');
    sets.push('p.setVariable("bt13/select", 0);');
    sets.push('p.setVariable("bt14/select", 0);');
    sets.push('p.setVariable("bt15/select", 0);');
    sets.push('p.setVariable("bt16/select", 0);');

    const buttonBlocks = buttonPoints.map(point => String.raw`
      try {
        var layerInfo = p.getLayerGetter(${tjsString(point.name)});
        var motionObj = p.getLayerMotion(${tjsString(point.name)});
        var front = p.resolveFrontHit(${point.x}, ${point.y});
        var layerInfoFlag = "0";
        var leftText = "void";
        var topText = "void";
        var widthText = "void";
        var heightText = "void";
        var contextText = "void";
        var motionFlag = "0";
        var motionHitText = "void";
        if (layerInfo !== void) {
          layerInfoFlag = "1";
          leftText = asText(layerInfo.left);
          topText = asText(layerInfo.top);
          widthText = asText(layerInfo.width);
          heightText = asText(layerInfo.height);
          contextText = asText(layerInfo.contextObjectName) + "/" + asText(layerInfo.contextMotionName);
        }
        if (motionObj !== void) {
          motionFlag = "1";
          motionHitText = asText(motionObj.contains(${point.x}, ${point.y}));
        }
        lines.add(
          "button|tag=${snapshot.tag}|name=${point.name}" +
          "|getter=" + layerInfoFlag +
          "|left=" + leftText +
          "|top=" + topText +
          "|width=" + widthText +
          "|height=" + heightText +
          "|context=" + contextText +
          "|motion=" + motionFlag +
          "|motionHit=" + motionHitText +
          "|contains=" + asText(p.contains(${tjsString(point.name)}, ${point.x}, ${point.y})) +
          "|frontHit=" + asText(front.hit) +
          "|frontName=" + asText(front.name) +
          "|frontObject=" + asText(front.hitObjectName) +
          "|frontState=" + asText(front.hitStateName) +
          "|frontMode=" + asText(front.semanticResolveMode) +
          "|frontSelection=" + asText(front.semanticSelection) +
          "|candidateCount=" + asText(front.candidateCount) +
          "|pointHitStates=" + asText(front.pointHitObjectStateCount) +
          "|pointDrawStates=" + asText(front.pointDrawObjectStateCount)
        );
      } catch(e) {
        lines.add("button|tag=${snapshot.tag}|name=${point.name}|error=" + asText(e));
      }
    `).join('\n');

    return String.raw`
    try {
      var p = new Motion.Player(rm);
      p.load("main.psb");
      p.chara = "MSGWIN";
      p.motion = "menubar";
      ${sets.join('\n      ')}
      p.progress(0);
      lines.add(
        "state|tag=${snapshot.tag}" +
        "|menu=" + asText(p.getVariable("menu")) +
        "|state=" + asText(p.getVariable("state")) +
        "|helptext=" + asText(p.getVariable("helptext")) +
        "|motion=" + asText(p.motion) +
        "|chara=" + asText(p.chara) +
        "|frame=" + asText(p.getCurrentFrame()) +
        "|duration=" + asText(p.getDuration()) +
        "|count=" + asText(p.getVariableCount())
      );
      ${buttonBlocks}
    } catch(e) {
      lines.add("state|tag=${snapshot.tag}|error=" + asText(e));
    }
    `;
  }).join('\n');

  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) { if (v === void) return "void"; return "" + v; };
  try {
    Plugins.link("motionplayer.dll");
    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
    rm.load("main.psb");
    var dump = rm.getResourceDump(-1);
    lines.add(
      "dump|storage=" + asText(dump.storage) +
      "|valid=" + asText(dump.valid) +
      "|parsed=" + asText(dump.parsed) +
      "|motionCount=" + asText(dump.motionCount) +
      "|variableCount=" + asText(dump.variableCount) +
      "|layoutCount=" + asText(dump.layoutCount)
    );
    if (dump.motions !== void) {
      for (var mi = 0; mi < dump.motions.count; mi++) {
        var motion = dump.motions[mi];
        var objectName = asText(motion.objectName);
        var motionName = asText(motion.name);
        var interesting =
          (objectName == "MSGWIN" && (motionName == "normal" || motionName == "menubar")) ||
          (motionName == "bt" && objectName.substr(0, 3) == "bt_") ||
          (motionName == "state" && objectName == "tg_hold");
        if (interesting) {
          lines.add(
            "motion|index=" + asText(mi) +
            "|objectName=" + objectName +
            "|name=" + motionName +
            "|parameterIdx=" + asText(motion.parameterIdx) +
            "|lastTime=" + asText(motion.lastTime) +
            "|loopTime=" + asText(motion.loopTime) +
            "|syncTime=" + asText(motion.syncTime) +
            "|variableCount=" + asText(motion.variables !== void ? motion.variables.count : "void") +
            "|nodeCount=" + asText(motion.nodes !== void ? motion.nodes.count : "void")
          );
          if (motion.variables !== void) {
            for (var vi = 0; vi < motion.variables.count; vi++) {
              var variable = motion.variables[vi];
              lines.add(
                "motion.variable|objectName=" + objectName +
                "|motion=" + motionName +
                "|index=" + asText(vi) +
                "|name=" + asText(variable.name) +
                "|min=" + asText(variable.min) +
                "|max=" + asText(variable.max) +
                "|division=" + asText(variable.division)
              );
            }
          }
          if (motion.nodes !== void) {
            for (var ni = 0; ni < motion.nodes.count; ni++) {
              var node = motion.nodes[ni];
              var nodeParam = asText(node.parameterIdx);
              var refs = "";
              if (node.motionRefs !== void && node.motionRefs.count > 0) {
                for (var ri = 0; ri < node.motionRefs.count; ri++) {
                  refs += (ri ? "," : "") + asText(node.motionRefs[ri]);
                }
              }
              if (nodeParam != "-1" || refs.indexOf("motion/") >= 0) {
                lines.add(
                  "motion.node|objectName=" + objectName +
                  "|motion=" + motionName +
                  "|index=" + asText(ni) +
                  "|label=" + asText(node.label) +
                  "|type=" + asText(node.type) +
                  "|parameterIdx=" + nodeParam +
                  "|frameCount=" + asText(node.frameCount) +
                  "|childCount=" + asText(node.childCount) +
                  "|motionRefs=" + refs
                );
              }
            }
          }
        }
      }
    }
${snapshotBlocks}
    return "OK\n" + lines.join("\n");
  } catch(e) {
    return "ERR|error=" + asText(e);
  }
})()
`;
}

(async () => {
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
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const t0 = Date.now();
  const log = text => console.log(`[+${((Date.now() - t0) / 1000).toFixed(2)}s] ${text}`);

  try {
    log(`launch headed=${HEADED}`);
    await page.goto(`${SERVER_URL}?survey=motion_parameterize_probe&bringup=0&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForEngine(page);
    await sleep(1000);

    const tjsScript = buildTjsScript();
    if (process.env.DUMP_TJS === '1') {
      fs.writeFileSync('/tmp/diag_motion_parameterize_probe.tjs', tjsScript);
    }
    const raw = await evalTjs(page, tjsScript);
    if (typeof raw !== 'string' || !raw.startsWith('OK\n')) {
      throw new Error(`TJS probe failed: ${raw}`);
    }

    log('probe raw output:');
    for (const line of raw.split(/\r?\n/).slice(1)) {
      if (line) console.log(line);
    }

    const rows = parsePipeTable(raw);
    const motionRow = rows.find(row => row.step === 'motion');
    const stateRows = rows.filter(row => row.step === 'state');
    const buttonRows = rows.filter(row => row.step === 'button');

    const buttonDiffSummary = [];
    const baselineButtons = new Map(
      buttonRows.filter(row => row.values.tag === 'baseline').map(row => [row.values.name, row.values])
    );
    for (const tag of ['menu0_state0', 'menu1_state1', 'menu2_state0', 'menu3_state0']) {
      const rowsForTag = buttonRows.filter(row => row.values.tag === tag);
      let changed = 0;
      for (const row of rowsForTag) {
        const base = baselineButtons.get(row.values.name);
        if (!base) continue;
        const keys = ['getter', 'left', 'top', 'width', 'height', 'contains', 'motionHit', 'frontHit', 'frontName', 'frontObject', 'frontState', 'frontMode', 'frontSelection'];
        if (keys.some(key => row.values[key] !== base[key])) changed++;
      }
      buttonDiffSummary.push(`${tag}:${changed}`);
    }
    log(`summary motion=${motionRow ? motionRow.values.parameterIdx : 'void'} diffs=${buttonDiffSummary.join(',')}`);
    log(`state tags=${stateRows.map(row => row.values.tag).join(',')}`);

    if (!server.started) {
      log('server already running');
    }

    if (!HEADED) await browser.close();
    process.exit(0);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!HEADED) await browser.close();
    process.exit(1);
  }
})();
