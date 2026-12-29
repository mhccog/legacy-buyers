/* Legacy Buyers: private workspace for the buyer side of legacy-business matchmaking.
   Shares the Wealth Trade Map's private buyer document (sync Worker, KV key "buyers"). Every read and write needs the passphrase.
   The seller list (map document) is only ever read. Sign-ups wait in a separate inbox until approved here. */
'use strict';
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const SYNC_URL = LOCAL ? 'http://127.0.0.1:8797' : 'https://wealth-trade-map-sync.carplay.workers.dev';
const MAP_BASE = LOCAL ? '/wealth-trade-map/repo/' : 'https://mhccog.github.io/wealth-trade-map/';
const MAP_URL = 'https://mhccog.github.io/wealth-trade-map/';
const SIGNUP_URL = new URL('signup/', location.href.split('#')[0].split('?')[0]).href;
const LS = { key: 'wtm:key', buyers: 'lb:buyers', sellers: 'lb:sellers' };   // same passphrase slot as the map, so unlocking one unlocks both on this device
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const nowIso = () => new Date().toISOString();
const KEY = () => { try { return localStorage.getItem(LS.key) || ''; } catch (e) { return ''; } };

const DEFAULT_STAGES = [{ id: 'shortlisted', name: 'Shortlisted' }, { id: 'fee', name: 'Fee agreed' }, { id: 'nda', name: 'Confidentiality agreement' }, { id: 'introduced', name: 'Introduced' }, { id: 'closed', name: 'Closed' }];
const emptyBuyers = () => ({ buyers: [], deals: [], stages: DEFAULT_STAGES.map(s => ({ ...s })), sale: {}, summaries: {} });
// Keep every top-level key and every buyer field as stored, so fields used by the map's Buyers tab are never dropped.
function normBuyers(d) {
  const e = emptyBuyers(); d = d && typeof d === 'object' ? d : {};
  return { ...d, buyers: Array.isArray(d.buyers) ? d.buyers : [], deals: Array.isArray(d.deals) ? d.deals : [], stages: Array.isArray(d.stages) && d.stages.length ? d.stages : e.stages, sale: d.sale && typeof d.sale === 'object' ? d.sale : {}, summaries: d.summaries && typeof d.summaries === 'object' ? d.summaries : {} };
}

