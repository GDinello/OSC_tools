/* Open OSC Controller for Ableton: browser side.
 * OSC mode: sends JSON over a WebSocket to bridge/osc-bridge.js, which turns it into real OSC (UDP).
 * MIDI mode: sends MIDI straight from the browser with Web MIDI (no bridge needed).
 */
'use strict';

// ---------------------------------------------------------------- presets
const range = (n) => [...Array(n).keys()];

const PRESETS = {
  abletonosc: {
    name: 'Ableton Mixer (AbletonOSC)',
    test: { address: '/live/test', args: '' },
    sections: [
      { title: 'Track volume', color: 0, controls: range(8).map((i) => ({
        type: 'fader', label: `Trk ${i + 1}`, address: '/live/track/set/volume', args: `${i}`, min: 0, max: 1, value: 0.85 })) },
      { title: 'Mute', color: 1, controls: range(8).map((i) => ({
        type: 'toggle', label: `Mute ${i + 1}`, address: '/live/track/set/mute', args: `${i}`, min: 0, max: 1, int: true })) },
      { title: 'Launch scene', color: 2, controls: range(8).map((i) => ({
        type: 'push', label: `Scene ${i + 1}`, address: '/live/scene/fire', args: `${i}`, sendValue: false, release: false })) },
      { title: 'Transport', color: 4, controls: [
        { type: 'push', label: '▶ Play', address: '/live/song/start_playing', sendValue: false, release: false },
        { type: 'push', label: '■ Stop', address: '/live/song/stop_playing', sendValue: false, release: false },
        { type: 'push', label: 'Tap tempo', address: '/live/song/tap_tempo', sendValue: false, release: false },
        { type: 'fader', wide: true, label: 'Tempo', address: '/live/song/set/tempo', min: 60, max: 180, value: 0.5 },
      ] },
      { title: 'XY: Track 1 pan ↔ / send A ↕', color: 3, controls: [
        { type: 'xy', label: 'Track 1', combined: false,
          x: { address: '/live/track/set/panning', args: '0', min: -1, max: 1 },
          y: { address: '/live/track/set/send', args: '0 0', min: 0, max: 1 }, value: [0.5, 0] },
      ] },
    ],
  },
  generic: {
    name: 'Generic OSC (/fader/1 …)',
    test: { address: '/ping', args: '' },
    sections: [
      { title: 'Faders', color: 0, controls: range(8).map((i) => ({
        type: 'fader', label: `Fader ${i + 1}`, address: `/fader/${i + 1}`, min: 0, max: 1 })) },
      { title: 'Toggles', color: 1, controls: range(8).map((i) => ({
        type: 'toggle', label: `Toggle ${i + 1}`, address: `/toggle/${i + 1}`, min: 0, max: 1, int: true })) },
      { title: 'Pads', color: 2, controls: range(8).map((i) => ({
        type: 'push', label: `Pad ${i + 1}`, address: `/pad/${i + 1}`, min: 0, max: 1, int: true, sendValue: true, release: true })) },
      { title: 'Slider', color: 4, controls: [
        { type: 'fader', wide: true, label: 'Slider', address: '/slider/1', min: 0, max: 1 }] },
      { title: 'XY pad', color: 3, controls: [
        { type: 'xy', label: 'XY', combined: true, x: { address: '/xy/1', args: '', min: 0, max: 1 },
          y: { address: '', args: '', min: 0, max: 1 }, value: [0.5, 0.5] }] },
    ],
  },
};

// ---------------------------------------------------------------- state
const LS = 'openosc.';
const store = {
  get(k, d) { try { const v = localStorage.getItem(LS + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} },
};

const isBridgePage = location.protocol === 'http:' && !!location.host;
const state = {
  mode: store.get('mode', 'osc'),
  bridgeUrl: store.get('bridgeUrl', '') || (isBridgePage ? `ws://${location.host}` : 'ws://localhost:8080'),
  oscHost: store.get('oscHost', '127.0.0.1'),
  oscPort: store.get('oscPort', 11000),
  midiOutId: store.get('midiOutId', ''),
  midiCh: store.get('midiCh', 1),
  editing: false,
  monitor: store.get('monitor', false),
  layout: null,
};
if (isBridgePage && !store.get('bridgeUrlSetByUser', false)) state.bridgeUrl = `ws://${location.host}`;

function loadInitialLayout() {
  const m = location.hash.match(/layout=([^&]+)/);
  if (m) {
    try {
      const l = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
      history.replaceState(null, '', location.pathname + location.search);
      return l;
    } catch (e) { console.warn('Bad layout link', e); }
  }
  return store.get('layout', null) || clone(PRESETS.abletonosc);
}
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- helpers
const $ = (s) => document.querySelector(s);
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const fmt = (v) => (Number.isInteger(v) ? String(v) : (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(3)));

function parseArgs(str) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(str || ''))) {
    if (m[1] !== undefined) out.push({ type: 's', value: m[1] });
    else if (/^-?\d+$/.test(m[2])) out.push({ type: 'i', value: parseInt(m[2], 10) });
    else if (/^-?\d*\.\d+$|^-?\d+\.\d*$/.test(m[2])) out.push({ type: 'f', value: parseFloat(m[2]) });
    else out.push({ type: 's', value: m[2] });
  }
  return out;
}
const scale = (n, lo, hi, asInt) => { const v = lo + n * (hi - lo); return asInt ? Math.round(v) : v; };
const unscale = (v, lo, hi) => (hi === lo ? 0 : clamp01((v - lo) / (hi - lo)));

