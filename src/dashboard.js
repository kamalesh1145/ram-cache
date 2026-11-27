'use strict';
const vscode = require('vscode');
const crypto = require('crypto');

/** Single dashboard panel. `onMessage(msg)` receives button clicks from the page. */
class Dashboard {
  constructor(context, onMessage, onVisible) {
    this.context = context;
    this.onMessage = onMessage;
    this.onVisible = onVisible;
    this.panel = null;
  }

  get visible() { return !!(this.panel && this.panel.visible); }

  show() {
    if (this.panel) { this.panel.reveal(); return; }
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('ram.dashboard', 'RAM', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media],
    });
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    const logo = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(media, 'logo.png'));
    this.panel.webview.html = html(crypto.randomBytes(16).toString('base64'), this.panel.webview.cspSource, String(logo));
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.context.subscriptions);
    this.panel.onDidChangeViewState(() => { if (this.panel && this.panel.visible) this.onVisible(); });
    this.panel.onDidDispose(() => { this.panel = null; });
    this.onVisible();
  }

  post(msg) { if (this.panel) this.panel.webview.postMessage(msg); }
}

function html(nonce, cspSource, logoUri) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource}; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>RAM</title>
<style>
  :root { --used: #e5534b; --cache: #d4a72c; --free: #3fb950; --line: var(--vscode-editorWidget-border, #555); }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 16px; }
  h2 { font-size: 1.05em; margin: 22px 0 8px; font-weight: 600; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .card { border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; }
  .card .v { font-size: 1.6em; font-weight: 600; font-variant-numeric: tabular-nums; }
  .card .l { opacity: .75; font-size: .9em; }
  .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; }
  .bar { display: flex; height: 14px; border-radius: 4px; overflow: hidden; margin: 12px 0 4px; border: 1px solid var(--line); }
  .bar div { height: 100%; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 12px; border-radius: 3px; cursor: pointer; font: inherit; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.small { padding: 2px 8px; font-size: .9em; }
  button:disabled { opacity: .5; cursor: default; }
  .note { opacity: .75; font-size: .9em; }
  .warn { color: var(--vscode-editorWarning-foreground); }
  svg { width: 100%; height: 220px; display: block; border: 1px solid var(--line); border-radius: 6px; }
  .tabs { display: flex; gap: 4px; margin-top: 8px; }
  .tabs button { background: transparent; color: var(--vscode-foreground); border-bottom: 2px solid transparent; border-radius: 0; }
  .tabs button.on { border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  th { font-weight: 600; opacity: .8; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  td.cmd { max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .8; }
  .mbar { height: 6px; background: var(--used); border-radius: 3px; min-width: 2px; }
  .log { font-family: var(--vscode-editor-font-family); font-size: .9em; white-space: pre-wrap; opacity: .85; }
  header { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  header img { width: 48px; height: 48px; border-radius: 10px; background: #fff; }
  header h1 { font-size: 1.4em; margin: 0; }
  header .sub { opacity: .75; }
</style></head>
<body>
  <header><img src="${logoUri}" alt=""><div><h1>RAM</h1><div class="sub" id="host"></div></div></header>
  <div class="cards">
    <div class="card"><div class="l"><span class="dot" style="background:var(--used)"></span>Used by programs</div><div class="v" id="used">–</div><div class="l" id="usedGb"></div></div>
    <div class="card"><div class="l"><span class="dot" style="background:var(--cache)"></span>Cache (reclaimable)</div><div class="v" id="cache">–</div><div class="l" id="cacheGb"></div></div>
    <div class="card"><div class="l"><span class="dot" style="background:var(--free)"></span>Free</div><div class="v" id="free">–</div><div class="l" id="freeGb"></div></div>
    <div class="card"><div class="l">Used incl. cache</div><div class="v" id="withCache">–</div><div class="l" id="totalGb"></div></div>
  </div>
  <div class="bar"><div id="bUsed" style="background:var(--used)"></div><div id="bCache" style="background:var(--cache)"></div><div id="bFree" style="background:var(--free)"></div></div>
  <div class="note" id="swap"></div>

  <div class="row">
    <button id="dropCache">Clear RAM cache now</button>
    <button class="secondary" id="toggleAuto">Auto clear: –</button>
    <button class="secondary" id="setup" style="display:none">Set up cache clearing (one time)</button>
    <span class="note" id="autoInfo"></span>
  </div>

  <h2>RAM over time</h2>
  <svg id="chart" viewBox="0 0 1000 220" preserveAspectRatio="none" role="img" aria-label="RAM usage over time"></svg>
  <div class="note" id="chartNote"></div>

  <h2>What is using memory</h2>
  <div class="tabs">
    <button class="on" data-tab="procs">Processes</button>
    <button data-tab="apps">By application</button>
    <button data-tab="folders">By folder</button>
  </div>
  <div id="table"></div>
  <div class="note" id="procNote">Per-process memory counts shared pages in every process that uses them, so totals are approximate.</div>

  <h2>Disk caches (these free disk space, not RAM)</h2>
  <table id="disk"></table>

  <h2>Activity</h2>
  <div class="log" id="log">No actions yet.</div>

<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const gb = (b) => (b / 1024 ** 3).toFixed(1) + ' GB';
const fmt = (b) => b >= 1024 ** 3 ? gb(b) : (b / 1024 ** 2).toFixed(0) + ' MB';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let tab = 'procs', procData = null, state = {};

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  tab = b.dataset.tab;
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  renderTable();
}));
$('dropCache').addEventListener('click', () => vscode.postMessage({ type: 'action', action: 'dropCache' }));
$('toggleAuto').addEventListener('click', () => vscode.postMessage({ type: 'action', action: 'toggleAuto' }));
$('setup').addEventListener('click', () => vscode.postMessage({ type: 'action', action: 'setup' }));
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-action]');
  if (!t || t.id) return;
  vscode.postMessage({ type: 'action', action: t.dataset.action, pid: Number(t.dataset.pid) || undefined });
});

