#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const DEFAULT_OUT_ROOT = path.join(ROOT, 'diag-results');

const GATE_SCENARIOS = [
  {
    id: 'visual_capture',
    name: 'G1 visual screenshot capture',
    layer: 'G1',
    script: 'diag_visual_capture.js',
    timeoutMs: 60_000,
    pass: [/SUCCESS visual capture screenshot captured/],
    artifacts: [
      '/tmp/krkr-visual-capture.png',
    ],
  },
  {
    id: 'title',
    name: 'G2 title click',
    layer: 'G2',
    script: 'diag_title_click.js',
    timeoutMs: 75_000,
    pass: [/SUCCESS: bt_start reached title \*game path\./],
  },
  {
    id: 'title_no_system_bar',
    name: 'G2 title system-bar screenshot review',
    layer: 'G2',
    script: 'diag_title_no_system_bar.js',
    timeoutMs: 75_000,
    pass: [/SUCCESS title screenshot captured for QuickMenu\/system-bar review/],
    artifacts: [
      '/tmp/krkr-title-no-system-bar.png',
    ],
  },
  {
    id: 'click_offset',
    name: 'G1 input coordinate offset',
    layer: 'G1',
    script: 'diag_click_offset.js',
    timeoutMs: 150_000,
    pass: [/SUCCESS click coordinate offset diagnostic passed/],
  },
  {
    id: 'psb_dump',
    name: 'G5 PSB dump artifact capture',
    layer: 'G5',
    script: 'diag_psb_dump.js',
    args: ['--no-click'],
    timeoutMs: 75_000,
    pass: [/SUCCESS psb dump tooling produced chunk and composite images/],
  },
  {
    id: 'first_line',
    name: 'G3 first line',
    layer: 'G3',
    script: 'diag_progress_first_line.js',
    timeoutMs: 100_000,
    pass: [/SUCCESS target text: 知らない風景が、車窓から流れていく。/],
  },
  {
    id: 'system_click',
    name: 'G4 system click',
    layer: 'G4',
    script: 'diag_system_click.js',
    timeoutMs: 360_000,
    pass: [
      /SUCCESS visible in-game QuickMenu click diagnostic passed/,
    ],
    artifacts: [
      '/tmp/krkr-system-click-before.png',
      '/tmp/krkr-system-click-after-bt_system.png',
      '/tmp/krkr-system-click-summary.json',
    ],
  },
];