// ---------------------------------------------------------------- monitor
const monEl = $('#monitor');
const monLines = [];
function log(kind, text) {
  if (!state.monitor && kind !== 'sys') return;
  monLines.push(`<span class="${kind}">${kind === 'out' ? '→' : kind === 'in' ? '←' : '•'} ${text.replace(/</g, '&lt;')}</span>`);
  if (monLines.length > 150) monLines.splice(0, monLines.length - 150);
  if (!state.monitor) return;
  monEl.innerHTML = monLines.join('\n');
  monEl.scrollTop = monEl.scrollHeight;
}
const argText = (args) => args.map((a) => (a.type === 'f' ? fmt(a.value) : a.type === 's' ? `"${a.value}"` : a.value)).join(' ');

// ---------------------------------------------------------------- transport: OSC over bridge
let ws = null, wsOk = false, wsTimer = null, lastReply = 0, bridgeInfo = null;

function connectBridge() {
  clearTimeout(wsTimer);
  if (ws) { ws.onclose = null; try { ws.close(); } catch {} }
  ws = null; wsOk = false; updateStatus();
  if (state.mode !== 'osc') return;
  let url = state.bridgeUrl.trim();
  if (!/^wss?:\/\//.test(url)) url = 'ws://' + url;
  try { ws = new WebSocket(url); } catch (e) { showBanner(mixedContentHelp(url)); return; }
  ws.onopen = () => {
    wsOk = true; hideBanner(); updateStatus();
    ws.send(JSON.stringify({ t: 'config', host: state.oscHost, port: Number(state.oscPort) }));
    log('sys', `connected to bridge ${url}`);
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.t === 'hello') { bridgeInfo = m; updateStatus(); if ($('#phones').open) showPhoneQR(); }
    else if (m.t === 'osc') onIncoming(m.address, m.args);
  };
  ws.onclose = () => {
    const was = wsOk; wsOk = false; ws = null; updateStatus();
    if (was) log('sys', 'bridge disconnected');
    if (!was) showBanner(bridgeHelp(url));
    wsTimer = setTimeout(connectBridge, 2000);
  };
}

function sendOSC(address, args, quiet) {
  if (!address) return;
  if (!quiet) log('out', `${address} ${argText(args)}`);
  if (wsOk) ws.send(JSON.stringify({ t: 'osc', address, args }));
}
// Many messages at once (the Devices tab asks for every parameter): one Monitor line instead of hundreds.
function sendOSCBatch(msgs) {
  if (!msgs.length) return;
  log('out', `${msgs[0].address} … (${msgs.length} messages)`);
  if (wsOk) ws.send(JSON.stringify({ t: 'batch', msgs }));
}

function onIncoming(address, args) {
  lastReply = Date.now();
  const dev = window.Devices ? Devices.onOSC(address, args) : false;
  if (dev !== 'quiet') log('in', `${address} ${args.map((a) => (typeof a === 'number' && !Number.isInteger(a) ? fmt(a) : JSON.stringify(a))).join(' ')}`);
  if (address === '/live/test' || testPending) { testPending = false; flashStatus('Ableton replied ✓'); }
  applyFeedback(address, args);
  updateStatus();
}

