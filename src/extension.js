'use strict';
const vscode = require('vscode');
const os = require('os');
const mem = require('./memory');
const actions = require('./actions');
const { run } = require('./run');
const { Dashboard } = require('./dashboard');
const { SidebarView } = require('./sidebar');
const { AutoPolicy } = require('./policy');
const { getProvider } = require('./platform');

const MAX_EVENTS = 50;
const OS_NAME = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };

function clamp(v, lo, hi, d) { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; }

function readConfig() {
  const c = vscode.workspace.getConfiguration('ram');
  return {
    autoEnabled: c.get('autoClear.enabled', true) === true,
    threshold: clamp(c.get('autoClear.thresholdPercent', 95), 50, 99, 95),
    minCacheBytes: clamp(c.get('autoClear.minCacheGB', 1), 0, 1024, 1) * 1024 ** 3,
    cooldownMs: clamp(c.get('autoClear.cooldownMinutes', 15), 1, 1440, 15) * 60000,
    dropLevel: [1, 2, 3].includes(Number(c.get('autoClear.dropLevel', 1))) ? Number(c.get('autoClear.dropLevel', 1)) : 1,
    pressureThreshold: clamp(c.get('pressureWarning.thresholdPercent', 90), 50, 99, 90),
    warnCooldownMs: 10 * 60000,
    intervalMs: clamp(c.get('sampleIntervalSeconds', 2), 1, 60, 2) * 1000,
    historyMs: clamp(c.get('historyMinutes', 30), 1, 1440, 30) * 60000,
  };
}

