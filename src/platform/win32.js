'use strict';
/**
 * Windows: memory from the Memory performance counters (one long-running hidden PowerShell that
 * prints a JSON line per sample), processes from Win32_Process, cache = standby + modified lists
 * (what Task Manager calls "Cached"). The cache is emptied by a scheduled task that runs
 * scripts/clear-standby.ps1 with highest privileges; the task is created once through a single
 * UAC prompt and afterwards started with `schtasks /Run` without any prompt.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeStats, appLabel, isProtected, splitCommandLine } = require('../memory');
const { run } = require('../run');

const TASK = '\\RAM\\Clear Standby Cache';
const RESULT_FILE = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'RAM', 'last-clear.json');
const PS = 'powershell.exe';
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

function statsFromCounters(c, total = os.totalmem(), time) {
  const n = (k) => Number(c[k]) || 0;
  const standby = n('StandbyCacheCoreBytes') + n('StandbyCacheNormalPriorityBytes') + n('StandbyCacheReserveBytes');
  return makeStats({
    total,
    free: n('FreeAndZeroPageListBytes'),
    available: n('AvailableBytes'),
    cache: standby + n('ModifiedPageListBytes'),
    swapTotal: n('PageFileTotal'),
    swapUsed: n('PageFileUsed'),
  }, time);
}

/** Fallback before the first counter sample arrives (or if PowerShell is unavailable). */
function statsFromNode() {
  return makeStats({ total: os.totalmem(), free: os.freemem(), available: os.freemem(), cache: 0 });
}

function samplerScript(intervalMs) {
  return `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
while ($true) {
  $m = Get-CimInstance Win32_PerfRawData_PerfOS_Memory
  $pf = Get-CimInstance Win32_PageFileUsage | Measure-Object -Property AllocatedBaseSize,CurrentUsage -Sum
  $o = [ordered]@{
    AvailableBytes=[int64]$m.AvailableBytes; FreeAndZeroPageListBytes=[int64]$m.FreeAndZeroPageListBytes;
    StandbyCacheCoreBytes=[int64]$m.StandbyCacheCoreBytes; StandbyCacheNormalPriorityBytes=[int64]$m.StandbyCacheNormalPriorityBytes;
    StandbyCacheReserveBytes=[int64]$m.StandbyCacheReserveBytes; ModifiedPageListBytes=[int64]$m.ModifiedPageListBytes;
    PageFileTotal=[int64]($pf | Where-Object Property -eq 'AllocatedBaseSize').Sum*1MB; PageFileUsed=[int64]($pf | Where-Object Property -eq 'CurrentUsage').Sum*1MB }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds ${Math.max(500, Math.round(intervalMs))}
}`;
}

let sampler = null;
let latest = null;
let buffer = '';

function start(intervalMs = 2000) {
  stop();
  try {
    sampler = spawn(PS, [...PS_ARGS, samplerScript(intervalMs)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { sampler = null; return; }
  sampler.stdout.setEncoding('utf8');
  sampler.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try { latest = statsFromCounters(JSON.parse(line)); } catch { /* ignore partial line */ }
    }
  });
  sampler.on('exit', () => { sampler = null; });
  sampler.on('error', () => { sampler = null; });
}

function stop() {
  if (sampler) { try { sampler.kill(); } catch { /* already gone */ } }
  sampler = null; buffer = '';
}

async function readStats() {
  if (!sampler) start();
  if (latest && Date.now() - latest.time < 15000) return { ...latest, time: Date.now() };
  return statsFromNode();
}

const PROC_SCRIPT = `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
$me = [Diagnostics.Process]::GetCurrentProcess().SessionId
Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p=[int]$_.ProcessId; pp=[int]$_.ParentProcessId; n=$_.Name; m=[int64]$_.WorkingSetSize; s=[int]$_.SessionId; c=$_.CommandLine; e=$_.ExecutablePath } } | ConvertTo-Json -Compress -Depth 2
Write-Output "@@SESSION=$me"`;