// ---------------------------------------------------------------- transport: Web MIDI
let midi = null, midiOut = null;
async function initMIDI(force) {
  if (state.mode !== 'midi' && !force) return updateStatus();
  if (!navigator.requestMIDIAccess) {
    showBanner('This browser has no Web MIDI. Use <b>Chrome</b> or <b>Edge</b> on a computer, or switch to OSC mode in ⚙︎ Settings.');
    return updateStatus();
  }
  if (!window.isSecureContext) {
    showBanner('Web MIDI only works on <code>https://</code> pages or <code>http://localhost</code>. Open this page from GitHub Pages on the computer running Ableton.');
    return updateStatus();
  }
  try {
    midi = midi || await navigator.requestMIDIAccess();
    midi.onstatechange = () => { fillMidiOutputs(); pickMidiOut(); updateStatus(); };
    fillMidiOutputs(); pickMidiOut(); hideBanner();
  } catch (e) {
    showBanner('MIDI access was blocked. Allow MIDI for this site in the browser\'s address-bar settings, then reload.');
  }
  updateStatus();
}
function fillMidiOutputs() {
  const sel = $('#midiOut'); sel.innerHTML = '';
  const outs = midi ? [...midi.outputs.values()] : [];
  if (!outs.length) sel.innerHTML = '<option value="">(no MIDI outputs found)</option>';
  for (const o of outs) sel.add(new Option(o.name, o.id));
  sel.value = state.midiOutId;
}
function pickMidiOut() {
  if (!midi) return;
  const outs = [...midi.outputs.values()];
  midiOut = outs.find((o) => o.id === state.midiOutId)
    || outs.find((o) => /iac|loopmidi|virtual|bus/i.test(o.name)) || outs[0] || null;
  if (midiOut) { state.midiOutId = midiOut.id; $('#midiOut').value = midiOut.id; }
}
function sendMIDI(bytes, desc) {
  log('out', `MIDI ${desc}`);
  if (midiOut) midiOut.send(bytes);
}

// ---------------------------------------------------------------- status / banner
let flashUntil = 0, flashMsg = '';
function flashStatus(msg) { flashMsg = msg; flashUntil = Date.now() + 2500; updateStatus(); setTimeout(updateStatus, 2600); }
function updateStatus() {
  const dot = $('#statusDot'), txt = $('#statusText');
  let cls = '', t = '';
  if (state.mode === 'osc') {
    if (!wsOk) { t = 'Bridge not connected'; }
    else {
      cls = Date.now() - lastReply < 10000 ? 'ok' : 'warn';
      const tgt = bridgeInfo ? `${bridgeInfo.target.host}:${bridgeInfo.target.port}` : `${state.oscHost}:${state.oscPort}`;
      t = `OSC → ${tgt}`;
    }
  } else {
    if (midiOut) { cls = 'ok'; t = `MIDI → ${midiOut.name} (ch ${state.midiCh})`; } else t = 'No MIDI output';
  }
  if (Date.now() < flashUntil) { t = flashMsg; cls = 'ok'; }
  dot.className = 'dot ' + cls; txt.textContent = t;
  $('#testBtn').hidden = state.mode !== 'osc';
  // Only offer the QR on the computer running the bridge (a phone that's already joined doesn't need it).
  const onBridgeComputer = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === 'https:';
  $('#phoneBtn').hidden = !(state.mode === 'osc' && wsOk && bridgeInfo?.urls?.length && onBridgeComputer);
  $('#syncBtn').hidden = state.mode !== 'osc' || !syncRequests().length || currentTab !== 'controls';
  if (currentTab === 'devices' && window.Devices) {
    const msg = devicesStatus();
    if (msg !== lastDevStatus) { lastDevStatus = msg; Devices.setStatus(msg); if (!msg) Devices.reconnect(); }
  }
}
let lastDevStatus = null;
function showBanner(html) { const b = $('#banner'); b.innerHTML = html; b.hidden = false; }
function hideBanner() { $('#banner').hidden = true; }

