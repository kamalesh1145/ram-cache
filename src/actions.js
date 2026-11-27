'use strict';
/**
 * Disk-cache clean-up (frees DISK space, not RAM) and ending a process. RAM cache clearing lives
 * in the platform providers (src/platform/*.js).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { run } = require('./run');

/** Total size of a folder in bytes (async walk, symlinks not followed, capped by a deadline). */
async function dirSize(dir, deadline = Date.now() + 20000) {
  let total = 0;
  const stack = [dir];
  while (stack.length && Date.now() < deadline) {
    const d = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size; } catch { /* vanished */ } }
    }
  }
  return total;
}

function pipCacheDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (env.PIP_CACHE_DIR) return env.PIP_CACHE_DIR;
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'pip', 'Cache');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'pip');
  return path.posix.join(env.XDG_CACHE_HOME || path.posix.join(home, '.cache'), 'pip');
}

function thumbnailDir(platform = process.platform, env = process.env, home = os.homedir()) {
  return platform === 'linux' ? path.posix.join(env.XDG_CACHE_HOME || path.posix.join(home, '.cache'), 'thumbnails') : null;
}

/** Disk caches shown on the dashboard for this OS. */
function diskCaches() {
  const list = [{ id: 'pip', label: 'pip download cache', dir: pipCacheDir() }];
  const thumbs = thumbnailDir();
  if (thumbs) list.push({ id: 'thumbs', label: 'Thumbnail cache', dir: thumbs });
  return list;
}

async function diskCacheSizes() {
  return Promise.all(diskCaches().map(async (c) => ({ ...c, bytes: await dirSize(c.dir) })));
}

async function purgePipCache() {
  const dir = pipCacheDir();
  const before = await dirSize(dir);
  const pythons = process.platform === 'win32' ? [['py', ['-m', 'pip']], ['python', ['-m', 'pip']], ['pip', []]] : [['python3', ['-m', 'pip']], ['python', ['-m', 'pip']], ['pip3', []], ['pip', []]];
  let r = null;
  for (const [cmd, pre] of pythons) {
    r = await run(cmd, [...pre, 'cache', 'purge'], { timeoutMs: 300000 });
    if (r.ok) break;
  }
  const after = await dirSize(dir);
  return { ok: !!(r && r.ok), freed: Math.max(0, before - after), message: r ? (r.ok ? r.stdout : r.stderr || r.error).trim() : 'pip not found' };
}

async function clearThumbnails() {
  const dir = thumbnailDir();
  if (!dir) return { ok: false, freed: 0, message: 'not available on this OS' };
  const before = await dirSize(dir);
  try {
    if (fs.existsSync(dir)) for (const e of fs.readdirSync(dir)) fs.rmSync(path.join(dir, e), { recursive: true, force: true });
    return { ok: true, freed: before, message: 'thumbnail cache cleared' };
  } catch (e) {
    return { ok: false, freed: 0, message: String(e.message) };
  }
}

/** Ask a process to exit (SIGTERM on Linux/macOS; terminates it on Windows). */
function endProcess(pid) {
  try { process.kill(pid, 'SIGTERM'); return { ok: true }; } catch (e) { return { ok: false, message: String(e.message) }; }
}

module.exports = { dirSize, pipCacheDir, thumbnailDir, diskCaches, diskCacheSizes, purgePipCache, clearThumbnails, endProcess };
