#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_GAME_ROOT = path.join(__dirname, '..', 'DRACU-RIOT!');
const DEFAULT_EXTRACT_ROOT = path.join('/tmp', 'krkr_inventory');
const DEFAULT_OUTPUT_ROOT = path.join(__dirname, '..', 'diag-results');
const DEFAULT_XP3_UNPACKER = path.join(__dirname, '..', '..', 'xp3-tool', 'target', 'release', 'xp3-unpacker');

const AUDIO_EXTENSIONS = new Set([
  '.ogg', '.mp3', '.wav', '.flac', '.wma', '.aac', '.m4a', '.opus'
]);

const VIDEO_EXTENSIONS = new Set([
  '.wmv', '.amv', '.mp4', '.avi', '.mpg', '.mpeg', '.ogv', '.webm', '.m4v', '.flv', '.mov', '.3gp'
]);

const SIDECAR_EXTENSIONS = new Set([
  '.sli'
]);

const VIDEO_COMPANION_EXTENSIONS = new Set([
  '.png'
]);

const SCRIPT_SUFFIXES = [
  '.ks', '.tjs', '.ks.scn'
];

const MEDIA_CALL_PATTERNS = [
  { tag: 'playbgm', type: 'audio' },
  { tag: 'stopbgm', type: 'audio' },
  { tag: 'fadebgm', type: 'audio' },
  { tag: 'playse', type: 'audio' },
  { tag: 'stopse', type: 'audio' },
  { tag: 'playvoice', type: 'audio' },
  { tag: 'stopvoice', type: 'audio' },
  { tag: 'video', type: 'video' },
  { tag: 'openvideo', type: 'video' },
  { tag: 'preparevideo', type: 'video' },
  { tag: 'playvideo', type: 'video' },
  { tag: 'stopvideo', type: 'video' },
  { tag: 'videolayer', type: 'video' },
  { tag: 'clearvideolayer', type: 'video' },
  { tag: 'sysmovie', type: 'video' },
  { tag: 'wm', type: 'wait' },
  { tag: 'wb', type: 'wait' },
  { tag: 'waitvideo', type: 'wait' },
  { tag: 'waitmovie', type: 'wait' }
];

