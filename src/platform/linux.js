'use strict';
/**
 * Linux: memory from /proc/meminfo, processes from /proc/<pid>, cache cleared with
 * `sync; echo 3 > /proc/sys/vm/drop_caches` through a fixed root-owned helper run by `sudo -n`.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { makeStats, appLabel, isProtected } = require('../memory');
const { run, shQuote } = require('../run');

const KB = 1024;
const HELPER = '/usr/local/sbin/ram-monitor-drop-caches';
const SUDOERS = '/etc/sudoers.d/ram-monitor';

function parseMeminfo(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^(\w+(?:\(\w+\))?):\s+(\d+)(?:\s+kB)?/.exec(line);
    if (m) out[m[1]] = Number(m[2]) * KB;
  }
  return out;
}

function statsFromMeminfo(mi, time) {
  const free = mi.MemFree || 0;
  return makeStats({
    total: mi.MemTotal || 0,
    free,
    available: mi.MemAvailable != null ? mi.MemAvailable : free + (mi.Cached || 0),
    // matches `free`'s buff/cache column, minus tmpfs/shared memory which cannot be dropped
    cache: (mi.Buffers || 0) + (mi.Cached || 0) + (mi.SReclaimable || 0) - (mi.Shmem || 0),
    swapTotal: mi.SwapTotal || 0,
    swapUsed: Math.max(0, (mi.SwapTotal || 0) - (mi.SwapFree || 0)),
  }, time);
}

function readStatsSync(procRoot = '/proc') {
  return statsFromMeminfo(parseMeminfo(fs.readFileSync(path.join(procRoot, 'meminfo'), 'utf8')));
}

function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }

function listProcessesSync(procRoot = '/proc') {
  let entries;
  try { entries = fs.readdirSync(procRoot); } catch { return []; }
  const myUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const users = new Map();
  let passwd;
  const userName = (uid) => {
    if (!users.has(uid)) {
      let n = String(uid);
      if (uid === myUid) n = os.userInfo().username;
      else {
        if (passwd === undefined) passwd = readText('/etc/passwd') || '';
        const line = passwd.split('\n').find((l) => l.split(':')[2] === String(uid));
        if (line) n = line.split(':')[0];
      }
      users.set(uid, n);
    }
    return users.get(uid);
  };
  const procs = [];
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    const dir = path.join(procRoot, e);
    const status = readText(path.join(dir, 'status'));
    if (!status) continue;
    const field = (k) => { const m = new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(status); return m ? m[1].trim() : null; };
    const rssKb = Number((field('VmRSS') || '0').split(/\s+/)[0]);
    if (!rssKb) continue; // kernel threads and zombies hold no user memory
    const uid = Number((field('Uid') || '-1').split(/\s+/)[0]);
    const args = (readText(path.join(dir, 'cmdline')) || '').split('\0').filter(Boolean);
    let cwd = null;
    try { cwd = fs.readlinkSync(path.join(dir, 'cwd')); } catch { /* other users' processes */ }
    const name = field('Name') || '?';
    const p = {
      pid: Number(e), ppid: Number(field('PPid') || 0), name, user: userName(uid), own: uid === myUid,
      mem: rssKb * KB, memKind: 'rss', cmd: (args.join(' ') || `[${name}]`).slice(0, 400), cwd,
    };
    p.app = appLabel(name, args);
    p.protected = isProtected(p, 'linux');
    procs.push(p);
  }
  procs.sort((a, b) => b.mem - a.mem);
  return procs;
}

/**
 * Processes, with RSS replaced by PSS (shared pages split fairly) for the biggest own processes.
 * smaps_rollup is slow for large processes, so it is read asynchronously (libuv thread pool).
 */
