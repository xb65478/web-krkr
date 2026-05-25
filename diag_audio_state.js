#!/usr/bin/env node

const {
  attachConsoleCapture,
  createLogger,
  evalTJS,
  finishBrowser,
  headed,
  launchBrowser,
  parseTjsTable,
  sleep,
  waitForEngine,
  waitForEvalTJS,
  writeJson,
} = require('./diag_survey_common');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ARTIFACT = '/tmp/krkr-audio-state-summary.json';
const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const RESULT_ROOT = path.join(ROOT, 'diag-results');
const AUDIO_SURVEY_URL = process.env.AUDIO_SURVEY_URL ||
  `${SERVER_URL}?survey=audio_state&bringup=0&savedata_seed=0&savedata_create=0&loglevel=2&t=${Date.now()}`;
const AUDIO_STORAGE = process.env.AUDIO_SURVEY_STORAGE ||
  `${SERVER_URL}DRACU-RIOT!/bgm.xp3>BGM01.ogg`;
const SHORT_AUDIO_STORAGE = process.env.AUDIO_SURVEY_SHORT_STORAGE ||
  `${SERVER_URL}DRACU-RIOT!/voice.xp3>azu/azu205_021.ogg`;
const EVAL_TIMEOUT_MS = Number(process.env.AUDIO_SURVEY_EVAL_TIMEOUT_MS || 12000);
const OBSERVE_MS = Number(process.env.AUDIO_SURVEY_OBSERVE_MS || 2500);
const PAUSE_HOLD_MS = Number(process.env.AUDIO_SURVEY_PAUSE_HOLD_MS || 800);
const RESUME_OBSERVE_MS = Number(process.env.AUDIO_SURVEY_RESUME_OBSERVE_MS || 900);
const SHORT_END_MS = Number(process.env.AUDIO_SURVEY_SHORT_END_MS || 2200);
const LOOP_OBSERVE_MS = Number(process.env.AUDIO_SURVEY_LOOP_OBSERVE_MS || 1500);
const CONSOLE_PATTERN = /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|\[DIAG-SND\]|\[FFmpeg-WaveDec\]|\[FFmpeg-AVIO\]|OpenAL|WaveSoundBuffer|audio|sound|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|Member.*does not exist/i;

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
  const logFile = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logFile);
  child.stderr.pipe(logFile);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await probeServer()) {
      return { started: true, process: child, logPath };
    }
    await sleep(250);
  }

  child.kill('SIGTERM');
  throw new Error(`Server did not become ready at ${SERVER_URL}. See ${logPath}`);
}

async function getAudioDiag(page) {
  return page.evaluate(() => {
    if (!globalThis.Module || typeof Module.getAudioDiagState !== 'function') {
      return { available: false };
    }
    const state = Module.getAudioDiagState();
    state.available = true;
    return state;
  }).catch(err => ({ available: false, error: err.message }));
}

function numberValue(obj, name) {
  return Number(obj && obj[name] || 0);
}

function delta(before, after, name) {
  return numberValue(after, name) - numberValue(before, name);
}

function lastRow(parsed, step) {
  if (!parsed || !Array.isArray(parsed.rows)) return null;
  for (let i = parsed.rows.length - 1; i >= 0; i -= 1) {
    if (parsed.rows[i].step === step) return parsed.rows[i];
  }
  return null;
}

function rowValue(parsed, step, name) {
  const row = lastRow(parsed, step);
  return row && row.values ? row.values[name] : undefined;
}

function rowNumber(parsed, step, name) {
  const n = Number(rowValue(parsed, step, name));
  return Number.isFinite(n) ? n : 0;
}

function tjsBool(value) {
  return value === true || value === 'true' || value === '1';
}