const SURVEY_EXTRA_SCENARIOS = [
  {
    id: 'system_menu',
    name: 'G4 system menu internal survey',
    layer: 'G4',
    script: 'diag_system_menu.js',
    timeoutMs: 420_000,
    pass: [/SUCCESS system menu survey passed/],
    artifacts: [
      '/tmp/krkr-system-menu-summary.json',
      '/tmp/krkr-system-menu-open-save.png',
      '/tmp/krkr-system-menu-open-load.png',
      '/tmp/krkr-system-menu-open-system.png',
    ],
  },
  {
    id: 'savedata_overlay',
    name: 'G4 savedata seed/create overlay survey',
    layer: 'G4',
    script: 'diag_savedata_overlay.js',
    timeoutMs: 220_000,
    pass: [/SUCCESS savedata overlay seed\/create diagnostic passed/],
    artifacts: [
      '/tmp/krkr-savedata-overlay-summary.json',
    ],
  },
  {
    id: 'storage_save',
    name: 'G4 storage/save persistence survey',
    layer: 'G4',
    script: 'diag_storage_save.js',
    timeoutMs: 120_000,
    pass: [/SUCCESS storage save survey passed/],
    artifacts: [
      '/tmp/krkr-storage-save-summary.json',
    ],
  },
  {
    id: 'save_slot_write',
    name: 'G4 SAVE slot minimal write survey',
    layer: 'G4',
    script: 'diag_save_slot_write.js',
    timeoutMs: 180_000,
    pass: [/SUCCESS save slot write survey passed/],
    artifacts: [
      '/tmp/krkr-save-slot-write-summary.json',
      '/tmp/krkr-save-slot-before.png',
      '/tmp/krkr-save-slot-open-save.png',
      '/tmp/krkr-save-slot-after-click.png',
    ],
  },
  {
    id: 'load_slot_readback',
    name: 'G4 LOAD slot readback survey',
    layer: 'G4',
    script: 'diag_load_slot_readback.js',
    timeoutMs: 240_000,
    pass: [/SUCCESS load slot readback survey passed/],
    artifacts: [
      '/tmp/krkr-load-slot-readback-summary.json',
      '/tmp/krkr-load-slot-before-save.png',
      '/tmp/krkr-load-slot-open-save.png',
      '/tmp/krkr-load-slot-after-save.png',
      '/tmp/krkr-load-slot-before-load.png',
      '/tmp/krkr-load-slot-open-load.png',
      '/tmp/krkr-load-slot-after-load.png',
    ],
  },
  {
    id: 'save_slot_overwrite_readback',
    name: 'G4 SAVE slot overwrite readback survey',
    layer: 'G4',
    script: 'diag_save_slot_overwrite_readback.js',
    timeoutMs: 260_000,
    pass: [/SUCCESS save slot overwrite readback survey passed/],
    artifacts: [
      '/tmp/krkr-save-slot-overwrite-readback-summary.json',
      '/tmp/krkr-save-slot-overwrite-before-first-save.png',
      '/tmp/krkr-save-slot-overwrite-first-open-save.png',
      '/tmp/krkr-save-slot-overwrite-first-after-save.png',
      '/tmp/krkr-save-slot-overwrite-after-first-return.png',
      '/tmp/krkr-save-slot-overwrite-before-overwrite.png',
      '/tmp/krkr-save-slot-overwrite-second-open-save.png',
      '/tmp/krkr-save-slot-overwrite-second-after-save.png',
      '/tmp/krkr-save-slot-overwrite-second-before-confirm.png',
      '/tmp/krkr-save-slot-overwrite-second-after-confirm.png',
      '/tmp/krkr-save-slot-overwrite-before-load.png',
      '/tmp/krkr-save-slot-overwrite-open-load.png',
      '/tmp/krkr-save-slot-overwrite-after-load.png',
    ],
  },
  {
    id: 'save_slots_isolation',
    name: 'G4 SAVE slots isolation survey',
    layer: 'G4',
    script: 'diag_save_slots_isolation.js',
    timeoutMs: 360_000,
    pass: [/SUCCESS save slots isolation survey passed/],
    artifacts: [
      '/tmp/krkr-save-slots-isolation-summary.json',
      '/tmp/krkr-save-slots-isolation-before-slot01-save.png',
      '/tmp/krkr-save-slots-isolation-slot01-open-save.png',
      '/tmp/krkr-save-slots-isolation-slot01-after-save.png',
      '/tmp/krkr-save-slots-isolation-after-slot01-return.png',
      '/tmp/krkr-save-slots-isolation-before-slot02-save.png',
      '/tmp/krkr-save-slots-isolation-slot02-open-save.png',
      '/tmp/krkr-save-slots-isolation-slot02-after-save.png',
      '/tmp/krkr-save-slots-isolation-before-load-slot01.png',
      '/tmp/krkr-save-slots-isolation-load-slot01-open-load.png',
      '/tmp/krkr-save-slots-isolation-load-slot01-after-load.png',
      '/tmp/krkr-save-slots-isolation-before-load-slot02.png',
      '/tmp/krkr-save-slots-isolation-load-slot02-open-load.png',
      '/tmp/krkr-save-slots-isolation-load-slot02-after-load.png',
    ],
  },
  {
    id: 'qsave_qload_readback',
    name: 'G4 Q-SAVE/Q-LOAD readback survey',
    layer: 'G4',
    script: 'diag_qsave_qload_readback.js',
    timeoutMs: 240_000,
    pass: [/SUCCESS qsave\/qload readback survey passed/],
    artifacts: [
      '/tmp/krkr-qsave-qload-readback-summary.json',
      '/tmp/krkr-qsave-qload-before-qsave.png',
      '/tmp/krkr-qsave-qload-after-qsave.png',
      '/tmp/krkr-qsave-qload-before-qload.png',
      '/tmp/krkr-qsave-qload-after-qload.png',
      '/tmp/krkr-qsave-qload-before-confirm.png',
      '/tmp/krkr-qsave-qload-after-confirm.png',
    ],
  },
  {
    id: 'save_slot_clear_readback',
    name: 'G4 SAVE slot clear/delete readback survey',
    layer: 'G4',
    script: 'diag_save_slot_clear_readback.js',
    timeoutMs: 260_000,
    pass: [/SUCCESS save slot clear readback survey passed/],
    artifacts: [
      '/tmp/krkr-save-slot-clear-readback-summary.json',
      '/tmp/krkr-save-slot-clear-before-save.png',
      '/tmp/krkr-save-slot-clear-save-open-save.png',
      '/tmp/krkr-save-slot-clear-save-after-save.png',
      '/tmp/krkr-save-slot-clear-after-save-return.png',
      '/tmp/krkr-save-slot-clear-before-clear.png',
      '/tmp/krkr-save-slot-clear-open-load-before-clear.png',
      '/tmp/krkr-save-slot-clear-after-clear-click.png',
      '/tmp/krkr-save-slot-clear-before-delete-confirm.png',
      '/tmp/krkr-save-slot-clear-after-delete-confirm.png',
      '/tmp/krkr-save-slot-clear-before-deleted-load.png',
      '/tmp/krkr-save-slot-clear-open-load-after-clear.png',
      '/tmp/krkr-save-slot-clear-after-deleted-load-click.png',
    ],
  },
  {
    id: 'config_write_readback',
    name: 'G4 SYSTEM config write/readback survey',
    layer: 'G4',
    script: 'diag_config_write_readback.js',
    timeoutMs: 300_000,
    pass: [/SUCCESS config write readback survey passed/],
    artifacts: [
      '/tmp/krkr-config-write-readback-summary.json',
      '/tmp/krkr-config-write-before-system.png',
      '/tmp/krkr-config-write-open-system.png',
      '/tmp/krkr-config-write-after-toggle.png',
    ],
  },
  {
    id: 'perf_story_step',
    name: 'G5 perf story step observation',
    layer: 'G5',
    script: 'diag_perf_story_step.js',
    timeoutMs: 150_000,
    pass: [/SUCCESS perf story step captured/],
  },
  {
    id: 'motion_state',
    name: 'G5 motion state baseline',
    layer: 'G5',
    script: 'diag_motion_state.js',
    timeoutMs: 60_000,
    pass: [/SUCCESS motion state baseline captured/],
    artifacts: [
      '/tmp/krkr-motion-state-summary.json',
    ],
  },
  {
    id: 'video_wait',
    name: 'G5 video wait phase4',
    layer: 'G5',
    script: 'diag_video_wait.js',
    timeoutMs: 60_000,
    pass: [/SUCCESS video wait phase4 captured/],
    artifacts: [
      '/tmp/krkr-video-wait-summary.json',
      '/tmp/krkr-video-wait-frame.png',
    ],
  },
  {
    id: 'audio_state',
    name: 'G5 audio state baseline',
    layer: 'G5',
    script: 'diag_audio_state.js',
    timeoutMs: 60_000,
    pass: [/SUCCESS audio state baseline captured/],
    artifacts: [
      '/tmp/krkr-audio-state-summary.json',
    ],
  },
  {
    id: 'blackscreen',
    name: 'G6 blackscreen observation',
    layer: 'G6',
    script: 'diag_blackscreen.js',
    timeoutMs: 80_000,
    env: {
      WAIT_SECONDS: '40',
      SNAPSHOT_INTERVAL: '10',
    },
    pass: [
      /=== DIAGNOSTIC COMPLETE ===/,
      /WASM traps:\s*\n\s*None detected/i,
      /Network failures:\s*\n\s*None/i,
    ],
    artifacts: [
      path.join(ROOT, 'diag_screenshot.png'),
    ],
  },
];

