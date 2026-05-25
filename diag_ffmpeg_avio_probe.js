#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const {
  attachConsoleCapture,
  createLogger,
  finishBrowser,
  headed,
  launchBrowser,
  sleep,
  writeJson,
} = require('./diag_survey_common');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-ffmpeg-avio-probe-summary.json';
const RESULT_ROOT = path.join(ROOT, 'diag-results');
const CONSOLE_PATTERN = /\[FFmpeg-(?:AVIO|Audio|Video)\]|FFmpeg|AVIO|PAGE_ERROR|abort|exception|failed|fatal/i;
const PROBE_URL = process.env.FFMPEG_AVIO_PROBE_URL ||
  `${SERVER_URL}?survey=ffmpeg_avio&bringup=0&savedata_seed=0&savedata_create=0&loglevel=2&t=${Date.now()}`;

const PROBE_GROUPS = [
  {
    id: 'audio',
    expectedKind: 'audio',
    candidates: [
      `${SERVER_URL}DRACU-RIOT!/bgm.xp3>BGM01.ogg`,
      'BGM01.ogg',
      'bgm.xp3>BGM01.ogg',
    ],
  },
  {
    id: 'video',
    expectedKind: 'video',
    candidates: [
      `${SERVER_URL}DRACU-RIOT!/video.xp3>mono_loop.wmv`,
      'mono_loop.wmv',
      'video.xp3>mono_loop.wmv',
    ],
  },
];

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

function normalizeProbeResult(group, storage, value) {
  const result = value && typeof value === 'object' ? value : { ok: false, error: `non-object result: ${String(value)}` };
  result.group = group.id;
  result.expectedKind = group.expectedKind;
  result.storage = result.storage || storage;
  return result;
}

async function runCandidate(page, group, storage) {
  try {
    const value = await page.evaluate((candidate, expectedKind) => {
      return Module.probeFFmpegAVIO(candidate, expectedKind);
    }, storage, group.expectedKind);
    return normalizeProbeResult(group, storage, value);
  } catch (err) {
    return normalizeProbeResult(group, storage, {
      ok: false,
      error: err.stack || err.message || String(err),
    });
  }
}

function isValidProbe(item, expectedKind) {
  if (!item || item.ok !== true || item.ffmpegEnabled !== true) return false;
  if (item.kindOk !== true) return false;
  if (!(Number(item.streamSize) > 0)) return false;
  if (!(Number(item.readCalls) > 0)) return false;
  if (!(Number(item.bytesRead) > 0)) return false;
  if (Number(item.readErrors) !== 0 || Number(item.seekErrors) !== 0) return false;
  if (expectedKind === 'audio' && !(Number(item.audioStreamCount) > 0)) return false;
  if (expectedKind === 'video' && !(Number(item.videoStreamCount) > 0)) return false;
  return true;
}

async function runGroup(page, group, log) {
  const attempts = [];
  for (const storage of group.candidates) {
    log(`[FFMPEG-AVIO-PROBE] trying ${group.id}: ${storage}`);
    const result = await runCandidate(page, group, storage);
    attempts.push(result);
    log(`[FFMPEG-AVIO-PROBE] result ${group.id}: ${JSON.stringify({
      ok: result.ok,
      kindOk: result.kindOk,
      format: result.format,
      streams: result.streamCount,
      audio: result.audioStreamCount,
      video: result.videoStreamCount,
      readCalls: result.readCalls,
      seekCalls: result.seekCalls,
      readErrors: result.readErrors,
      seekErrors: result.seekErrors,
      bytesRead: result.bytesRead,
      error: result.error,
    })}`);
    if (isValidProbe(result, group.expectedKind)) {
      return { ok: true, selected: result, attempts };
    }
  }
  return { ok: false, selected: null, attempts };
}

(async () => {
  const outDir = path.join(RESULT_ROOT, `ffmpeg-avio-phase2-${timestampForPath()}`);
  ensureDir(outDir);

  const log = createLogger();
  let server = null;
  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);

  try {
    server = await ensureServer(outDir);
    log(`server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);
    log(`launch headed=${headed}`);
    log(`url=${PROBE_URL}`);

    await page.goto(PROBE_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    await page.waitForFunction(() => {
      return !!(globalThis.Module && typeof Module.probeFFmpegAVIO === 'function');
    }, { timeout: 60000, polling: 100 });

    const engine = await page.evaluate(() => {
      const render = globalThis.__krkr_render || {};
      return {
        hasEvalTJS: !!(globalThis.Module && typeof Module.evalTJS === 'function'),
        hasProbeFFmpegAVIO: !!(globalThis.Module && typeof Module.probeFFmpegAVIO === 'function'),
        frameCount: render.frameCount || 0,
      };
    }).catch(err => ({ error: err.message }));

    const groups = {};
    for (const group of PROBE_GROUPS) {
      groups[group.id] = await runGroup(page, group, log);
    }

    const selected = Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, value.selected]));
    const ok = PROBE_GROUPS.every(group => groups[group.id].ok);
    const summary = {
      survey: 'ffmpeg_avio_phase2',
      ok,
      url: PROBE_URL,
      engine,
      selected,
      groups,
      acceptance: {
        ffmpegEnabled: Object.values(selected).every(item => item && item.ffmpegEnabled === true),
        realPackageAudio: isValidProbe(selected.audio, 'audio'),
        realPackageVideo: isValidProbe(selected.video, 'video'),
        noReadErrors: Object.values(selected).every(item => item && Number(item.readErrors) === 0),
        noSeekErrors: Object.values(selected).every(item => item && Number(item.seekErrors) === 0),
        avioReadObserved: Object.values(selected).every(item => item && Number(item.readCalls) > 0 && Number(item.bytesRead) > 0),
        avioSeekObserved: Object.values(selected).some(item => item && Number(item.seekCalls) > 0),
      },
      consoleEvents,
      artifact: ARTIFACT,
      outDir,
      capturedAt: new Date().toISOString(),
    };

    summary.ok = summary.ok &&
      summary.acceptance.ffmpegEnabled &&
      summary.acceptance.realPackageAudio &&
      summary.acceptance.realPackageVideo &&
      summary.acceptance.noReadErrors &&
      summary.acceptance.noSeekErrors &&
      summary.acceptance.avioReadObserved &&
      summary.acceptance.avioSeekObserved;

    writeJson(ARTIFACT, summary);
    writeJson(path.join(outDir, 'summary.json'), summary);
    log(`[FFMPEG-AVIO-PROBE] ${JSON.stringify({
      ok: summary.ok,
      audio: selected.audio && selected.audio.storage,
      video: selected.video && selected.video.storage,
      artifact: ARTIFACT,
      outDir,
    })}`);

    if (summary.ok) {
      log('SUCCESS ffmpeg avio phase2 probe passed');
      await finishBrowser(browser);
      if (server && server.started && server.process) server.process.kill('SIGTERM');
      process.exit(0);
    }

    log('FAIL ffmpeg avio phase2 probe failed');
    await finishBrowser(browser);
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    if (server && server.started && server.process) server.process.kill('SIGTERM');
    process.exit(1);
  }
})();