// On GitHub Pages (owner.github.io/repo/), link straight to the ready-made bridge apps in the repo's "bridge" release.
function bridgeDownloads() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  if (!m) return null;
  const repo = location.pathname.split('/')[1] || `${m[1]}.github.io`;
  const base = `https://github.com/${m[1]}/${repo}/releases/download/bridge/`;
  return { mac: base + 'OSC-Bridge-Mac.zip', win: base + 'OSC-Bridge-Windows.exe', linux: base + 'OSC-Bridge-Linux.tar.gz',
           readme: `https://github.com/${m[1]}/${repo}#readme` };
}
const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function bridgeHelp(url) {
  if (location.protocol === 'https:' && !/\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) return mixedContentHelp(url);
  const buttons = `<br><button onclick="openSettings()">Settings</button> <button onclick="switchToMidi()">Use MIDI instead (no bridge)</button>`;
  if (isPhone()) {
    return `<b>Phones connect through the bridge on the computer running Ableton.</b><br>
      Start the OSC Bridge app on that computer, then scan the QR code it shows. That opens the controller from the bridge itself.`;
  }
  const dl = bridgeDownloads();
  if (dl) {
    const win = /Windows/.test(navigator.userAgent), mac = /Mac/.test(navigator.userAgent);
    const link = (href, label, main) => `<a class="dl${main ? ' main' : ''}" href="${href}">${label}</a>`;
    return `<b>Start the OSC Bridge app to connect to Ableton.</b> It's one download, with nothing else to install.<br>
      ${link(dl.mac, '⬇ Mac', mac)} ${link(dl.win, '⬇ Windows', win)} ${link(dl.linux, 'Linux', false)}
      &nbsp;<a href="${dl.readme}" target="_blank" rel="noopener">First-time setup help</a><br>
      Double-click the downloaded app and keep its window open. This page connects by itself.${buttons}`;
  }
  return `<b>Can't reach the OSC bridge</b> at <code>${url}</code>.<br>
    On the computer running Ableton, start the <b>OSC Bridge</b> app (or run <code>node bridge/osc-bridge.js</code>). This page then connects by itself.<br>
    Using a phone? Scan the QR code in the bridge window instead of opening this page.${buttons}`;
}
function mixedContentHelp(url) {
  return `<b>This https page can't connect to <code>${url}</code>.</b> Browsers only let secure pages reach <code>localhost</code>.<br>
    On a phone or tablet, open the <code>http://…:8080</code> address shown in the bridge window instead.`;
}
// openSettings() and switchToMidi() are global functions, so the banner's onclick buttons can call them.
function switchToMidi() { setMode('midi'); }

// ---------------------------------------------------------------- controls
// Each rendered control: { def, el, value(s), send(), set(n) }
let controls = [];
let pending = new Set(); let raf = 0;
function queue(c) { pending.add(c); if (!raf) raf = requestAnimationFrame(flush); }
function flush() { raf = 0; for (const c of pending) c.send(); pending.clear(); }

function axisMsgs(ax, n) {
  return { address: ax.address, args: [...parseArgs(ax.args), { type: ax.int ? 'i' : 'f', value: scale(n, +ax.min, +ax.max, ax.int) }] };
}