function parseArgs(argv) {
  const options = {
    mode: 'gate',
    outRoot: DEFAULT_OUT_ROOT,
    failFast: false,
    headed: false,
    list: false,
    only: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === 'gate' || arg === 'survey') {
      options.mode = arg;
    } else if (arg === '--mode') {
      options.mode = argv[++i] || options.mode;
    } else if (arg.startsWith('--mode=')) {
      options.mode = arg.slice('--mode='.length);
    } else if (arg === '--out-dir') {
      options.outRoot = path.resolve(argv[++i]);
    } else if (arg.startsWith('--out-dir=')) {
      options.outRoot = path.resolve(arg.slice('--out-dir='.length));
    } else if (arg === '--fail-fast') {
      options.failFast = true;
    } else if (arg === '--headed') {
      options.headed = true;
    } else if (arg === '--only') {
      options.only.push(...String(argv[++i] || '').split(',').filter(Boolean));
    } else if (arg.startsWith('--only=')) {
      options.only.push(...arg.slice('--only='.length).split(',').filter(Boolean));
    } else if (arg === '--list') {
      options.list = true;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!['gate', 'survey'].includes(options.mode)) {
    throw new Error(`Unknown mode: ${options.mode}`);
  }
  options.only = [...new Set(options.only)];
  return options;
}

