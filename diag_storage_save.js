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

const ARTIFACT = '/tmp/krkr-storage-save-summary.json';
const STORAGE_SURVEY_URL = process.env.STORAGE_SURVEY_URL ||
  `http://localhost:8085/?survey=storage_save&bringup=0&t=${Date.now()}`;
const STORAGE_ROOT = '/libsdl/krkrsdl2';
const SURVEY_DIR = `${STORAGE_ROOT}/storage-survey`;
const CONSOLE_PATTERN = /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|\[STORAGE-SURVEY\]|syncfs|IDBFS|saveStruct|Storages|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|Member.*does not exist/i;

function jsQuote(value) {
  return JSON.stringify(value);
}

function storageSurveyTJS(jsFilePath, expectedPayload, engineFilePath) {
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
    var jsPath = ${jsQuote(jsFilePath)};
    var expected = ${jsQuote(expectedPayload)};
    try {
      var exists = Storages.isExistentStorage(jsPath);
      add(lines, "storages.exists.jsFile", ["ok=1", "exists=" + exists, "path=" + jsPath]);
    } catch(e) {
      add(lines, "storages.exists.jsFile", ["ok=0", "error=" + asText(e.message), "path=" + jsPath]);
    }
    try {
      var props = Storages.getFileProperty(jsPath);
      add(lines, "storages.property.jsFile", ["ok=1", "value=" + asText(props)]);
    } catch(e) {
      add(lines, "storages.property.jsFile", ["ok=0", "error=" + asText(e.message)]);
    }

    var enginePath = ${jsQuote(engineFilePath)};
    try {
      Plugins.link("saveStruct.dll");
      var arr = [];
      arr.add("source=diag_storage_save");
      arr.add("payload=" + expected);
      arr.save2(enginePath);
      add(lines, "engine.write.saveStruct", ["ok=1", "path=" + enginePath, "method=Array.save2"]);
    } catch(e) {
      add(lines, "engine.write.saveStruct", ["ok=0", "error=" + asText(e.message), "path=" + enginePath]);
    }
    try {
      var engineExists = Storages.isExistentStorage(enginePath);
      add(lines, "storages.exists.engineFile", ["ok=1", "exists=" + engineExists, "path=" + enginePath]);
    } catch(e) {
      add(lines, "storages.exists.engineFile", ["ok=0", "error=" + asText(e.message), "path=" + enginePath]);
    }
    return "OK storage_save\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + asText(e.message));
    return "ERR storage_save\n" + lines.join("\n");
  }
})()`;
}

async function syncfs(page, populate) {
  return page.evaluate(populateFlag => new Promise((resolve, reject) => {
    const fs = Module && Module.FS;
    if (!fs || typeof fs.syncfs !== 'function') {
      reject(new Error('Module.FS.syncfs is not available'));
      return;
    }
    fs.syncfs(populateFlag, err => {
      if (err) reject(new Error(String(err)));
      else resolve(true);
    });
  }), populate);
}

async function waitForFs(page, timeoutMs = 45000) {
  await page.waitForFunction(root => {
    try {
      return !!(
        globalThis.Module &&
        Module.FS &&
        Module.FS.analyzePath(root).exists &&
        Module.FS.isDir(Module.FS.stat(root).mode)
      );
    } catch (_) {
      return false;
    }
  }, { timeout: timeoutMs, polling: 500 }, STORAGE_ROOT);
}

async function fsProbe(page, payload, cleanup) {
  return page.evaluate(({ root, dir, payloadText, cleanupFiles }) => {
    const FS = Module.FS;
    const steps = [];
    const add = (step, values = {}) => steps.push({ step, values });
    const ensureDir = path => {
      const parts = path.split('/').filter(Boolean);
      let current = '';
      for (const part of parts) {
        current += `/${part}`;
        try {
          FS.mkdir(current);
          add('fs.mkdir', { path: current, created: true });
        } catch (err) {
          if (!/File exists|EEXIST/.test(String(err))) throw err;
          add('fs.mkdir', { path: current, created: false });
        }
      }
    };

    ensureDir(dir);
    const nameBase = `probe-${Date.now()}`;
    const jsPath = `${dir}/${nameBase}.txt`;
    const enginePath = `${dir}/${nameBase}-engine.tjs`;
    FS.writeFile(jsPath, payloadText, { encoding: 'utf8' });
    add('fs.writeFile', { path: jsPath, bytes: payloadText.length });
    const stat = FS.stat(jsPath);
    add('fs.stat', { path: jsPath, size: stat.size, mtime: stat.mtime instanceof Date ? stat.mtime.toISOString() : String(stat.mtime) });
    const listing = FS.readdir(dir).filter(name => name !== '.' && name !== '..').sort();
    add('fs.readdir', { path: dir, count: listing.length, includesProbe: listing.includes(`${nameBase}.txt`) });
    const readBack = FS.readFile(jsPath, { encoding: 'utf8' });
    add('fs.readFile', { path: jsPath, matches: readBack === payloadText, bytes: readBack.length });
    if (cleanupFiles) {
      FS.unlink(jsPath);
      add('fs.unlink', { path: jsPath });
    }
    return {
      ok: readBack === payloadText && stat.size === payloadText.length && listing.includes(`${nameBase}.txt`),
      root,
      dir,
      jsPath,
      enginePath,
      listing,
      steps,
    };
  }, {
    root: STORAGE_ROOT,
    dir: SURVEY_DIR,
    payloadText: payload,
    cleanupFiles: cleanup,
  });
}

async function readFileIfExists(page, pathname) {
  return page.evaluate(path => {
    const FS = Module.FS;
    try {
      return {
        exists: FS.analyzePath(path).exists,
        text: FS.analyzePath(path).exists ? FS.readFile(path, { encoding: 'utf8' }) : null,
        stat: FS.analyzePath(path).exists ? {
          size: FS.stat(path).size,
          mtime: FS.stat(path).mtime instanceof Date ? FS.stat(path).mtime.toISOString() : String(FS.stat(path).mtime),
        } : null,
      };
    } catch (err) {
      return { exists: false, error: err.message || String(err) };
    }
  }, pathname);
}

async function cleanupFiles(page, paths) {
  return page.evaluate(filePaths => {
    const FS = Module.FS;
    const results = [];
    for (const path of filePaths) {
      try {
        if (FS.analyzePath(path).exists) {
          FS.unlink(path);
          results.push({ path, removed: true });
        } else {
          results.push({ path, removed: false });
        }
      } catch (err) {
        results.push({ path, removed: false, error: err.message || String(err) });
      }
    }
    return results;
  }, paths);
}

(async () => {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const log = createLogger();
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);
  const payload = `krkr-storage-survey ${new Date().toISOString()} ${Math.random().toString(16).slice(2)}`;

  try {
    log(`launch headed=${headed}`);
    log(`url=${STORAGE_SURVEY_URL}`);
    await page.goto(STORAGE_SURVEY_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    try {
      await waitForEngine(page, 45000);
    } catch (err) {
      log(`[STORAGE-SURVEY] waitForEngine fallback: ${err.message}`);
      await waitForEvalTJS(page, 30000);
    }
    await waitForFs(page, 45000);

    const firstProbe = await fsProbe(page, payload, false);
    log(`[STORAGE-SURVEY] firstProbe=${JSON.stringify({ ok: firstProbe.ok, jsPath: firstProbe.jsPath })}`);
    await syncfs(page, false);
    log('[STORAGE-SURVEY] syncfs(false) after write ok');

    const tjsRaw = await evalTJS(page, storageSurveyTJS(firstProbe.jsPath, payload, firstProbe.enginePath));
    const tjs = parseTjsTable(tjsRaw);
    const engineFileBeforeFlush = await readFileIfExists(page, firstProbe.enginePath);
    await syncfs(page, false);
    log('[STORAGE-SURVEY] syncfs(false) after engine write ok');

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForFs(page, 45000);
    await sleep(500);
    const persisted = await readFileIfExists(page, firstProbe.jsPath);
    const enginePersisted = await readFileIfExists(page, firstProbe.enginePath);
    const cleanup = await cleanupFiles(page, [firstProbe.jsPath, firstProbe.enginePath]);
    await syncfs(page, false);
    log('[STORAGE-SURVEY] cleanup syncfs(false) ok');

    const tjsEngineWrite = tjs.rows.find(row => row.step === 'engine.write.saveStruct');
    const tjsJsExists = tjs.rows.find(row => row.step === 'storages.exists.jsFile');
    const summary = {
      survey: 'storage_save',
      ok: Boolean(
        firstProbe.ok &&
        persisted.exists &&
        persisted.text === payload &&
        tjs.ok &&
        tjsJsExists &&
        (tjsJsExists.values.exists === 'true' || tjsJsExists.values.exists === '1') &&
        tjsEngineWrite &&
        tjsEngineWrite.values.ok === '1' &&
        engineFileBeforeFlush.exists &&
        enginePersisted.exists
      ),
      url: STORAGE_SURVEY_URL,
      mount: {
        root: STORAGE_ROOT,
        surveyDir: SURVEY_DIR,
      },
      firstProbe,
      tjs: {
        ok: tjs.ok,
        rows: tjs.rows,
        raw: tjs.raw,
      },
      engineFileBeforeFlush,
      persisted,
      enginePersisted,
      cleanup,
      consoleEvents,
      capturedAt: new Date().toISOString(),
    };
    writeJson(ARTIFACT, summary);
    log(`[STORAGE-SURVEY] ${JSON.stringify({ ok: summary.ok, artifact: ARTIFACT })}`);
    log(`artifact=${ARTIFACT}`);
    if (!summary.ok) {
      throw new Error('storage/save survey failed; see artifact for the failing layer');
    }
    log('SUCCESS storage save survey passed');

    await finishBrowser(browser);
    process.exit(0);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    process.exit(1);
  }
})();