async function listProcesses(pssTopN = 15, procRoot = '/proc') {
  const procs = listProcessesSync(procRoot);
  const top = procs.filter((p) => p.own).slice(0, pssTopN);
  await Promise.all(top.map(async (p) => {
    try {
      const roll = await fs.promises.readFile(path.join(procRoot, String(p.pid), 'smaps_rollup'), 'utf8');
      const pm = /^Pss:\s+(\d+)/m.exec(roll);
      if (pm) { p.mem = Number(pm[1]) * KB; p.memKind = 'pss'; }
    } catch { /* process exited */ }
  }));
  procs.sort((a, b) => b.mem - a.mem);
  return procs;
}

const LEVEL_NAMES = { 1: 'page cache', 2: 'dentries and inodes', 3: 'page cache, dentries and inodes' };

/** Level 3 runs the helper with no argument, so a setup made before levels existed keeps working. */
function helperArgs(level) {
  level = Number(level);
  return level === 1 || level === 2 ? [String(level)] : [];
}

/** True when the installed helper understands a level argument (installed by version 0.4.0 or later). */
function helperSupportsLevels() {
  try { return fs.readFileSync(HELPER, 'utf8').includes('RAM_LEVELS=1'); } catch { return false; }
}

async function clearReady(level = 3) {
  if (!fs.existsSync(HELPER)) return false;
  const args = helperArgs(level);
  if (args.length && !helperSupportsLevels()) return false;
  return (await run('sudo', ['-n', '-l', HELPER, ...args], { timeoutMs: 10000 })).ok;
}

async function clearCache(level = 3) {
  if (!fs.existsSync(HELPER)) return { ok: false, needsSetup: true, message: 'one-time setup needed' };
  const args = helperArgs(level);
  if (args.length && !helperSupportsLevels()) {
    return { ok: false, needsSetup: true, message: `drop level ${level} needs the setup to be run again` };
  }
  const r = await run('sudo', ['-n', HELPER, ...args], { timeoutMs: 120000 });
  if (!r.ok && /password is required|a terminal is required|not allowed|may not run/i.test(r.stderr + r.error)) {
    return { ok: false, needsSetup: true, message: 'sudo rule missing or too old; run the one-time setup' };
  }
  const what = LEVEL_NAMES[Number(level)] || LEVEL_NAMES[3];
  return { ok: r.ok, message: r.ok ? `${what} cleared` : (r.stderr || r.error).trim() };
}

/** Command typed into a terminal for the user to review and run once with their sudo password. */
function setupCommand(extensionPath, user = os.userInfo().username) {
  if (!/^[a-z_][a-z0-9_.-]*\$?$/i.test(user)) throw new Error(`unexpected user name: ${user}`);
  const src = path.join(extensionPath, 'scripts', 'ram-monitor-drop-caches');
  const tmp = '/etc/sudoers.d/ram-monitor.tmp'; // sudo ignores names with a dot, so a half-written file is never active
  return [
    `sudo install -o root -g root -m 0755 ${shQuote(src)} ${HELPER}`,
    `echo ${shQuote(`${user} ALL=(root) NOPASSWD: ${HELPER} "", ${HELPER} 1, ${HELPER} 2, ${HELPER} 3`)} | sudo tee ${tmp} >/dev/null`,
    `sudo chmod 0440 ${tmp}`,
    `sudo visudo -cf ${tmp}`,
    `sudo mv ${tmp} ${SUDOERS}`,
    `echo 'RAM: cache clearing is set up.'`,
  ].join(' && ');
}

module.exports = {
  id: 'linux',
  cacheName: 'page cache (buff/cache)',
  clearHow: 'sync; echo <level> > /proc/sys/vm/drop_caches (ram.autoClear.dropLevel, default 3)',
  setupKind: 'terminal',
  setupExplain: 'It installs a fixed, root-owned helper that only empties the page cache and allows just that helper to run with sudo without a password.',
  undo: `sudo rm ${SUDOERS} ${HELPER}`,
  start() {}, stop() {},
  readStats: async () => readStatsSync(),
  readStatsSync,
  listProcesses,
  clearReady,
  clearCache,
  setupCommand,
  helperArgs,
  // exported for tests
  parseMeminfo, statsFromMeminfo, listProcessesSync, HELPER,
};