function printUsage() {
  console.log(`Usage:
  node diag_suite.js [gate|survey] [--fail-fast] [--headed] [--only ID[,ID...]] [--out-dir DIR]

Modes:
  gate    Run the current required regression gate.
  survey  Run gate plus longer exploratory diagnostics.

Output:
  Writes per-scenario logs and summary.json under diag-results/<timestamp>/.
`);
}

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

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function tailLines(text, count) {
  const lines = text.trimEnd().split(/\r?\n/);
  return lines.slice(Math.max(0, lines.length - count));
}

function collectArtifacts(scenario, startedAtMs) {
  const found = [];
  for (const item of scenario.artifacts || []) {
    try {
      const stat = fs.statSync(item);
      if (stat.mtimeMs + 1000 >= startedAtMs) {
        found.push(item);
      }
    } catch (_) {
      // Missing artifacts are allowed unless the scenario-specific parser says otherwise.
    }
  }
  return found;
}

function evaluateScenario(scenario, code, timedOut, combinedOutput) {
  const missing = [];
  for (const pattern of scenario.pass || []) {
    if (!pattern.test(combinedOutput)) {
      missing.push(pattern.toString());
    }
  }
  const passed = !timedOut && code === 0 && missing.length === 0;
  let failureLayer = null;
  if (!passed) {
    failureLayer = scenario.layer;
  }
  return { passed, missing, failureLayer };
}

function collectAuditMarkers(combinedOutput) {
  const lines = combinedOutput.split(/\r?\n/).filter(line => /\[(?:HACK-P0|STUB-P1)\]/.test(line));
  return {
    hackP0: lines.filter(line => /\[HACK-P0\]/.test(line)).length,
    stubP1: lines.filter(line => /\[STUB-P1\]/.test(line)).length,
    examples: lines.slice(0, 20),
  };
}

function runScenario(scenario, suiteOptions, outDir) {
  return new Promise(resolve => {
    const startedAt = new Date();
    const startedAtMs = Date.now();
    const logPath = path.join(outDir, `${scenario.id}.log`);
    const log = fs.createWriteStream(logPath, { flags: 'w' });
    const args = [scenario.script, ...(scenario.args || [])];
    const childEnv = {
      ...process.env,
      ...(scenario.env || {}),
    };
    if (suiteOptions.headed) {
      childEnv.HEADLESS = 'false';
    }

    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    }, scenario.timeoutMs);

    child.stdout.on('data', chunk => {
      const text = chunk.toString();
      stdout += text;
      log.write(text);
    });
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      log.write(text);
    });
    child.on('close', code => {
      clearTimeout(timer);
      log.end();
      const finishedAt = new Date();
      const combinedOutput = stdout + stderr;
      const verdict = evaluateScenario(scenario, code, timedOut, combinedOutput);
      const auditMarkers = collectAuditMarkers(combinedOutput);
      const artifacts = collectArtifacts(scenario, startedAtMs);
      resolve({
        id: scenario.id,
        name: scenario.name,
        layer: scenario.layer,
        command: ['node', ...args].join(' '),
        status: verdict.passed ? 'passed' : 'failed',
        exitCode: code,
        timedOut,
        timeoutMs: scenario.timeoutMs,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        logPath,
        artifacts,
        auditMarkers,
        missingPassMarkers: verdict.missing,
        failureLayer: verdict.failureLayer,
        tail: tailLines(combinedOutput, 24),
      });
    });
  });
}

