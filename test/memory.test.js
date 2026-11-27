'use strict';
const test = require('node:test');
const assert = require('node:assert');
const mem = require('../src/memory');
const linux = require('../src/platform/linux');
const darwin = require('../src/platform/darwin');
const win32 = require('../src/platform/win32');
const actions = require('../src/actions');
const { AutoPolicy } = require('../src/policy');

const GB = 1024 ** 3;

// ---------------- Linux ----------------
const MEMINFO = `MemTotal:       65550116 kB
MemFree:        28052612 kB
MemAvailable:   50595388 kB
Buffers:         5823004 kB
Cached:         13171332 kB
SwapCached:            0 kB
Shmem:             46820 kB
SReclaimable:    4331840 kB
SwapTotal:       2097148 kB
SwapFree:        2097148 kB
`;

test('linux: meminfo maps to free/used/cache like `free`', () => {
  const mi = linux.parseMeminfo(MEMINFO);
  assert.strictEqual(mi.MemTotal, 65550116 * 1024);
  const s = linux.statsFromMeminfo(mi);
  assert.ok(Math.abs(s.used / GB - (65550116 - 50595388) / 1024 ** 2) < 0.01);
  assert.ok(Math.abs(s.cache / GB - (5823004 + 13171332 + 4331840 - 46820) / 1024 ** 2) < 0.01);
  assert.ok(Math.abs(s.usedPct - 22.8) < 0.1);
  assert.ok(Math.abs(s.withCachePct - 57.2) < 0.1);
  assert.strictEqual(s.swapUsed, 0);
});

test('linux: live stats and processes on this machine', async () => {
  const s = await linux.readStats();
  assert.ok(s.total > 0 && s.usedPct > 0 && s.usedPct < 100 && s.withCachePct >= s.usedPct);
  const procs = await linux.listProcesses();
  assert.ok(procs.length > 10);
  const me = procs.find((p) => p.pid === process.pid);
  assert.ok(me && me.own && me.protected && me.cwd);
  assert.ok(procs.some((p) => p.memKind === 'pss'), 'biggest own processes refined to PSS');
  for (let i = 1; i < procs.length; i++) assert.ok(procs[i - 1].mem >= procs[i].mem);
});

test('linux: setup command allows only the fixed helper, with no argument or 1, 2, 3', () => {
  const c = linux.setupCommand('/ext dir', 'alice');
  assert.ok(c.includes(`install -o root -g root -m 0755 '/ext dir/scripts/ram-monitor-drop-caches' ${linux.HELPER}`));
  assert.ok(c.includes(`alice ALL=(root) NOPASSWD: ${linux.HELPER} "", ${linux.HELPER} 1, ${linux.HELPER} 2, ${linux.HELPER} 3`));
  assert.deepStrictEqual(linux.helperArgs(3), []);
  assert.deepStrictEqual(linux.helperArgs(1), ['1']);
  assert.deepStrictEqual(linux.helperArgs(2), ['2']);
  assert.deepStrictEqual(linux.helperArgs('x; rm'), []);
  assert.ok(c.includes('visudo -cf'));
  assert.throws(() => linux.setupCommand('/ext', "bob'; rm -rf / #"));
});