function audioSampleBody(step) {
  return `
    var parts = [];
    try { parts.add("status=" + asText(w.status)); } catch(e) { parts.add("statusError=" + asText(e.message)); }
    try { parts.add("position=" + asText(w.position)); } catch(e) { parts.add("positionError=" + asText(e.message)); }
    try { parts.add("samplePosition=" + asText(w.samplePosition)); } catch(e) { parts.add("samplePositionError=" + asText(e.message)); }
    try { parts.add("paused=" + asText(w.paused)); } catch(e) { parts.add("pausedError=" + asText(e.message)); }
    try { parts.add("looping=" + asText(w.looping)); } catch(e) { parts.add("loopingError=" + asText(e.message)); }
    try { parts.add("frequency=" + asText(w.frequency)); } catch(e) { parts.add("frequencyError=" + asText(e.message)); }
    try { parts.add("totalTime=" + asText(w.totalTime)); } catch(e) { parts.add("totalTimeError=" + asText(e.message)); }
    add(lines, ${JSON.stringify(step)}, parts);
  `;
}

function makeOpenPlayTjs(globalName, storage, looping) {
  return String.raw`
(function(){
  var lines = [];
  var audioStorage = ${JSON.stringify(storage)};
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };
  var add = function(targetLines, step, parts) {
    targetLines.add(step + "|" + parts.join("|"));
  };

  try {
    var w = new WaveSoundBuffer(global);
    global.${globalName} = w;
    add(lines, "construct.call", ["ok=1"]);
${audioSampleBody('initial')}
    try { w.looping = ${looping ? 'true' : 'false'}; add(lines, "setLooping.call", ["ok=1"]); }
    catch(e) { add(lines, "setLooping.call", ["error=" + asText(e.message)]); }
${audioSampleBody('afterSetLooping')}
    try { w.open(audioStorage); add(lines, "open.call", ["ok=1", "storage=" + audioStorage]); }
    catch(e) { add(lines, "open.call", ["error=" + asText(e.message)]); }
${audioSampleBody('afterOpen')}
    try { w.play(); add(lines, "play.call", ["ok=1"]); }
    catch(e) { add(lines, "play.call", ["error=" + asText(e.message)]); }
${audioSampleBody('afterPlay')}
    return "OK audio_open_play\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e.message));
    return "ERR audio_open_play\n" + lines.join("\n");
  }
})()`;
}

function makeSampleTjs(globalName, step) {
  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };
  var add = function(targetLines, step, parts) {
    targetLines.add(step + "|" + parts.join("|"));
  };
  try {
    var w = global.${globalName};
    if (w === void) {
      add(lines, "lookup", ["error=no-buffer"]);
      return "ERR audio_sample\n" + lines.join("\n");
    }
${audioSampleBody(step)}
    return "OK audio_sample\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e.message));
    return "ERR audio_sample\n" + lines.join("\n");
  }
})()`;
}

function makePausedTjs(globalName, paused, step) {
  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };
  var add = function(targetLines, step, parts) {
    targetLines.add(step + "|" + parts.join("|"));
  };
  try {
    var w = global.${globalName};
    if (w === void) {
      add(lines, "lookup", ["error=no-buffer"]);
      return "ERR audio_pause\n" + lines.join("\n");
    }
    try { w.paused = ${paused ? 'true' : 'false'}; add(lines, "paused.call", ["ok=1", "value=${paused ? '1' : '0'}"]); }
    catch(e) { add(lines, "paused.call", ["error=" + asText(e.message)]); }
${audioSampleBody(step)}
    return "OK audio_pause\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e.message));
    return "ERR audio_pause\n" + lines.join("\n");
  }
})()`;
}

