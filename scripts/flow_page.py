#!/usr/bin/env python3
"""Shared renderer for the CareNest screen-flow pages (admin + user roles)."""
import html as _html
import json

TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="claude:viewport-fit-sides" content="cover">
<title>__TITLE__</title>
<meta name="claude:search" content="__META__">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Inter:wght@400;500;600;700;800&family=Space+Mono:wght@400;700&display=swap">
<style>
:root{
  --bg:#f3f4f6; --panel:#ffffff; --ink:#12151a; --muted:#5a6470; --line:#c7ccd4;
  --accent:#1d4ed8; --accent-ink:#ffffff; --edge:#8b94a1; --shadow:rgba(18,21,26,.16);
  --home:#ffd027; --home-ink:#12151a;
  __DOMAIN_CSS_LIGHT__
  
  
  --on-dark-chip:#ffffff;
  color-scheme:light;
}
@media (prefers-color-scheme: dark){
  :root:not([data-theme="light"]){
    --bg:#0e1114; --panel:#161a1f; --ink:#eef0f3; --muted:#9aa4b0; --line:#333a44;
    --accent:#7aa2ff; --accent-ink:#0b1020; --edge:#5f6a78; --shadow:rgba(0,0,0,.55);
    --home:#ffd027; --home-ink:#12151a;
    __DOMAIN_CSS_DARK__
    
    
    color-scheme:dark;
  }
}
:root[data-theme="dark"]{
  --bg:#0e1114; --panel:#161a1f; --ink:#eef0f3; --muted:#9aa4b0; --line:#333a44;
  --accent:#7aa2ff; --accent-ink:#0b1020; --edge:#5f6a78; --shadow:rgba(0,0,0,.55);
  --home:#ffd027; --home-ink:#12151a;
  __DOMAIN_CSS_DARK__
  
  
  color-scheme:dark;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.45;
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));}
h1,h2,h3{font-family:"Bricolage Grotesque",Inter,sans-serif;text-wrap:balance;margin:0}
.mono{font-family:"Space Mono",ui-monospace,monospace}
header{position:sticky;top:env(safe-area-inset-top,0px);z-index:20;background:var(--bg);border-bottom:2px solid var(--ink);
  display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;padding-block:14px}
