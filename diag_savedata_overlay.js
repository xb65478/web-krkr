#!/usr/bin/env node

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = __dirname;
const PORT = 8085;
const SERVER_URL = `http://127.0.0.1:${PORT}/`;
const ARTIFACT = '/tmp/krkr-savedata-overlay-summary.json';
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const TARGET_FILES = ['datasc.ksd', 'datasu.ksd'];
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

async function launchProfile(profilePrefix) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), profilePrefix));
  const browser = await puppeteer.launch({
    headless: HEADED ? false : true,
    userDataDir,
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
  return { browser, userDataDir };
}

function setupPageLogging(page, t0, tag) {
  const lines = [];
  page.on('console', msg => {
    const text = msg.text();
    if (/\[KRKR-SAVEDATA\]|\[KRKR-LAUNCH\]|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|abort|trap/i.test(text)) {
      const line = `[${msg.type()}] ${text}`;
      lines.push(line);
      log(t0, tag, line);
    }
  });
  page.on('pageerror', err => {
    const line = `[PAGE_ERROR] ${err.message}`;
    lines.push(line);
    log(t0, tag, line);
  });
  return lines;
}

async function gotoScenario(page, query, t0, tag) {
  const url = `${SERVER_URL}?${query}`;
  log(t0, tag, `goto ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!(globalThis.Module && typeof Module.evalTJS === 'function'), {
    timeout: 90000,
    polling: 500,
  });
  await page.waitForFunction(() => {
    try {
      return !!(
        globalThis.Module &&
        Module.FS &&
        Module.FS.analyzePath('/libsdl/krkrsdl2').exists
      );
    } catch (_) {
      return false;
    }
  }, { timeout: 30000, polling: 500 });
}

async function waitForOverlayProbe(page, timeoutMs = 90000) {
  await page.waitForFunction(() => {
    return Array.isArray(globalThis.__krkrSavedataProbeLines) &&
      __krkrSavedataProbeLines.some(line => line.indexOf('stage=after-seed') >= 0);
  }, { timeout: timeoutMs, polling: 500 });
}

async function waitForOverlayCreate(page, timeoutMs = 90000) {
  await page.waitForFunction(() => {
    return typeof globalThis.__krkrSavedataOverlayEnsureResult === 'string';
  }, { timeout: timeoutMs, polling: 500 });
}

async function syncfs(page, populate) {
  return page.evaluate(populateFlag => new Promise((resolve, reject) => {
    Module.FS.syncfs(populateFlag, err => {
      if (err) reject(new Error(String(err)));
      else resolve(true);
    });
  }), populate);
}

async function snapshot(page) {
  return page.evaluate(({ root, targets }) => {
    const FS = Module.FS;
    const hashBytes = bytes => {
      let hash = 2166136261 >>> 0;
      for (let i = 0; i < bytes.length; i++) {
        hash ^= bytes[i];
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return `0x${hash.toString(16).padStart(8, '0')}`;
    };
    const files = {};
    for (const name of targets) {
      const fullPath = `${root}/${name}`;
      const info = FS.analyzePath(fullPath);
      if (!info.exists) {
        files[name] = { exists: false, path: fullPath };
        continue;
      }
      const bytes = FS.readFile(fullPath);
      files[name] = {
        exists: true,
        path: fullPath,
        size: bytes.length,
        hash: hashBytes(bytes),
        hexHead: Array.from(bytes.slice(0, 16)).map(v => v.toString(16).padStart(2, '0')).join(' '),
      };
    }
    let entries = [];
    try {
      entries = FS.readdir(root).filter(name => name !== '.' && name !== '..').sort();
    } catch (_) {}
    return { root, entries, files };
  }, { root: STORAGE_ROOT, targets: TARGET_FILES });
}

async function validateTjs(page) {
  const raw = await page.evaluate(script => Module.evalTJS(script), String.raw`
(function(){
  var out = "";
  try {
    var scripts = void;
    try { scripts = Scripts; } catch(noScripts) { return "WAIT savedata_overlay_validate|reason=no-Scripts"; }
    try { scripts.tryPropGet; } catch(noTryPropGet) { return "WAIT savedata_overlay_validate|reason=no-tryPropGet"; }
    try { scripts.safeEvalStorage; } catch(noSafeEval) { return "WAIT savedata_overlay_validate|reason=no-safeEvalStorage"; }
    var kg = scripts.tryPropGet(global, "kag", void);
    if (kg === void || (typeof kg) != "Object") return "ERR savedata_overlay_validate|reason=no-kag";
    var dataName = scripts.tryPropGet(kg, "dataName", "data");
    var root = scripts.tryPropGet(kg, "saveDataLocation", void);
    if (root === void) return "ERR savedata_overlay_validate|reason=no-saveDataLocation";
    var sc = root + "/" + dataName + "sc.ksd";
    var su = root + "/" + dataName + "su.ksd";
    var scExists = Storages.isExistentStorage(sc) ? 1 : 0;
    var scType = "void";
    var scCount = "void";
    if (scExists) {
      var scObj = scripts.safeEvalStorage(sc);
      scType = typeof scObj;
      scCount = (scObj !== void && scObj.count !== void) ? scObj.count : "void";
    }
    out += "file|label=sc|path=" + sc + "|exists=" + scExists + "|type=" + scType + "|count=" + scCount;
    var suExists = Storages.isExistentStorage(su) ? 1 : 0;
    var suType = "void";
    var suCount = "void";
    if (suExists) {
      var suObj = scripts.safeEvalStorage(su);
      suType = typeof suObj;
      suCount = (suObj !== void && suObj.count !== void) ? suObj.count : "void";
    }
    out += "\nfile|label=su|path=" + su + "|exists=" + suExists + "|type=" + suType + "|count=" + suCount;
    return "OK savedata_overlay_validate\n" + out;
  } catch(e) {
    return "ERR savedata_overlay_validate|message=" + e + "\n" + out;
  }
})()
  `);
  return String(raw || '');
}

async function waitForValidTjs(page, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let lastRaw = '';
  while (Date.now() < deadline) {
    lastRaw = await validateTjs(page);
    if (/^OK\b/.test(lastRaw)) return lastRaw;
    await sleep(500);
  }
  return lastRaw;
}

function parseValidation(raw) {
  const result = { ok: /^OK\b/.test(raw), files: {} };
  String(raw || '').split(/\r?\n/).forEach(line => {
    if (!line.startsWith('file|')) return;
    const values = {};
    for (const part of line.split('|').slice(1)) {
      const eq = part.indexOf('=');
      if (eq >= 0) values[part.slice(0, eq)] = part.slice(eq + 1);
    }
    if (values.label) result.files[values.label] = values;
  });
  return result;
}

function sourceSavedataSnapshot() {
  const base = path.join(ROOT, 'DRACU-RIOT!', 'savedata');
  const out = {};
  for (const name of TARGET_FILES) {
    const filename = path.join(base, name);
    const bytes = fs.existsSync(filename) ? fs.readFileSync(filename) : null;
    out[name] = bytes ? { exists: true, size: bytes.length } : { exists: false };
  }
  return out;
}

async function runSeedScenario(t0) {
  const { browser, userDataDir } = await launchProfile('krkr-savedata-seed-');
  const summary = { id: 'seed_import', userDataDir };
  try {
    const page = await browser.newPage();
    const logs = setupPageLogging(page, t0, 'seed');
    await gotoScenario(page, 'savedata_seed=1&savedata_create=0&loglevel=1', t0, 'seed');
    await waitForOverlayProbe(page);
    await syncfs(page, false);
    summary.snapshot = await snapshot(page);
    summary.validationRaw = await waitForValidTjs(page);
    summary.validation = parseValidation(summary.validationRaw);
    summary.logs = logs;
    summary.source = sourceSavedataSnapshot();
    summary.ok = TARGET_FILES.every(name =>
      summary.source[name].exists &&
      summary.snapshot.files[name]?.exists &&
      summary.snapshot.files[name].size === summary.source[name].size
    ) && summary.validation.ok &&
      summary.validation.files.sc?.exists === '1' &&
      summary.validation.files.su?.exists === '1';
    return summary;
  } finally {
    await browser.close();
  }
}

async function runCreateScenario(t0) {
  const { browser, userDataDir } = await launchProfile('krkr-savedata-create-');
  const summary = { id: 'create_when_missing', userDataDir };
  try {
    const page = await browser.newPage();
    const logs = setupPageLogging(page, t0, 'create');
    await gotoScenario(page, 'savedata_seed=0&savedata_create=1&loglevel=1', t0, 'create');
    await waitForOverlayCreate(page);
    await syncfs(page, false);
    summary.snapshot = await snapshot(page);
    summary.validationRaw = await waitForValidTjs(page);
    summary.validation = parseValidation(summary.validationRaw);
    summary.createRaw = await page.evaluate(() => globalThis.__krkrSavedataOverlayEnsureResult || '');
    summary.logs = logs;
    summary.ok = TARGET_FILES.every(name => summary.snapshot.files[name]?.exists && summary.snapshot.files[name].size > 0) &&
      summary.validation.ok &&
      summary.validation.files.sc?.exists === '1' &&
      summary.validation.files.su?.exists === '1' &&
      summary.validation.files.sc?.type === 'Object' &&
      summary.validation.files.su?.type === 'Object';
    return summary;
  } finally {
    await browser.close();
  }
}

async function main() {
  const t0 = Date.now();
  const server = await ensureServer();
  const summary = {
    ok: false,
    generatedAt: new Date().toISOString(),
    scenarios: [],
    artifact: ARTIFACT,
  };
  try {
    const seed = await runSeedScenario(t0);
    summary.scenarios.push(seed);
    const create = await runCreateScenario(t0);
    summary.scenarios.push(create);
    summary.ok = summary.scenarios.every(item => item.ok);
    fs.writeFileSync(ARTIFACT, JSON.stringify(summary, null, 2));
    log(t0, 'diag', `saved ${ARTIFACT}`);
    if (!summary.ok) {
      console.error('FAIL savedata overlay diagnostic failed');
      process.exit(1);
    }
    console.log('SUCCESS savedata overlay seed/create diagnostic passed');
  } finally {
    if (server.started && server.process) server.process.kill('SIGTERM');
  }
}

main().catch(err => {
  console.error(`FAIL savedata overlay diagnostic error: ${err.stack || err.message || err}`);
  process.exit(1);
});