function parseArgs(argv) {
  const opts = {
    gameRoot: DEFAULT_GAME_ROOT,
    outputDir: path.join(DEFAULT_OUTPUT_ROOT, `run-${Date.now()}`),
    extractRoot: DEFAULT_EXTRACT_ROOT,
    xp3Unpacker: DEFAULT_XP3_UNPACKER,
    forceExtract: false,
    noExtract: false,
    maxMarkdownRows: 250
  };

  for (const arg of argv) {
    if (arg === '--force-extract') {
      opts.forceExtract = true;
    } else if (arg === '--no-extract') {
      opts.noExtract = true;
    } else if (arg.startsWith('--game-root=')) {
      opts.gameRoot = path.resolve(arg.slice('--game-root='.length));
    } else if (arg.startsWith('--output-dir=')) {
      opts.outputDir = path.resolve(arg.slice('--output-dir='.length));
    } else if (arg.startsWith('--extract-root=')) {
      opts.extractRoot = path.resolve(arg.slice('--extract-root='.length));
    } else if (arg.startsWith('--xp3-unpacker=')) {
      opts.xp3Unpacker = path.resolve(arg.slice('--xp3-unpacker='.length));
    } else if (arg.startsWith('--max-md-rows=')) {
      opts.maxMarkdownRows = Math.max(0, Number.parseInt(arg.slice('--max-md-rows='.length), 10) || 0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function hasDirectoryEntries(dir) {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function listFilesRecursive(root) {
  const out = [];
  if (!fs.existsSync(root)) return out;

  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }

  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function archiveStem(xp3Path) {
  return path.basename(xp3Path, path.extname(xp3Path));
}

function toArchiveRelative(extractDir, filePath) {
  return path.relative(extractDir, filePath).split(path.sep).join('/');
}

function toExtractRelative(extractRoot, filePath) {
  return path.relative(extractRoot, filePath).split(path.sep).join('/');
}

function getMagicHeader(filePath, bytes = 16) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(bytes);
    fs.readSync(fd, buffer, 0, bytes, 0);
    fs.closeSync(fd);
    return buffer;
  } catch {
    return null;
  }
}

function identifyMagic(buffer, ext) {
  if (!buffer) return 'unknown';

  const hex = buffer.toString('hex');
  if (hex.startsWith('4f676753')) return 'Ogg container';
  if (hex.startsWith('3026b2758e66cf11')) return 'WMV/ASF';
  if (hex.startsWith('52494646')) return 'RIFF WAV/AVI';
  if (hex.startsWith('494433')) return 'MP3 with ID3';
  if (hex.startsWith('fffb') || hex.startsWith('fff3') || hex.startsWith('fff2')) return 'MP3';
  if (hex.startsWith('664c6143')) return 'FLAC';
  if (hex.startsWith('1a45dfa3')) return 'WebM/MKV';
  if (hex.startsWith('89504e47')) return 'PNG image';
  if (buffer.length >= 8 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'MP4/MOV';
  if (ext === '.amv') return 'AMV/AlphaMovie candidate';
  if (ext === '.sli') return 'KRKR audio loop sidecar';

  return `unknown (${hex.slice(0, 8)})`;
}

function isLikelyVideoCompanion(relativePath, sourceXp3) {
  const lower = relativePath.toLowerCase();
  const archive = sourceXp3.toLowerCase();
  if (archive === 'video.xp3') return true;
  return lower.includes('movie') || lower.includes('video') || lower.includes('loop');
}

function classifyMedia(relativePath, sourceXp3) {
  const ext = path.extname(relativePath).toLowerCase();
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (SIDECAR_EXTENSIONS.has(ext)) return 'sidecar';
  if (VIDEO_COMPANION_EXTENSIONS.has(ext) && isLikelyVideoCompanion(relativePath, sourceXp3)) {
    return 'video-companion';
  }
  return null;
}

function scanExtractedArchive(extractRoot, xp3Path) {
  const sourceXp3 = path.basename(xp3Path);
  const extractDir = path.join(extractRoot, archiveStem(xp3Path));
  const files = listFilesRecursive(extractDir);
  const media = [];

  for (const filePath of files) {
    const relativePath = toArchiveRelative(extractDir, filePath);
    const type = classifyMedia(relativePath, sourceXp3);
    if (!type) continue;

    const stat = fs.statSync(filePath);
    const ext = path.extname(relativePath).toLowerCase();
    const magic = getMagicHeader(filePath);
    media.push({
      file: relativePath,
      basename: path.basename(relativePath),
      path: filePath,
      size: stat.size,
      extension: ext,
      type,
      magicHeader: magic ? magic.toString('hex').slice(0, 32) : null,
      magicDescription: identifyMagic(magic, ext),
      sourceXp3
    });
  }

  return media;
}

function extractXp3(opts, xp3Path) {
  const extractDir = path.join(opts.extractRoot, archiveStem(xp3Path));
  if (opts.noExtract) return;
  if (!fs.existsSync(opts.xp3Unpacker)) {
    throw new Error(`xp3-unpacker not found: ${opts.xp3Unpacker}`);
  }
  if (!opts.forceExtract && hasDirectoryEntries(extractDir)) {
    console.log(`Reusing extracted archive: ${extractDir}`);
    return;
  }

  if (opts.forceExtract && fs.existsSync(extractDir)) {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
  ensureDir(extractDir);
  console.log(`Extracting: ${xp3Path}`);
  execFileSync(opts.xp3Unpacker, [xp3Path, extractDir], { stdio: 'pipe' });
}

function isScriptFile(filePath) {
  const lower = filePath.toLowerCase();
  return SCRIPT_SUFFIXES.some(suffix => lower.endsWith(suffix));
}

function countMatches(content, regex) {
  let count = 0;
  regex.lastIndex = 0;
  while (regex.exec(content)) count += 1;
  return count;
}

function mediaCallRegexes(tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    new RegExp(`\\[\\s*${escaped}\\b`, 'gi'),
    new RegExp(`\\btagHandlers\\s*\\.\\s*${escaped}\\b`, 'gi'),
    new RegExp(`\\baddKagHandler\\s*\\(\\s*["']${escaped}["']`, 'gi'),
    new RegExp(`\\binsertTag\\s*\\(\\s*["']${escaped}["']`, 'gi'),
    new RegExp(`\\.\\s*${escaped}\\s*\\(`, 'gi')
  ];
}

function scanKagTjsForMediaCalls(extractRoot) {
  const calls = [];
  const files = listFilesRecursive(extractRoot).filter(isScriptFile);

  for (const filePath of files) {
    const content = fs.readFileSync(filePath).toString('utf8');
    const relative = toExtractRelative(extractRoot, filePath);
    const sourceXp3 = `${relative.split('/')[0] || 'unknown'}.xp3`;

    for (const pattern of MEDIA_CALL_PATTERNS) {
      const count = mediaCallRegexes(pattern.tag)
        .reduce((sum, regex) => sum + countMatches(content, regex), 0);
      if (count > 0) {
        calls.push({
          file: relative,
          sourceXp3,
          tag: pattern.tag,
          type: pattern.type,
          count
        });
      }
    }
  }

  calls.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file) || a.tag.localeCompare(b.tag));
  return calls;
}

function scanStubLogs() {
  return [
    { dll: 'WaveSoundBuffer', fallback: 'audio-state-stub', missing: 'decode-thread/playback' },
    { dll: 'VideoOverlay', fallback: 'video-noop', missing: 'video-decode/wait' },
    { dll: 'krmovie.dll', fallback: 'dangerous-noop', missing: 'video-plugin/wait' },
    { dll: 'wuvorbis.dll', fallback: 'compat-noop', missing: 'plugin-audio-decoder/status' },
    { dll: 'AlphaMovie.dll', fallback: 'dangerous-noop', missing: 'alpha-video-playback/wait' },
  ];
}

function makeArchiveSummary(xp3Files, mediaFiles) {
  return xp3Files.map(xp3Path => {
    const sourceXp3 = path.basename(xp3Path);
    const items = mediaFiles.filter(item => item.sourceXp3 === sourceXp3);
    return {
      archive: sourceXp3,
      total: items.length,
      audio: items.filter(item => item.type === 'audio').length,
      video: items.filter(item => item.type === 'video').length,
      sidecar: items.filter(item => item.type === 'sidecar').length,
      videoCompanion: items.filter(item => item.type === 'video-companion').length,
      totalSize: items.reduce((sum, item) => sum + item.size, 0)
    };
  });
}

function uniqueSorted(items) {
  return [...new Set(items)].sort((a, b) => a.localeCompare(b));
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function appendMediaTable(md, title, rows, maxRows) {
  md.push(`## ${title}`);
  md.push('');
  md.push('| File | Size | Extension | Magic | Source |');
  md.push('|---|---:|---|---|---|');
  for (const item of rows.slice(0, maxRows || rows.length)) {
    md.push(`| ${escapeCell(item.file)} | ${(item.size / 1024).toFixed(1)} KB | ${item.extension} | ${escapeCell(item.magicDescription)} | ${item.sourceXp3} |`);
  }
  if (maxRows > 0 && rows.length > maxRows) {
    md.push(`| ... | ... | ... | ... | ${rows.length - maxRows} more rows in JSON |`);
  }
  md.push('');
}

function writeMarkdown(inventory, mdPath, maxRows) {
  const md = [];
  md.push('# KRKR Media Inventory');
  md.push('');
  md.push(`**Generated:** ${inventory.timestamp}`);
  md.push(`**DRACU Directory:** ${inventory.dracuDirectory}`);
  md.push(`**Extract Root:** ${inventory.extractRoot}`);
  md.push('');
  md.push('## Summary');
  md.push('');
  md.push(`- **Total Media Files:** ${inventory.summary.totalMediaFiles}`);
  md.push(`- **Audio Files:** ${inventory.summary.audioFiles}`);
  md.push(`- **Video Files:** ${inventory.summary.videoFiles}`);
  md.push(`- **Sidecar Files:** ${inventory.summary.sidecarFiles}`);
  md.push(`- **Video Companion Files:** ${inventory.summary.videoCompanionFiles}`);
  md.push(`- **KAG/TJS Media Call Sites:** ${inventory.summary.mediaCallSites}`);
  md.push(`- **Total Size:** ${(inventory.summary.totalSize / 1024 / 1024).toFixed(2)} MB`);
  md.push(`- **Formats:** ${inventory.summary.formats.join(', ')}`);
  md.push(`- **Magic Types:** ${inventory.summary.magicTypes.join(', ')}`);
  md.push('');
  md.push('## XP3 Archives');
  md.push('');
  md.push('| Archive | Total | Audio | Video | Sidecar | Video Companion | Size |');
  md.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const row of inventory.archiveSummary) {
    md.push(`| ${row.archive} | ${row.total} | ${row.audio} | ${row.video} | ${row.sidecar} | ${row.videoCompanion} | ${(row.totalSize / 1024 / 1024).toFixed(2)} MB |`);
  }
  md.push('');

  appendMediaTable(md, 'Audio Files', inventory.mediaFiles.filter(item => item.type === 'audio'), maxRows);
  appendMediaTable(md, 'Video Files', inventory.mediaFiles.filter(item => item.type === 'video'), maxRows);
  appendMediaTable(md, 'Sidecar / Companion Files', inventory.mediaFiles.filter(item => item.type === 'sidecar' || item.type === 'video-companion'), maxRows);

  md.push('## KAG/TJS Media Calls');
  md.push('');
  md.push('| Tag | Type | Count | File | Source |');
  md.push('|---|---|---:|---|---|');
  for (const call of inventory.mediaCalls.slice(0, maxRows || inventory.mediaCalls.length)) {
    md.push(`| ${call.tag} | ${call.type} | ${call.count} | ${escapeCell(call.file)} | ${call.sourceXp3} |`);
  }
  if (maxRows > 0 && inventory.mediaCalls.length > maxRows) {
    md.push(`| ... | ... | ... | ${inventory.mediaCalls.length - maxRows} more rows in JSON | ... |`);
  }
  md.push('');
  md.push('## Stub/No-op Status');
  md.push('');
  md.push('| DLL | Fallback | Missing | Status |');
  md.push('|---|---|---|---|');
  for (const stub of inventory.stubs) {
    md.push(`| ${stub.dll} | ${stub.fallback} | ${stub.missing} | STUB |`);
  }
  md.push('');

  fs.writeFileSync(mdPath, `${md.join('\n')}\n`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureDir(opts.outputDir);
  ensureDir(opts.extractRoot);

  console.log('=== KRKR Media Inventory Tool ===');
  console.log(`DRACU directory: ${opts.gameRoot}`);
  console.log(`Extract root: ${opts.extractRoot}`);
  console.log(`Output directory: ${opts.outputDir}`);

  const xp3Files = fs.readdirSync(opts.gameRoot)
    .filter(file => file.toLowerCase().endsWith('.xp3'))
    .sort((a, b) => a.localeCompare(b))
    .map(file => path.join(opts.gameRoot, file));

  console.log(`Found ${xp3Files.length} XP3 files`);

  const mediaFiles = [];
  for (const xp3Path of xp3Files) {
    extractXp3(opts, xp3Path);
    mediaFiles.push(...scanExtractedArchive(opts.extractRoot, xp3Path));
  }

  const mediaCalls = scanKagTjsForMediaCalls(opts.extractRoot);
  const stubs = scanStubLogs();
  const archiveSummary = makeArchiveSummary(xp3Files, mediaFiles);

  const inventory = {
    timestamp: new Date().toISOString(),
    dracuDirectory: opts.gameRoot,
    extractRoot: opts.extractRoot,
    xp3Files: xp3Files.map(file => path.basename(file)),
    archiveSummary,
    mediaFiles,
    mediaCalls,
    stubs,
    summary: {
      totalMediaFiles: mediaFiles.length,
      audioFiles: mediaFiles.filter(item => item.type === 'audio').length,
      videoFiles: mediaFiles.filter(item => item.type === 'video').length,
      sidecarFiles: mediaFiles.filter(item => item.type === 'sidecar').length,
      videoCompanionFiles: mediaFiles.filter(item => item.type === 'video-companion').length,
      mediaCallSites: mediaCalls.length,
      totalSize: mediaFiles.reduce((sum, item) => sum + item.size, 0),
      formats: uniqueSorted(mediaFiles.map(item => item.extension)),
      magicTypes: uniqueSorted(mediaFiles.map(item => item.magicDescription))
    }
  };

  const jsonPath = path.join(opts.outputDir, 'media-inventory.json');
  const mdPath = path.join(opts.outputDir, 'media-inventory.md');
  fs.writeFileSync(jsonPath, JSON.stringify(inventory, null, 2));
  writeMarkdown(inventory, mdPath, opts.maxMarkdownRows);

  console.log(`JSON output: ${jsonPath}`);
  console.log(`Markdown output: ${mdPath}`);
  console.log('');
  console.log('=== Inventory Complete ===');
  console.log(`Total media files: ${inventory.summary.totalMediaFiles}`);
  console.log(`Audio files: ${inventory.summary.audioFiles}`);
  console.log(`Video files: ${inventory.summary.videoFiles}`);
  console.log(`Sidecar files: ${inventory.summary.sidecarFiles}`);
  console.log(`Video companion files: ${inventory.summary.videoCompanionFiles}`);
  console.log(`KAG/TJS media call sites: ${inventory.summary.mediaCallSites}`);
}

main();
