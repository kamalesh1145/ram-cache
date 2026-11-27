'use strict';
const vscode = require('vscode');
const crypto = require('crypto');

/** Compact RAM view in the Activity Bar sidebar. */
class SidebarView {
  constructor(context, onMessage) { this.context = context; this.onMessage = onMessage; this.view = null; this.last = {}; }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    const nonce = crypto.randomBytes(16).toString('base64');
    view.webview.html = html(nonce, view.webview.cspSource);
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidDispose(() => { this.view = null; });
    view.onDidChangeVisibility(() => { if (view.visible) for (const m of Object.values(this.last)) view.webview.postMessage(m); });
  }

  get visible() { return !!(this.view && this.view.visible); }

  post(msg) { this.last[msg.type] = msg; if (this.view) this.view.webview.postMessage(msg); }

  /** Re-creates the page (new script instance); it asks for fresh data with its 'ready' message. */
  reload() {
    this.last = {};
    if (this.view) this.view.webview.html = html(crypto.randomBytes(16).toString('base64'), this.view.webview.cspSource);
  }
}

function html(nonce, csp) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
 :root{--red:#e5534b;--yellow:#e3b341;--green:#3fb950;--orange:#e0823d;--muted:var(--vscode-descriptionForeground,#8b949e);--line:var(--vscode-widget-border,var(--vscode-editorWidget-border,#3c3c3c))}
 body{font-family:var(--vscode-font-family);font-size:12px;color:var(--vscode-foreground);padding:4px 10px 14px;margin:0}
 .donut{position:relative;width:124px;height:124px;margin:4px auto 8px}
 .donut svg{width:100%;height:100%;transform:rotate(-90deg)}
 .donut circle{fill:none;stroke-width:15}
 .donut .center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
 .donut .pct{font-size:26px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
 .donut .lbl{font-size:10px;color:var(--muted);margin-top:4px}
 .row{display:flex;justify-content:space-between;align-items:center;margin:5px 0;font-size:12px;font-variant-numeric:tabular-nums}
 .row.total{color:var(--muted)}
 .dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;vertical-align:-1px}
 .btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;box-sizing:border-box;margin-top:8px;padding:6px 8px;border-radius:5px;font:inherit;font-size:12px;cursor:pointer}
 .btn svg{width:15px;height:15px;flex:none}
 .primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:1px solid transparent}
 .primary:hover{background:var(--vscode-button-hoverBackground)}
 .outline{background:transparent;color:var(--vscode-foreground);border:1px solid var(--vscode-focusBorder,#0e7ad3)}
 .outline:hover{background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,.06))}
 .toggle{display:flex;justify-content:space-between;align-items:center;margin-top:8px;padding:6px 8px;border-radius:5px;background:var(--vscode-input-background,rgba(255,255,255,.04));font-size:12px;cursor:pointer;user-select:none}
 .switch{position:relative;width:44px;height:20px;border-radius:10px;background:#555;transition:background .15s;flex:none}
 .switch.on{background:var(--green)}
 .switch .knob{position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:#fff;transition:left .15s}
 .switch.on .knob{left:27px}
 .switch .txt{position:absolute;top:0;line-height:20px;font-size:9.5px;font-weight:700;color:#fff}
 .switch.on .txt{left:8px}.switch:not(.on) .txt{right:7px}
 h4{margin:14px 0 5px;font-weight:500;font-size:12px;color:var(--muted)}
 .top{margin:0 0 5px}
 .top .name{display:flex;justify-content:space-between;gap:8px;font-size:12px;font-variant-numeric:tabular-nums}
 .top .name span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .top .track{height:3px;border-radius:2px;background:var(--line);margin-top:3px}
 .top .fill{height:3px;border-radius:2px}
 .note{color:var(--muted);font-size:11px;margin-top:6px}
 .hidden{display:none}
 body{position:relative}
 .bar{position:absolute;top:2px;left:4px;display:flex;align-items:flex-start;gap:4px;max-width:calc(100% - 8px);z-index:2}
 .icon{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--vscode-icon-foreground,var(--vscode-foreground));cursor:pointer}
 .icon:hover{background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,.08))}
 .icon svg{width:15px;height:15px}
 .icon.spin svg{animation:spin .8s linear infinite}
 @keyframes spin{to{transform:rotate(360deg)}}
 .bar .hint{font-size:10.5px;color:var(--muted);margin-top:2px;max-width:110px;line-height:1.25}
 .bar .hint.err{color:var(--vscode-errorForeground,#f48771)}
</style></head><body>
<div class="bar"><span class="hint" id="hint"></span></div>
<div class="donut">
 <svg viewBox="0 0 120 120" aria-hidden="true">
  <circle cx="60" cy="60" r="50" stroke="var(--line)"/>
  <circle id="aU" cx="60" cy="60" r="50" stroke="var(--red)" stroke-dasharray="0 315"/>
  <circle id="aC" cx="60" cy="60" r="50" stroke="var(--yellow)" stroke-dasharray="0 315"/>
  <circle id="aF" cx="60" cy="60" r="50" stroke="var(--green)" stroke-dasharray="0 315"/>
 </svg>
 <div class="center"><div class="pct" id="pct">–</div><div class="lbl">used by programs</div></div>
</div>
<div class="row"><span><span class="dot" style="background:var(--red)"></span>Used</span><span id="u">–</span></div>
<div class="row"><span><span class="dot" style="background:var(--yellow)"></span>Cache</span><span id="c">–</span></div>
<div class="row"><span><span class="dot" style="background:var(--green)"></span>Free</span><span id="f">–</span></div>
<div class="row total"><span>Total</span><span id="t">–</span></div>
<button class="btn primary" id="clear" title="Empties the OS file cache. Running programs keep their memory.">
 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 3.5l6 6"/><path d="M17.5 6.5L11 13"/><path d="M11 13l-5.5 1.5L3 21l6.5-2.5L11 13z"/><path d="M6 17l2 2"/><path d="M4 5l.6 1.4L6 7l-1.4.6L4 9l-.6-1.4L2 7l1.4-.6z"/><path d="M9 2.5l.4.9.9.4-.9.4-.4.9-.4-.9-.9-.4.9-.4z"/></svg>
 <span>Clear RAM cache now</span></button>
<button class="btn outline" id="open">
 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg>
 <span>Open dashboard</span></button>
<div class="toggle" id="auto" role="switch" aria-checked="false" tabindex="0"><span id="autoTxt">Auto clear</span><span class="switch" id="sw"><span class="txt" id="swTxt">OFF</span><span class="knob"></span></span></div>
<button class="btn outline hidden" id="setup">Set up cache clearing (one time)</button>
<h4>Top memory users</h4><div id="top" class="note">Loading…</div>
<div class="note" id="info"></div>
<script nonce="${nonce}">
const vs=acquireVsCodeApi(), $=(i)=>document.getElementById(i);
const gb=(b)=>(b/1024**3).toFixed(1)+' GB', esc=(s)=>String(s).replace(/[&<>"']/g,(c)=>'&#'+c.charCodeAt(0)+';');
const C=2*Math.PI*50, GAP=1.5, BAR=['var(--red)','var(--yellow)','var(--yellow)','var(--green)','var(--red)','var(--orange)','var(--green)','var(--red)'];
function arc(id,startPct,pct){const len=Math.max(0,pct/100*C-(pct>0.5?GAP:0));const el=$(id);
 el.setAttribute('stroke-dasharray',len+' '+(C-len));el.setAttribute('stroke-dashoffset',String(-startPct/100*C));}
let total=0;
$('open').onclick=()=>vs.postMessage({type:'action',action:'openDashboard'});
$('clear').onclick=()=>vs.postMessage({type:'action',action:'dropCache'});
const toggle=()=>vs.postMessage({type:'action',action:'toggleAuto'});
$('auto').onclick=toggle;$('auto').onkeydown=(e)=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();toggle();}};
$('setup').onclick=()=>vs.postMessage({type:'action',action:'setup'});
let lastStats=Date.now();
setInterval(()=>{if(Date.now()-lastStats>20000){$('hint').className='hint err';$('hint').textContent='No update for 20 s. Press ↻ at the top right of this panel.';}},5000);
addEventListener('message',(e)=>{const m=e.data;
 if(m.type==='stats'){lastStats=Date.now();if($('hint').textContent.startsWith('No update'))$('hint').textContent='';const s=m.stats;total=s.total||total;const cachePct=Math.max(0,s.withCachePct-s.usedPct);
  $('pct').textContent=s.usedPct.toFixed(0)+'%';
  arc('aU',0,s.usedPct);arc('aC',s.usedPct,cachePct);arc('aF',s.usedPct+cachePct,Math.max(0,100-s.usedPct-cachePct));
  $('u').textContent=gb(s.used)+' ('+s.usedPct.toFixed(0)+'%)';$('c').textContent=gb(s.cache)+' ('+s.cachePct.toFixed(0)+'%)';
  $('f').textContent=gb(s.free)+' ('+s.freePct.toFixed(0)+'%)';$('t').textContent=gb(s.total);}
 else if(m.type==='state'){const on=!!m.autoEnabled;
  $('autoTxt').textContent=on?'Auto clear at '+Number(m.threshold)+'%':'Auto clear';
  $('sw').classList.toggle('on',on);$('swTxt').textContent=on?'ON':'OFF';$('auto').setAttribute('aria-checked',String(on));
  $('setup').classList.toggle('hidden',!!m.helperReady);$('info').textContent=m.helperReady?'':'Cache clearing needs the one-time setup.';}
 else if(m.type==='top'){const max=Math.max(1,...m.items.map((g)=>g.mem));
  $('top').className='';
  $('top').innerHTML=m.items.map((g,i)=>'<div class="top"><div class="name"><span title="'+esc(g.key)+'">'+esc(g.key)+'</span><span>'+gb(g.mem)+'</span></div>'+
   '<div class="track"><div class="fill" style="width:'+Math.max(2,g.mem/max*100).toFixed(1)+'%;background:'+BAR[i%BAR.length]+'"></div></div></div>').join('');}
});
vs.postMessage({type:'ready'});
</script></body></html>`;
}

module.exports = { SidebarView };