function renderStats(s) {
  $('used').textContent = s.usedPct.toFixed(0) + '%'; $('usedGb').textContent = gb(s.used);
  $('cache').textContent = s.cachePct.toFixed(0) + '%'; $('cacheGb').textContent = gb(s.cache);
  $('free').textContent = s.freePct.toFixed(0) + '%'; $('freeGb').textContent = gb(s.free);
  $('withCache').textContent = s.withCachePct.toFixed(0) + '%'; $('totalGb').textContent = 'of ' + gb(s.total) + ' · available ' + gb(s.available);
  $('bUsed').style.width = s.usedPct + '%';
  $('bCache').style.width = Math.max(0, s.withCachePct - s.usedPct) + '%';
  $('bFree').style.width = s.freePct + '%';
  $('swap').textContent = s.swapTotal ? 'Swap: ' + gb(s.swapUsed) + ' of ' + gb(s.swapTotal) + ' used' : '';
}

function renderChart(hist, threshold, events) {
  const svg = $('chart'); const W = 1000, H = 220;
  if (!hist.length) { svg.innerHTML = ''; return; }
  const t0 = hist[0].time, t1 = Math.max(hist[hist.length - 1].time, t0 + 1);
  const x = (t) => ((t - t0) / (t1 - t0)) * W, y = (p) => H - (p / 100) * H;
  const area = (top, bottom) => {
    const up = hist.map((s) => x(s.time).toFixed(1) + ',' + y(top(s)).toFixed(1));
    const down = hist.slice().reverse().map((s) => x(s.time).toFixed(1) + ',' + y(bottom(s)).toFixed(1));
    return up.concat(down).join(' ');
  };
  let g = '';
  for (const p of [25, 50, 75]) g += '<line x1="0" x2="' + W + '" y1="' + y(p) + '" y2="' + y(p) + '" stroke="currentColor" stroke-opacity=".12"/>';
  g += '<polygon fill="var(--free)" fill-opacity=".25" points="' + area(() => 100, (s) => s.withCachePct) + '"/>';
  g += '<polygon fill="var(--cache)" fill-opacity=".55" points="' + area((s) => s.withCachePct, (s) => s.usedPct) + '"/>';
  g += '<polygon fill="var(--used)" fill-opacity=".85" points="' + area((s) => s.usedPct, () => 0) + '"/>';
  if (threshold) g += '<line x1="0" x2="' + W + '" y1="' + y(threshold) + '" y2="' + y(threshold) + '" stroke="var(--used)" stroke-dasharray="6 4" stroke-width="1.5"/>';
  for (const e of events || []) if (e.kind === 'clear' && e.time >= t0) g += '<line x1="' + x(e.time) + '" x2="' + x(e.time) + '" y1="0" y2="' + H + '" stroke="currentColor" stroke-opacity=".6" stroke-dasharray="2 3"/>';
  svg.innerHTML = g;
  const mins = Math.round((t1 - t0) / 60000);
  $('chartNote').textContent = 'Last ' + (mins || '<1') + ' min · red = used by programs · yellow = cache · green = free' + (threshold ? ' · dashed line = auto-clear threshold (' + threshold + '% incl. cache)' : '') + ' · vertical dotted lines = cache cleared';
}

