'use strict';
/**
 * macOS: memory from `vm_stat` (same formulas as Activity Monitor), processes from `ps`,
 * working directories from `lsof`, cache cleared with the built-in `/usr/sbin/purge` through a
 * single NOPASSWD sudo rule (one-time setup).
 *
 * Activity Monitor:  Memory Used  = App Memory + Wired + Compressed
 *                    App Memory   = Anonymous pages - purgeable pages
 *                    Cached Files = File-backed pages + purgeable pages
 */
const os = require('os');
const { makeStats, appLabel, isProtected } = require('../memory');
const { run, shQuote } = require('../run');

const PURGE = '/usr/sbin/purge';
const SUDOERS = '/etc/sudoers.d/ram-monitor';

function parseVmStat(text) {
  const pageSize = Number((/page size of (\d+) bytes/.exec(text) || [])[1]) || 4096;
  const pages = {};
  for (const line of text.split('\n')) {
    const m = /^"?([^":]+)"?:\s+(\d+)\.?\s*$/.exec(line.trim());
    if (m) pages[m[1].trim()] = Number(m[2]);
  }
  return { pageSize, pages };
}

/** "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)" -> bytes */
function parseSwapUsage(text) {
  const unit = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  const get = (k) => { const m = new RegExp(`${k} = ([\\d.]+)([KMGT])`).exec(text || ''); return m ? Number(m[1]) * unit[m[2]] : 0; };
  return { swapTotal: get('total'), swapUsed: get('used') };
}

function statsFromVmStat({ pageSize, pages }, total, swap = {}, time) {
  const p = (k) => (pages[k] || 0) * pageSize;
  const purgeable = p('Pages purgeable');
  const app = Math.max(0, p('Anonymous pages') - purgeable);
  const used = app + p('Pages wired down') + p('Pages occupied by compressor');
  const cache = p('File-backed pages') + purgeable;
  const free = p('Pages free') + p('Pages speculative');
  return makeStats({ total, free, available: total - used, cache, ...swap }, time);
}

async function readStats() {
  const [vm, sw] = await Promise.all([run('vm_stat', [], { timeoutMs: 10000 }), run('sysctl', ['-n', 'vm.swapusage'], { timeoutMs: 10000 })]);
  if (!vm.ok) throw new Error(`vm_stat failed: ${vm.error}`);
  return statsFromVmStat(parseVmStat(vm.stdout), os.totalmem(), parseSwapUsage(sw.stdout));
}

/** Parse `ps -axww -o pid=,ppid=,uid=,user=,rss=` + `-o pid=,comm=` + `-o pid=,args=` output. */
function parsePs(numText, commText, argsText, myUid) {
  const comm = new Map(); const args = new Map();
  const rest = (text, map) => { for (const l of text.split('\n')) { const m = /^\s*(\d+)\s(.*)$/.exec(l); if (m) map.set(Number(m[1]), m[2].trim()); } };
  rest(commText, comm); rest(argsText, args);
  const procs = [];
  for (const l of numText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s*$/.exec(l);
    if (!m) continue;
    const pid = Number(m[1]); const rssKb = Number(m[5]);
    if (!rssKb) continue;
    const exe = comm.get(pid) || '?';
    const cmd = args.get(pid) || exe;
    const name = exe.split('/').pop();
    const p = { pid, ppid: Number(m[2]), name, user: m[4], own: Number(m[3]) === myUid, mem: rssKb * 1024, memKind: 'rss', cmd: cmd.slice(0, 400), cwd: null };
    // args are space separated by ps, so paths with spaces are approximate; good enough for labels
    p.app = appLabel(name, [exe, ...cmd.slice(exe.length).trim().split(/\s+/).filter(Boolean)]);
    p.protected = isProtected(p, 'darwin');
    procs.push(p);
  }
  return procs;
}

/** Parse `lsof -a -d cwd -u <uid> -Fpn` output into pid -> cwd. */
function parseLsofCwd(text) {
  const map = new Map(); let pid = null;
  for (const l of (text || '').split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n' && pid != null) map.set(pid, l.slice(1));
  }
  return map;
}

async function listProcesses() {
  const myUid = process.getuid();
  const [num, comm, args, lsof] = await Promise.all([
    run('ps', ['-axww', '-o', 'pid=,ppid=,uid=,user=,rss=']),
    run('ps', ['-axww', '-o', 'pid=,comm=']),
    run('ps', ['-axww', '-o', 'pid=,args=']),
    run('lsof', ['-a', '-d', 'cwd', '-u', String(myUid), '-Fpn'], { timeoutMs: 15000 }),
  ]);
  const procs = parsePs(num.stdout, comm.stdout, args.stdout, myUid);
  const cwd = parseLsofCwd(lsof.stdout);
  for (const p of procs) p.cwd = cwd.get(p.pid) || null;
  procs.sort((a, b) => b.mem - a.mem);
  return procs;
}

async function clearReady() {
  return (await run('sudo', ['-n', '-l', PURGE], { timeoutMs: 10000 })).ok;
}

async function clearCache() {
  const r = await run('sudo', ['-n', PURGE], { timeoutMs: 180000 });
  if (!r.ok && /password is required|a terminal is required|not allowed|may not run/i.test(r.stderr + r.error)) {
    return { ok: false, needsSetup: true, message: 'sudo rule missing; run the one-time setup' };
  }
  return { ok: r.ok, message: r.ok ? 'purge finished' : (r.stderr || r.error).trim() };
}

function setupCommand(_extensionPath, user = os.userInfo().username) {
  if (!/^[a-z_][a-z0-9_.-]*$/i.test(user)) throw new Error(`unexpected user name: ${user}`);
  const tmp = '/etc/sudoers.d/ram-monitor.tmp';
  return [
    `sudo mkdir -p /etc/sudoers.d`,
    `echo ${shQuote(`${user} ALL=(root) NOPASSWD: ${PURGE} ""`)} | sudo tee ${tmp} >/dev/null`,
    `sudo chmod 0440 ${tmp}`,
    `sudo visudo -cf ${tmp}`,
    `sudo mv ${tmp} ${SUDOERS}`,
    `echo 'RAM: cache clearing is set up.'`,
  ].join(' && ');
}

module.exports = {
  id: 'darwin',
  cacheName: 'Cached Files',
  clearHow: 'purge',
  setupKind: 'terminal',
  setupExplain: 'It allows only the built-in macOS command /usr/sbin/purge (no arguments) to run with sudo without a password.',
  undo: `sudo rm ${SUDOERS}`,
  start() {}, stop() {},
  readStats,
  listProcesses,
  clearReady,
  clearCache,
  setupCommand,
  parseVmStat, parseSwapUsage, statsFromVmStat, parsePs, parseLsofCwd,
};