function makeControl(def, color, midiSlot) {
  const el = document.createElement('div');
  el.className = `ctl ${def.type}${def.wide ? ' wide' : ''}`;
  el.style.setProperty('--c', `var(--c${color % 5})`);
  const lbl = Object.assign(document.createElement('div'), { className: 'lbl', textContent: def.label || '' });
  const addr = Object.assign(document.createElement('div'), { className: 'addr' });
  el.append(lbl, addr);
  const c = { def, el, midi: midiSlot };
  const lo = () => (def.min ?? 0), hi = () => (def.max ?? 1);

  const describe = () => {
    if (state.mode === 'midi') {
      addr.textContent = def.type === 'push' ? `note ${c.midi.note}` : def.type === 'xy' ? `CC ${c.midi.cc} / ${c.midi.cc + 1}` : `CC ${c.midi.cc}`;
    } else if (def.type === 'xy') {
      addr.textContent = def.combined ? `${def.x.address} ${def.x.args || ''}` : `${def.x.address} ${def.x.args || ''} · ${def.y.address} ${def.y.args || ''}`;
    } else addr.textContent = `${def.address || '(no address)'} ${def.args || ''}`;
  };
  c.describe = describe;

  if (def.type === 'fader') {
    const fill = Object.assign(document.createElement('div'), { className: 'fill' });
    const val = Object.assign(document.createElement('div'), { className: 'val' });
    el.append(fill, val);
    c.n = def.value ?? 0;
    c.draw = () => {
      if (def.wide) fill.style.width = `${c.n * 100}%`; else fill.style.height = `${c.n * 100}%`;
      val.textContent = state.mode === 'midi' ? Math.round(c.n * 127) : fmt(scale(c.n, lo(), hi(), def.int));
    };
    c.send = () => {
      if (state.mode === 'midi') return sendMIDI([0xb0 + state.midiCh - 1, c.midi.cc, Math.round(c.n * 127)], `CC ${c.midi.cc} = ${Math.round(c.n * 127)}`);
      const m = axisMsgs(def, c.n); sendOSC(m.address, m.args);
    };
    drag(el, (x, y) => { c.n = clamp01(def.wide ? x : 1 - y); c.draw(); queue(c); def.value = c.n; });
  } else if (def.type === 'toggle' || def.type === 'push') {
    c.n = 0;
    c.draw = () => el.classList.toggle('on', c.n > 0.5);
    c.send = (isRelease) => {
      if (state.mode === 'midi') {
        if (def.type === 'push') return sendMIDI([(c.n ? 0x90 : 0x80) + state.midiCh - 1, c.midi.note, c.n ? 127 : 0], `note ${c.midi.note} ${c.n ? 'on' : 'off'}`);
        return sendMIDI([0xb0 + state.midiCh - 1, c.midi.cc, c.n ? 127 : 0], `CC ${c.midi.cc} = ${c.n ? 127 : 0}`);
      }
      if (def.type === 'push' && isRelease && def.release === false) return;
      const args = parseArgs(def.args);
      if (def.type === 'toggle' || def.sendValue !== false) args.push({ type: def.int ? 'i' : 'f', value: c.n ? hi() : lo() });
      sendOSC(def.address, args);
    };
    el.addEventListener('pointerdown', (e) => {
      if (state.editing) return;
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      if (def.type === 'toggle') { c.n = c.n ? 0 : 1; c.draw(); c.send(); return; }
      c.n = 1; c.draw(); c.send(false);
      const up = () => { el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); c.n = 0; c.draw(); c.send(true); };
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  } else if (def.type === 'xy') {
    const ch = Object.assign(document.createElement('div'), { className: 'cross-h' });
    const cv = Object.assign(document.createElement('div'), { className: 'cross-v' });
    const puck = Object.assign(document.createElement('div'), { className: 'puck' });
    const val = Object.assign(document.createElement('div'), { className: 'val' });
    el.append(ch, cv, puck, val);
    [c.nx, c.ny] = def.value || [0.5, 0.5];
    c.draw = () => {
      puck.style.left = cv.style.left = `${c.nx * 100}%`;
      puck.style.top = ch.style.top = `${(1 - c.ny) * 100}%`;
      val.textContent = state.mode === 'midi' ? `${Math.round(c.nx * 127)} , ${Math.round(c.ny * 127)}`
        : `${fmt(scale(c.nx, +def.x.min, +def.x.max))} , ${fmt(scale(c.ny, +(def.combined ? def.x : def.y).min, +(def.combined ? def.x : def.y).max))}`;
    };
    c.send = () => {
      if (state.mode === 'midi') {
        sendMIDI([0xb0 + state.midiCh - 1, c.midi.cc, Math.round(c.nx * 127)], `CC ${c.midi.cc} = ${Math.round(c.nx * 127)}`);
        return sendMIDI([0xb0 + state.midiCh - 1, c.midi.cc + 1, Math.round(c.ny * 127)], `CC ${c.midi.cc + 1} = ${Math.round(c.ny * 127)}`);
      }
      if (def.combined) {
        const m = axisMsgs(def.x, c.nx);
        m.args.push({ type: 'f', value: scale(c.ny, +def.x.min, +def.x.max) });
        return sendOSC(m.address, m.args);
      }
      const mx = axisMsgs(def.x, c.nx), my = axisMsgs(def.y, c.ny);
      sendOSC(mx.address, mx.args); sendOSC(my.address, my.args);
    };
    drag(el, (x, y) => { c.nx = clamp01(x); c.ny = clamp01(1 - y); def.value = [c.nx, c.ny]; c.draw(); queue(c); });
  }

  el.addEventListener('click', () => { if (state.editing) openEditor(c); });
  describe(); c.draw();
  return c;
}

function drag(el, onMove) {
  let id = null;
  const at = (e) => { const r = el.getBoundingClientRect(); onMove((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); };
  el.addEventListener('pointerdown', (e) => {
    if (state.editing || id !== null) return;
    id = e.pointerId; el.setPointerCapture(id); el.dataset.touching = '1'; e.preventDefault(); at(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === id) at(e); });
  const end = (e) => { if (e.pointerId === id) { id = null; delete el.dataset.touching; persist(); } };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}

function render() {
  const surface = $('#surface'); surface.innerHTML = ''; controls = [];
  let cc = 20, note = 36;
  state.layout.sections.forEach((sec, si) => {
    const s = document.createElement('section'); s.className = 'section';
    const h = document.createElement('h4'); h.textContent = sec.title || ''; s.append(h);
    const g = document.createElement('div'); g.className = 'grid';
    const types = new Set(sec.controls.map((c) => c.type));
    const faderRow = types.size === 1 && types.has('fader') && !sec.controls.some((c) => c.wide);
    g.style.gridTemplateColumns = faderRow ? `repeat(${sec.controls.length}, minmax(0, 1fr))`
      : `repeat(auto-fit, minmax(${types.has('xy') ? 220 : 76}px, 1fr))`;
    if (types.has('xy')) g.style.maxWidth = '560px';
    for (const def of sec.controls) {
      const slot = def.type === 'push' ? { note: note++ } : def.type === 'xy' ? { cc: (cc += 2) - 2 } : { cc: cc++ };
      const c = makeControl(def, sec.color ?? si, slot);
      if (def.wide) c.el.style.gridColumn = '1 / -1';
      g.append(c.el); controls.push(c);
    }
    s.append(g); surface.append(s);
  });
  updateStatus();
}

// ---------------------------------------------------------------- feedback from Ableton
function prefixMatches(prefix, args) {
  if (args.length < prefix.length) return false;
  return prefix.every((p, i) => p.value == args[i]); // loose: 0 == 0.0
}
function matchAxis(ax, address, args) {
  if (!ax || !ax.address) return null;
  if (address !== ax.address && address !== ax.address.replace('/set/', '/get/')) return null;
  const p = parseArgs(ax.args);
  if (!prefixMatches(p, args)) return null;
  const v = args[p.length];
  return typeof v === 'number' ? { v, rest: args.slice(p.length) } : null;
}
function applyFeedback(address, args) {
  for (const c of controls) {
    if (c.el.dataset.touching) continue;
    const d = c.def;
    if (d.type === 'xy') {
      const mx = matchAxis(d.x, address, args);
      if (mx) { c.nx = unscale(mx.v, +d.x.min, +d.x.max); if (d.combined && typeof mx.rest[1] === 'number') c.ny = unscale(mx.rest[1], +d.x.min, +d.x.max); }
      const my = !d.combined && matchAxis(d.y, address, args);
      if (my) c.ny = unscale(my.v, +d.y.min, +d.y.max);
      if (mx || my) { d.value = [c.nx, c.ny]; c.draw(); }
    } else {
      const m = matchAxis(d, address, args);
      if (!m) continue;
      if (d.type === 'fader') { c.n = d.value = unscale(m.v, d.min ?? 0, d.max ?? 1); }
      else if (d.type === 'toggle') { c.n = m.v > ((d.min ?? 0) + (d.max ?? 1)) / 2 ? 1 : 0; }
      else continue;
      c.draw();
    }
  }
}
function syncRequests() {
  const reqs = [];
  const add = (ax) => { if (ax && ax.address && ax.address.startsWith('/live/') && ax.address.includes('/set/')) reqs.push({ address: ax.address.replace('/set/', '/get/'), args: parseArgs(ax.args) }); };
  for (const c of controls) { if (c.def.type === 'xy') { add(c.def.x); if (!c.def.combined) add(c.def.y); } else if (c.def.type !== 'push') add(c.def); }
  return reqs;
}

// ---------------------------------------------------------------- editor
let editing = null;
function openEditor(c) {
  editing = c;
  const d = c.def, f = $('#editorForm');
  $('#edTitle').textContent = `Edit ${d.type === 'xy' ? 'XY pad' : d.type}`;
  f.label.value = d.label || '';
  f.querySelector('.ed-single').hidden = d.type === 'xy';
  f.querySelector('.ed-xy').hidden = d.type !== 'xy';
  f.querySelector('.ed-push').hidden = d.type !== 'push';
  if (d.type === 'xy') {
    f.combined.checked = !!d.combined;
    for (const a of ['x', 'y']) for (const k of ['address', 'args', 'min', 'max']) f[`${a}.${k}`].value = d[a]?.[k] ?? '';
  } else {
    f.address.value = d.address || ''; f.args.value = d.args || '';
    f.min.value = d.min ?? 0; f.max.value = d.max ?? 1; f.int.checked = !!d.int;
    f.sendValue.checked = d.sendValue !== false; f.release.checked = d.release !== false;
  }
  const preview = () => {
    const show = (addr, args, extra) => `<code>${addr || '(no address)'} ${argText([...parseArgs(args), ...extra])}</code>`;
    if (d.type === 'xy') {
      $('#edPreview').innerHTML = f.combined.checked ? `Sends ${show(f['x.address'].value, f['x.args'].value, [{ type: 'f', value: 0.5 }, { type: 'f', value: 0.5 }])}`
        : `Sends ${show(f['x.address'].value, f['x.args'].value, [{ type: 'f', value: 0.5 }])} and ${show(f['y.address'].value, f['y.args'].value, [{ type: 'f', value: 0.5 }])}`;
      f.querySelector('[data-axis=y]').hidden = f.combined.checked;
    } else {
      const withVal = d.type !== 'push' || f.sendValue.checked;
      const v = { type: f.int.checked ? 'i' : 'f', value: f.int.checked ? Math.round(+f.max.value) : +f.max.value };
      $('#edPreview').innerHTML = `Example: ${show(f.address.value, f.args.value, withVal ? [v] : [])}<br>Tip: put numbers before the value here (like the track number). Track 1 is <code>0</code> in AbletonOSC.`;
    }
  };
  f.oninput = preview; preview();
  $('#editor').showModal();
}
$('#editor').addEventListener('close', () => {
  if ($('#editor').returnValue !== 'save' || !editing) return;
  const d = editing.def, f = $('#editorForm');
  d.label = f.label.value;
  if (d.type === 'xy') {
    d.combined = f.combined.checked;
    for (const a of ['x', 'y']) {
      d[a] = d[a] || {};
      d[a].address = f[`${a}.address`].value.trim(); d[a].args = f[`${a}.args`].value.trim();
      d[a].min = parseFloat(f[`${a}.min`].value) || 0; d[a].max = f[`${a}.max`].value === '' ? 1 : parseFloat(f[`${a}.max`].value);
    }
  } else {
    d.address = f.address.value.trim(); d.args = f.args.value.trim();
    d.min = parseFloat(f.min.value) || 0; d.max = f.max.value === '' ? 1 : parseFloat(f.max.value); d.int = f.int.checked;
    if (d.type === 'push') { d.sendValue = f.sendValue.checked; d.release = f.release.checked; }
  }
  persist(); render();
});

// ---------------------------------------------------------------- settings
function openSettings() {
  document.querySelectorAll('input[name=mode]').forEach((r) => (r.checked = r.value === state.mode));
  $('#bridgeUrl').value = state.bridgeUrl; $('#oscHost').value = state.oscHost; $('#oscPort').value = state.oscPort;
  showModeFields(); $('#settings').showModal();
}
function showModeFields() {
  const m = document.querySelector('input[name=mode]:checked').value;
  document.querySelectorAll('fieldset[data-mode]').forEach((f) => (f.hidden = f.dataset.mode !== m));
}
function setMode(m) {
  state.mode = m; store.set('mode', m); hideBanner();
  if (m === 'osc') connectBridge(); else { connectBridge(); initMIDI(); }
  for (const c of controls) { c.describe(); c.draw(); }
  updateStatus();
}
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', () => { showModeFields(); if (r.value === 'midi') initMIDI(true); }));
$('#settings').addEventListener('close', () => {
  const mode = document.querySelector('input[name=mode]:checked').value;
  const url = $('#bridgeUrl').value.trim() || state.bridgeUrl;
  const host = $('#oscHost').value.trim() || '127.0.0.1', port = Number($('#oscPort').value) || 11000;
  const urlChanged = url !== state.bridgeUrl;
  if (urlChanged) store.set('bridgeUrlSetByUser', true);
  const targetChanged = host !== state.oscHost || port !== Number(state.oscPort);
  Object.assign(state, { bridgeUrl: url, oscHost: host, oscPort: port });
  store.set('bridgeUrl', url); store.set('oscHost', host); store.set('oscPort', port);
  store.set('midiOutId', state.midiOutId); store.set('midiCh', state.midiCh);
  if (mode !== state.mode || urlChanged) setMode(mode);
  else if (targetChanged && wsOk) ws.send(JSON.stringify({ t: 'config', host, port }));
  updateStatus();
});
$('#midiOut').addEventListener('change', (e) => { state.midiOutId = e.target.value; pickMidiOut(); store.set('midiOutId', state.midiOutId); updateStatus(); });
for (let i = 1; i <= 16; i++) $('#midiCh').add(new Option(i, i));
$('#midiCh').value = state.midiCh;
$('#midiCh').addEventListener('change', (e) => { state.midiCh = +e.target.value; store.set('midiCh', state.midiCh); for (const c of controls) c.describe(); updateStatus(); });

for (const [k, p] of Object.entries(PRESETS)) $('#presetSel').add(new Option(p.name, k));
$('#loadPresetBtn').addEventListener('click', () => {
  if (!confirm('Replace the current layout with this preset? Your edits will be lost.')) return;
  state.layout = clone(PRESETS[$('#presetSel').value]); persist(); render();
});
$('#shareBtn').addEventListener('click', async () => {
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(state.layout)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = `${location.origin}${location.pathname}#layout=${b64}`;
  try { await navigator.clipboard.writeText(url); alert('Share link copied to the clipboard.'); }
  catch { prompt('Copy this link:', url); }
});
$('#exportBtn').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(state.layout, null, 2)], { type: 'application/json' }));
  a.download = 'osc-layout.json'; a.click();
});
$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const l = JSON.parse(await file.text());
    if (!Array.isArray(l.sections)) throw new Error('missing "sections"');
    state.layout = l; persist(); render();
  } catch (err) { alert('That file is not a valid layout: ' + err.message); }
  e.target.value = '';
});

