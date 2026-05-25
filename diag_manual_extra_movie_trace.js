#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const {
  createLogger,
  evalTJS,
  headed,
  launchBrowser,
  sleep,
  waitForEvalTJS,
  writeJson,
} = require('./diag_survey_common');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const WAIT_SECONDS = Number(process.env.WAIT_SECONDS || 420);
const SNAPSHOT_INTERVAL = Number(process.env.SNAPSHOT_INTERVAL || 10);
const LINGER_SECONDS = Number(process.env.LINGER_SECONDS || 0);
const ARTIFACT = '/tmp/krkr-manual-extra-movie-trace-summary.json';
const SCREENSHOT = '/tmp/krkr-manual-extra-movie-trace-final.png';
const RESULT_ROOT = path.join(ROOT, 'diag-results');

const IMPORTANT_CONSOLE_PATTERN =
  /\[MANUAL-VIDEO\]|\[MANUAL-VIDEO-JS\]|\[VIDEO-TJS\]|\[FFmpeg|FFmpeg-|VideoOverlay|sysmovie|openvideo|playvideo|preparevideo|video\.xp3|\.wmv|\.mpg|movieFileSelected|movieQualitySelect|PAGE_ERROR|TJS-(?:THROW|TRACE|EXCEPTION)|Member .*does not exist|Cannot convert|Exception|fatal|abort/i;
const NETWORK_PATTERN = /video\.xp3|\.wmv|\.mpg|\.mpeg|__krkrlog/i;

function timestampForPath(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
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

async function ensureServer(outDir) {
  if (await probeServer()) {
    return { started: false, process: null, logPath: null };
  }

  const logPath = path.join(outDir, 'server.log');
  const log = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await probeServer()) return { started: true, process: child, logPath };
    await sleep(250);
  }

  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}. See ${logPath}`);
}

async function waitForTraceTargets(page, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  const script = String.raw`
(function(){
  try {
    if (typeof global != "Object") return "0|global";
    if (typeof kag != "Object" || kag === void) return "0|kag";
    if (typeof kag.tagHandlers != "Object") return "0|tagHandlers";
    if (typeof Current != "Object") return "0|Current";
    if (typeof SystemHook != "Object") return "0|SystemHook";
    if (typeof objectHookInjection != "Object") return "0|objectHookInjection";
    if (typeof kag.movies != "Object" || kag.movies[0] === void) return "0|movies";
    return "1|ready";
  } catch(e) {
    return "0|" + e.message;
  }
})()`;
  let last = '';
  while (Date.now() < deadline) {
    last = await evalTJS(page, script).catch(err => `0|${err.message}`);
    if (/^1\|/.test(last)) return { ok: true, last };
    await sleep(500);
  }
  return { ok: false, last };
}

const TRACE_HOOK_TJS = String.raw`
(function(){
  var asText = function(v) {
    try {
      if (v === void) return "void";
      if (typeof v == "Object") return "[Object]";
      return "" + v;
    } catch(e) {
      return "<text-error>";
    }
  } incontextof global;

  var describeElm = function(elm) {
    if (elm === void) return "elm=void";
    try {
      if (typeof elm != "Object") return "value=" + global.__manualVideoTraceAsText(elm);
      var keys = elm.taglist;
      if (keys === void) keys = Scripts.getObjectKeys(elm);
      var out = [];
      var limit = keys.count < 16 ? keys.count : 16;
      for (var i = 0; i < limit; i++) {
        var k = keys[i];
        if (k == "taglist") continue;
        try {
          var v = elm[k];
          if (typeof v == "Object") v = "[Object]";
          out.add(k + "=" + global.__manualVideoTraceAsText(v));
        } catch(e) {
          out.add(k + "=<error>");
        }
      }
      return out.join(",");
    } catch(e) {
      return "describeError=" + global.__manualVideoTraceAsText(e);
    }
  } incontextof global;

  if (typeof global.__manualVideoTraceEvents == "undefined") {
    global.__manualVideoTraceEvents = [];
  }

  var trace = function(name, detail = "") {
    var line = "[MANUAL-VIDEO] " + name;
    if (detail != "") line += "|" + detail;
    try {
      global.__manualVideoTraceEvents.add(line);
      if (global.__manualVideoTraceEvents.count > 2000) {
        global.__manualVideoTraceEvents.erase(0);
      }
    } catch(ignore) {}
    try { Debug.message(line); } catch(ignore2) {}
  } incontextof global;

  global.__manualVideoTraceAsText = asText;
  global.__manualVideoTraceDescribe = describeElm;
  global.__manualVideoTraceLog = trace;

  if (typeof global.__manualVideoTraceInstalled != "undefined") {
    trace("install.skip", "already=1");
    return "OK manual trace already installed";
  }
  global.__manualVideoTraceInstalled = true;

  global.__manualVideoHookElmMethod = function(target, method, label) {
    try {
      var func = ("function(orig, elm, *) {" +
        "global.__manualVideoTraceLog(\"" + label + "\", global.__manualVideoTraceDescribe(elm));" +
        "try {" +
          "var ret = (orig incontextof this)(elm, *);" +
          "global.__manualVideoTraceLog(\"" + label + ".ret\", \"ret=\" + global.__manualVideoTraceAsText(ret));" +
          "return ret;" +
        "} catch(e) {" +
          "global.__manualVideoTraceLog(\"" + label + ".error\", \"error=\" + global.__manualVideoTraceAsText(e));" +
          "throw e;" +
        "}" +
      "}")!;
      objectHookInjection(%[
        target: target,
        method: method,
        func: func
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=" + label);
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=" + label + "|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookNoArgMethod = function(target, method, label) {
    try {
      var func = ("function(orig, *) {" +
        "global.__manualVideoTraceLog(\"" + label + "\");" +
        "try {" +
          "var ret = (orig incontextof this)(*);" +
          "global.__manualVideoTraceLog(\"" + label + ".ret\", \"ret=\" + global.__manualVideoTraceAsText(ret));" +
          "return ret;" +
        "} catch(e) {" +
          "global.__manualVideoTraceLog(\"" + label + ".error\", \"error=\" + global.__manualVideoTraceAsText(e));" +
          "throw e;" +
        "}" +
      "}")!;
      objectHookInjection(%[
        target: target,
        method: method,
        func: func
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=" + label);
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=" + label + "|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookTagHandler = function(method, label) {
    try {
      var func = ("function(orig, elm, *) {" +
        "global.__manualVideoTraceLog(\"" + label + "\", global.__manualVideoTraceDescribe(elm));" +
        "try {" +
          "var ret = (orig incontextof global.kag)(elm, *);" +
          "global.__manualVideoTraceLog(\"" + label + ".ret\", \"ret=\" + global.__manualVideoTraceAsText(ret));" +
          "return ret;" +
        "} catch(e) {" +
          "global.__manualVideoTraceLog(\"" + label + ".error\", \"error=\" + global.__manualVideoTraceAsText(e));" +
          "throw e;" +
        "}" +
      "}")!;
      objectHookInjection(%[
        target: kag.tagHandlers,
        method: method,
        func: func
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=" + label);
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=" + label + "|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookCurrentMethod = function(method, label) {
    try {
      var func = ("function(orig, first, *) {" +
        "var now = \"\";" +
        "try { now = Current._now; } catch(ignore) {}" +
        "var valid = \"\";" +
        "try { valid = Current.valid; } catch(ignore2) {}" +
        "global.__manualVideoTraceLog(\"" + label + "\", \"now=\" + now + \"|valid=\" + valid + \"|first=\" + global.__manualVideoTraceAsText(first));" +
        "try {" +
          "var ret = (orig incontextof this)(first, *);" +
          "global.__manualVideoTraceLog(\"" + label + ".ret\", \"ret=\" + global.__manualVideoTraceAsText(ret));" +
          "return ret;" +
        "} catch(e) {" +
          "global.__manualVideoTraceLog(\"" + label + ".error\", \"error=\" + global.__manualVideoTraceAsText(e));" +
          "throw e;" +
        "}" +
      "}")!;
      objectHookInjection(%[
        target: Current,
        method: method,
        func: func
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=" + label);
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=" + label + "|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookSystemExec = function() {
    try {
      objectHookInjection(%[
        target: SystemHook,
        method: "_exec",
        func: function(orig, tag, *) {
          if (tag != "" && (
            tag.indexOf("title") >= 0 ||
            tag.indexOf("movie") >= 0 ||
            tag.indexOf("cgmode") >= 0 ||
            tag.indexOf("scenemode") >= 0 ||
            tag.indexOf("soundmode") >= 0 ||
            tag == "back" || tag == "change")) {
            global.__manualVideoTraceLog("SystemHook._exec", "tag=" + global.__manualVideoTraceAsText(tag));
          }
          try {
            var ret = (orig incontextof this)(tag, *);
            if (tag != "" && tag.indexOf("movie") >= 0) {
              global.__manualVideoTraceLog("SystemHook._exec.ret", "tag=" + tag + "|ret=" + global.__manualVideoTraceAsText(ret));
            }
            return ret;
          } catch(e) {
            global.__manualVideoTraceLog("SystemHook._exec.error", "tag=" + global.__manualVideoTraceAsText(tag) + "|error=" + global.__manualVideoTraceAsText(e));
            throw e;
          }
        }
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=SystemHook._exec");
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=SystemHook._exec|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookSystemJump = function() {
    try {
      objectHookInjection(%[
        target: SystemHook,
        method: "_jump",
        func: function(orig, from, to, back, *) {
          global.__manualVideoTraceLog("SystemHook._jump", "from=" + global.__manualVideoTraceAsText(from) + "|to=" + global.__manualVideoTraceAsText(to) + "|back=" + global.__manualVideoTraceAsText(back));
          try {
            var ret = (orig incontextof this)(from, to, back, *);
            global.__manualVideoTraceLog("SystemHook._jump.ret", "ret=" + global.__manualVideoTraceAsText(ret));
            return ret;
          } catch(e) {
            global.__manualVideoTraceLog("SystemHook._jump.error", "error=" + global.__manualVideoTraceAsText(e));
            throw e;
          }
        }
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=SystemHook._jump");
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=SystemHook._jump|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  global.__manualVideoHookMovieMethod = function(movie, method, label) {
    try {
      var func = ("function(orig, first, *) {" +
        "global.__manualVideoTraceLog(\"" + label + "\", \"first=\" + global.__manualVideoTraceAsText(first));" +
        "try {" +
          "var ret = (orig incontextof this)(first, *);" +
          "global.__manualVideoTraceLog(\"" + label + ".ret\", \"ret=\" + global.__manualVideoTraceAsText(ret));" +
          "return ret;" +
        "} catch(e) {" +
          "global.__manualVideoTraceLog(\"" + label + ".error\", \"error=\" + global.__manualVideoTraceAsText(e));" +
          "throw e;" +
        "}" +
      "}")!;
      objectHookInjection(%[
        target: movie,
        method: method,
        func: func
      ]);
      global.__manualVideoTraceLog("hook.ok", "label=" + label);
    } catch(e) {
      global.__manualVideoTraceLog("hook.fail", "label=" + label + "|error=" + global.__manualVideoTraceAsText(e));
    }
  };

  trace("hook.skip", "label=SystemHook/Current|reason=context-sensitive");

  global.__manualVideoHookTagHandler("sysmovie", "tag.sysmovie");
  global.__manualVideoHookTagHandler("video", "tag.video");
  global.__manualVideoHookTagHandler("videolayer", "tag.videolayer");
  global.__manualVideoHookTagHandler("clearvideolayer", "tag.clearvideolayer");
  global.__manualVideoHookTagHandler("openvideo", "tag.openvideo");
  global.__manualVideoHookTagHandler("preparevideo", "tag.preparevideo");
  global.__manualVideoHookTagHandler("playvideo", "tag.playvideo");
  global.__manualVideoHookTagHandler("stopvideo", "tag.stopvideo");
  global.__manualVideoHookTagHandler("wv", "tag.wv");
  global.__manualVideoHookTagHandler("wp", "tag.wp");

  try {
    global.__manualVideoHookMovieMethod(kag.movies[0], "setOptions", "movie0.setOptions");
    global.__manualVideoHookMovieMethod(kag.movies[0], "open", "movie0.open");
    global.__manualVideoHookMovieMethod(kag.movies[0], "prepare", "movie0.prepare");
    global.__manualVideoHookMovieMethod(kag.movies[0], "play", "movie0.play");
    global.__manualVideoHookMovieMethod(kag.movies[0], "stop", "movie0.stop");
    global.__manualVideoHookMovieMethod(kag.movies[0], "onStatusChanged", "movie0.onStatusChanged");
    global.__manualVideoHookMovieMethod(kag.movies[0], "onPeriod", "movie0.onPeriod");
  } catch(e) {
    global.__manualVideoTraceLog("hook.fail", "label=movie0|error=" + global.__manualVideoTraceAsText(e));
  }

  trace("install.ok", "Current.now=" + Current._now);
  return "OK manual trace installed";
})()`;

const TRACE_SUMMARY_TJS = String.raw`
(function(){
  global.__manualVideoSummaryAsText = function(v) {
    try {
      if (v === void) return "void";
      if (typeof v == "Object") return "[Object]";
      return "" + v;
    } catch(e) {
      return "<text-error>";
    }
  };
  global.__manualVideoSummaryLines = [];
  global.__manualVideoSummaryAdd = function(k, v) {
    global.__manualVideoSummaryLines.add(k + "=" + global.__manualVideoSummaryAsText(v));
  };
  try { global.__manualVideoSummaryAdd("Current.now", Current._now); } catch(e) { global.__manualVideoSummaryAdd("Current.now.error", e.message); }
  try { global.__manualVideoSummaryAdd("Current.valid", Current.valid); } catch(e) { global.__manualVideoSummaryAdd("Current.valid.error", e.message); }
  try { global.__manualVideoSummaryAdd("SystemHook.currentState", SystemHook.currentState); } catch(e) { global.__manualVideoSummaryAdd("SystemHook.currentState.error", e.message); }
  try { global.__manualVideoSummaryAdd("SystemHook.lastState", SystemHook.lastState); } catch(e) { global.__manualVideoSummaryAdd("SystemHook.lastState.error", e.message); }
  try { global.__manualVideoSummaryAdd("kag.conductor.curStorage", kag.conductor.curStorage); } catch(e) { global.__manualVideoSummaryAdd("kag.conductor.curStorage.error", e.message); }
  try { global.__manualVideoSummaryAdd("kag.conductor.curLine", kag.conductor.curLine); } catch(e) { global.__manualVideoSummaryAdd("kag.conductor.curLine.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.storage", kag.movies[0].storage); } catch(e) { global.__manualVideoSummaryAdd("movie0.storage.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.canWaitStop", kag.movies[0].canWaitStop); } catch(e) { global.__manualVideoSummaryAdd("movie0.canWaitStop.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.mode", kag.movies[0].mode); } catch(e) { global.__manualVideoSummaryAdd("movie0.mode.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.visible", kag.movies[0].visible); } catch(e) { global.__manualVideoSummaryAdd("movie0.visible.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.position", kag.movies[0].position); } catch(e) { global.__manualVideoSummaryAdd("movie0.position.error", e.message); }
  try { global.__manualVideoSummaryAdd("movie0.frame", kag.movies[0].frame); } catch(e) { global.__manualVideoSummaryAdd("movie0.frame.error", e.message); }
  var traceEvents = [];
  try {
    if (typeof global.__manualVideoTraceEvents != "undefined") {
      traceEvents = global.__manualVideoTraceEvents;
    }
  } catch(e) {}
  try { global.__manualVideoSummaryAdd("eventCount", traceEvents.count); } catch(e) { global.__manualVideoSummaryAdd("eventCount.error", e.message); }
  try {
    global.__manualVideoSummaryLines.add("events.begin");
    for (var i = 0; i < traceEvents.count; i++) {
      global.__manualVideoSummaryLines.add(traceEvents[i]);
    }
    global.__manualVideoSummaryLines.add("events.end");
  } catch(e) { global.__manualVideoSummaryAdd("events.error", e.message); }
  return "OK manual trace summary\n" + global.__manualVideoSummaryLines.join("\n");
})()`;

function parseSummary(raw) {
  const result = { raw, values: {}, events: [] };
  let inEvents = false;
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (line === 'events.begin') {
      inEvents = true;
      continue;
    }
    if (line === 'events.end') {
      inEvents = false;
      continue;
    }
    if (inEvents) {
      if (line) result.events.push(line);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) result.values[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return result;
}

async function installClickLogger(page) {
  await page.evaluate(() => {
    if (globalThis.__manualVideoTraceJsInstalled) return;
    globalThis.__manualVideoTraceJsInstalled = true;
    const log = text => console.log(`[MANUAL-VIDEO-JS] ${text}`);
    document.addEventListener('pointerdown', ev => {
      log(`pointerdown|x=${Math.round(ev.clientX)}|y=${Math.round(ev.clientY)}|button=${ev.button}|target=${ev.target && ev.target.id || ev.target && ev.target.tagName || ''}`);
    }, true);
    document.addEventListener('click', ev => {
      log(`click|x=${Math.round(ev.clientX)}|y=${Math.round(ev.clientY)}|button=${ev.button}|target=${ev.target && ev.target.id || ev.target && ev.target.tagName || ''}`);
    }, true);
  });
}

(async () => {
  const outDir = path.join(RESULT_ROOT, `manual-extra-movie-${timestampForPath()}`);
  ensureDir(outDir);

  const log = createLogger();
  const server = await ensureServer(outDir);
  const browser = await launchBrowser(headed ? null : { width: 1280, height: 720 });
  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  const consoleEvents = [];
  const networkEvents = [];
  const pageErrors = [];
  const snapshots = [];
  let lastManualEventCount = 0;

  page.on('console', msg => {
    const text = msg.text();
    if (!IMPORTANT_CONSOLE_PATTERN.test(text)) return;
    const line = `[${msg.type()}] ${text}`;
    consoleEvents.push(line);
    log(line);
  });

  page.on('pageerror', err => {
    const line = `[PAGE_ERROR] ${err.message}`;
    pageErrors.push(line);
    consoleEvents.push(line);
    log(line);
  });

  page.on('request', req => {
    if (!NETWORK_PATTERN.test(req.url())) return;
    const line = `[NET] ${req.method()} ${req.url()} ${req.headers().range || ''}`;
    networkEvents.push(line);
    if (/video\.xp3|\.wmv|\.mpg|\.mpeg/i.test(line)) log(line);
  });

  page.on('requestfailed', req => {
    if (!NETWORK_PATTERN.test(req.url())) return;
    const line = `[NET_FAIL] ${req.url()} ${req.failure()?.errorText || ''}`;
    networkEvents.push(line);
    log(line);
  });

  try {
    log(`server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);
    log(`headed=${headed ? 1 : 0} wait=${WAIT_SECONDS}s interval=${SNAPSHOT_INTERVAL}s`);
    await page.goto(`${SERVER_URL}?manual_extra_movie_trace=1&motion_trace=1&loglevel=2&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await installClickLogger(page);
    await waitForEvalTJS(page, 60000);
    const targets = await waitForTraceTargets(page, 90000);
    log(`traceTargets=${targets.ok ? 1 : 0} last=${targets.last}`);
    if (!targets.ok) throw new Error(`Trace targets not ready: ${targets.last}`);

    const installResult = await evalTJS(page, TRACE_HOOK_TJS);
    log(`tjsInstall=${installResult}`);
    log('READY: manually open EXTRA -> movie -> first unlocked movie in the visible browser.');

    const start = Date.now();
    while (Date.now() - start < WAIT_SECONDS * 1000) {
      await sleep(Math.max(1000, SNAPSHOT_INTERVAL * 1000));
      const elapsed = Math.round((Date.now() - start) / 1000);
      const raw = await evalTJS(page, TRACE_SUMMARY_TJS).catch(err => `ERR snapshot\nerror=${err.message}`);
      const summary = parseSummary(raw);
      const eventCount = summary.events.length;
      const newEvents = summary.events.slice(lastManualEventCount);
      lastManualEventCount = eventCount;
      const snapshot = {
        elapsed,
        values: summary.values,
        newEventCount: newEvents.length,
        lastEvents: summary.events.slice(-20),
      };
      snapshots.push(snapshot);
      log(`[SNAPSHOT] ${JSON.stringify({
        elapsed,
        current: summary.values['Current.now'],
        state: summary.values['SystemHook.currentState'],
        storage: summary.values['kag.conductor.curStorage'],
        movieStorage: summary.values['movie0.storage'],
        movieCanWait: summary.values['movie0.canWaitStop'],
        totalEvents: eventCount,
        newEvents: newEvents.length,
      })}`);
      for (const event of newEvents) log(event);
    }

    if (LINGER_SECONDS > 0) {
      log(`linger=${LINGER_SECONDS}s`);
      await sleep(LINGER_SECONDS * 1000);
    }

    const finalRaw = await evalTJS(page, TRACE_SUMMARY_TJS).catch(err => `ERR final\nerror=${err.message}`);
    const finalTjs = parseSummary(finalRaw);
    await page.screenshot({ path: SCREENSHOT, fullPage: false }).catch(() => {});
    if (fs.existsSync(SCREENSHOT)) {
      fs.copyFileSync(SCREENSHOT, path.join(outDir, 'final.png'));
    }

    const realEvents = finalTjs.events.filter(line => !/\[MANUAL-VIDEO\] hook\.ok\|/.test(line));
    const realConsoleEvents = consoleEvents.filter(line => !/AutoPath checking: .*video\.xp3|Trying to read XP3 virtual file system information/.test(line));
    const realNetworkEvents = networkEvents.filter(line => !/\b(?:HEAD|GET) .*video\.xp3(?:\s|$)/.test(line));
    const summary = {
      ok: true,
      artifact: ARTIFACT,
      screenshot: SCREENSHOT,
      outDir,
      finalTjs,
      snapshots,
      consoleEvents,
      networkEvents,
      pageErrors,
      observed: {
        manualTraceEvents: finalTjs.events.length,
        realTraceEvents: realEvents.length,
        sysmovieHit: realEvents.some(line => /\[MANUAL-VIDEO\] tag\.sysmovie(?:\||$)/.test(line)),
        openvideoHit: realEvents.some(line => /\[MANUAL-VIDEO\] (?:tag\.openvideo|movie0\.open)(?:\||$)/.test(line)),
        playvideoHit: realEvents.some(line => /\[MANUAL-VIDEO\] (?:tag\.playvideo|movie0\.play)(?:\||$)/.test(line)),
        nativeVideoHit: realConsoleEvents.some(line => /\[VIDEO-TJS\]|\[FFmpeg-VideoPlayer\]|\[FFmpeg-AVIO\]|VideoOverlay/.test(line)),
        videoNetworkHit: realNetworkEvents.some(line => /\.wmv|\.mpg|\.mpeg/i.test(line)),
        extraReloadHint: consoleEvents.some(line => /extra\.psb/.test(line)) || networkEvents.some(line => /extra\.psb/.test(line)),
      },
      capturedAt: new Date().toISOString(),
    };

    writeJson(ARTIFACT, summary);
    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`[MANUAL-VIDEO-RESULT] ${JSON.stringify(summary.observed)}`);
    log(`artifact=${ARTIFACT}`);
    log(`screenshot=${SCREENSHOT}`);

    if (!headed) await browser.close();
    else await browser.disconnect();
    if (server.started && server.process) server.process.kill('SIGTERM');
  } catch (err) {
    const summary = {
      ok: false,
      error: err.message,
      artifact: ARTIFACT,
      screenshot: SCREENSHOT,
      outDir,
      consoleEvents,
      networkEvents,
      pageErrors,
      snapshots,
      capturedAt: new Date().toISOString(),
    };
    writeJson(ARTIFACT, summary);
    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`[MANUAL-VIDEO-ERROR] ${err.stack || err.message}`);
    if (!headed) await browser.close().catch(() => {});
    else await browser.disconnect().catch(() => {});
    if (server.started && server.process) server.process.kill('SIGTERM');
    process.exitCode = 1;
  }
})();