const ST = {
  data: null, rev: 0, dirty: false, loaded: false, loading: false, conflict: null, state: '', unlocked: false,
  view: 'today', open: null, prospect: null, filter: 'all', q: '', pq: '',
  sellers: null, cats: [], inds: [], subs: {}, prospects: null, inbox: null, inboxErr: '',
};
const PIPE = [['prospect', 'Prospect'], ['contacted', 'Contacted'], ['talking', 'Talking'], ['qualified', 'Qualified'], ['active', 'Active']];
const pipeName = s => (PIPE.find(p => p[0] === s) || PIPE[0])[1];
const statusOf = b => (PIPE.some(p => p[0] === b.status) && b.status ? b.status : 'prospect');
const buyerBy = id => ST.data && ST.data.buyers.find(b => b.id === id);
const TRI_LABEL = { '': 'Not known yet', yes: 'Yes', no: 'No', maybe: 'Maybe' };
const ROLE_LABEL = { '': 'Not known yet', operator: 'Would run it', investor: 'Investor', both: 'Either' };
const FUND_LABEL = { '': '', self: 'Own money', investors: 'Investors', loan: 'A loan', mixed: 'A mix' };
const gbp = n => n == null || n === '' ? '' : '£' + Number(n).toLocaleString('en-GB');
function budgetText(b) {
  if (b.budgetMin != null && b.budgetMax != null) return gbp(b.budgetMin) + ' to ' + gbp(b.budgetMax);
  if (b.budgetMax != null) return 'Up to ' + gbp(b.budgetMax);
  if (b.budgetMin != null) return 'From ' + gbp(b.budgetMin);
  return b.budgetText || '';
}
function parseMoney(s) { s = String(s || '').trim().toLowerCase().replace(/[£,\s]/g, ''); if (!s) return null; const m = s.match(/^(\d+(?:\.\d+)?)(k|m)?$/); if (!m) return NaN; return Math.round(+m[1] * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1)); }
const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
function fmtDay(s) { if (!s) return ''; const d = new Date(s + 'T12:00:00'); return isNaN(d) ? s : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); }
function fmtWhen(iso) { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
function addDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

/* ---------------- trades & matching (same rules as the map's Buyers tab) ---------------- */
const businesses = () => (ST.sellers && ST.sellers.businesses) || [];
const cat = id => ST.cats.find(c => c.id === id) || { id, name: id };
const indOfBiz = b => ST.subs[b.sub] || '';
const indById = id => ST.inds.find(i => i.id === id);
function tradeName(t) { if (t.kind === 'cat') return cat(t.id).name; const i = indById(t.id); return i ? i.title : t.id; }
function buyerTradesText(b) { const t = (b.trades || []).map(tradeName).join(', '); return t || b.tradesText || ''; }
const REGIONS = {
  Scotland: ['scotland', 'edinburgh', 'glasgow', 'aberdeen', 'dundee', 'inverness', 'perth', 'stirling', 'st andrews', 'ayr', 'highlands'],
  Wales: ['wales', 'cardiff', 'swansea', 'newport'],
  'Northern Ireland': ['northern ireland', 'belfast'],
  London: ['london'],
  'South East': ['south east', 'brighton', 'oxford', 'guildford', 'canterbury', 'windsor', 'reading', 'tunbridge wells', 'henley'],
  'South West': ['south west', 'bristol', 'bath', 'exeter', 'plymouth', 'salisbury', 'cheltenham', 'gloucester', 'cornwall', 'devon'],
  'East of England': ['east of england', 'east anglia', 'cambridge', 'norwich', 'ipswich', 'colchester'],
  Midlands: ['midlands', 'birmingham', 'nottingham', 'leicester', 'coventry', 'worcester', 'stratford', 'derby', 'northampton'],
  'North West': ['north west', 'manchester', 'liverpool', 'chester', 'preston', 'lancashire', 'cumbria'],
  'North East': ['north east', 'newcastle', 'durham', 'sunderland', 'yorkshire', 'york', 'leeds', 'sheffield', 'harrogate'],
  'Anywhere in the UK': ['uk', 'united kingdom', 'anywhere', 'nationwide', 'britain', 'great britain', 'england', 'any'],
};
const regionOfTown = town => { const t = String(town || '').toLowerCase(); for (const [r, list] of Object.entries(REGIONS)) if (r !== 'Anywhere in the UK' && list.some(x => t === x || t.includes(x))) return r; return ''; };
function locationMatch(buyer, b) {
  const locs = (buyer.locations || []).map(l => l.trim()).filter(Boolean); if (!locs.length) return null;
  const town = String(b.town || '').toLowerCase(), region = regionOfTown(b.town);
  for (const l of locs) { const x = l.toLowerCase(); if (town && (x === town || town.includes(x) || x.includes(town))) return { kind: 'town', text: 'Same place: ' + b.town }; }
  for (const l of locs) {
    const x = l.toLowerCase();
    for (const [r, list] of Object.entries(REGIONS)) if (list.includes(x) || r.toLowerCase() === x) {
      if (r === 'Anywhere in the UK') return { kind: 'any', text: 'Buyer looks anywhere in the UK' };
      if (region && r === region) return { kind: 'region', text: 'Same area: ' + r };
    }
  }
  return { kind: 'none', text: '' };
}
function matchScore(buyer, b) {
  const trades = buyer.trades || []; if (!trades.length) return null;
  const ind = indOfBiz(b), reasons = []; let score = 0;
  if (ind && trades.some(t => t.kind === 'ind' && t.id === ind)) { score += 3; reasons.push('Same industry: ' + (indById(ind) ? indById(ind).title : ind)); }
  else if (trades.some(t => t.kind === 'cat' && t.id === b.cat)) { score += 2; reasons.push('Same type: ' + cat(b.cat).name); }
  else if (ind && trades.some(t => { if (t.kind !== 'ind') return false; const i = indById(t.id); return i && i.sector === b.cat; })) { score += 1; reasons.push('Related trade in ' + cat(b.cat).name); }
  if (!score) return null;
  const lm = locationMatch(buyer, b);
  if (lm && lm.kind !== 'none') { score += lm.kind === 'town' ? 2 : lm.kind === 'region' ? 1 : 0.5; reasons.push(lm.text); }
  else if (lm && lm.kind === 'none') reasons.push('Different area from the buyer’s list');
  const sale = ST.data && ST.data.sale[b.id];
  if (sale && sale.open) { score += 1; reasons.push('You marked it open to selling'); }
  return { score, reasons };
}
function matchesForBuyer(buyer, n = 8) {
  return businesses().map(b => ({ b, m: matchScore(buyer, b) })).filter(x => x.m).sort((x, y) => y.m.score - x.m.score || x.b.name.localeCompare(y.b.name)).slice(0, n);
}
const isOpen = id => !!(ST.data && ST.data.sale[id] && ST.data.sale[id].open);

/* ---------------- qualification ---------------- */
function checklist(b) {
  const keeps = [b.keepName, b.keepStaff];
  let keepState = 'unknown', keepText = 'Not known yet';
  if (keeps.includes('no')) { keepState = 'no'; keepText = 'No to ' + [b.keepName === 'no' ? 'the name' : '', b.keepStaff === 'no' ? 'the staff' : ''].filter(Boolean).join(' and '); }
  else if (keeps.every(k => k === 'yes')) { keepState = 'ok'; keepText = 'Yes'; }
  else if (keeps.some(k => k)) { keepText = 'Partly known'; }
  const runText = TRI_LABEL[b.runsDayToDay || ''] || 'Not known yet';
  return [
    { k: 'trade', label: 'Trade they want', ok: (b.trades || []).length > 0 || !!b.tradesText, text: buyerTradesText(b) || 'Not set' },
    { k: 'budget', label: 'Budget', ok: b.budgetMin != null || b.budgetMax != null || !!b.budgetText, text: budgetText(b) || 'Not known yet' },
    { k: 'run', label: 'Would run it', ok: b.runsDayToDay === 'yes', state: b.runsDayToDay === 'no' ? 'no' : '', text: b.runsDayToDay === 'yes' ? 'Yes' : runText + (b.role === 'investor' && !b.runsDayToDay ? ' · investor' : '') },
    { k: 'keep', label: 'Keeps the name and staff', ok: keepState === 'ok', state: keepState === 'no' ? 'no' : '', text: keepText },
    { k: 'funds', label: 'Funds checked', ok: !!b.fundsChecked, text: b.fundsChecked ? 'Yes' : 'Not yet' },
  ];
}
const qualCount = b => checklist(b).filter(c => c.ok).length;

/* ---------------- storage & sync ---------------- */
function saveLocal() { try { if (ST.data) localStorage.setItem(LS.buyers, JSON.stringify({ data: ST.data, rev: ST.rev, dirty: ST.dirty })); } catch (e) { } }
function forgetLocal() { try { localStorage.removeItem(LS.buyers); localStorage.removeItem(LS.sellers); localStorage.removeItem(LS.key); } catch (e) { } Object.assign(ST, { data: null, rev: 0, dirty: false, loaded: false, unlocked: false, conflict: null, sellers: null, inbox: null }); }
const headers = () => ({ 'X-App-Key': KEY() || '' });
function loadLocal() {
  if (ST.data) return;
  try { const c = JSON.parse(localStorage.getItem(LS.buyers) || 'null'); if (c && c.data) { ST.data = normBuyers(c.data); ST.rev = c.rev || 0; ST.dirty = !!c.dirty; } } catch (e) { }
  try { const s = JSON.parse(localStorage.getItem(LS.sellers) || 'null'); if (s && !ST.sellers) ST.sellers = s; } catch (e) { }
}
async function loadSellers() {
  // read-only: the live map document if the Worker has one, otherwise the shipped list
  try {
    const r = await fetch(SYNC_URL + '/data', { headers: headers(), cache: 'no-store' });
    if (r.ok) { const j = await r.json(); if (j && j.data && Array.isArray(j.data.businesses)) { ST.sellers = j.data; try { localStorage.setItem(LS.sellers, JSON.stringify(j.data)); } catch (e) { } } }
  } catch (e) { }
  if (!ST.sellers) { try { const r = await fetch(MAP_BASE + 'data.json'); if (r.ok) ST.sellers = await r.json(); } catch (e) { } }
  if (ST.sellers) ST.cats = ST.sellers.categories || [];
  render();
}
async function loadPublic() {
  try { const r = await fetch(MAP_BASE + 'industries.json'); if (r.ok) { const j = await r.json(); ST.inds = j.industries || []; ST.subs = j.subs || {}; } } catch (e) { }
  try { const r = await fetch('prospects.json'); if (r.ok) ST.prospects = await r.json(); } catch (e) { }
  if (!ST.cats.length) { try { const r = await fetch(MAP_BASE + 'data.json'); if (r.ok) { const j = await r.json(); ST.cats = j.categories || []; if (!ST.sellers) ST.sellers = j; } } catch (e) { } }
  render();
}
async function loadInbox() {
  if (!KEY()) return;
  try {
    const r = await fetch(SYNC_URL + '/intake', { headers: headers(), cache: 'no-store' });
    if (r.status === 401) return;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    ST.inbox = (await r.json()).items || []; ST.inboxErr = '';
  } catch (e) { ST.inboxErr = 'Could not load sign-ups just now.'; if (!ST.inbox) ST.inbox = []; }
  render();
}
async function load(force) {
  const k = KEY(); if (!k) { ST.unlocked = false; render(); return; }
  if (ST.loading || (ST.loaded && !force)) return;
  ST.loading = true; loadLocal();
  try {
    const r = await fetch(SYNC_URL + '/buyers', { headers: headers(), cache: 'no-store' });
    if (r.status === 401) { forgetLocal(); render(); return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (ST.dirty) {
      if (j.rev === ST.rev) { ST.unlocked = true; ST.loaded = true; push(); }
      else { ST.conflict = { data: normBuyers(j.data), rev: j.rev }; ST.unlocked = true; ST.loaded = true; }
    } else { ST.data = normBuyers(j.data); ST.rev = j.rev || 0; ST.unlocked = true; ST.loaded = true; ST.conflict = null; saveLocal(); }
    ST.state = ST.dirty ? 'Not saved yet' : 'Saved privately';
  } catch (e) {
    ST.unlocked = !!KEY(); ST.loaded = true; if (!ST.data) ST.data = emptyBuyers();
    ST.state = 'Offline · showing this device’s copy';
  } finally { ST.loading = false; }
  render();
}
let pushTimer = null, pushing = false;
function commit(opts = {}) {
  if (!ST.data) return;
  ST.dirty = true; saveLocal(); ST.state = 'Saving…';
  if (!opts.quiet) render(); else paintState();
  clearTimeout(pushTimer); pushTimer = setTimeout(push, 900);
}
async function push(force) {
  if (!KEY() || !ST.dirty || !ST.data) return;
  if (ST.conflict && !force) return;
  if (pushing) { clearTimeout(pushTimer); pushTimer = setTimeout(push, 800); return; }
  pushing = true; const snap = JSON.stringify(ST.data);
  try {
    const r = await fetch(SYNC_URL + '/buyers', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers() }, body: JSON.stringify({ baseRev: ST.rev, data: ST.data, device: 'legacy-buyers' }) });
    if (r.status === 401) { forgetLocal(); render(); return; }
    if (r.status === 409) { const j = await r.json(); ST.conflict = { data: normBuyers(j.data), rev: j.rev }; ST.state = 'Newer changes on another device'; render(); return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(); ST.rev = j.rev; ST.conflict = null;
    if (JSON.stringify(ST.data) === snap) ST.dirty = false;
    saveLocal(); ST.state = ST.dirty ? 'Saving…' : 'Saved privately';
    if (ST.dirty) { clearTimeout(pushTimer); pushTimer = setTimeout(push, 600); }
  } catch (e) { ST.state = 'Offline · will save when back online'; clearTimeout(pushTimer); pushTimer = setTimeout(push, 20000); }
  finally { pushing = false; }
  paintState();
}
function paintState() { const el = $('#savestate'); if (el) el.textContent = ST.unlocked ? (ST.state || '') : ''; }
function addLog(b, text) { b.log = Array.isArray(b.log) ? b.log : []; b.log.push({ at: nowIso(), text }); if (b.log.length > 80) b.log = b.log.slice(-80); }

/* ---------------- dialogs ---------------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2400); }
function dialog(html, onOk) {
  const d = $('#dlg'), f = $('#dlgform'); f.innerHTML = html;
  f.onsubmit = ev => { const v = ev.submitter && ev.submitter.value; if (v === 'ok' && onOk) { const keep = onOk(f); if (keep === false) { ev.preventDefault(); return; } } };
  if (!d.open) d.showModal();
  const first = f.querySelector('input:not([type=hidden]),select,textarea'); if (first && !matchMedia('(pointer:coarse)').matches) first.focus();
}
function askConfirm(title, detail, okLabel = 'Delete', danger = true) {
  return new Promise(res => {
    const d = $('#dlg'), f = $('#dlgform');
    f.innerHTML = '<h2>' + esc(title) + '</h2>' + (detail ? '<p>' + esc(detail) + '</p>' : '') + '<div class="btns"><button value="cancel" class="btn">Cancel</button><button value="ok" class="btn ' + (danger ? 'danger' : 'primary') + '">' + esc(okLabel) + '</button></div>';
    let done = false; const finish = v => { if (done) return; done = true; res(v); };
    f.onsubmit = ev => finish(ev.submitter && ev.submitter.value === 'ok');
    d.onclose = () => finish(false);
    if (!d.open) d.showModal();
  });
}

/* ---------------- listen (device voices) ---------------- */
const Listen = (() => {
  const synth = window.speechSynthesis;
  const VK = 'lb:voice';
  let voiceURI = localStorage.getItem(VK) || '';
  let queue = [], idx = 0, state = 'idle', rate = 1, currentKey = '';
  const voices = () => (synth ? synth.getVoices() : []).filter(v => /^en/i.test(v.lang)).sort((a, b) => (/en-GB/i.test(b.lang) - /en-GB/i.test(a.lang)) || a.name.localeCompare(b.name));
  const chosen = () => voices().find(v => v.voiceURI === voiceURI) || null;
  const label = () => { const v = chosen(); return v ? v.name : 'Device voice'; };
  function ui() {
    const p = $('#player'); p.hidden = state === 'idle';
    $('#pl-title').textContent = queue[idx] ? queue[idx].title : '';
    $('#pl-voice').textContent = label();
    $('#pl-rate').textContent = rate + '×';
    $('#pl-toggle').setAttribute('aria-label', state === 'playing' ? 'Pause' : 'Play');
    $('#pl-toggle').innerHTML = state === 'playing' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7L7 5Z"/></svg>';
    document.querySelectorAll('[data-listen]').forEach(b => b.classList.toggle('on', state !== 'idle' && b.dataset.listen === currentKey));
  }
  function speak() {
    if (!synth) { toast('This browser cannot read aloud.'); stop(); return; }
    synth.cancel();
    const item = queue[idx]; if (!item) { stop(); return; }
    const u = new SpeechSynthesisUtterance(item.text); const v = chosen(); u.rate = rate; u.lang = (v && v.lang) || 'en-GB'; if (v) u.voice = v;
    u.onend = () => { if (state !== 'playing') return; if (idx < queue.length - 1) { idx++; speak(); ui(); } else stop(); };
    state = 'playing'; synth.speak(u); ui();
  }
  function stop() { if (synth) synth.cancel(); state = 'idle'; queue = []; idx = 0; currentKey = ''; $('#voicemenu').hidden = true; ui(); }
  function start(key, title, text) {
    if (state !== 'idle' && currentKey === key) { stop(); return; }
    const parts = String(text || '').split(/(?<=[.!?])\s+/).filter(Boolean);
    queue = []; let buf = '';
    for (const s of parts) { if ((buf + ' ' + s).length > 220 && buf) { queue.push({ title, text: buf }); buf = s; } else buf = buf ? buf + ' ' + s : s; }
    if (buf) queue.push({ title, text: buf });
    if (!queue.length) return;
    idx = 0; currentKey = key; speak();
  }
  function textOf(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll('button,svg,.no-listen,[hidden],dialog,.sources').forEach(x => x.remove());
    return (c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function renderMenu() {
    const m = $('#voicemenu'), list = voices();
    const row = (uri, name, desc) => '<button class="vm-row" role="menuitemradio" data-v="' + esc(uri) + '" aria-checked="' + ((voiceURI || '') === uri) + '"><span>' + esc(name) + '</span><small>' + esc(desc) + '</small></button>';
    m.innerHTML = '<div class="vm-g">Voices on this device</div>' + row('', 'Automatic', 'Best English voice') + list.map(v => row(v.voiceURI, v.name, v.lang.replace('_', '-') + (/enhanced|premium|natural/i.test(v.name) ? ' · higher quality' : ''))).join('');
  }
  $('#pl-toggle').onclick = () => { if (!synth) return; if (state === 'playing') { synth.pause(); state = 'paused'; } else if (state === 'paused') { synth.resume(); state = 'playing'; setTimeout(() => { if (state === 'paused') { state = 'playing'; speak(); } }, 300); } ui(); };
  $('#pl-close').onclick = stop;
  $('#pl-rate').onclick = () => { rate = rate === 1 ? 1.25 : rate === 1.25 ? 1.5 : rate === 1.5 ? 0.8 : 1; if (state === 'playing') speak(); ui(); };
  $('#pl-voice').onclick = e => { e.stopPropagation(); const m = $('#voicemenu'); if (m.hidden) { renderMenu(); m.hidden = false; $('#pl-voice').setAttribute('aria-expanded', 'true'); } else { m.hidden = true; $('#pl-voice').setAttribute('aria-expanded', 'false'); } };
  $('#voicemenu').onclick = e => { e.stopPropagation(); const b = e.target.closest('[data-v]'); if (!b) return; voiceURI = b.dataset.v; localStorage.setItem(VK, voiceURI); $('#voicemenu').hidden = true; if (state === 'playing') speak(); ui(); };
  document.addEventListener('click', e => { if (!e.target.closest('#voicemenu, #pl-voice')) $('#voicemenu').hidden = true; });
  if (synth) synth.addEventListener?.('voiceschanged', () => { if (!$('#voicemenu').hidden) renderMenu(); });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-listen]'); if (!b) return;
    const host = document.querySelector('[data-lkey="' + CSS.escape(b.dataset.listen) + '"]'); if (!host) return;
    start(b.dataset.listen, b.dataset.ltitle || 'Legacy Buyers', textOf(host));
  });
  return { stop, refresh: ui, supported: !!synth };
})();
const listenBtn = (key, title) => Listen.supported ? '<button type="button" class="listen" data-listen="' + esc(key) + '" data-ltitle="' + esc(title) + '" aria-label="Listen: ' + esc(title) + '" title="Listen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg></button>' : '';