/** Parse the JSON printed by PROC_SCRIPT. Processes in the user's own (non-zero) session count as "own". */
function parseWinProcs(stdout) {
  const sm = /@@SESSION=(\d+)/.exec(stdout);
  const mySession = sm ? Number(sm[1]) : -1;
  const json = stdout.slice(0, sm ? sm.index : undefined).trim();
  let arr = [];
  try { arr = JSON.parse(json || '[]'); } catch { return []; }
  if (!Array.isArray(arr)) arr = [arr];
  const user = os.userInfo().username;
  const procs = [];
  for (const o of arr) {
    if (!o || !o.m) continue;
    const name = String(o.n || '?');
    const args = splitCommandLine(o.c || o.e || name);
    const own = o.s === mySession && o.s !== 0;
    const p = {
      pid: o.p, ppid: o.pp, name, user: own ? user : (o.s === 0 ? 'SYSTEM/services' : `session ${o.s}`), own,
      mem: o.m, memKind: 'ws', cmd: String(o.c || o.e || name).slice(0, 400),
      cwd: o.e ? path.win32.dirname(o.e) : null, // other processes' working directories are not readable on Windows
    };
    p.app = appLabel(name, args);
    p.protected = isProtected(p, 'win32');
    procs.push(p);
  }
  procs.sort((a, b) => b.mem - a.mem);
  return procs;
}

async function listProcesses() {
  const r = await run(PS, [...PS_ARGS, PROC_SCRIPT], { timeoutMs: 30000 });
  return parseWinProcs(r.stdout);
}

async function clearReady() {
  return (await run('schtasks', ['/Query', '/TN', TASK], { timeoutMs: 15000 })).ok;
}

async function clearCache() {
  if (!(await clearReady())) return { ok: false, needsSetup: true, message: 'one-time setup needed' };
  let before = 0;
  try { before = fs.statSync(RESULT_FILE).mtimeMs; } catch { /* first run */ }
  const r = await run('schtasks', ['/Run', '/TN', TASK], { timeoutMs: 30000 });
  if (!r.ok) return { ok: false, message: (r.stderr || r.stdout || r.error).trim() };
  for (let i = 0; i < 40; i++) { // the task runs asynchronously; wait up to ~20 s for its result file
    await new Promise((res) => setTimeout(res, 500));
    try {
      const st = fs.statSync(RESULT_FILE);
      if (st.mtimeMs > before) {
        const res = JSON.parse(fs.readFileSync(RESULT_FILE, 'utf8'));
        return { ok: !!res.ok, message: res.message || '' };
      }
    } catch { /* not written yet */ }
  }
  return { ok: false, message: 'the clear task did not report back within 20 s' };
}

/** Elevated one-time setup: copies the clear script to a protected folder and registers the task. */
function setupCommand(extensionPath) {
  const installer = path.win32.join(extensionPath, 'scripts', 'install-windows-task.ps1');
  const clearScript = path.win32.join(extensionPath, 'scripts', 'clear-standby.ps1');
  const who = `${process.env.USERDOMAIN || os.hostname()}\\${os.userInfo().username}`;
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  return {
    cmd: PS,
    args: [...PS_ARGS, `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${q(`"${installer}"`)},'-User',${q(`"${who}"`)},'-ScriptPath',${q(`"${clearScript}"`)})`],
  };
}

module.exports = {
  id: 'win32',
  cacheName: 'standby cache (Task Manager "Cached")',
  clearHow: 'empty the standby list',
  setupKind: 'elevate',
  setupExplain: 'Windows will ask once for administrator permission (UAC). It creates a scheduled task "RAM\\Clear Standby Cache" that only empties the standby list; afterwards clearing needs no prompt.',
  undo: 'schtasks /Delete /TN "\\RAM\\Clear Standby Cache" /F',
  start, stop,
  readStats,
  listProcesses,
  clearReady,
  clearCache,
  setupCommand,
  statsFromCounters, parseWinProcs, samplerScript, TASK, RESULT_FILE,
};