function scenarioList(mode, only = []) {
  const selected = new Set(only);
  const scenarios = mode === 'survey'
    ? [...GATE_SCENARIOS, ...SURVEY_EXTRA_SCENARIOS]
    : GATE_SCENARIOS;
  if (selected.size > 0) {
    const filtered = scenarios.filter(item => selected.has(item.id));
    const found = new Set(filtered.map(item => item.id));
    const missing = [...selected].filter(id => !found.has(id));
    if (missing.length > 0) {
      throw new Error(`Unknown scenario id for ${mode}: ${missing.join(', ')}`);
    }
    return filtered;
  }
  if (mode === 'survey') {
    return scenarios;
  }
  return scenarios;
}

function printScenarioList(mode, only = []) {
  console.log(`${mode} scenarios:`);
  for (const scenario of scenarioList(mode, only)) {
    console.log(`  ${scenario.id.padEnd(14)} ${scenario.layer.padEnd(3)} ${scenario.name}`);
  }
}

function writeLatest(summary, outRoot) {
  const latestPath = path.join(outRoot, 'latest.json');
  fs.writeFileSync(latestPath, JSON.stringify(summary, null, 2));
  return latestPath;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.list) {
    printScenarioList(options.mode, options.only);
    return;
  }

  ensureDir(options.outRoot);
  const outDir = path.join(options.outRoot, timestampForPath());
  ensureDir(outDir);

  const summary = {
    mode: options.mode,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    server: {
      url: SERVER_URL,
      startedBySuite: false,
      logPath: null,
    },
    outDir,
    scenarios: [],
    failureLayer: null,
    auditMarkers: {
      hackP0: 0,
      stubP1: 0,
      examples: [],
    },
  };

  let server = null;
  const suiteStart = Date.now();
  try {
    server = await ensureServer(outDir);
    summary.server.startedBySuite = server.started;
    summary.server.logPath = server.logPath;

    const scenarios = scenarioList(options.mode, options.only);
    console.log(`[diag_suite] mode=${options.mode}${options.only.length ? ` only=${options.only.join(',')}` : ''} out=${outDir}`);
    console.log(`[diag_suite] server=${SERVER_URL} ${server.started ? '(started)' : '(already running)'}`);

    for (const scenario of scenarios) {
      console.log(`[diag_suite] RUN  ${scenario.id} (${scenario.layer}) ${scenario.name}`);
      const result = await runScenario(scenario, options, outDir);
      summary.scenarios.push(result);
      summary.auditMarkers.hackP0 += result.auditMarkers.hackP0;
      summary.auditMarkers.stubP1 += result.auditMarkers.stubP1;
      summary.auditMarkers.examples.push(...result.auditMarkers.examples.slice(0, 5));
      summary.auditMarkers.examples = summary.auditMarkers.examples.slice(0, 40);
      const seconds = (result.durationMs / 1000).toFixed(1);
      console.log(`[diag_suite] ${result.status.toUpperCase()} ${scenario.id} ${seconds}s log=${result.logPath}`);
      if (result.auditMarkers.hackP0 || result.auditMarkers.stubP1) {
        console.log(`[diag_suite] audit ${scenario.id} HACK-P0=${result.auditMarkers.hackP0} STUB-P1=${result.auditMarkers.stubP1}`);
      }
      if (result.status !== 'passed') {
        summary.failureLayer = summary.failureLayer || result.failureLayer || scenario.layer;
        console.log(`[diag_suite] missing markers: ${result.missingPassMarkers.join(', ') || '(none)'}`);
        for (const line of result.tail.slice(-8)) {
          console.log(`  ${line}`);
        }
        if (options.failFast) break;
      }
    }

    const failed = summary.scenarios.filter(item => item.status !== 'passed');
    summary.status = failed.length === 0 && summary.scenarios.length === scenarios.length ? 'passed' : 'failed';
  } finally {
    summary.finishedAt = new Date().toISOString();
    summary.durationMs = Date.now() - suiteStart;
    const summaryPath = path.join(outDir, 'summary.json');
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
    const latestPath = writeLatest(summary, options.outRoot);
    console.log(`[diag_suite] summary=${summaryPath}`);
    console.log(`[diag_suite] latest=${latestPath}`);

    if (server && server.started && server.process) {
      server.process.kill('SIGTERM');
    }
  }

  process.exit(summary.status === 'passed' ? 0 : 1);
}

main().catch(err => {
  console.error(`[diag_suite] ERROR ${err.stack || err.message}`);
  process.exit(1);
});