/* ---------------- views ---------------- */
function go(view, opts = {}) { ST.view = view; Object.assign(ST, opts); if (location.hash !== '#' + view && !opts.keepHash) history.pushState({ view }, '', '#' + view); render(); window.scrollTo(0, 0); }
const statusPill = b => '<span class="pill s-' + statusOf(b) + '">' + esc(pipeName(statusOf(b))) + '</span>';
function followPill(b) {
  if (!b.followUp) return '';
  const t = todayStr();
  if (b.followUp < t) return '<span class="pill due">Overdue · ' + esc(fmtDay(b.followUp)) + '</span>';
  if (b.followUp === t) return '<span class="pill today">Today</span>';
  return '<span class="pill">' + esc(fmtDay(b.followUp)) + '</span>';
}
function buyerItem(b, right) {
  return '<button class="item" data-act="buyer" data-id="' + esc(b.id) + '"><span class="item-main"><span class="item-t">' + esc(b.name || 'Unnamed buyer') + '</span><span class="item-s">' + esc(buyerTradesText(b) || 'No trades yet') + (budgetText(b) ? ' · ' + esc(budgetText(b)) : '') + '</span></span>' + (right ?? statusPill(b)) + '<span class="chev" aria-hidden="true">›</span></button>';
}
const signupLinkCard = () => '<section class="signup-card"><div class="block-h"><h3>Buyer sign-up page</h3>' + listenBtn('lb:signupcard', 'sign-up page') + '</div><div data-lkey="lb:signupcard"><p class="muted small" style="margin:0">Send this link to people who might want to buy a legacy business. Their answers come to Sign-ups, and nobody joins your pipeline until you approve them.</p></div><div class="copylink"><code>' + esc(SIGNUP_URL.replace(/^https?:\/\//, '')) + '</code><button class="btn small" data-act="copylink">Copy link</button></div><p style="margin:10px 0 0"><a class="linkbtn" href="signup/" target="_blank" rel="noopener">Open the sign-up page</a></p></section>';
const footer = () => '<footer class="foot"><span>Shares its private buyer list with the Buyers tab on the map.</span><a href="' + MAP_URL + '">Wealth Trade Map ›</a></footer>';

function nextStep() {
  const D = ST.data, t = todayStr();
  const inbox = ST.inbox || [];
  if (inbox.length) return { text: inbox.length === 1 ? 'Review 1 new sign-up.' : 'Review ' + inbox.length + ' new sign-ups.', why: 'Approve the ones worth talking to. They join your pipeline as prospects.', act: 'view', view: 'inbox', label: 'Open sign-ups' };
  if (!D.buyers.length) return { text: 'Add your first buyer prospect.', why: 'Pick one from Prospects, add someone you have met, or share the sign-up link.', act: 'view', view: 'prospects', label: 'See prospects' };
  const due = D.buyers.filter(b => b.followUp && b.followUp <= t).sort((a, b) => a.followUp.localeCompare(b.followUp));
  if (due.length) { const b = due[0]; return { text: 'Follow up with ' + (b.name || 'a buyer') + '.', why: b.followNote || (b.followUp < t ? 'The follow-up was due on ' + fmtDay(b.followUp) + '.' : 'You planned to follow up today.'), act: 'buyer', id: b.id, label: 'Open buyer' }; }
  const fresh = D.buyers.find(b => statusOf(b) === 'prospect');
  if (fresh) return { text: 'Make first contact with ' + (fresh.name || 'a prospect') + '.', why: 'Use their public contact route, and ask what business they would buy tomorrow if it existed.', act: 'buyer', id: fresh.id, label: 'Open prospect' };
  const talking = D.buyers.find(b => ['contacted', 'talking'].includes(statusOf(b)) && qualCount(b) < 5);
  if (talking) { const miss = checklist(talking).find(c => !c.ok); return { text: 'Finish qualifying ' + (talking.name || 'a buyer') + '.', why: miss ? 'Still to check: ' + miss.label.toLowerCase() + '.' : '', act: 'buyer', id: talking.id, label: 'Open buyer' }; }
  const ready = D.buyers.find(b => ['qualified', 'active'].includes(statusOf(b)) && matchesForBuyer(b, 1).length && !D.deals.some(d => d.buyerId === b.id));
  if (ready) return { text: 'Look at matching businesses for ' + (ready.name || 'a buyer') + '.', why: 'Matches use trade and location only. A match does not mean a business is for sale.', act: 'buyer', id: ready.id, label: 'See matches' };
  const noDate = D.buyers.find(b => !b.followUp && statusOf(b) !== 'active');
  if (noDate) return { text: 'Set a follow-up date for ' + (noDate.name || 'a buyer') + '.', why: 'A date brings them back to this page on the right day.', act: 'buyer', id: noDate.id, label: 'Open buyer' };
  return { text: 'Find one more buyer.', why: 'Look through Prospects for a firm that buys businesses like the ones on your map.', act: 'view', view: 'prospects', label: 'See prospects' };
}
function todayHtml() {
  const D = ST.data, t = todayStr(), n = nextStep();
  const due = D.buyers.filter(b => b.followUp && b.followUp <= t).sort((a, b) => a.followUp.localeCompare(b.followUp));
  const soon = D.buyers.filter(b => b.followUp && b.followUp > t && b.followUp <= addDays(7)).sort((a, b) => a.followUp.localeCompare(b.followUp));
  const counts = PIPE.map(([s, name]) => [s, name, D.buyers.filter(b => statusOf(b) === s).length]);
  const qualified = D.buyers.filter(b => qualCount(b) === 5).length;
  const conflict = ST.conflict ? '<section class="block"><h3>Newer changes on another device</h3><p class="muted small">The buyer list was changed somewhere else since this device last saved.</p><div class="row-actions"><button class="btn primary small" data-act="usetheirs">Use the newer version</button><button class="btn small" data-act="keepmine">Keep this device’s version</button></div></section>' : '';
  return conflict + '<section class="next" data-lkey="lb:today"><div class="block-h"><span class="eyebrow" style="margin:0">Today · ' + esc(new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })) + '</span>' + listenBtn('lb:today', 'today') + '</div>' +
    '<h2>' + esc(n.text) + '</h2><p>' + esc(n.why) + '</p><button class="btn primary" data-act="' + n.act + '"' + (n.id ? ' data-id="' + esc(n.id) + '"' : '') + (n.view ? ' data-view="' + n.view + '"' : '') + '>' + esc(n.label) + '</button></section>' +
    '<section class="section"><div class="section-h"><h3>Who to contact or follow up with</h3><span class="count">' + due.length + '</span></div>' +
    (due.length ? '<div class="list">' + due.map(b => buyerItem(b, followPill(b))).join('') + '</div>' : '<div class="empty">Nothing is due today.' + (soon.length ? ' Next up: ' + esc(soon[0].name || 'a buyer') + ' on ' + esc(fmtDay(soon[0].followUp)) + '.' : '') + '</div>') + '</section>' +
    (soon.length ? '<section class="section"><div class="section-h"><h3>Coming up this week</h3></div><div class="list">' + soon.map(b => buyerItem(b, followPill(b))).join('') + '</div></section>' : '') +
    '<section class="section"><div class="section-h"><h3>Where your buyers stand</h3><button class="quiet" data-act="view" data-view="pipeline">Open pipeline ›</button></div><div class="flow">' + counts.map(([s, name, c]) => '<button data-act="filter" data-filter="' + s + '">' + esc(name) + '<b>' + c + '</b></button>').join('') + '</div>' +
    '<p class="muted small" style="margin:6px 2px 0">' + D.buyers.length + ' buyer' + (D.buyers.length === 1 ? '' : 's') + ' · ' + qualified + ' fully qualified · ' + D.deals.length + ' introduction' + (D.deals.length === 1 ? '' : 's') + ' on the map</p></section>' +
    signupLinkCard() + footer();
}
function pipelineHtml() {
  const D = ST.data, q = ST.q.trim().toLowerCase();
  let list = D.buyers.slice();
  if (ST.filter !== 'all') list = list.filter(b => statusOf(b) === ST.filter);
  if (q) list = list.filter(b => [b.name, b.contact, b.notes, buyerTradesText(b), (b.locations || []).join(' ')].join(' ').toLowerCase().includes(q));
  const order = PIPE.map(p => p[0]);
  list.sort((a, b) => order.indexOf(statusOf(a)) - order.indexOf(statusOf(b)) || (a.followUp || '9999').localeCompare(b.followUp || '9999') || String(a.name).localeCompare(String(b.name)));
  return '<div class="profile-head"><h2>Pipeline</h2><button class="btn small" data-act="addbuyer">Add a buyer</button></div>' +
    '<p class="muted small" style="margin-top:0">' + D.buyers.length + ' buyer' + (D.buyers.length === 1 ? '' : 's') + '. The same list as the Buyers tab on the map.</p>' +
    '<div class="flow"><button data-act="filter" data-filter="all" aria-pressed="' + (ST.filter === 'all') + '">All<b>' + D.buyers.length + '</b></button>' + PIPE.map(([s, name]) => '<button data-act="filter" data-filter="' + s + '" aria-pressed="' + (ST.filter === s) + '">' + name + '<b>' + D.buyers.filter(b => statusOf(b) === s).length + '</b></button>').join('') + '</div>' +
    (D.buyers.length > 5 ? '<input class="search" type="search" id="q" placeholder="Search buyers" value="' + esc(ST.q) + '" aria-label="Search buyers">' : '') +
    (list.length ? '<div class="list">' + list.map(b => buyerItem(b, '<span style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">' + followPill(b) + statusPill(b) + '</span>')).join('') + '</div>' : '<div class="empty">' + (D.buyers.length ? 'No buyers here yet.' : 'No buyers yet. Add one, pick a prospect, or share the sign-up link.') + '</div>') + footer();
}
function matchHtml(buyer, x) {
  const b = x.b, deals = ST.data.deals.filter(d => d.buyerId === buyer.id && d.businessId === b.id);
  const stage = deals.length ? (ST.data.stages.find(s => s.id === deals[0].stage) || {}).name || deals[0].stage : '';
  return '<div class="match"><div class="match-t"><span class="match-n">' + esc(b.name) + '</span>' + (isOpen(b.id) ? '<span class="pill open">Open to selling</span>' : '') + '</div>' +
    '<div class="match-r">' + esc(b.sub || cat(b.cat).name) + ' · ' + esc(b.town || '') + '</div><div class="match-r">' + esc(x.m.reasons.join(' · ')) + '</div>' +
    '<div class="match-a">' + (deals.length ? '<span class="pill">Introduction: ' + esc(stage) + '</span>' : '<button class="btn small" data-act="shortlist" data-id="' + esc(buyer.id) + '" data-biz="' + esc(b.id) + '">Shortlist introduction</button>') + (b.url ? '<a class="btn small" href="' + esc(b.url) + '" target="_blank" rel="noopener">Website</a>' : '') + '</div></div>';
}
function buyerHtml(b) {
  if (!b) return '<button class="back" data-act="view" data-view="pipeline">‹ Pipeline</button><div class="empty">This buyer is no longer here.</div>';
  const cl = checklist(b), done = cl.filter(c => c.ok).length, st = statusOf(b), si = PIPE.findIndex(p => p[0] === st);
  const matches = matchesForBuyer(b, 8);
  const deals = ST.data.deals.filter(d => d.buyerId === b.id);
  const log = (b.log || []).slice().reverse().slice(0, 12);
  const kv = [];
  if (b.contact) kv.push(['Contact', esc(b.contact)]);
  if (b.email && !(b.contact || '').includes(b.email)) kv.push(['Email', esc(b.email)]);
  if (b.phone && !(b.contact || '').includes(b.phone)) kv.push(['Phone', esc(b.phone)]);
  kv.push(['Trades wanted', esc(buyerTradesText(b) || 'Not set')]);
  kv.push(['Budget', esc(budgetText(b) || 'Not known yet')]);
  kv.push(['Locations', esc((b.locations || []).join(', ') || 'Not set')]);
  if (b.role) kv.push(['Operator or investor', esc(ROLE_LABEL[b.role] || b.role)]);
  if (b.funding) kv.push(['Funding', esc(FUND_LABEL[b.funding] || b.funding)]);
  kv.push(['Would run it day to day', esc(TRI_LABEL[b.runsDayToDay || ''])]);
  kv.push(['Keep the name', esc(TRI_LABEL[b.keepName || ''])]);
  kv.push(['Keep the craft', esc(TRI_LABEL[b.keepCraft || ''])]);
  kv.push(['Keep the staff', esc(TRI_LABEL[b.keepStaff || ''])]);
  if (b.source) kv.push(['Came from', esc(b.source)]);
  if (b.website) kv.push(['Website', '<a href="' + esc(b.website) + '" target="_blank" rel="noopener">' + esc(b.website.replace(/^https?:\/\//, '')) + '</a>']);
  return '<button class="back" data-act="view" data-view="pipeline">‹ Pipeline</button>' +
    '<div class="profile-head" data-lkey="lb:buyer"><div><h2>' + esc(b.name || 'Unnamed buyer') + '</h2><p class="meta-line">' + esc(pipeName(st)) + ' · ' + done + ' of 5 checks done</p></div>' + listenBtn('lb:buyer', b.name || 'buyer') + '</div>' +
    '<div class="steps" role="group" aria-label="Pipeline stage">' + PIPE.map(([s, name], i) => '<button data-act="status" data-id="' + esc(b.id) + '" data-status="' + s + '" class="' + (i < si ? 'done ' : '') + (i === si ? 'cur' : '') + '" aria-pressed="' + (i === si) + '"><i></i><span>' + name + '</span></button>').join('') + '</div>' +
    '<section class="block"><div class="block-h"><h3>Qualification</h3><span class="count">' + done + ' of 5</span></div><div class="progress-line" aria-hidden="true"><i style="width:' + (done * 20) + '%"></i></div>' +
    '<ul class="check">' + cl.map(c => '<li class="' + (c.ok ? 'ok' : c.state === 'no' ? 'no' : '') + '"><span class="tick" aria-hidden="true">' + (c.ok ? '✓' : c.state === 'no' ? '✕' : '') + '</span><span>' + esc(c.label) + '</span><span class="cv">' + esc(c.text) + '</span></li>').join('') + '</ul>' +
    '<div class="row-actions" style="margin-top:8px"><label class="checks" style="margin:0"><span style="display:inline-flex;gap:7px;align-items:center;font-size:14px"><input type="checkbox" data-funds="' + esc(b.id) + '"' + (b.fundsChecked ? ' checked' : '') + '> Funds checked</span></label>' + (done === 5 && !['qualified', 'active'].includes(st) ? '<button class="btn small" data-act="status" data-id="' + esc(b.id) + '" data-status="qualified">Mark as qualified</button>' : '') + '</div></section>' +
    '<section class="block"><div class="block-h"><h3>Follow-up</h3>' + followPill(b) + '</div>' +
    '<div class="inline-edit"><input type="date" id="fdate" value="' + esc(b.followUp || '') + '" aria-label="Follow-up date"><button class="btn small" data-act="savedate" data-id="' + esc(b.id) + '">Save date</button>' + (b.followUp ? '<button class="quiet" data-act="cleardate" data-id="' + esc(b.id) + '">Clear</button>' : '') + '</div>' +
    '<label class="field"><span>Follow-up note</span><textarea id="fnote" rows="2" placeholder="What to ask or send next time">' + esc(b.followNote || '') + '</textarea></label><div class="row-actions" style="margin-top:8px"><button class="btn small" data-act="savenote" data-id="' + esc(b.id) + '">Save note</button><button class="quiet" data-act="donefollow" data-id="' + esc(b.id) + '">Followed up · set next week</button></div></section>' +
    '<section class="block"><div class="block-h"><h3>Details</h3><button class="quiet" data-act="editbuyer" data-id="' + esc(b.id) + '">Edit</button></div><dl class="kv">' + kv.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + v + '</dd>').join('') + '</dl>' +
    (b.background ? '<p class="lbl" style="margin-top:12px">Background</p><p class="notes">' + esc(b.background) + '</p>' : '') + (b.plans ? '<p class="lbl" style="margin-top:12px">Plans for the name and staff</p><p class="notes">' + esc(b.plans) + '</p>' : '') +
    (b.notes ? '<p class="lbl" style="margin-top:12px">Notes</p><p class="notes">' + esc(b.notes) + '</p>' : '') + '</section>' +
    '<section class="block"><div class="block-h"><h3>Matching businesses on the map</h3><span class="count">' + matches.length + '</span></div>' +
    (!(b.trades || []).length ? '<p class="muted small">Add the trades they want (tap Edit) to see matches.' + (b.tradesText ? ' They wrote: “' + esc(b.tradesText) + '”.' : '') + '</p>' : matches.length ? matches.map(x => matchHtml(b, x)).join('') : '<p class="muted small">No businesses on the map match these trades yet.</p>') +
    '<p class="muted small" style="margin:10px 0 0">Matches use trade and location only. A business is only marked open to selling if you marked it so on the map.</p></section>' +
    (deals.length ? '<section class="block"><div class="block-h"><h3>Introductions</h3></div>' + deals.map(d => { const bz = businesses().find(x => x.id === d.businessId); const s = ST.data.stages.find(s => s.id === d.stage); return '<div class="match"><div class="match-t"><span class="match-n">' + esc(bz ? bz.name : 'Removed business') + '</span><span class="pill">' + esc(s ? s.name : d.stage) + '</span></div></div>'; }).join('') + '<p class="muted small" style="margin:8px 0 0">Move introductions through their stages on the map’s Buyers tab.</p></section>' : '') +
    (log.length ? '<details class="fold"><summary>History</summary><div class="fold-body"><ul class="log">' + log.map(l => '<li><time>' + esc(fmtWhen(l.at)) + '</time>' + esc(l.text) + '</li>').join('') + '</ul></div></details>' : '') +
    '<p style="margin-top:22px"><button class="quiet" style="color:var(--red)" data-act="delbuyer" data-id="' + esc(b.id) + '">Delete buyer</button></p>' + footer();
}
function prospectAdded(p) { return ST.data && ST.data.buyers.find(b => b.prospectId === p.id || String(b.name || '').toLowerCase() === p.name.toLowerCase()); }
function prospectsHtml() {
  const P = ST.prospects; if (!P) return '<h2>Prospects</h2><p class="muted">Loading…</p>';
  const q = ST.pq.trim().toLowerCase();
  const items = P.items.filter(p => !q || [p.name, p.kind, p.criteria, p.record, p.fit].join(' ').toLowerCase().includes(q));
  return '<div data-lkey="lb:prospects"><div class="profile-head"><h2>Prospects</h2>' + listenBtn('lb:prospects', 'prospects') + '</div>' +
    '<p class="muted small" style="margin-top:0">' + P.items.length + ' organisations that buy established UK businesses. Public sources, checked ' + esc(P.checked) + '. Add one to your pipeline with a tap.</p></div>' +
    '<input class="search" type="search" id="pq" placeholder="Search prospects" value="' + esc(ST.pq) + '" aria-label="Search prospects">' +
    P.groups.map(g => { const list = items.filter(p => p.group === g.id); if (!list.length) return ''; return '<section class="section"><div class="section-h"><h3>' + esc(g.name) + '</h3><span class="count">' + list.length + '</span></div><p class="group-note">' + esc(g.note) + '</p>' +
      list.map(p => { const added = prospectAdded(p); return '<article class="prospect" data-lkey="lb:p:' + esc(p.id) + '"><div class="profile-head"><h3>' + esc(p.name) + '</h3>' + listenBtn('lb:p:' + p.id, p.name) + '</div><p class="kind">' + esc(p.kind) + '</p>' +
        '<dl><dt>What they look for</dt><dd>' + esc(p.criteria) + '</dd><dt>Their record</dt><dd>' + esc(p.record) + '</dd><dt>Best fit</dt><dd>' + esc(p.fit) + '</dd></dl>' +
        '<div class="sources no-listen">' + '<a href="' + esc(p.contact) + '" target="_blank" rel="noopener">' + esc(p.contactLabel || 'Website') + ' ›</a>' + p.sources.filter(s => s !== p.contact && s !== p.website).map((s, i) => '<a href="' + esc(s) + '" target="_blank" rel="noopener">Source ' + (i + 1) + '</a>').join('') + '</div>' +
        '<div class="row-actions no-listen">' + (added ? '<button class="btn small" data-act="buyer" data-id="' + esc(added.id) + '">In your pipeline · open</button>' : '<button class="btn small primary" data-act="addprospect" data-id="' + esc(p.id) + '">Add to pipeline</button>') + '</div></article>'; }).join('') + '</section>'; }).join('') +
    (items.length ? '' : '<div class="empty">No prospects match that search.</div>') + footer();
}
function inboxHtml() {
  const items = ST.inbox || [];
  return '<div class="profile-head"><h2>Sign-ups</h2>' + listenBtn('lb:inbox', 'sign-ups') + '</div>' +
    '<div data-lkey="lb:inbox"><p class="muted small" style="margin-top:0">People who filled in your sign-up page. Nothing joins your pipeline until you approve it.</p></div>' +
    (ST.inboxErr ? '<p class="err">' + esc(ST.inboxErr) + '</p>' : '') +
    (ST.inbox === null ? '<div class="empty">Loading…</div>' : items.length ? items.map(s => '<article class="prospect" data-lkey="lb:s:' + esc(s.id) + '"><div class="profile-head"><h3>' + esc(s.name) + '</h3>' + listenBtn('lb:s:' + s.id, s.name) + '</div><p class="kind">Received ' + esc(fmtWhen(s.receivedAt)) + '</p>' +
      '<dl class="kv">' + [['Email', s.email], ['Phone', s.phone], ['Background', s.background], ['Trades wanted', s.trades], ['Budget', s.budget], ['Locations', s.locations], ['Funding', FUND_LABEL[s.funding] || s.funding], ['Operator or investor', ROLE_LABEL[s.role] === 'Not known yet' ? '' : ROLE_LABEL[s.role]], ['Plans for name and staff', s.plans]].filter(x => x[1]).map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>' +
      '<div class="row-actions no-listen" style="margin-top:14px"><button class="btn small primary" data-act="approve" data-id="' + esc(s.id) + '">Approve</button><button class="btn small" data-act="decline" data-id="' + esc(s.id) + '">Decline</button></div></article>').join('') : '<div class="empty">No sign-ups waiting.</div>') +
    signupLinkCard() + footer();
}
function lockedHtml() {
  return '<section class="locked"><div class="lock-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg></div>' +
    '<h2>Private workspace</h2><p>Enter the same passphrase you use for the Wealth Trade Map. Your buyers are kept privately and shared with the map’s Buyers tab.</p>' +
    '<form id="unlock"><input type="password" id="pass" autocomplete="current-password" placeholder="Passphrase" aria-label="Passphrase" required><button class="btn primary">Unlock</button></form><p class="err" id="unlockerr"></p>' +
    '<p class="small" style="margin-top:14px"><a href="' + MAP_URL + '">Wealth Trade Map ›</a></p></section>';
}

function render() {
  const app = $('#app'), tabs = $('#tabs'), lock = $('#btn-lock');
  if (!KEY() || !ST.unlocked) {
    if (KEY() && !ST.loaded) { app.innerHTML = '<p class="muted" style="text-align:center;margin-top:20vh">Opening your workspace…</p>'; tabs.hidden = true; return; }
    app.innerHTML = lockedHtml(); tabs.hidden = true; lock.hidden = true; paintState(); return;
  }
  if (!ST.data) ST.data = emptyBuyers();
  tabs.hidden = false; lock.hidden = false;
  let html = '';
  if (ST.view === 'buyer') html = buyerHtml(buyerBy(ST.open));
  else if (ST.view === 'pipeline') html = pipelineHtml();
  else if (ST.view === 'prospects') html = prospectsHtml();
  else if (ST.view === 'inbox') html = inboxHtml();
  else html = todayHtml();
  const active = document.activeElement, keepId = active && active.id, sel = keepId && 'selectionStart' in active ? active.selectionStart : null;
  app.innerHTML = html;
  if (keepId && (keepId === 'q' || keepId === 'pq')) { const el = document.getElementById(keepId); if (el) { el.focus(); try { el.setSelectionRange(sel, sel); } catch (e) { } } }
  const main = ST.view === 'buyer' ? 'pipeline' : ST.view;
  tabs.querySelectorAll('button').forEach(b => { if (b.dataset.view === main) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const n = (ST.inbox || []).length, badge = $('#inbox-n'); badge.hidden = !n; badge.textContent = n;
  paintState(); Listen.refresh();
}

/* ---------------- forms ---------------- */
function tradeChecks(b) {
  const has = t => (b.trades || []).some(x => x.kind === t.kind && x.id === t.id);
  return ST.cats.map(c => { const inds = ST.inds.filter(i => i.sector === c.id); return '<fieldset><legend><label><input type="checkbox" name="t" value="cat:' + esc(c.id) + '"' + (has({ kind: 'cat', id: c.id }) ? ' checked' : '') + '> <b>' + esc(c.name) + '</b> (whole type)</label></legend>' +
    inds.map(i => '<label><input type="checkbox" name="t" value="ind:' + esc(i.id) + '"' + (has({ kind: 'ind', id: i.id }) ? ' checked' : '') + '> ' + esc(i.title) + '</label>').join('') + '</fieldset>'; }).join('');
}
const triSel = (name, label, v) => '<label class="field"><span>' + label + '</span><select name="' + name + '">' + ['', 'yes', 'no', 'maybe'].map(x => '<option value="' + x + '"' + ((v || '') === x ? ' selected' : '') + '>' + TRI_LABEL[x] + '</option>').join('') + '</select></label>';
function buyerForm(b) {
  const isNew = !b; b = b || { trades: [], locations: [] };
  dialog('<h2>' + (isNew ? 'Add a buyer' : 'Edit buyer') + '</h2>' +
    '<label class="field"><span>Name</span><input type="text" name="name" value="' + esc(b.name || '') + '" required></label>' +
    '<label class="field"><span>Contact (phone, email or how you met)</span><input type="text" name="contact" value="' + esc(b.contact || '') + '"></label>' +
    '<div class="field"><span>Trades wanted</span><div class="tradepick">' + tradeChecks(b) + '</div></div>' +
    '<div class="two"><label class="field"><span>Budget from (£)</span><input type="text" name="bmin" inputmode="decimal" value="' + esc(b.budgetMin != null ? b.budgetMin : '') + '" placeholder="e.g. 250k"></label><label class="field"><span>Budget to (£)</span><input type="text" name="bmax" inputmode="decimal" value="' + esc(b.budgetMax != null ? b.budgetMax : '') + '" placeholder="e.g. 1m"></label></div>' +
    '<label class="field"><span>Locations (separate with commas)</span><input type="text" name="locations" value="' + esc((b.locations || []).join(', ')) + '" placeholder="e.g. Edinburgh, Scotland, Anywhere in the UK"></label>' +
    '<div class="two"><label class="field"><span>Operator or investor</span><select name="role">' + ['', 'operator', 'investor', 'both'].map(x => '<option value="' + x + '"' + ((b.role || '') === x ? ' selected' : '') + '>' + (x ? ROLE_LABEL[x] : 'Not known yet') + '</option>').join('') + '</select></label>' +
    '<label class="field"><span>Funding</span><select name="funding">' + ['', 'self', 'investors', 'loan', 'mixed'].map(x => '<option value="' + x + '"' + ((b.funding || '') === x ? ' selected' : '') + '>' + (x ? FUND_LABEL[x] : 'Not known yet') + '</option>').join('') + '</select></label></div>' +
    triSel('runs', 'Would run it day to day', b.runsDayToDay) + triSel('keepName', 'Plans to keep the name', b.keepName) + triSel('keepCraft', 'Plans to keep the craft', b.keepCraft) + triSel('keepStaff', 'Plans to keep the staff', b.keepStaff) +
    '<label class="checks" style="margin-top:12px"><span style="display:inline-flex;gap:7px;align-items:center"><input type="checkbox" name="funds"' + (b.fundsChecked ? ' checked' : '') + '> Funds checked</span></label>' +
    '<label class="field"><span>Where they came from</span><input type="text" name="source" value="' + esc(b.source || '') + '" placeholder="e.g. met at a trade fair"></label>' +
    '<label class="field"><span>Background</span><textarea name="background" rows="2">' + esc(b.background || '') + '</textarea></label>' +
    '<label class="field"><span>Plans for the name and staff</span><textarea name="plans" rows="2">' + esc(b.plans || '') + '</textarea></label>' +
    '<label class="field"><span>Notes</span><textarea name="notes" rows="3">' + esc(b.notes || '') + '</textarea></label>' +
    '<div class="btns"><button value="cancel" class="btn" formnovalidate>Cancel</button><button value="ok" class="btn primary">Save</button></div>',
    f => {
      const mn = parseMoney(f.bmin.value), mx = parseMoney(f.bmax.value);
      if (Number.isNaN(mn) || Number.isNaN(mx)) { toast('Budget should be a number, like 250000 or 250k'); return false; }
      const trades = [...f.querySelectorAll('input[name=t]:checked')].map(i => { const [kind, id] = i.value.split(':'); return { kind, id }; });
      const vals = { name: f.name.value.trim(), contact: f.contact.value.trim(), trades, budgetMin: mn, budgetMax: mx, locations: f.locations.value.split(',').map(s => s.trim()).filter(Boolean), role: f.role.value, funding: f.funding.value, runsDayToDay: f.runs.value, keepName: f.keepName.value, keepCraft: f.keepCraft.value, keepStaff: f.keepStaff.value, fundsChecked: f.funds.checked, source: f.source.value.trim(), background: f.background.value.trim(), plans: f.plans.value.trim(), notes: f.notes.value.trim(), updatedAt: nowIso() };
      if (isNew) { const nb = { id: 'b' + uid(), createdAt: nowIso(), status: 'prospect', ...vals }; addLog(nb, 'Added'); ST.data.buyers.push(nb); commit(); go('buyer', { open: nb.id }); }
      else { Object.assign(b, vals); b.updatedAt = nowIso(); commit(); }
      toast('Saved'); return true;
    });
}

/* ---------------- events ---------------- */
async function copyLink() {
  try { await navigator.clipboard.writeText(SIGNUP_URL); toast('Sign-up link copied'); }
  catch (e) { dialog('<h2>Sign-up link</h2><input type="text" readonly value="' + esc(SIGNUP_URL) + '" onclick="this.select()"><div class="btns"><button value="ok" class="btn primary">Done</button></div>'); }
}
document.addEventListener('click', async e => {
  const tb = e.target.closest('#tabs button'); if (tb) { go(tb.dataset.view, { filter: tb.dataset.view === 'pipeline' ? ST.filter : ST.filter }); return; }
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act, id = a.dataset.id, b = id ? buyerBy(id) : null;
  switch (act) {
    case 'view': go(a.dataset.view); if (a.dataset.view === 'inbox') loadInbox(); break;
    case 'filter': ST.filter = a.dataset.filter; go('pipeline'); break;
    case 'buyer': go('buyer', { open: id }); break;
    case 'addbuyer': buyerForm(null); break;
    case 'editbuyer': if (b) buyerForm(b); break;
    case 'copylink': copyLink(); break;
    case 'status': if (b && b.status !== a.dataset.status) { b.status = a.dataset.status; b.updatedAt = nowIso(); addLog(b, 'Moved to ' + pipeName(b.status)); commit(); } break;
    case 'savedate': if (b) { const v = $('#fdate').value; b.followUp = v || ''; b.updatedAt = nowIso(); if (v) addLog(b, 'Follow-up set for ' + fmtDay(v)); commit(); toast('Follow-up saved'); } break;
    case 'cleardate': if (b) { b.followUp = ''; commit(); } break;
    case 'savenote': if (b) { b.followNote = $('#fnote').value.trim(); b.updatedAt = nowIso(); commit(); toast('Note saved'); } break;
    case 'donefollow': if (b) { b.followUp = addDays(7); b.updatedAt = nowIso(); addLog(b, 'Followed up' + (b.followNote ? ': ' + b.followNote : '')); commit(); toast('Logged. Next follow-up in a week.'); } break;
    case 'shortlist': {
      if (!b) break; const biz = a.dataset.biz;
      if (!ST.data.deals.some(d => d.buyerId === b.id && d.businessId === biz)) { ST.data.deals.push({ id: 'd' + uid(), buyerId: b.id, businessId: biz, stage: ST.data.stages[0].id, note: '', history: [{ stage: ST.data.stages[0].id, at: nowIso() }], createdAt: nowIso(), updatedAt: nowIso() }); addLog(b, 'Shortlisted an introduction'); commit(); toast('Shortlisted. Track it on the map’s Buyers tab.'); }
      break; }
    case 'addprospect': {
      const p = ST.prospects && ST.prospects.items.find(x => x.id === id); if (!p || prospectAdded(p)) break;
      const nb = { id: 'b' + uid(), name: p.name, contact: p.contact, trades: (p.trades || []).map(t => ({ ...t })), budgetMin: null, budgetMax: null, locations: (p.locations || []).slice(), runsDayToDay: '', keepName: '', keepCraft: '', keepStaff: '', fundsChecked: false, source: 'Prospects list', notes: 'What they look for: ' + p.criteria + '\nTheir record: ' + p.record, createdAt: nowIso(), updatedAt: nowIso(), status: 'prospect', followUp: '', followNote: '', prospectId: p.id, website: p.website };
      addLog(nb, 'Added from Prospects'); ST.data.buyers.push(nb); commit(); toast('Added to your pipeline'); break; }
    case 'delbuyer': {
      if (!b) break; const n = ST.data.deals.filter(d => d.buyerId === id).length;
      const ok = await askConfirm('Delete “' + (b.name || 'this buyer') + '”?', (n ? 'Their ' + n + ' introduction' + (n === 1 ? '' : 's') + ' on the map will be removed too. ' : '') + 'This removes the buyer from Legacy Buyers and the map’s Buyers tab.');
      if (!ok) break; ST.data.buyers = ST.data.buyers.filter(x => x.id !== id); ST.data.deals = ST.data.deals.filter(d => d.buyerId !== id); commit({ quiet: true }); go('pipeline'); toast('Buyer deleted'); break; }
    case 'approve': {
      const s = (ST.inbox || []).find(x => x.id === id); if (!s) break;
      a.disabled = true;
      try {
        const r = await fetch(SYNC_URL + '/intake/approve', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers() }, body: JSON.stringify({ id }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json(); ST.inbox = ST.inbox.filter(x => x.id !== id);
        if (!ST.dirty) { ST.loaded = false; await load(true); }
        toast('Approved and added to your pipeline'); if (j.buyerId && buyerBy(j.buyerId)) go('buyer', { open: j.buyerId }); else render();
      } catch (err) { toast('Could not approve just now. Try again.'); a.disabled = false; }
      break; }
    case 'decline': {
      const s = (ST.inbox || []).find(x => x.id === id); if (!s) break;
      const ok = await askConfirm('Decline “' + s.name + '”?', 'This deletes their sign-up. It cannot be undone.', 'Decline');
      if (!ok) break;
      try { const r = await fetch(SYNC_URL + '/intake/decline', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers() }, body: JSON.stringify({ id }) }); if (!r.ok) throw new Error(); ST.inbox = ST.inbox.filter(x => x.id !== id); render(); toast('Sign-up declined'); }
      catch (err) { toast('Could not decline just now. Try again.'); }
      break; }
    case 'usetheirs': if (ST.conflict) { ST.data = ST.conflict.data; ST.rev = ST.conflict.rev; ST.conflict = null; ST.dirty = false; saveLocal(); render(); } break;
    case 'keepmine': if (ST.conflict) { const ok = await askConfirm('Keep this device’s version?', 'This replaces the newer buyer changes saved from the other device.', 'Keep mine', false); if (!ok) break; ST.rev = ST.conflict.rev; ST.conflict = null; ST.dirty = true; push(true); } break;
  }
});
document.addEventListener('change', e => {
  const f = e.target.closest('[data-funds]'); if (f) { const b = buyerBy(f.dataset.funds); if (b) { b.fundsChecked = f.checked; b.updatedAt = nowIso(); addLog(b, f.checked ? 'Funds checked' : 'Funds marked not checked'); commit(); } }
});
document.addEventListener('input', e => {
  if (e.target.id === 'q') { ST.q = e.target.value; render(); }
  if (e.target.id === 'pq') { ST.pq = e.target.value; render(); }
});
document.addEventListener('submit', async e => {
  if (e.target.id !== 'unlock') return;
  e.preventDefault(); const k = $('#pass').value.trim(); if (!k) return;
  const err = $('#unlockerr'); err.textContent = 'Checking…';
  try {
    const r = await fetch(SYNC_URL + '/check', { headers: { 'X-App-Key': k } });
    if (r.status === 401) { err.textContent = 'That passphrase did not work.'; return; }
    if (!r.ok) throw new Error();
    localStorage.setItem(LS.key, k); ST.loaded = false; await load(true); loadSellers(); loadInbox();
  } catch (x) { err.textContent = 'Could not check the passphrase. Are you online?'; }
});
$('#btn-lock').onclick = async () => { const ok = await askConfirm('Lock this workspace?', 'Your buyers stay saved privately. You will need the passphrase to open them again on this device.', 'Lock', false); if (!ok) return; forgetLocal(); Listen.stop(); render(); };
$('#tabs').hidden = true;
window.addEventListener('popstate', () => { const v = location.hash.slice(1); if (['today', 'pipeline', 'prospects', 'inbox'].includes(v)) { ST.view = v; render(); } else if (v.startsWith('buyer=')) { ST.view = 'buyer'; ST.open = v.slice(6); render(); } });
addEventListener('online', () => { if (ST.dirty) push(); else if (ST.loaded) load(true); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ST.loaded && !ST.dirty && !(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName))) { load(true); loadInbox(); } });

(function start() {
  const h = location.hash.slice(1); if (['pipeline', 'prospects', 'inbox'].includes(h)) ST.view = h;
  loadPublic();
  if (KEY()) { load(true); loadSellers(); loadInbox(); } else render();
})();