function persist() { store.set('layout', state.layout); }

// ---------------------------------------------------------------- top bar
let testPending = false;
$('#statusBtn').addEventListener('click', openSettings);
$('#settingsBtn').addEventListener('click', openSettings);
$('#editBtn').addEventListener('click', () => {
  state.editing = !state.editing;
  document.body.classList.toggle('editing', state.editing);
  $('#editBtn').classList.toggle('active', state.editing);
  $('#editBtn').textContent = state.editing ? 'Done editing' : 'Edit';
});
$('#monitorBtn').addEventListener('click', () => {
  state.monitor = !state.monitor; store.set('monitor', state.monitor);
  monEl.hidden = !state.monitor; $('#monitorBtn').classList.toggle('active', state.monitor);
  if (state.monitor) { monEl.innerHTML = monLines.join('\n'); monEl.scrollTop = monEl.scrollHeight; }
});
$('#testBtn').addEventListener('click', () => {
  if (!wsOk) { showBanner(bridgeHelp(state.bridgeUrl)); return; }
  const t = state.layout.test || { address: '/ping', args: '' };
  testPending = true;
  sendOSC(t.address, parseArgs(t.args));
  flashStatus('Test sent… waiting for a reply');
  setTimeout(() => {
    if (!testPending) return;
    testPending = false;
    showBanner(`<b>Sent <code>${t.address}</code>, but nothing replied.</b> The bridge works; now check Ableton:<br>
      • Is <b>AbletonOSC</b> selected as a Control Surface in Live's Settings → Link, Tempo &amp; MIDI?<br>
      • Is the OSC port <code>${bridgeInfo?.target.port ?? state.oscPort}</code> (AbletonOSC uses 11000)?<br>
      • Using your own Max for Live patch instead? It doesn't have to reply; check that it receives with the Monitor.`);
  }, 2000);
});
function showPhoneQR(url) {
  const urls = bridgeInfo?.urls || [];
  url = url || urls[0];
  if (!url) return;
  $('#qrBox').innerHTML = QR.toSVG(url);
  $('#qrUrl').textContent = url;
  const pick = $('#qrPick');
  pick.innerHTML = ''; for (const u of urls) pick.add(new Option(u.replace(/^http:\/\//, ''), u));
  pick.value = url; $('#qrPickWrap').hidden = urls.length < 2;
}
$('#qrPick').addEventListener('change', (e) => showPhoneQR(e.target.value));
$('#phoneBtn').addEventListener('click', () => { showPhoneQR(); $('#phones').showModal(); });
$('#syncBtn').addEventListener('click', () => {
  const reqs = syncRequests();
  for (const r of reqs) sendOSC(r.address, r.args);
  flashStatus(`Asked Ableton for ${reqs.length} values`);
});

// ---------------------------------------------------------------- tabs
let currentTab = 'controls';
function devicesStatus() {
  if (state.mode !== 'osc') return 'The Devices tab uses OSC through the bridge. Switch to OSC in ⚙︎ Settings.';
  if (!wsOk) return 'Waiting for the OSC bridge…';
  return '';
}
function setTab(tab) {
  currentTab = tab;
  $('#tabControls').classList.toggle('on', tab === 'controls');
  $('#tabDevices').classList.toggle('on', tab === 'devices');
  $('#surface').hidden = tab !== 'controls';
  $('#devicesView').hidden = tab !== 'devices';
  $('#editBtn').hidden = tab !== 'controls';
  if (state.editing && tab !== 'controls') $('#editBtn').click();
  if (tab === 'devices') { Devices.show(); Devices.setStatus(devicesStatus()); } else Devices.hide();
  updateStatus();
}
$('#tabControls').addEventListener('click', () => setTab('controls'));
$('#tabDevices').addEventListener('click', () => setTab('devices'));
Devices.init({ send: sendOSC, sendBatch: sendOSCBatch });

// ---------------------------------------------------------------- go
state.layout = loadInitialLayout();
persist();
render();
monEl.hidden = !state.monitor; $('#monitorBtn').classList.toggle('active', state.monitor);
if (state.mode === 'osc') connectBridge(); else initMIDI();
setInterval(updateStatus, 3000);
