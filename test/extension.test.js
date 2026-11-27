'use strict';
/**
 * Activates the real extension against a minimal stub of the `vscode` API to catch runtime
 * errors (status bar, sampling, dashboard messages) without launching VS Code.
 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');
const vm = require('vm');

const s_side = {};
function makeStub() {
  const posted = [];
  const commands = new Map();
  const config = {};
  let onMsg = null;
  const Uri = {
    file: (p) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p }),
    joinPath: (u, ...parts) => Uri.file(path.join(u.fsPath, ...parts)),
  };
  const panel = {
    visible: true,
    webview: {
      html: '', cspSource: 'vscode-resource:',
      asWebviewUri: (u) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
      postMessage: (m) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
      onDidReceiveMessage: (cb) => { onMsg = cb; },
    },
    reveal() {}, onDidChangeViewState() {}, onDidDispose() {},
  };
  const status = { text: '', tooltip: '', show() {}, dispose() {} };
  const stub = {
    Uri,
    StatusBarAlignment: { Right: 2 }, ViewColumn: { Active: -1 }, ConfigurationTarget: { Global: 1 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    ThemeIcon: class { constructor(id) { this.id = id; } },
    MarkdownString: class { constructor(v) { this.value = v; } },
    window: {
      createStatusBarItem: (id, align, prio) => { assert.strictEqual(id, 'ram.status'); return status; },
      createWebviewPanel: (type, title) => { assert.strictEqual(title, 'RAM'); return panel; },
      showWarningMessage: () => Promise.resolve(undefined),
      showInformationMessage: () => Promise.resolve(undefined),
      showErrorMessage: () => Promise.resolve(undefined),
      setStatusBarMessage: () => ({ dispose() {} }),
      createTerminal: () => ({ show() {}, sendText() {} }),
      registerWebviewViewProvider: (id, prov) => { assert.strictEqual(id, 'ram.sidebar'); s_side.prov = prov; return { dispose() {} }; },
    },
    workspace: {
      workspaceFolders: [{ uri: Uri.file(process.cwd()) }],
      getConfiguration: () => ({ get: (k, d) => (k in config ? config[k] : d), update: (k, v) => { config[k] = v; return Promise.resolve(); } }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: (id, ...a) => Promise.resolve(commands.get(id) && commands.get(id)(...a)),
    },
  };
  return { stub, posted, commands, status, panel, send: (m) => onMsg(m) };
}

test('extension activates, samples RAM and feeds the dashboard', async () => {
  const s = makeStub();
  const origLoad = Module._load;
  Module._load = function (req, ...rest) { return req === 'vscode' ? s.stub : origLoad.call(this, req, ...rest); };
  const subs = [];
  const root = path.join(__dirname, '..');
  try {
    const ext = require('../src/extension');
    ext.activate({ subscriptions: subs, extensionPath: root, extensionUri: s.stub.Uri.file(root) });
    await new Promise((r) => setTimeout(r, 200));
    assert.match(s.status.text, /^\$\(pulse\) RAM \d+%/);
    const pkg = require('../package.json');
    for (const c of pkg.contributes.commands) assert.ok(s.commands.has(c.command), `command ${c.command} registered`);
    await s.commands.get('ram.openDashboard')();
    const html = s.panel.webview.html;
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /<img src="vscode-resource:[^"]+logo\.png"/);
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => new vm.Script(script), 'page script is valid JavaScript');
    s.send({ type: 'ready' });
    await new Promise((r) => setTimeout(r, 1500));
    const types = new Set(s.posted.map((m) => m.type));
    assert.ok(types.has('state') && types.has('stats') && types.has('procs'), [...types].join(','));
    const procs = s.posted.filter((m) => m.type === 'procs').pop();
    assert.ok(procs.procs.length > 0 && procs.byApp.length > 0 && procs.byFolder.length > 0);
    assert.ok(procs.procs.every((p) => typeof p.folder === 'string'));
    const state = s.posted.filter((m) => m.type === 'state').pop();
    assert.strictEqual(state.os, 'Linux');
    assert.ok(Array.isArray(state.diskCaches));
  } finally {
    Module._load = origLoad;
    for (const d of subs) d.dispose && d.dispose();
  }
});

test('sidebar view renders and receives stats', async () => {
  assert.ok(s_side.prov, 'sidebar provider registered');
  const posted = []; let onMsg;
  const view = { visible: true, webview: { options: {}, html: '', cspSource: 'x:', postMessage: (m) => { posted.push(m); return Promise.resolve(true); }, onDidReceiveMessage: (cb) => { onMsg = cb; } }, onDidDispose() {}, onDidChangeVisibility() {} };
  s_side.prov.resolveWebviewView(view);
  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(view.webview.html)[1];
  assert.doesNotThrow(() => new vm.Script(script));
  s_side.prov.post({ type: 'stats', stats: { usedPct: 1 } });
  assert.ok(posted.some((m) => m.type === 'stats'));
});