// ---------------- macOS ----------------
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                5000.
Pages active:                            300000.
Pages inactive:                          290000.
Pages speculative:                         1000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          20000.
"Translation faults":                 900000000.
Pages copy-on-write:                   30000000.
Pages zero filled:                    500000000.
Pages reactivated:                      9000000.
Pages purged:                           3000000.
File-backed pages:                       250000.
Anonymous pages:                         340000.
Pages stored in compressor:              400000.
Pages occupied by compressor:            100000.
Decompressions:                        20000000.
Compressions:                          30000000.
Pageins:                               10000000.
Pageouts:                                100000.
Swapins:                                      0.
Swapouts:                                     0.
`;

test('macOS: vm_stat follows Activity Monitor formulas', () => {
  const vm = darwin.parseVmStat(VM_STAT);
  assert.strictEqual(vm.pageSize, 16384);
  assert.strictEqual(vm.pages['Translation faults'], 900000000);
  const total = 16 * GB;
  const s = darwin.statsFromVmStat(vm, total, darwin.parseSwapUsage('total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)'));
  const pg = (n) => n * 16384;
  assert.strictEqual(s.used, pg(340000 - 20000) + pg(150000) + pg(100000)); // app + wired + compressed
  assert.strictEqual(s.cache, pg(250000 + 20000));                             // file-backed + purgeable
  assert.strictEqual(s.free, pg(5000 + 1000));
  assert.strictEqual(s.swapTotal, 2048 * 1024 ** 2);
  assert.ok(Math.abs(s.swapUsed - 1024.5 * 1024 ** 2) < 1);
  assert.ok(s.usedPct > 0 && s.usedPct <= s.withCachePct && s.withCachePct <= 100);
});

test('macOS: ps + lsof parsing, VS Code and Chrome labels', () => {
  const num = '  1     0     0 root      12000\n 501   1   501 alice    800000\n 777   1   501 alice    300000\n 888   1   501 alice    0\n';
  const comm = '  1 /sbin/launchd\n 501 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)\n 777 /usr/local/bin/python3\n';
  const args = '  1 /sbin/launchd\n 501 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) --type=utility\n 777 /usr/local/bin/python3 -u /Users/alice/proj/run.py\n';
  const procs = darwin.parsePs(num, comm, args, 501);
  assert.strictEqual(procs.length, 3, 'zero-RSS process skipped');
  const byPid = Object.fromEntries(procs.map((p) => [p.pid, p]));
  assert.ok(byPid[1].protected && !byPid[1].own);
  assert.ok(byPid[501].app.startsWith('VS Code') && byPid[501].protected);
  assert.strictEqual(byPid[777].app, 'python run.py');
  assert.ok(byPid[777].own && !byPid[777].protected);
  assert.strictEqual(byPid[777].mem, 300000 * 1024);
  const cwd = darwin.parseLsofCwd('p777\nfcwd\nn/Users/alice/proj\np501\nfcwd\nn/\n');
  assert.strictEqual(cwd.get(777), '/Users/alice/proj');
});

test('macOS: setup allows only /usr/sbin/purge without arguments', () => {
  const c = darwin.setupCommand('/ext', 'alice');
  assert.ok(c.includes('alice ALL=(root) NOPASSWD: /usr/sbin/purge ""'));
  assert.ok(c.includes('visudo -cf'));
});

// ---------------- Windows ----------------
test('Windows: memory counters map standby+modified to cache', () => {
  const total = 32 * GB;
  const s = win32.statsFromCounters({
    AvailableBytes: 20 * GB, FreeAndZeroPageListBytes: 4 * GB,
    StandbyCacheCoreBytes: 1 * GB, StandbyCacheNormalPriorityBytes: 12 * GB, StandbyCacheReserveBytes: 3 * GB,
    ModifiedPageListBytes: 0.5 * GB, PageFileTotal: 8 * GB, PageFileUsed: 1 * GB,
  }, total);
  assert.strictEqual(s.used, 12 * GB);             // total - available
  assert.strictEqual(s.cache, 16.5 * GB);          // standby lists + modified
  assert.strictEqual(s.free, 4 * GB);
  assert.strictEqual(s.withCachePct, 87.5);        // (32-4)/32
  assert.strictEqual(s.usedPct, 37.5);
});

test('Windows: process JSON parsing, sessions and protection', () => {
  const json = JSON.stringify([
    { p: 4, pp: 0, n: 'System', m: 1000000, s: 0, c: null, e: null },
    { p: 1200, pp: 900, n: 'Code.exe', m: 900000000, s: 1, c: '"C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe" --type=renderer', e: 'C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe' },
    { p: 3000, pp: 1200, n: 'python.exe', m: 400000000, s: 1, c: '"C:\\Python311\\python.exe" -u "C:\\work\\my proj\\scrape.py"', e: 'C:\\Python311\\python.exe' },
    { p: 3100, pp: 600, n: 'svchost.exe', m: 50000000, s: 0, c: null, e: 'C:\\Windows\\System32\\svchost.exe' },
    { p: 3200, pp: 1, n: 'Idle', m: 0, s: 0 },
  ]);
  const procs = win32.parseWinProcs(json + '\r\n@@SESSION=1\r\n');
  assert.deepStrictEqual(procs.map((p) => p.pid), [1200, 3000, 3100, 4]);
  const by = Object.fromEntries(procs.map((p) => [p.pid, p]));
  assert.strictEqual(by[1200].app, 'VS Code');
  assert.ok(by[1200].protected);
  assert.strictEqual(by[3000].app, 'python scrape.py');
  assert.ok(by[3000].own && !by[3000].protected);
  assert.strictEqual(by[3000].cwd, 'C:\\Python311');
  assert.ok(by[3100].protected && !by[3100].own);
  assert.ok(by[4].protected);
  // a single process is printed by ConvertTo-Json as an object, not an array
  assert.strictEqual(win32.parseWinProcs(JSON.stringify({ p: 9, pp: 1, n: 'a.exe', m: 5, s: 1 }) + '\n@@SESSION=1').length, 1);
});

test('Windows: elevated setup command quotes paths with spaces', () => {
  const { cmd, args } = win32.setupCommand('C:\\Users\\a b\\.vscode\\extensions\\local.ram-0.2.0');
  assert.strictEqual(cmd, 'powershell.exe');
  const script = args[args.length - 1];
  assert.ok(script.includes('-Verb RunAs'));
  assert.ok(script.includes(`'"C:\\Users\\a b\\.vscode\\extensions\\local.ram-0.2.0\\scripts\\install-windows-task.ps1"'`));
  assert.ok(script.includes(`'"C:\\Users\\a b\\.vscode\\extensions\\local.ram-0.2.0\\scripts\\clear-standby.ps1"'`));
});

// ---------------- shared ----------------
test('makeStats clamps inconsistent input', () => {
  const s = mem.makeStats({ total: 100, free: 150, available: -5, cache: 500 });
  assert.ok(s.free <= s.total && s.available >= s.free && s.cache <= s.total - s.free);
  assert.ok([s.usedPct, s.cachePct, s.freePct, s.withCachePct].every((v) => v >= 0 && v <= 100));
});

test('appLabel recognises common programs on all platforms', () => {
  assert.strictEqual(mem.appLabel('python3', ['python3', '-u', '/home/x/ETV/script/bihar_news_scraper.py']), 'python bihar_news_scraper.py');
  assert.strictEqual(mem.appLabel('node', ['/home/tpi/.vscode-server/cli/servers/S/server/node', '--type=extensionHost']), 'VS Code extension host');
  assert.strictEqual(mem.appLabel('MainThread', ['/home/tpi/.vscode-server/cli/servers/S/server/node', 'out/server-main.js']), 'VS Code server');
  assert.strictEqual(mem.appLabel('chrome', ['/opt/google/chrome/chrome', '--headless']), 'Chrome');
  assert.strictEqual(mem.appLabel('chrome.exe', ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']), 'Chrome');
  assert.strictEqual(mem.appLabel('uvicorn', ['/usr/bin/python3.11', '/usr/local/bin/uvicorn', 'api:app']), 'python uvicorn');
  assert.strictEqual(mem.appLabel('notepad.exe', ['C:\\Windows\\notepad.exe']), 'notepad');
});

test('splitCommandLine handles quotes', () => {
  assert.deepStrictEqual(mem.splitCommandLine('"C:\\Program Files\\x.exe" -a "b c" d'), ['C:\\Program Files\\x.exe', '-a', 'b c', 'd']);
  assert.deepStrictEqual(mem.splitCommandLine(''), []);
});

test('groupBy sums and sorts', () => {
  const g = mem.groupBy([{ app: 'a', mem: 5 }, { app: 'b', mem: 7 }, { app: 'a', mem: 4 }], (p) => p.app);
  assert.deepStrictEqual(g.map((x) => [x.key, x.mem, x.count]), [['a', 9, 2], ['b', 7, 1]]);
});

test('folderOf: deepest workspace folder, home-relative, Windows case-insensitive', () => {
  const roots = ['/home/u/proj', '/home/u/proj/sub'];
  assert.strictEqual(mem.folderOf({ cwd: '/home/u/proj/sub/x' }, roots, '/home/u', '/'), '/home/u/proj/sub');
  assert.strictEqual(mem.folderOf({ cwd: '/home/u/projects' }, roots, '/home/u', '/'), '~/projects');
  assert.strictEqual(mem.folderOf({ cwd: '/home/u' }, roots, '/home/u', '/'), '~ (home)');
  assert.strictEqual(mem.folderOf({ cwd: null, own: false, user: 'root' }, roots, '/home/u', '/'), '(other user: root)');
  assert.strictEqual(mem.folderOf({ cwd: 'C:\\Work\\Proj\\src' }, ['c:\\work\\proj'], 'C:\\Users\\u', '\\'), 'c:\\work\\proj');
});

test('protected processes per platform', () => {
  assert.ok(mem.isProtected({ pid: 1, name: 'systemd', app: 'systemd' }, 'linux'));
  assert.ok(mem.isProtected({ pid: 999, name: 'node', app: 'VS Code server' }, 'linux'));
  assert.ok(mem.isProtected({ pid: 999, name: 'WindowServer', app: 'WindowServer' }, 'darwin'));
  assert.ok(mem.isProtected({ pid: 999, name: 'explorer.exe', app: 'explorer' }, 'win32'));
  assert.ok(!mem.isProtected({ pid: 999999, name: 'python3', app: 'python x.py' }, 'linux', 1, 1));
});

test('disk cache locations per OS', () => {
  assert.strictEqual(actions.pipCacheDir('linux', {}, '/home/u'), '/home/u/.cache/pip');
  assert.strictEqual(actions.pipCacheDir('darwin', {}, '/Users/u'), '/Users/u/Library/Caches/pip');
  assert.strictEqual(actions.pipCacheDir('win32', { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'C:\\Users\\u'), 'C:\\Users\\u\\AppData\\Local\\pip\\Cache');
  assert.strictEqual(actions.thumbnailDir('win32', {}, 'C:\\Users\\u'), null);
});

// ---------------- policy ----------------
const cfg = (o = {}) => () => ({ autoEnabled: true, threshold: 85, minCacheBytes: GB, cooldownMs: 15 * 60000, pressureThreshold: 90, warnCooldownMs: 10 * 60000, ...o });
const sample = (withCachePct, usedPct, cacheGb = 10) => ({ withCachePct, usedPct, cache: cacheGb * GB });

test('policy clears after 2 samples over the threshold, then respects the cooldown', () => {
  const p = new AutoPolicy(cfg());
  assert.strictEqual(p.decide(sample(86, 30), 0), null);
  assert.strictEqual(p.decide(sample(87, 30), 2000), 'clear');
  assert.strictEqual(p.decide(sample(88, 30), 4000), null);
  assert.strictEqual(p.decide(sample(88, 30), 6000), null);
  assert.strictEqual(p.decide(sample(88, 30), 15 * 60000 + 2000), 'clear');
});

test('policy does not clear below threshold, when disabled, or when little cache', () => {
  const p = new AutoPolicy(cfg());
  for (let t = 0; t < 10; t++) assert.strictEqual(p.decide(sample(80, 30), t * 2000), null);
  const off = new AutoPolicy(cfg({ autoEnabled: false }));
  off.decide(sample(95, 30), 0); assert.strictEqual(off.decide(sample(95, 30), 2000), null);
  const small = new AutoPolicy(cfg());
  small.decide(sample(95, 30, 0.5), 0); assert.strictEqual(small.decide(sample(95, 30, 0.5), 2000), null);
});

test('policy warns on real pressure after 3 samples, once per cooldown', () => {
  const p = new AutoPolicy(cfg({ autoEnabled: false }));
  assert.strictEqual(p.decide(sample(95, 92), 0), null);
  assert.strictEqual(p.decide(sample(95, 92), 2000), null);
  assert.strictEqual(p.decide(sample(95, 92), 4000), 'warn');
  assert.strictEqual(p.decide(sample(95, 92), 6000), null);
});
