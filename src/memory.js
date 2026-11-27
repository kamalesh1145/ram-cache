'use strict';
/**
 * Platform-independent helpers. Every platform provider (src/platform/*.js) returns the same
 * shapes:
 *
 *   stats = makeStats({ total, free, available, cache, swapTotal, swapUsed })
 *     used         = total - available    memory programs really hold
 *     cache        = file cache the OS can drop at any time (Linux buff/cache, macOS
 *                    "Cached Files", Windows standby + modified lists)
 *     usedPct      = used / total         real RAM pressure
 *     withCachePct = (total - free) / total   "used + cache" as most tools display it
 *
 *   process = { pid, ppid, name, user, own, mem, memKind, cmd, cwd, app, protected }
 */
const path = require('path');
const os = require('os');

function makeStats({ total, free, available, cache, swapTotal = 0, swapUsed = 0 }, time = Date.now()) {
  total = Math.max(0, total || 0);
  free = clamp(free, 0, total);
  available = clamp(available != null ? available : free, free, total);
  cache = clamp(cache, 0, total - free);
  const used = Math.max(0, total - available);
  const pct = (x) => (total ? (100 * x) / total : 0);
  return {
    time, total, free, available, cache, used, swapTotal, swapUsed,
    usedPct: pct(used),
    cachePct: pct(cache),
    freePct: pct(free),
    withCachePct: pct(total - free),
  };
}

function clamp(v, lo, hi) { v = Number.isFinite(v) ? v : 0; return Math.min(Math.max(v, lo), Math.max(lo, hi)); }

/** Split a Windows-style command line ("C:\Program Files\x.exe" -a "b c") into arguments. */
function splitCommandLine(s) {
  const out = []; let cur = ''; let q = false; let any = false;
  for (const ch of String(s || '')) {
    if (ch === '"') { q = !q; any = true; continue; }
    if (!q && /\s/.test(ch)) { if (any || cur) { out.push(cur); cur = ''; any = false; } continue; }
    cur += ch; any = true;
  }
  if (any || cur) out.push(cur);
  return out;
}

const base = (p) => String(p || '').split(/[\\/]/).pop();

/** Friendly application label for a process, from its name and argument list. */
function appLabel(name, args = []) {
  const c = args.join(' ');
  const n = String(name || '');
  const remote = c.includes('.vscode-server') || c.includes('/vscode-server/');
  const desktop = /Visual Studio Code\.app|Code Helper|[\\/]Microsoft VS Code[\\/]/i.test(c) || /^code(\.exe)?$/i.test(n);
  if (remote || desktop) {
    if (/extensionHost/.test(c)) return 'VS Code extension host';
    if (/fileWatcher/.test(c)) return 'VS Code file watcher';
    if (/tsserver|typescript-language-features/.test(c)) return 'VS Code TypeScript server';
    if (/pylance|server\.bundle\.js/.test(c)) return 'VS Code Python (Pylance)';
    return remote ? 'VS Code server' : 'VS Code';
  }
  if (/chrome|chromium/i.test(n) || /google-chrome|chromedriver|Google Chrome/.test(c)) return 'Chrome';
  if (/^msedge(\.exe)?$/i.test(n)) return 'Microsoft Edge';
  if (/^firefox(\.exe)?$/i.test(n)) return 'Firefox';
  const exe = base(args[0] || n).replace(/\.exe$/i, '');
  const script = args.slice(1).find((a) => a && !a.startsWith('-'));
  if (/^(python[\d.]*w?|py)$/i.test(exe) || /^python[\d.]*w?(\.exe)?$/i.test(n)) return script ? `python ${base(script)}` : 'python';
  if (/^node$/i.test(exe) || /^node(\.exe)?$/i.test(n)) return script ? `node ${base(script)}` : 'node';
  if (/^java$/i.test(exe)) return 'java';
  return n.replace(/\.exe$/i, '') || exe || '?';
}

const PROTECTED = {
  linux: /^(systemd|sshd|init|dbus-daemon|dbus-broker|gnome-shell|Xorg|Xwayland|gdm|login|agetty|polkitd|NetworkManager|containerd|dockerd)$/,
  darwin: /^(launchd|kernel_task|WindowServer|loginwindow|Finder|Dock|SystemUIServer|coreaudiod|mds|mds_stores|opendirectoryd|securityd|sshd)$/,
  win32: /^(System|Idle|Registry|Secure System|Memory Compression|smss|csrss|wininit|services|lsass|lsaiso|winlogon|svchost|explorer|dwm|fontdrvhost|sihost|ctfmon|conhost|spoolsv|MsMpEng|SearchIndexer|RuntimeBroker|taskhostw|StartMenuExperienceHost|ShellExperienceHost)(\.exe)?$/i,
};

/** Processes that never get an "End" button: system processes, VS Code itself, this extension. */
function isProtected(proc, platform = process.platform, selfPid = process.pid, parentPid = process.ppid) {
  if (proc.pid <= 4 || proc.pid === selfPid || proc.pid === parentPid) return true;
  if (String(proc.app || '').startsWith('VS Code')) return true;
  const re = PROTECTED[platform] || PROTECTED.linux;
  return re.test(String(proc.name || ''));
}

/** Sum memory per key. Returns [{key, mem, count}] sorted by memory, largest first. */
function groupBy(procs, keyFn) {
  const m = new Map();
  for (const p of procs) {
    const k = keyFn(p);
    const g = m.get(k) || { key: k, mem: 0, count: 0 };
    g.mem += p.mem; g.count += 1;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.mem - a.mem);
}

/**
 * Folder a process belongs to: the deepest workspace folder containing its working directory
 * (program folder on Windows, where other processes' working directories are not readable), else
 * that directory itself, shown relative to the home directory.
 */
function folderOf(proc, workspaceFolders = [], home = os.homedir(), sep = path.sep) {
  const dir = proc.cwd;
  if (!dir) return proc.own === false ? `(other user: ${proc.user || '?'})` : '(unknown)';
  const norm = (p) => (sep === '\\' ? p.toLowerCase() : p);
  const d = norm(dir);
  const roots = [...workspaceFolders].sort((a, b) => b.length - a.length);
  for (const r of roots) {
    const rr = norm(r).replace(/[\\/]+$/, '');
    if (d === rr || d.startsWith(rr + sep) || d.startsWith(rr + '/')) return r;
  }
  if (d === norm(home)) return '~ (home)';
  return d.startsWith(norm(home) + sep) ? '~' + dir.slice(home.length) : dir;
}

function fmtBytes(b) {
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + ' GB';
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(0) + ' MB';
  return (b / 1024).toFixed(0) + ' KB';
}

module.exports = { makeStats, splitCommandLine, appLabel, isProtected, groupBy, folderOf, fmtBytes };