function activate(context) {
  const provider = getProvider();
  if (!provider) {
    vscode.window.showWarningMessage(`RAM: ${process.platform} is not supported (Linux, macOS and Windows are).`);
    return;
  }
  const osName = OS_NAME[provider.id] || provider.id;

  const history = [];
  const events = [];
  let helperReady = false;
  let helperChecked = false;
  let clearing = false;
  let sampling = false;
  let setupPromptShown = false;
  let diskCaches = [];
  let timer = null;
  let procTimer = null;
  let lastIntervalMs = 0;

  const addEvent = (text, kind = 'info') => {
    events.push({ time: Date.now(), text, kind });
    if (events.length > MAX_EVENTS) events.shift();
    pushState();
  };

  const status = vscode.window.createStatusBarItem('ram.status', vscode.StatusBarAlignment.Right, 100);
  status.name = 'RAM';
  status.command = 'ram.openDashboard';
  status.text = '$(pulse) RAM …';
  status.show();
  context.subscriptions.push(status);

  const sidebar = new SidebarView(context, (m) => {
    if (m && m.type === 'ready') { pushState(); pushStats(); pushTop(); return; }
    if (m && m.type === 'action' && m.action === 'openDashboard') { dashboard.show(); return; }
    onWebviewMessage(m);
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('ram.sidebar', sidebar, { webviewOptions: { retainContextWhenHidden: true } }));
  let topBusy = false;
  async function pushTop() {
    if (!sidebar.visible || topBusy) return;
    topBusy = true;
    try { sidebar.post({ type: 'top', items: mem.groupBy(await provider.listProcesses(), (p) => p.app).slice(0, 8) }); } catch { /* ignore */ } finally { topBusy = false; }
  }
  const dashboard = new Dashboard(context, onWebviewMessage, () => { pushState(); pushStats(); pushProcs(); refreshDiskCaches(); });

  function pushState() {
    const c = readConfig();
    const stateMsg = {
      type: 'state', autoEnabled: c.autoEnabled, threshold: c.threshold, helperReady, events,
      diskCaches: diskCaches.map(({ id, label, dir, bytes }) => ({ id, label, dir, bytes })),
      os: osName, cacheName: provider.cacheName, host: os.hostname(),
    };
    dashboard.post(stateMsg);
    sidebar.post(stateMsg);
  }
  function pushStats() {
    if (history.length && dashboard.visible) dashboard.post({ type: 'stats', stats: history[history.length - 1], history });
    if (history.length) sidebar.post({ type: 'stats', stats: history[history.length - 1] });
  }
  function workspaceRoots() {
    return (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  }
  let procsBusy = false;
  async function pushProcs() {
    if (!dashboard.visible || procsBusy) return;
    procsBusy = true;
    try {
      const roots = workspaceRoots();
      const procs = await provider.listProcesses();
      for (const p of procs) p.folder = mem.folderOf(p, roots);
      dashboard.post({
        type: 'procs',
        procs: procs.slice(0, 200),
        byApp: mem.groupBy(procs, (p) => p.app),
        byFolder: mem.groupBy(procs, (p) => p.folder),
        folderNote: provider.id === 'win32' ? 'program folder (Windows does not expose other processes’ working folders)' : 'working folder',
      });
    } catch (e) {
      console.error('RAM:', e);
    } finally {
      procsBusy = false;
    }
  }
  async function refreshDiskCaches() {
    try { diskCaches = await actions.diskCacheSizes(); } catch { diskCaches = []; }
    pushState();
  }

  function updateStatus(s, c) {
    status.text = `$(pulse) RAM ${s.usedPct.toFixed(0)}%` + (s.cachePct >= 1 ? ` · cache ${s.cachePct.toFixed(0)}%` : '');
    const md = new vscode.MarkdownString(
      `**RAM** · ${osName} · ${os.hostname()}\n\n` +
      `| | |\n|---|---:|\n` +
      `| Used by programs | ${mem.fmtBytes(s.used)} (${s.usedPct.toFixed(0)}%) |\n` +
      `| Cache (${provider.cacheName}) | ${mem.fmtBytes(s.cache)} (${s.cachePct.toFixed(0)}%) |\n` +
      `| Free | ${mem.fmtBytes(s.free)} |\n| Available | ${mem.fmtBytes(s.available)} |\n| Total | ${mem.fmtBytes(s.total)} |\n\n` +
      `Auto clear: ${c.autoEnabled ? `on at ${c.threshold}% incl. cache` : 'off'}${helperReady ? '' : ' (one-time setup needed)'}\n\nClick to open the dashboard.`);
    status.tooltip = md;
    const hot = s.usedPct >= c.pressureThreshold;
    const warm = s.withCachePct >= c.threshold;
    status.backgroundColor = hot ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : warm ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  async function askSetup(message) {
    const pick = await vscode.window.showWarningMessage(message, 'Set up now');
    if (pick) vscode.commands.executeCommand('ram.setupCacheClearing');
  }

  async function clearCache(reason) {
    if (clearing) return;
    clearing = true;
    try {
      const before = await provider.readStats();
      const r = await provider.clearCache(readConfig().dropLevel);
      if (r.needsSetup) {
        helperReady = false;
        addEvent(`Cache not cleared (${reason}): ${r.message}`, 'error');
        if (reason === 'manual' || !setupPromptShown) {
          setupPromptShown = true;
          askSetup(`RAM: clearing the ${provider.cacheName} needs a one-time setup.`);
        }
        return;
      }
      await new Promise((res) => setTimeout(res, 1500)); // let the counters catch up
      const after = await provider.readStats();
      const freed = Math.max(0, before.cache - after.cache);
      const text = r.ok
        ? `Cache cleared (${reason}): ${mem.fmtBytes(freed)} freed, RAM incl. cache ${before.withCachePct.toFixed(0)}% → ${after.withCachePct.toFixed(0)}%`
        : `Cache clear failed (${reason}): ${r.message}`;
      addEvent(text, r.ok ? 'clear' : 'error');
      if (!r.ok) vscode.window.showErrorMessage('RAM: ' + text);
      else if (reason === 'manual') vscode.window.showInformationMessage('RAM: ' + text);
      else vscode.window.setStatusBarMessage('$(check) RAM: ' + text, 8000);
    } catch (e) {
      addEvent(`Cache clear failed (${reason}): ${e.message}`, 'error');
    } finally {
      clearing = false;
    }
  }

  const policy = new AutoPolicy(() => ({ ...readConfig(), autoEnabled: readConfig().autoEnabled && helperReady }));

  async function warnPressure(s) {
    let list = '';
    try { list = mem.groupBy(await provider.listProcesses(), (p) => p.app).slice(0, 3).map((g) => `${g.key} ${mem.fmtBytes(g.mem)}`).join(', '); } catch { /* ignore */ }
    addEvent(`High RAM use by programs: ${s.usedPct.toFixed(0)}%${list ? ` (top: ${list})` : ''}`, 'warn');
    const pick = await vscode.window.showWarningMessage(
      `RAM: programs are using ${s.usedPct.toFixed(0)}% of RAM (${mem.fmtBytes(s.used)}). Clearing the cache cannot fix this.${list ? ` Biggest: ${list}.` : ''}`, 'Open dashboard');
    if (pick) dashboard.show();
  }

  async function tick() {
    if (sampling) return;
    sampling = true;
    try {
      const c = readConfig();
      if (c.intervalMs !== lastIntervalMs) { restartTimers(); return; }
      const s = await provider.readStats();
      history.push(s);
      while (history.length && s.time - history[0].time > c.historyMs) history.shift();
      updateStatus(s, c);
      pushStats();
      const d = policy.decide(s);
      if (d === 'clear') clearCache(`auto, RAM incl. cache ${s.withCachePct.toFixed(0)}% ≥ ${c.threshold}%`);
      else if (d === 'warn') warnPressure(s);
      else if (helperChecked && !helperReady && c.autoEnabled && s.withCachePct >= c.threshold && !setupPromptShown) {
        setupPromptShown = true; // ask once per session
        askSetup(`RAM: RAM incl. cache is ${s.withCachePct.toFixed(0)}%. Automatic cache clearing needs a one-time setup.`);
      }
    } catch (e) {
      status.text = '$(pulse) RAM ?';
      console.error('RAM:', e);
    } finally {
      sampling = false;
    }
  }

  function restartTimers() {
    if (timer) clearInterval(timer);
    if (procTimer) clearInterval(procTimer);
    lastIntervalMs = readConfig().intervalMs;
    provider.start(lastIntervalMs);
    timer = setInterval(tick, lastIntervalMs);
    procTimer = setInterval(() => { pushProcs(); pushTop(); }, 5000);
  }

  async function onWebviewMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') { pushState(); pushStats(); pushProcs(); refreshDiskCaches(); return; }
    if (m.type !== 'action') return;
    switch (m.action) {
      case 'dropCache': return vscode.commands.executeCommand('ram.clearCacheNow');
      case 'toggleAuto': return vscode.commands.executeCommand('ram.toggleAutoClear');
      case 'setup': return vscode.commands.executeCommand('ram.setupCacheClearing');
      case 'purgePip': return vscode.commands.executeCommand('ram.purgePipCache');
      case 'clearThumbs': return vscode.commands.executeCommand('ram.clearThumbnails');
      case 'endProcess': return endProcess(Number(m.pid));
      case 'reload': return vscode.commands.executeCommand('ram.reload');
      default: return undefined;
    }
  }

  async function endProcess(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return;
    const p = (await provider.listProcesses()).find((x) => x.pid === pid);
    if (!p || !p.own || p.protected) { vscode.window.showWarningMessage(`RAM: process ${pid} cannot be ended from here.`); return; }
    const ok = await vscode.window.showWarningMessage(
      `End "${p.app}" (PID ${p.pid}, ${mem.fmtBytes(p.mem)})? Unsaved work in that program will be lost.`, { modal: true, detail: p.cmd }, 'End process');
    if (ok !== 'End process') return;
    const r = actions.endProcess(pid);
    addEvent(r.ok ? `Asked ${p.app} (PID ${pid}) to exit` : `Could not end PID ${pid}: ${r.message}`, r.ok ? 'info' : 'error');
    setTimeout(pushProcs, 1500);
  }

  async function setup() {
    if (provider.setupKind === 'elevate') {
      const go = await vscode.window.showInformationMessage(`RAM: ${provider.setupExplain}`, { modal: true }, 'Continue');
      if (go !== 'Continue') return;
      const { cmd, args } = provider.setupCommand(context.extensionPath);
      const r = await run(cmd, args, { timeoutMs: 300000 });
      helperReady = await provider.clearReady(readConfig().dropLevel);
      addEvent(helperReady ? 'Cache clearing is set up' : `Setup did not complete${r.ok ? '' : `: ${(r.stderr || r.error).trim()}`}`, helperReady ? 'info' : 'error');
      (helperReady ? vscode.window.showInformationMessage : vscode.window.showWarningMessage)(helperReady ? 'RAM: cache clearing is set up.' : 'RAM: setup was not completed.');
      return;
    }
    let cmd;
    try { cmd = provider.setupCommand(context.extensionPath); } catch (e) { vscode.window.showErrorMessage(`RAM: ${e.message}`); return; }
    const term = vscode.window.createTerminal({ name: 'RAM setup' });
    term.show();
    term.sendText(cmd, false); // typed, not run: the user reviews it and presses Enter
    const pick = await vscode.window.showInformationMessage(
      `RAM: the setup command is typed in the terminal. Review it, press Enter and enter your sudo password once. ${provider.setupExplain}`, 'I ran it');
    if (pick) {
      helperReady = await provider.clearReady(readConfig().dropLevel);
      addEvent(helperReady ? 'Cache clearing is set up' : 'Setup not detected yet', helperReady ? 'info' : 'warn');
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('ram.openDashboard', () => dashboard.show()),
    vscode.commands.registerCommand('ram.clearCacheNow', () => clearCache('manual')),
    vscode.commands.registerCommand('ram.toggleAutoClear', async () => {
      const c = vscode.workspace.getConfiguration('ram');
      const next = !c.get('autoClear.enabled', true);
      await c.update('autoClear.enabled', next, vscode.ConfigurationTarget.Global);
      addEvent(`Auto clear turned ${next ? 'on' : 'off'}`);
    }),
    vscode.commands.registerCommand('ram.setupCacheClearing', setup),
    vscode.commands.registerCommand('ram.reload', () => {
      // soft restart: clears stuck "busy" flags, restarts the sampler and timers, re-renders the views
      sampling = false; clearing = false; procsBusy = false; topBusy = false;
      try { provider.stop(); } catch { /* ignore */ }
      restartTimers();
      checkHelper();
      sidebar.reload();
      if (dashboard.visible) dashboard.show();
      tick();
      addEvent('RAM reloaded');
    }),
    vscode.commands.registerCommand('ram.purgePipCache', async () => {
      const r = await actions.purgePipCache();
      addEvent(r.ok ? `pip cache purged, ${mem.fmtBytes(r.freed)} of disk freed` : `pip cache purge failed: ${r.message}`, r.ok ? 'info' : 'error');
      refreshDiskCaches();
    }),
    vscode.commands.registerCommand('ram.clearThumbnails', async () => {
      const r = await actions.clearThumbnails();
      addEvent(r.ok ? `Thumbnails cleared, ${mem.fmtBytes(r.freed)} of disk freed` : `Clearing thumbnails failed: ${r.message}`, r.ok ? 'info' : 'error');
      refreshDiskCaches();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('ram.autoClear.dropLevel')) checkHelper();
      if (e.affectsConfiguration('ram')) { restartTimers(); pushState(); }
    }),
    { dispose: () => { if (timer) clearInterval(timer); if (procTimer) clearInterval(procTimer); provider.stop(); } },
  );

  const checkHelper = () => provider.clearReady(readConfig().dropLevel).then((r) => { helperReady = r; helperChecked = true; pushState(); }).catch(() => { helperChecked = true; });
  checkHelper();
  const helperTimer = setInterval(() => { if (!helperReady) checkHelper(); }, 60000); // notices a setup finished later
  context.subscriptions.push({ dispose: () => clearInterval(helperTimer) });
  restartTimers();
  tick();
}

function deactivate() {}

module.exports = { activate, deactivate };