function bar(mem, max) { return '<div class="mbar" style="width:' + Math.max(1, (100 * mem) / max).toFixed(1) + '%"></div>'; }

function renderTable() {
  const el = $('table');
  if (!procData) { el.innerHTML = '<div class="note">Loading…</div>'; return; }
  if (tab === 'procs') {
    const rows = procData.procs.slice(0, 40); const max = rows.length ? rows[0].mem : 1;
    el.innerHTML = '<table><tr><th>Application</th><th class="num">Memory</th><th style="width:18%"></th><th class="num">PID</th><th>User</th><th>Folder</th><th>Command</th><th></th></tr>' +
      rows.map((p) => '<tr><td>' + esc(p.app) + '</td><td class="num">' + fmt(p.mem) + '</td><td>' + bar(p.mem, max) + '</td><td class="num">' + p.pid + '</td><td>' + esc(p.user) + '</td><td>' + esc(p.folder) + '</td><td class="cmd" title="' + esc(p.cmd) + '">' + esc(p.cmd) + '</td><td>' +
        (p.own && !p.protected ? '<button class="small secondary" data-action="endProcess" data-pid="' + p.pid + '">End</button>' : '') + '</td></tr>').join('') + '</table>';
  } else {
    const list = tab === 'apps' ? procData.byApp : procData.byFolder; const max = list.length ? list[0].mem : 1;
    el.innerHTML = '<table><tr><th>' + (tab === 'apps' ? 'Application' : 'Folder (' + esc(procData.folderNote || 'working folder') + ')') + '</th><th class="num">Memory</th><th style="width:30%"></th><th class="num">Processes</th></tr>' +
      list.slice(0, 30).map((g) => '<tr><td>' + esc(g.key) + '</td><td class="num">' + fmt(g.mem) + '</td><td>' + bar(g.mem, max) + '</td><td class="num">' + g.count + '</td></tr>').join('') + '</table>';
  }
}

function renderState(s) {
  state = s;
  $('host').textContent = (s.os || '') + ' · ' + (s.host || '') + ' · cache = ' + (s.cacheName || 'file cache');
  $('toggleAuto').textContent = 'Auto clear: ' + (s.autoEnabled ? 'ON' : 'OFF');
  $('setup').style.display = s.helperReady ? 'none' : '';
  $('autoInfo').innerHTML = s.helperReady
    ? 'Clears the cache automatically when RAM incl. cache ≥ ' + Number(s.threshold) + '%. Programs are never stopped.'
    : '<span class="warn">Cache clearing needs a one-time setup (administrator password once).</span>';
  const act = { pip: 'purgePip', thumbs: 'clearThumbs' };
  $('disk').innerHTML = '<tr><th>Cache</th><th>Folder</th><th class="num">Size</th><th></th></tr>' + (s.diskCaches || []).map((f) =>
    '<tr><td>' + esc(f.label) + '</td><td class="cmd" title="' + esc(f.dir) + '">' + esc(f.dir) + '</td><td class="num">' + fmt(f.bytes) + '</td><td>' +
    (act[f.id] ? '<button class="small secondary" data-action="' + act[f.id] + '"' + (f.bytes ? '' : ' disabled') + '>Clear</button>' : '') + '</td></tr>').join('');
  $('log').textContent = (s.events || []).slice().reverse().map((e) => new Date(e.time).toLocaleTimeString() + '  ' + e.text).join('\\n') || 'No actions yet.';
}

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (m.type === 'stats') { renderStats(m.stats); renderChart(m.history, state.autoEnabled ? state.threshold : null, state.events); }
  else if (m.type === 'procs') { procData = m; renderTable(); }
  else if (m.type === 'state') { renderState(m); }
});
vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

module.exports = { Dashboard };