.brand{display:flex;align-items:baseline;gap:10px;min-width:0}
.brand h1{font-size:22px;font-weight:800;letter-spacing:-.02em}
.brand .count{font-family:"Space Mono",monospace;font-size:11px;font-weight:700;color:var(--muted)}
.tools{display:flex;gap:8px;align-items:center;margin-left:auto;flex-wrap:wrap}
input[type=search]{font:inherit;font-size:13px;padding:8px 12px;border:2px solid var(--ink);background:var(--panel);color:var(--ink);min-width:min(240px,60vw)}
input[type=search]:focus{outline:2px solid var(--accent);outline-offset:1px}
button.tool{font:600 12px Inter,sans-serif;padding:8px 12px;border:2px solid var(--ink);background:var(--panel);color:var(--ink);cursor:pointer}
button.tool:hover{background:var(--ink);color:var(--panel)}
button.tool[aria-pressed=true]{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
.layout{display:grid;grid-template-columns:200px minmax(0,1fr);gap:18px;padding-block:18px 60px;align-items:start}
@media (max-width:820px){.layout{grid-template-columns:minmax(0,1fr)}}
nav.rail{position:sticky;top:78px;display:flex;flex-direction:column;gap:4px}
@media (max-width:820px){nav.rail{position:static;flex-direction:row;overflow-x:auto;padding-bottom:4px;scroll-snap-type:x proximity}}
nav.rail button{display:flex;align-items:center;gap:8px;font:600 12px Inter,sans-serif;padding:7px 9px;border:0;background:transparent;color:var(--ink);cursor:pointer;text-align:left;white-space:nowrap}
nav.rail button:hover{background:var(--panel)}
nav.rail button[aria-pressed=true]{background:var(--ink);color:var(--panel)}
nav.rail .dot{width:10px;height:10px;border:1px solid var(--ink);flex:none}
nav.rail .n{margin-left:auto;font-family:"Space Mono",monospace;font-size:10px;color:var(--muted)}
nav.rail button[aria-pressed=true] .n{color:var(--panel)}
.canvas-wrap{min-width:0;overflow-x:auto;padding-bottom:12px;border:2px solid var(--line);background:
  radial-gradient(circle, var(--line) 1px, transparent 1.2px) 0 0/22px 22px, var(--panel)}
.canvas{position:relative;display:flex;gap:34px;padding:28px 26px 40px;width:max-content;min-width:100%}
svg.wires{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
svg.wires path{fill:none;stroke:var(--edge);stroke-width:1.6;opacity:.55}
svg.wires path.hot{stroke:var(--accent);stroke-width:2.6;opacity:1}
svg.wires path.dim{opacity:.12}
.col{display:flex;flex-direction:column;gap:18px;width:238px;flex:none}
.col-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border:2px solid var(--ink);background:var(--panel);font:700 11px "Space Mono",monospace;letter-spacing:.06em;text-transform:uppercase;position:relative;z-index:2}
.col-head .dot{width:12px;height:12px;border:1px solid var(--ink);flex:none}
.col-head .n{margin-left:auto;color:var(--muted)}
.col-head.home{background:var(--home);color:var(--home-ink)}
.card{position:relative;z-index:2;display:flex;flex-direction:column;gap:8px;padding:10px;border:2px solid var(--ink);background:var(--panel);box-shadow:4px 4px 0 var(--shadow);cursor:pointer;text-align:left;font:inherit;color:inherit;width:100%;transition:transform .08s ease}
.card:hover{transform:translate(-1px,-1px)}
.card:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.card.selected{outline:3px solid var(--accent);outline-offset:2px}
.card .thumbwrap{position:relative;display:block}
.card .thumb{display:block;width:100%;height:auto;border:1px solid var(--line);background:#000}
.card .thumb.crop{aspect-ratio:1080/2400;object-fit:cover;object-position:top}
.card .fulltag{position:absolute;right:6px;top:6px;font:700 8.5px "Space Mono",monospace;letter-spacing:.05em;padding:3px 5px;border:1px solid var(--ink);background:var(--panel);color:var(--ink);pointer-events:none}
.card .meta{display:flex;align-items:flex-start;gap:6px}
.card .bar{width:8px;align-self:stretch;flex:none;border:1px solid var(--ink)}
.card h3{font-size:13px;font-weight:700;line-height:1.2;letter-spacing:-.01em}
.card p{margin:2px 0 0;font-size:10.5px;color:var(--muted);line-height:1.3}
.card .tag{font:700 8.5px "Space Mono",monospace;letter-spacing:.06em;padding:2px 4px;border:1px solid var(--ink);background:var(--panel);color:var(--ink);white-space:nowrap}
.card.sub{margin-left:18px;width:calc(100% - 18px)}
.card.sub::before{content:"";position:absolute;left:-19px;top:22px;width:18px;height:2px;background:var(--edge)}
.card.dim,.col.dim .card{opacity:.22}
.col-head.dim{opacity:.35}
.card .num{font:700 9px "Space Mono",monospace;color:var(--muted)}
.empty{padding:28px;color:var(--muted);font-size:13px}
.drawer{position:fixed;top:0;right:0;bottom:0;width:min(420px,92vw);background:var(--panel);border-left:2px solid var(--ink);z-index:40;display:none;flex-direction:column;box-shadow:-8px 0 0 var(--shadow)}
.drawer.open{display:flex}
.drawer .dhead{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:2px solid var(--ink);background:var(--bg)}
.drawer .dhead strong{font-family:"Bricolage Grotesque",sans-serif;font-size:16px}
.drawer .close{margin-left:auto;font:700 11px "Space Mono",monospace;border:2px solid var(--ink);background:var(--panel);color:var(--ink);padding:6px 8px;cursor:pointer}
.drawer .dbody{overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.drawer .dbody img{width:100%;border:2px solid var(--ink);background:#000}
.drawer .shots{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:4px}
.drawer .shots button{flex:0 0 76%;scroll-snap-align:start;border:2px solid var(--ink);padding:0;background:#000;cursor:zoom-in}
.drawer .shots img{border:0;display:block}
.drawer .kicker{font:700 10px "Space Mono",monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.drawer .full button{padding:0;border:0;background:none;cursor:zoom-in;display:block;width:100%}
.drawer .full img{border:2px solid var(--ink);background:#000;display:block}
.drawer h2{font-size:20px;font-weight:800;letter-spacing:-.02em}
.drawer .sub{color:var(--muted);font-size:12.5px}
.drawer .links{display:flex;flex-direction:column;gap:6px}
.drawer .links button{display:flex;gap:8px;align-items:center;border:2px solid var(--ink);background:var(--panel);color:var(--ink);padding:8px 10px;font:600 12px Inter,sans-serif;cursor:pointer;text-align:left}
.drawer .links button:hover{background:var(--bg)}
.drawer .links .arrow{font-family:"Space Mono",monospace;color:var(--muted)}
.lightbox{position:fixed;inset:0;background:rgba(6,8,12,.92);z-index:60;display:none;align-items:center;justify-content:center;padding:20px;cursor:zoom-out}
.lightbox.open{display:flex}
.lightbox img{max-height:100%;max-width:100%;border:2px solid #fff}
.lightbox .hint{position:absolute;top:14px;left:50%;transform:translateX(-50%);color:#fff;font:700 11px "Space Mono",monospace;letter-spacing:.06em}
table.list{width:100%;border-collapse:collapse;background:var(--panel);font-size:12px}
table.list th,table.list td{border:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}
table.list th{font:700 10px "Space Mono",monospace;letter-spacing:.06em;text-transform:uppercase;background:var(--bg)}
.table-wrap{overflow-x:auto;display:none}
.table-wrap.open{display:block}
.canvas-wrap.hidden{display:none}
.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:11px;color:var(--muted);padding-top:10px}
.legend span{display:flex;align-items:center;gap:6px}
.legend i{width:10px;height:10px;border:1px solid var(--ink);display:inline-block}
footer{margin-top:22px;font-size:11px;color:var(--muted);border-top:1px solid var(--line);padding-top:12px}
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>__TITLE__</h1>
    <span class="count" id="count"></span>
  </div>
  <div class="tools">
    <input type="search" id="search" placeholder="Search screens…" aria-label="Search screens">
    <button class="tool" id="viewBtn" aria-pressed="false">List view</button>
    <button class="tool" id="themeBtn" title="Toggle theme">Theme</button>
  </div>
</header>
<div class="layout">
  <nav class="rail" id="rail" aria-label="Domains"></nav>
  <main style="min-width:0">
    <div class="canvas-wrap" id="canvasWrap">
      <div class="canvas" id="canvas">
        <svg class="wires" id="wires" aria-hidden="true"></svg>
      </div>
      <div class="legend" id="legend"></div>
    </div>
    <div class="table-wrap" id="tableWrap"></div>
    <footer>__FOOTER__</footer>
  </main>
</div>
<aside class="drawer" id="drawer" aria-label="Screen details"></aside>
<div class="lightbox" id="lightbox"><span class="hint">CLICK OR ESC TO CLOSE</span><img id="lightboxImg" alt=""></div>
<script>
const FLOW = __FLOW_JSON__;
const SHOTS = __SHOTS_JSON__;
const FULLS = __FULLS_JSON__;
const SCROLLS = __SCROLLS_JSON__;
const domainTitle = Object.fromEntries(FLOW.domains.map(d => [d.id, d.title]));
const nodeById = Object.fromEntries(FLOW.nodes.map(n => [n.id, n]));
const childrenOf = {};
FLOW.edges.forEach(e => { (childrenOf[e.from] = childrenOf[e.from] || []).push(e.to); });
const domainColor = id => id === 'home' ? 'var(--home)' : `var(--d-${id})`;
let activeDomain = 'all';
let selectedId = null;

const canvas = document.getElementById('canvas');
const wires = document.getElementById('wires');
const rail = document.getElementById('rail');
const countEl = document.getElementById('count');
const search = document.getElementById('search');
const drawer = document.getElementById('drawer');
const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightboxImg');
const tableWrap = document.getElementById('tableWrap');
const canvasWrap = document.getElementById('canvasWrap');
const viewBtn = document.getElementById('viewBtn');
const themeBtn = document.getElementById('themeBtn');

function el(tag, cls, text){ const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function buildRail(){
  const counts = {};
  FLOW.nodes.forEach(n => { counts[n.domain] = (counts[n.domain] || 0) + 1; });
  const mk = (id, label, n) => {
    const b = el('button'); b.type = 'button'; b.dataset.domain = id;
    b.setAttribute('aria-pressed', id === activeDomain ? 'true' : 'false');
    if (id !== 'all') { const d = el('span','dot'); d.style.background = domainColor(id); b.appendChild(d); }
    b.appendChild(el('span', '', label));
    b.appendChild(el('span', 'n', String(n)));
    b.addEventListener('click', () => { activeDomain = id; render(); });
    return b;
  };
  rail.appendChild(mk('all', 'All screens', FLOW.nodes.length));
  FLOW.domains.forEach(d => { if (counts[d.id]) rail.appendChild(mk(d.id, d.title, counts[d.id])); });
}

function buildCanvas(){
  const wrap = canvasWrap;
  // Remove previous columns (keep svg)
  [...canvas.querySelectorAll('.col')].forEach(c => c.remove());
  const domains = FLOW.domains.filter(d => activeDomain === 'all' || d.id === activeDomain);
  for (const d of domains) {
    const nodes = FLOW.nodes.filter(n => n.domain === d.id && n.kind !== 'sub');
    const subs = FLOW.nodes.filter(n => n.domain === d.id && n.kind === 'sub');
    const col = el('div', 'col'); col.dataset.domain = d.id;
    const head = el('div', 'col-head' + (d.id === 'home' ? ' home' : ''));
    head.dataset.node = 'domain-' + d.id;
    if (d.id !== 'home') { const dot = el('span', 'dot'); dot.style.background = domainColor(d.id); head.appendChild(dot); }
    head.appendChild(el('span', '', d.title));
    head.appendChild(el('span', 'n', String(nodes.length + subs.length)));
    col.appendChild(head);
    const placed = new Set();
    const appendSubs = (pid) => {
      for (const s of subs.filter(s => s.parent === pid)) {
        if (placed.has(s.id)) continue;
        placed.add(s.id); col.appendChild(card(s, true)); appendSubs(s.id);
      }
    };
    for (const n of nodes) {
      col.appendChild(card(n));
      if (n.kind === 'tile' || n.kind === 'base') appendSubs(n.id);
    }
    for (const s of subs) {
      if (placed.has(s.id)) continue;
      placed.add(s.id); col.appendChild(card(s, true)); appendSubs(s.id);
    }
    canvas.appendChild(col);
  }
  drawWires();
  applyFilter();
}

function card(n, isSub){
  const b = el('button', 'card' + (isSub ? ' sub' : ''));
  b.type = 'button'; b.dataset.node = n.id;
  const full = FULLS[n.id];
  const wrap = el('span', 'thumbwrap');
  const img = document.createElement('img'); img.className = 'thumb' + (full ? '' : ' crop'); img.alt = n.title + ' screenshot'; img.loading = 'lazy';
  img.src = full || (SHOTS[n.id] ? SHOTS[n.id][0] : '');
  wrap.appendChild(img);
  if (full && n.fullSize) {
    const steps = (SCROLLS[n.id] || []).length;
    wrap.appendChild(el('span', 'fulltag', 'FULL-LENGTH · 1080×' + n.fullSize[1].toLocaleString('en-US') + (steps > 1 ? ' · ' + steps + ' shots' : '')));
  }
  b.appendChild(wrap);
  const meta = el('div', 'meta');
  const bar = el('span', 'bar'); bar.style.background = domainColor(n.domain); meta.appendChild(bar);
  const txt = el('div');
  txt.appendChild(el('h3', '', n.title));
  if (n.subtitle) txt.appendChild(el('p', '', n.subtitle));
  meta.appendChild(txt);
  b.appendChild(meta);
  b.addEventListener('click', () => select(n.id, true));
  return b;
}

function wirePath(a, b){
  const c = canvas.getBoundingClientRect();
  const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
  const x1 = ra.right - c.left, y1 = ra.top - c.top + 16;
  const x2 = rb.left - c.left, y2 = rb.top - c.top + 22;
  if (Math.abs(x2 - x1) < 4) {
    const x = x1; const midY = (y1 + y2) / 2;
    return `M ${x} ${y1} C ${x + 34} ${y1}, ${x + 34} ${y2}, ${x} ${y2}`;
  }
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function drawWires(){
  const c = canvas.getBoundingClientRect();
  wires.setAttribute('width', c.width); wires.setAttribute('height', c.height);
  wires.innerHTML = '';
  const edges = [];
  // Structural: dashboard -> command desk
  FLOW.edges.forEach(e => { if (nodeById[e.to] && nodeById[e.to].domain === 'home') edges.push({ from: e.from, to: e.to }); });
  // Command desk -> each visible domain header
  FLOW.domains.forEach(d => {
    if (d.id === 'home') return;
    if (!canvas.querySelector(`.col[data-domain="${d.id}"]`)) return;
    const src = (FLOW.domainEntry || {})[d.id];
    if (src) edges.push({ from: src, to: 'domain-' + d.id });
  });
  // Tile -> sub-screen (vertical within column)
  FLOW.nodes.filter(n => n.kind === 'sub' && n.parent).forEach(n => edges.push({ from: n.parent, to: n.id }));
  for (const e of edges) {
    const a = canvas.querySelector(`[data-node="${e.from}"]`);
    const b = canvas.querySelector(`[data-node="${e.to}"]`);
    if (!a || !b) continue;
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', wirePath(a, b));
    p.dataset.from = e.from; p.dataset.to = e.to;
    wires.appendChild(p);
  }
  highlightWires();
}

function highlightWires(){
  [...wires.querySelectorAll('path')].forEach(p => {
    p.classList.remove('hot', 'dim');
    if (!selectedId) return;
    const n = nodeById[selectedId];
    const related = new Set([selectedId, ...(n.parents || []), ...(childrenOf[selectedId] || [])]);
    if (p.dataset.from === selectedId || p.dataset.to === selectedId) p.classList.add('hot');
    else if ((FLOW.domainEntry || {})[n.domain] && p.dataset.from === FLOW.domainEntry[n.domain] && p.dataset.to === 'domain-' + n.domain) p.classList.add('hot');
  });
}

function select(id, scrollTo){
  selectedId = id;
  [...canvas.querySelectorAll('.card')].forEach(c => c.classList.toggle('selected', c.dataset.node === id));
  highlightWires();
  const n = nodeById[id];
  if (!n) return;
  renderDrawer(n);
  if (scrollTo) {
    const cardEl = canvas.querySelector(`.card[data-node="${id}"]`);
    if (cardEl) cardEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }
}

function renderDrawer(n){
  drawer.innerHTML = '';
  const head = el('div', 'dhead');
  head.appendChild(el('strong', '', 'Screen details'));
  const close = el('button', 'close', 'CLOSE ✕'); close.type = 'button';
  close.addEventListener('click', () => { selectedId = null; drawer.classList.remove('open'); highlightWires(); [...canvas.querySelectorAll('.card')].forEach(c => c.classList.remove('selected')); });
  head.appendChild(close);
  drawer.appendChild(head);
  const body = el('div', 'dbody');
  body.appendChild(el('div', 'kicker', domainTitle[n.domain] || n.domain));
  body.appendChild(el('h2', '', n.title));
  if (n.subtitle) body.appendChild(el('div', 'sub', n.subtitle));
  const fullSrc = FULLS[n.id];
  if (fullSrc) {
    body.appendChild(el('div', 'kicker', 'Full-length screen'));
    const full = el('div', 'full');
    const fb = el('button'); fb.type = 'button';
    const fimg = document.createElement('img'); fimg.src = fullSrc; fimg.alt = n.title + ' full-length screenshot';
    fb.appendChild(fimg);
    fb.addEventListener('click', () => { lightboxImg.src = fullSrc; lightbox.classList.add('open'); });
    full.appendChild(fb);
    body.appendChild(full);
  }
  const shots = (SHOTS[n.id] || []).concat(SCROLLS[n.id] || []);
  if (shots.length) {
    body.appendChild(el('div', 'kicker', fullSrc ? 'Viewport shots (top + each scroll step)' : 'Screenshots'));
    const strip = el('div', 'shots');
    shots.forEach((src, i) => {
      const b = el('button'); b.type = 'button';
      const img = document.createElement('img'); img.src = src; img.alt = n.title + ' screenshot ' + (i + 1);
      b.appendChild(img);
      b.addEventListener('click', () => { lightboxImg.src = src; lightbox.classList.add('open'); });
      strip.appendChild(b);
    });
    body.appendChild(strip);
  }
  const parents = (n.parents || []).filter(Boolean);
  if (parents.length) {
    body.appendChild(el('div', 'kicker', 'Opens from'));
    const links = el('div', 'links');
    parents.forEach(pid => {
      const p = nodeById[pid]; if (!p) return;
      const b = el('button'); b.type = 'button';
      b.appendChild(el('span', 'arrow', '←'));
      b.appendChild(el('span', '', p.title + ' · ' + (domainTitle[p.domain] || '')));
      b.addEventListener('click', () => select(pid, true));
      links.appendChild(b);
    });
    body.appendChild(links);
  }
  const kids = (childrenOf[n.id] || []).map(id => nodeById[id]).filter(Boolean);
  if (kids.length) {
    body.appendChild(el('div', 'kicker', 'Leads to (' + kids.length + ')'));
    const links = el('div', 'links');
    kids.forEach(k => {
      const b = el('button'); b.type = 'button';
      b.appendChild(el('span', '', k.title));
      b.appendChild(el('span', 'arrow', '→'));
      b.addEventListener('click', () => select(k.id, true));
      links.appendChild(b);
    });
    body.appendChild(links);
  }
  drawer.appendChild(body);
  drawer.classList.add('open');
}

function applyFilter(){
  const q = search.value.trim().toLowerCase();
  let visible = 0;
  [...canvas.querySelectorAll('.col')].forEach(col => {
    const d = col.dataset.domain;
    col.classList.toggle('dim', activeDomain !== 'all' && d !== activeDomain);
    [...col.querySelectorAll('.card')].forEach(c => {
      const n = nodeById[c.dataset.node];
      const match = !q || (n.title + ' ' + n.subtitle + ' ' + (domainTitle[n.domain] || '') + ' ' + n.id).toLowerCase().includes(q);
      c.classList.toggle('dim', !match);
      if (match) visible += 1;
    });
  });
  countEl.textContent = visible + ' of ' + FLOW.nodes.length + ' screens';
}

function renderTable(){
  tableWrap.innerHTML = '';
  const table = el('table', 'list');
  const thead = el('thead'); const hr = el('tr');
  ['Screen', 'Domain', 'What it is', 'Opens from', 'Leads to'].forEach(h => hr.appendChild(el('th', '', h)));
  thead.appendChild(hr); table.appendChild(thead);
  const tbody = el('tbody');
  for (const n of FLOW.nodes) {
    const tr = el('tr');
    const a = el('td'); const b = el('button', 'tool', n.title); b.type = 'button';
    b.addEventListener('click', () => { if (tableWrap.classList.contains('open')) { viewBtn.click(); } select(n.id, true); });
    a.appendChild(b); tr.appendChild(a);
    tr.appendChild(el('td', '', domainTitle[n.domain] || n.domain));
    tr.appendChild(el('td', '', n.subtitle || ''));
    tr.appendChild(el('td', '', (n.parents || []).map(p => nodeById[p] ? nodeById[p].title : p).join(', ')));
    tr.appendChild(el('td', '', (childrenOf[n.id] || []).map(c => nodeById[c] ? nodeById[c].title : c).join(', ')));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
}

function render(){
  rail.innerHTML = '';
  buildRail();
  buildCanvas();
  renderTable();
  applyFilter();
}

search.addEventListener('input', applyFilter);
viewBtn.addEventListener('click', () => {
  const open = !tableWrap.classList.contains('open');
  tableWrap.classList.toggle('open', open);
  canvasWrap.classList.toggle('hidden', open);
  viewBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
  viewBtn.textContent = open ? 'Flow view' : 'List view';
  if (!open) requestAnimationFrame(drawWires);
});
themeBtn.addEventListener('click', () => {
  const root = document.documentElement;
  const current = root.getAttribute('data-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = current ? current === 'dark' : prefersDark;
  root.setAttribute('data-theme', isDark ? 'light' : 'dark');
});
lightbox.addEventListener('click', () => lightbox.classList.remove('open'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    lightbox.classList.remove('open');
    if (selectedId) { drawer.classList.remove('open'); selectedId = null; highlightWires(); [...canvas.querySelectorAll('.card')].forEach(c => c.classList.remove('selected')); }
  }
});
window.addEventListener('resize', () => requestAnimationFrame(drawWires));
const legend = document.getElementById('legend');
FLOW.domains.forEach(d => {
  const s = el('span'); const i = el('i'); i.style.background = domainColor(d.id); s.appendChild(i); s.appendChild(document.createTextNode(d.title)); legend.appendChild(s);
});
render();
</script>
</body>
</html>
"""


def _css_tokens(colors, dark=False):
    out = []
    for did, (light, darkc) in colors.items():
        if did == "home":
            continue
        out.append(f"--d-{did}:{darkc if dark else light};")
    return " ".join(out)


def render_page(flow, shots, fulls, scrolls, *, title, meta, footer, domain_colors):
    """Return the complete HTML page for a flow."""
    flow = dict(flow)
    flow.setdefault("domainEntry", {})
    page = TEMPLATE
    page = page.replace("__TITLE__", _html.escape(title))
    page = page.replace("__META__", _html.escape(meta, quote=True))
    page = page.replace("__FOOTER__", footer)
    page = page.replace("__DOMAIN_CSS_LIGHT__", _css_tokens(domain_colors, dark=False))
    page = page.replace("__DOMAIN_CSS_DARK__", _css_tokens(domain_colors, dark=True))
    page = page.replace("__FLOW_JSON__", json.dumps(flow))
    page = page.replace("__SHOTS_JSON__", json.dumps(shots))
    page = page.replace("__FULLS_JSON__", json.dumps(fulls))
    page = page.replace("__SCROLLS_JSON__", json.dumps(scrolls))
    return page