function makeStopTjs(globalName, clearGlobal = true) {
  return String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };
  var add = function(targetLines, step, parts) {
    targetLines.add(step + "|" + parts.join("|"));
  };
  try {
    var w = global.${globalName};
    if (w === void) {
      add(lines, "lookup", ["error=no-buffer"]);
      return "ERR audio_stop\n" + lines.join("\n");
    }
${audioSampleBody('beforeStop')}
    try { w.stop(); add(lines, "stop.call", ["ok=1"]); }
    catch(e) { add(lines, "stop.call", ["error=" + asText(e.message)]); }
${audioSampleBody('afterStop')}
    ${clearGlobal ? `global.${globalName} = void;` : ''}
    return "OK audio_stop\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e.message));
    return "ERR audio_stop\n" + lines.join("\n");
  }
})()`;
}

async function evalTable(page, script, label) {
  const raw = await evalTJS(page, script).catch(err =>
    `ERR ${label}\nfatal|error=${err.message || String(err)}`);
  return parseTjsTable(raw);
}

async function evalTableWithTimeout(page, script, label, timeoutMs) {
  let evalError = null;
  const startedAt = Date.now();
  const raw = await Promise.race([
    evalTJS(page, script).catch(err => {
      evalError = err;
      return null;
    }),
    sleep(timeoutMs).then(() => null),
  ]);
  const durationMs = Date.now() - startedAt;
  const effectiveRaw = raw ||
    `ERR ${label}\nfatal|error=${evalError ? (evalError.message || String(evalError)) : `evalTJS timed out after ${timeoutMs}ms`}`;
  return {
    parsed: parseTjsTable(effectiveRaw),
    durationMs,
    timedOut: raw === null,
    error: evalError ? (evalError.stack || evalError.message || String(evalError)) : null,
  };
}

function diagDeltas(before, after) {
  return Object.fromEntries([
    'ffmpegWaveOpenCount',
    'ffmpegWaveRenderCallCount',
    'ffmpegWaveRenderedSamples',
    'ffmpegWaveRenderedBytes',
    'openALCreateStreamCount',
    'openALAppendBufferCount',
    'openALAppendBytes',
    'openALPlayCount',
    'wasmPumpTriggerCount',
    'wasmPumpFillBufferCount',
  ].map(name => [name, delta(before, after, name)]));
}

(async () => {
  const outDir = path.join(RESULT_ROOT, `audio-phase3-${timestampForPath()}`);
  ensureDir(outDir);
  let server = null;
  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const log = createLogger();
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);

  try {
    server = await ensureServer(outDir);
    log(`server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);
    log(`launch headed=${headed}`);
    log(`url=${AUDIO_SURVEY_URL}`);
    log(`storage.long=${AUDIO_STORAGE}`);
    log(`storage.short=${SHORT_AUDIO_STORAGE}`);
    await page.goto(AUDIO_SURVEY_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    try {
      await waitForEngine(page, 45000);
    } catch (err) {
      log(`[AUDIO-SURVEY] waitForEngine fallback: ${err.message}`);
      await waitForEvalTJS(page, 30000);
    }
    await sleep(1000);

    const beforeDiag = await getAudioDiag(page);
    const longOpen = await evalTableWithTimeout(
      page,
      makeOpenPlayTjs('__krkrDiagAudioLongBuffer', AUDIO_STORAGE, false),
      'audio_long_open_play',
      EVAL_TIMEOUT_MS
    );
    await sleep(OBSERVE_MS);
    const longAfterObserve = await evalTable(page,
      makeSampleTjs('__krkrDiagAudioLongBuffer', 'afterObserve'),
      'audio_long_observe');
    const longAfterObserveDiag = await getAudioDiag(page);
    const longPause = await evalTable(page,
      makePausedTjs('__krkrDiagAudioLongBuffer', true, 'afterPause'),
      'audio_long_pause');
    await sleep(PAUSE_HOLD_MS);
    const longPausedHold = await evalTable(page,
      makeSampleTjs('__krkrDiagAudioLongBuffer', 'afterPauseHold'),
      'audio_long_pause_hold');
    const longResume = await evalTable(page,
      makePausedTjs('__krkrDiagAudioLongBuffer', false, 'afterResume'),
      'audio_long_resume');
    await sleep(RESUME_OBSERVE_MS);
    const longAfterResume = await evalTable(page,
      makeSampleTjs('__krkrDiagAudioLongBuffer', 'afterResumeObserve'),
      'audio_long_resume_observe');
    const longStop = await evalTable(page,
      makeStopTjs('__krkrDiagAudioLongBuffer', true),
      'audio_long_stop');
    const afterLongStopDiag = await getAudioDiag(page);

    const beforeShortDiag = afterLongStopDiag;
    const shortOpen = await evalTableWithTimeout(
      page,
      makeOpenPlayTjs('__krkrDiagAudioShortBuffer', SHORT_AUDIO_STORAGE, false),
      'audio_short_open_play',
      EVAL_TIMEOUT_MS
    );
    await sleep(SHORT_END_MS);
    const shortAfterEnd = await evalTable(page,
      makeSampleTjs('__krkrDiagAudioShortBuffer', 'afterShortEnd'),
      'audio_short_end');
    const shortStop = await evalTable(page,
      makeStopTjs('__krkrDiagAudioShortBuffer', true),
      'audio_short_stop');
    const afterShortDiag = await getAudioDiag(page);

    const beforeLoopDiag = afterShortDiag;
    const loopOpen = await evalTableWithTimeout(
      page,
      makeOpenPlayTjs('__krkrDiagAudioLoopBuffer', SHORT_AUDIO_STORAGE, true),
      'audio_loop_open_play',
      EVAL_TIMEOUT_MS
    );
    await sleep(LOOP_OBSERVE_MS);
    const loopAfterObserve = await evalTable(page,
      makeSampleTjs('__krkrDiagAudioLoopBuffer', 'afterLoopObserve'),
      'audio_loop_observe');
    const loopStop = await evalTable(page,
      makeStopTjs('__krkrDiagAudioLoopBuffer', true),
      'audio_loop_stop');
    const afterLoopDiag = await getAudioDiag(page);

    const longAfterPlaySample = rowNumber(longOpen.parsed, 'afterPlay', 'samplePosition');
    const longAfterObserveSample = rowNumber(longAfterObserve, 'afterObserve', 'samplePosition');
    const longAfterPauseSample = rowNumber(longPause, 'afterPause', 'samplePosition');
    const longAfterPauseHoldSample = rowNumber(longPausedHold, 'afterPauseHold', 'samplePosition');
    const longAfterResumeSample = rowNumber(longAfterResume, 'afterResumeObserve', 'samplePosition');
    const longFrequency = rowNumber(longOpen.parsed, 'afterOpen', 'frequency');
    const longPauseDriftLimit = Math.max(longFrequency || 44100, 44100);

    const acceptance = {
      longOpenOk: longOpen.parsed.ok,
      longStopOk: longStop.ok && rowValue(longStop, 'afterStop', 'status') === 'stop',
      ffmpegEnabled: longAfterObserveDiag.ffmpegEnabled === true,
      ffmpegWaveOpened: delta(beforeDiag, longAfterObserveDiag, 'ffmpegWaveOpenCount') > 0,
      ffmpegWaveRendered: delta(beforeDiag, longAfterObserveDiag, 'ffmpegWaveRenderedSamples') > 0 &&
        delta(beforeDiag, longAfterObserveDiag, 'ffmpegWaveRenderedBytes') > 0,
      openALStreamCreated: delta(beforeDiag, longAfterObserveDiag, 'openALCreateStreamCount') > 0,
      openALAppendObserved: delta(beforeDiag, longAfterObserveDiag, 'openALAppendBufferCount') > 0 &&
        delta(beforeDiag, longAfterObserveDiag, 'openALAppendBytes') > 0,
      openALPlayObserved: delta(beforeDiag, longAfterObserveDiag, 'openALPlayCount') > 0,
      wasmPumpObserved: delta(beforeDiag, longAfterObserveDiag, 'wasmPumpTriggerCount') > 0 &&
        delta(beforeDiag, longAfterObserveDiag, 'wasmPumpFillBufferCount') > 0,
      positionAdvanced: longAfterObserveSample > longAfterPlaySample,
      pauseSetObserved: longPause.ok && tjsBool(rowValue(longPause, 'afterPause', 'paused')),
      pauseHoldBounded: longAfterPauseHoldSample >= longAfterPauseSample &&
        longAfterPauseHoldSample - longAfterPauseSample <= longPauseDriftLimit,
      resumeSetObserved: longResume.ok && !tjsBool(rowValue(longResume, 'afterResume', 'paused')),
      resumeAdvanced: longAfterResumeSample > longAfterPauseHoldSample,
      shortOpenOk: shortOpen.parsed.ok,
      naturalEndObserved: shortAfterEnd.ok && rowValue(shortAfterEnd, 'afterShortEnd', 'status') === 'stop',
      shortStopOk: shortStop.ok,
      loopOpenOk: loopOpen.parsed.ok,
      loopStillPlaying: loopAfterObserve.ok &&
        rowValue(loopAfterObserve, 'afterLoopObserve', 'status') === 'play' &&
        tjsBool(rowValue(loopAfterObserve, 'afterLoopObserve', 'looping')),
      loopRenderedAfterDuration: delta(beforeLoopDiag, afterLoopDiag, 'ffmpegWaveRenderCallCount') > 0 &&
        delta(beforeLoopDiag, afterLoopDiag, 'openALAppendBufferCount') > 0,
      loopStopOk: loopStop.ok && rowValue(loopStop, 'afterStop', 'status') === 'stop',
    };
    const ok = Object.values(acceptance).every(Boolean);

    const summary = {
      survey: 'audio_state',
      phase: 'phase3b',
      ok,
      evalDurationMs: longOpen.durationMs + shortOpen.durationMs + loopOpen.durationMs,
      evalTimedOut: longOpen.timedOut || shortOpen.timedOut || loopOpen.timedOut,
      evalError: longOpen.error || shortOpen.error || loopOpen.error,
      engine: {
        note: 'phase 3B probes WaveSoundBuffer long BGM progress/pause/resume/stop plus short SE natural end and loop using real package audio resources',
        url: AUDIO_SURVEY_URL,
        storage: AUDIO_STORAGE,
        shortStorage: SHORT_AUDIO_STORAGE,
      },
      rows: longOpen.parsed.rows,
      long: {
        openRows: longOpen.parsed.rows,
        observeRows: longAfterObserve.rows,
        pauseRows: longPause.rows,
        pauseHoldRows: longPausedHold.rows,
        resumeRows: longResume.rows,
        resumeObserveRows: longAfterResume.rows,
        stopRows: longStop.rows,
        samples: {
          afterPlay: longAfterPlaySample,
          afterObserve: longAfterObserveSample,
          afterPause: longAfterPauseSample,
          afterPauseHold: longAfterPauseHoldSample,
          afterResumeObserve: longAfterResumeSample,
          pauseDriftLimit: longPauseDriftLimit,
        },
      },
      short: {
        openRows: shortOpen.parsed.rows,
        endRows: shortAfterEnd.rows,
        stopRows: shortStop.rows,
      },
      loop: {
        openRows: loopOpen.parsed.rows,
        observeRows: loopAfterObserve.rows,
        stopRows: loopStop.rows,
      },
      audioDiag: {
        before: beforeDiag,
        afterLongObserve: longAfterObserveDiag,
        afterLongStop: afterLongStopDiag,
        afterShort: afterShortDiag,
        afterLoop: afterLoopDiag,
        deltas: diagDeltas(beforeDiag, longAfterObserveDiag),
        longDeltas: diagDeltas(beforeDiag, longAfterObserveDiag),
        shortDeltas: diagDeltas(beforeShortDiag, afterShortDiag),
        loopDeltas: diagDeltas(beforeLoopDiag, afterLoopDiag),
      },
      acceptance,
      raw: longOpen.parsed.raw,
      stopRaw: longStop.raw,
      shortRaw: shortAfterEnd.raw,
      loopRaw: loopAfterObserve.raw,
      consoleEvents,
      artifact: ARTIFACT,
      outDir,
      capturedAt: new Date().toISOString(),
    };
    writeJson(ARTIFACT, summary);
    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`[AUDIO-SURVEY] ${JSON.stringify({
      ok: summary.ok,
      phase: summary.phase,
      acceptance: summary.acceptance,
      samples: summary.long.samples,
      deltas: summary.audioDiag.deltas,
      shortDeltas: summary.audioDiag.shortDeltas,
      loopDeltas: summary.audioDiag.loopDeltas,
      artifact: ARTIFACT,
      outDir,
    })}`);
    log(`artifact=${ARTIFACT}`);
    await finishBrowser(browser);
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(summary.ok ? 0 : 1);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  }
})();
