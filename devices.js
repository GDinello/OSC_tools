/* Devices tab: Live-style panels for the devices on a track, controlled through AbletonOSC.
 *
 * Ported from Stagehand's device view. Panels are built from the parameter list Live exposes
 * and find their controls by parameter name; anything a panel doesn't place goes under "More".
 *
 * What AbletonOSC gives us per parameter: name, value, min, max, quantized, and the text Live
 * displays for the current value ("1.25 kHz"). Two things it does not give, and how we cope:
 *  - The list of options for a dropdown. We use known lists for the devices below, and learn
 *    each option's label as Live reports it (saved in the browser).
 *  - Setting a parameter by its displayed value. Dragging a curve starts from a standard curve
 *    and then corrects itself from the (value → displayed text) pairs Live reports back.
 *    Those corrections are saved too, so dragging gets more exact over time.
 *
 * Talks to app.js through window.Devices: init({ send, sendBatch }), onOSC(), show(), hide().
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------- helpers
  const $ = (s, r = document) => r.querySelector(s);
  const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const now = () => performance.now();
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const hex = (c) => '#' + ((c || 0) >>> 0).toString(16).padStart(6, '0').slice(-6);
  const I = (v) => ({ type: 'i', value: v | 0 });
  const Fl = (v) => ({ type: 'f', value: +v });
  const S = (v) => ({ type: 's', value: String(v) });

  let api = null; // { send(address, args, quiet), sendBatch([{address, args}]) }

  // ------------------------------------------------------------------ state
  // DS: what's on screen. DV: the open device's parameters and widgets (same shape as Stagehand).
  const DS = { tracks: [], t: -1, names: [], cls: [], sel: -1, bulk: null, listening: null, visible: false, status: '' };
  const DV = { P: [], built: '', widgets: [], displays: [], band: 0, more: false, leftover: 0, folds: [], power: -1 };

  // Learned option labels and display calibration, kept between visits.
  const LS = 'openosc.devlearn';
  let LEARN = (() => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } })();
  if (!LEARN.lbl) LEARN.lbl = {}; if (!LEARN.cal) LEARN.cal = {};
  let saveTimer = 0;
  const saveLearn = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(LS, JSON.stringify(LEARN)); } catch {} }, 1000); };
  // "3 Frequency A" and "5 Frequency A" share a curve and option names, so leading band numbers are dropped.
  const pkey = (i) => `${DS.cls[DS.sel] || ''}|${String(DV.P[i]?.n).replace(/^\d+\s+/, '# ')}`;

  // Known dropdown lists (AbletonOSC can't send them). Learned labels take priority.
  const EQ_TYPES = ['Low Cut 48', 'Low Cut 12', 'Low Shelf', 'Bell', 'Notch', 'High Shelf', 'High Cut 12', 'High Cut 48'];
  function hintItems(cls, name) {
    if (cls === 'Eq8' && /Filter Type/i.test(name)) return EQ_TYPES;
    if (/^Compressor/.test(cls) && /^Model$/i.test(name)) return ['Peak', 'RMS', 'Expand'];
    return null;
  }
  function itemsFor(i) {
    const p = DV.P[i]; if (!p.q) return null;
    const n = Math.round(p.mx - p.mn) + 1;
    const hint = hintItems(DS.cls[DS.sel], p.n);
    if ((n <= 2 && !hint) || n > 64) return null; // 2-state params are toggles
    const learned = LEARN.lbl[pkey(i)] || {};
    return Array.from({ length: n }, (_, k) => learned[k] ?? hint?.[k] ?? `Option ${k + 1}`);
  }
  // v and s are what Live reported (not the local value while a control is being dragged).
  function learnLabel(i, v, s) {
    const p = DV.P[i]; if (!p || !p.q || !s) return;
    const k = Math.round(v - p.mn), key = pkey(i), m = (LEARN.lbl[key] = LEARN.lbl[key] || {});
    if (m[k] !== s) { m[k] = s; DV.P.forEach((q, j) => { if (q.i && pkey(j) === key) q.i[k] = s; }); saveLearn(); }
  }

  // ------------------------------------------------- display value parsing
  function parseDisp(s) {
    if (s == null) return NaN;
    const low = String(s).trim().toLowerCase();
    if (low.includes('-inf')) return -Infinity;
    if (low.startsWith('inf')) return Infinity;
    const m = low.match(/-?\d+(?:\.\d+)?/); if (!m) return NaN;
    let v = parseFloat(m[0]); const rest = low.slice(m.index + m[0].length).trim();
    if (rest.startsWith('k')) v *= 1000; else if (rest.startsWith('ms')) v /= 1000;
    return v;
  }
  const pp = (i) => (i >= 0 ? DV.P[i] : null);
  const pnum = (i, dflt) => { const p = pp(i); const v = p ? parseDisp(p.s) : NaN; return Number.isFinite(v) ? v : dflt; };
  const pfrac = (i, dflt) => { const p = pp(i); return p ? clamp((p.v - p.mn) / ((p.mx - p.mn) || 1), 0, 1) : dflt; };
  const pon = (i) => { const p = pp(i); return !p || p.v >= p.mx - 1e-6; };
  const pchoice = (i) => { const p = pp(i); if (!p) return ''; return p.s || (p.i && p.i[Math.round(p.v - p.mn)]) || ''; };
  const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2) + ' kHz' : f.toFixed(f >= 100 ? 0 : 1) + ' Hz');
  const fmtDb = (v) => v.toFixed(1) + ' dB';
  const NS = 'http://www.w3.org/2000/svg';

  // ------------------------------------------------------- calibration
  // Pairs of (parameter value, displayed number) seen from Live, per device type + parameter name.
  // To set "1.2 kHz" we interpolate between them; before any are known we assume the parameter's
  // full range spans the display's axis (hint.lo..hint.hi, on a log scale for frequencies).
  function recordCal(i, v, s) {
    const p = DV.P[i]; if (!p || p.q) return;
    const x = parseDisp(s); if (!Number.isFinite(x)) return;
    const key = pkey(i), list = (LEARN.cal[key] = LEARN.cal[key] || []);
    const j = list.findIndex(([u]) => Math.abs(u - v) < (p.mx - p.mn) * 0.004);
    if (j >= 0) list[j] = [v, x]; else list.push([v, x]);
    if (list.length > 48) { list.sort((a, b) => a[0] - b[0]); list.splice(1 + Math.floor(Math.random() * (list.length - 2)), 1); }
    saveLearn();
  }
  function solveValue(i, x, hint) {
    const p = DV.P[i], T = (u) => (hint.log ? Math.log(Math.max(u, 1e-9)) : u);
    const obs = (LEARN.cal[pkey(i)] || []).filter(([, u]) => Number.isFinite(u)).map(([v, u]) => [v, T(u)]);
    obs.sort((a, b) => a[0] - b[0]);
    const pts = [];
    for (const pt of obs) if (!pts.length || pt[1] > pts[pts.length - 1][1]) pts.push(pt); // keep it monotonic
    const lo = [p.mn, T(hint.lo)], hi = [p.mx, T(hint.hi)];
    if (!pts.length || (lo[1] < pts[0][1] && lo[0] < pts[0][0])) pts.unshift(lo);
    if (hi[1] > pts[pts.length - 1][1] && hi[0] > pts[pts.length - 1][0]) pts.push(hi);
    const X = T(x);
    if (pts.length < 2) return clamp(p.mn + (X - T(hint.lo)) / (T(hint.hi) - T(hint.lo)) * (p.mx - p.mn), p.mn, p.mx);
    let k = 0; while (k < pts.length - 2 && X > pts[k + 1][1]) k++;
    const [v0, x0] = pts[k], [v1, x1] = pts[k + 1];
    return clamp(v0 + (X - x0) / ((x1 - x0) || 1e-9) * (v1 - v0), p.mn, p.mx);
  }

  // ---------------------------------------------------------- sending
  const pending = new Map(); let raf = 0;
  function sendLater(key, fn) { pending.set(key, fn); if (!raf) raf = requestAnimationFrame(() => { raf = 0; pending.forEach((f) => f()); pending.clear(); }); }
  const setParamMsg = (i, v) => api.send('/live/device/set/parameter/value', [I(DS.t), I(DS.sel), I(i), Fl(v)]);

  function valSet(i, v) {
    const p = pp(i); if (!p) return;
    v = clamp(v, p.mn, p.mx); if (p.q) v = Math.round(v);
    p.v = v; p._lock = now() + 900;
    sendLater('pv:' + i, () => setParamMsg(i, v));
  }
  function dispSet(i, x, label, hint) { // set by displayed value
    const p = pp(i); if (!p) return;
    const v = solveValue(i, x, hint);
    p.s = label; p._sl = true; p.v = v; p._lock = now() + 900;
    sendLater('pv:' + i, () => setParamMsg(i, v));
  }
  function redrawDev() { DV.widgets.forEach((w) => w.draw()); DV.displays.forEach((d) => d.draw()); }

  // ------------------------------------------------------------- controls
  const CTL = new WeakMap();
  function arc(cx, cy, r, a0, a1) {
    const pt = (a) => [cx + r * Math.sin(a * Math.PI / 180), cy - r * Math.cos(a * Math.PI / 180)];
    if (Math.abs(a1 - a0) < 0.01) a1 = a0 + 0.01;
    const [x0, y0] = pt(Math.min(a0, a1)), [x1, y1] = pt(Math.max(a0, a1));
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  function makeKnob(i, label) {
    const el = h('div', 'knob'); el.dataset.ctl = '';
    el.innerHTML = `<svg viewBox="0 0 64 64" fill="none" stroke-linecap="round"><path class="kt" stroke-width="6" d="${arc(32, 32, 25, -135, 135)}"/><path class="kv" stroke-width="6"/><line class="kp" stroke-width="3" x1="32" y1="32" x2="32" y2="12"/></svg><div class="kl"></div><div class="kx"></div>`;
    const ctl = { el, kind: 'knob', i, param: DV.P[i], label, _k: '',
      v: el.querySelector('.kv'), p: el.querySelector('.kp'), l: el.querySelector('.kl'), x: el.querySelector('.kx') };
    ctl.draw = () => {
      const p = ctl.param, span = p.mx - p.mn || 1, n = clamp((p.v - p.mn) / span, 0, 1), a = -135 + 270 * n;
      const a0 = p.mn < 0 && p.mx > 0 ? -135 + 270 * ((0 - p.mn) / span) : -135;
      const k = a.toFixed(1) + '|' + p.s + '|' + (ctl.label || p.n);
      if (k === ctl._k) return; ctl._k = k;
      ctl.v.setAttribute('d', arc(32, 32, 25, a0, a));
      ctl.p.setAttribute('transform', `rotate(${a.toFixed(1)} 32 32)`);
      ctl.l.textContent = ctl.label || p.n; ctl.x.textContent = p.s || '…';
      el.title = `${p.n}: ${p.s}  (parameter ${i})`;
    };
    CTL.set(el, ctl); return ctl;
  }
  function makeToggle(i, label) {
    const el = h('div', 'tgl'); el.dataset.ctl = '';
    const ctl = { el, kind: 'toggle', i, param: DV.P[i], _k: '' };
    ctl.draw = () => {
      const p = ctl.param, on = p.mx > p.mn && p.v >= p.mx - 1e-6, k = on + '|' + p.n;
      if (k === ctl._k) return; ctl._k = k;
      el.classList.toggle('on', on); el.textContent = label || p.n; el.title = `${p.n}: ${p.s}  (parameter ${i})`;
    };
    CTL.set(el, ctl); return ctl;
  }
  function makeNum(i, label) {
    const el = h('div', 'nbx', '<div class="nl"></div><div class="nv"></div>'); el.dataset.ctl = '';
    const ctl = { el, kind: 'num', i, param: DV.P[i], _k: '' };
    ctl.draw = () => {
      const p = ctl.param, k = p.s + '|' + p.n;
      if (k === ctl._k) return; ctl._k = k;
      el.firstChild.textContent = label || p.n; el.lastChild.textContent = p.s || '…'; el.title = `${p.n}: ${p.s}  (parameter ${i})`;
    };
    CTL.set(el, ctl); return ctl;
  }
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  function openMenu(anchor, items, cur, pick) {
    closeMenu();
    const back = h('div', 'dv-menu-back'), m = h('div', 'dv-menu');
    items.forEach((t, j) => { const b = h('button', j === cur ? 'on' : ''); b.textContent = t; b.addEventListener('click', () => { pick(j); closeMenu(); }); m.appendChild(b); });
    back.appendChild(m); back.addEventListener('pointerdown', (e) => { if (e.target === back) closeMenu(); });
    document.body.appendChild(back); menuEl = back;
    const r = anchor.getBoundingClientRect(), mh = Math.min(m.scrollHeight, innerHeight * 0.6);
    m.style.left = clamp(r.left, 8, innerWidth - m.offsetWidth - 8) + 'px';
    m.style.top = (r.bottom + mh + 8 < innerHeight ? r.bottom + 4 : Math.max(8, r.top - mh - 4)) + 'px';
    m.style.maxHeight = mh + 'px';
    m.querySelector('.on')?.scrollIntoView({ block: 'center' });
  }
  function makeChoice(i, label) {
    const p0 = DV.P[i];
    if (!p0.i) return makeNum(i, label);
    const el = h('div', 'chc', '<div class="nl"></div><button class="cb"><span></span><svg viewBox="0 0 10 6"><path d="M1 1l4 4 4-4"/></svg></button>');
    const ctl = { el, kind: 'choice', i, param: p0, _k: '' };
    el.querySelector('.cb').addEventListener('click', (e) => {
      const p = ctl.param; openMenu(e.currentTarget, p.i, Math.round(p.v - p.mn), (j) => { setCtl(ctl, p.mn + j); redrawDev(); });
    });
    ctl.draw = () => {
      const p = ctl.param, k = p.v + '|' + p.s + '|' + p.n;
      if (k === ctl._k) return; ctl._k = k;
      el.firstChild.textContent = label || p.n; el.querySelector('.cb span').textContent = pchoice(i); el.title = `${p.n}: ${p.s}  (parameter ${i})`;
    };
    return ctl;
  }
  function widget(i, as, label) {
    const p = DV.P[i]; if (!p) return null;
    if (!as) as = p.q ? (p.mx - p.mn === 1 && !p.i ? 'toggle' : 'choice') : 'knob';
    if (as === 'toggle') return makeToggle(i, label);
    if (as === 'choice') return makeChoice(i, label);
    if (as === 'num') return makeNum(i, label);
    return makeKnob(i, label);
  }
  function setCtl(ctl, v) {
    const p = ctl.param; v = clamp(v, p.mn, p.mx); if (p.q) v = Math.round(v);
    if (p.q && p.i) p.s = p.i[Math.round(v - p.mn)] ?? p.s;
    p.v = v; p._lock = now() + 900; ctl.draw();
    sendLater('pv:' + ctl.i, () => setParamMsg(ctl.i, v));
  }
  // Knobs and number boxes: drag up/down. Toggles: tap.
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('#devicesView [data-ctl]'); if (!el) return;
    const ctl = CTL.get(el); if (!ctl || !ctl.param) return;
    e.preventDefault();
    const p = ctl.param, toggle = p.q && p.mx - p.mn === 1;
    el.setPointerCapture(e.pointerId); el.classList.add('active');
    const y0 = e.clientY, v0 = p.v; let moved = false;
    const move = (ev) => {
      const dy = y0 - ev.clientY; if (Math.abs(dy) > 3) moved = true; if (!moved || toggle) return;
      const fine = ev.shiftKey || ev.altKey ? 0.15 : 1;
      const v = p.q ? v0 + Math.round(dy / 22) : v0 + dy / 200 * (p.mx - p.mn) * fine;
      if (v !== p.v) setCtl(ctl, v);
    };
    const up = () => {
      el.classList.remove('active');
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      if (toggle && !moved) setCtl(ctl, p.v >= p.mx ? p.mn : p.mx);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }, { passive: false });

  // ------------------------------------------------------------ SVG helpers
  function svgPt(svg, e) {
    const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
    return [(e.clientX - r.left) / r.width * vb.width, (e.clientY - r.top) / r.height * vb.height];
  }
  function dragOn(el, onDown, onMove, onUp) {
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', (e) => {
      if (onDown(e) === false) return;
      e.preventDefault(); e.stopPropagation(); el.setPointerCapture(e.pointerId);
      const mv = (ev) => onMove(ev), up = (ev) => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); onUp && onUp(ev); };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }
  function svgDisplay(cls, W, H, inner) {
    const el = h('div', 'disp ' + cls);
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${inner}</svg>`;
    return { el, svg: el.firstChild, q: (s) => el.querySelector(s) };
  }
  function logGrid(W, H, x, fmin, fmax) {
    let g = '';
    for (let dec = 10; dec <= fmax; dec *= 10) for (let m = 1; m < 10; m++) {
      const f = dec * m; if (f < fmin || f > fmax) continue;
      const X = x(f).toFixed(1), major = m === 1;
      g += `<line x1="${X}" x2="${X}" y1="0" y2="${H}" class="${major ? 'gl1' : 'gl'}"/>`;
      if (major && f >= 100) g += `<text x="${+X + 3}" y="${H - 4}" class="gt">${f >= 1000 ? f / 1000 + 'k' : f}</text>`;
    }
    return g;
  }

  // ------------------------------------------------------------ filter math
  function filterKind(name) {
    const n = (name || '').toLowerCase();
    let k = 'bell';
    if (/low ?cut|high ?pass|^hp|highpass/.test(n)) k = 'hp';
    else if (/high ?cut|low ?pass|^lp|lowpass/.test(n)) k = 'lp';
    else if (/low ?shelf/.test(n)) k = 'ls';
    else if (/high ?shelf/.test(n)) k = 'hs';
    else if (/notch/.test(n)) k = 'notch';
    else if (/band ?pass|^bp|bandpass/.test(n)) k = 'bp';
    const order = /48/.test(n) ? 4 : /24/.test(n) ? 2 : 1;
    return { k, order };
  }
  function respDb(k, f, f0, g, Q, order) {
    const w = f / f0, A = Math.pow(10, g / 40), sA = Math.sqrt(A);
    let b, a;
    switch (k) {
      case 'bell': b = [1, A / Q, 1]; a = [1, 1 / (A * Q), 1]; break;
      case 'ls': b = [A * A, A * sA / Q, A]; a = [1, sA / Q, A]; break;
      case 'hs': b = [A, A * sA / Q, A * A]; a = [A, sA / Q, 1]; break;
      case 'lp': b = [1, 0, 0]; a = [1, 1 / Q, 1]; break;
      case 'hp': b = [0, 0, 1]; a = [1, 1 / Q, 1]; break;
      case 'notch': b = [1, 0, 1]; a = [1, 1 / Q, 1]; break;
      case 'bp': b = [0, 1 / Q, 0]; a = [1, 1 / Q, 1]; break;
      default: return 0;
    }
    const w2 = w * w;
    const num = (b[0] - b[2] * w2) ** 2 + (b[1] * w) ** 2;
    const den = (a[0] - a[2] * w2) ** 2 + (a[1] * w) ** 2;
    const db = 10 * Math.log10(Math.max(num, 1e-12) / Math.max(den, 1e-12));
    return (k === 'lp' || k === 'hp') ? db * order : db;
  }
  const KIND_ICON = {
    hp: 'M2 14 Q7 14 9 6 L18 6', lp: 'M2 6 L11 6 Q13 14 18 14', ls: 'M2 4 L7 4 Q9 10 12 10 L18 10',
    hs: 'M2 10 L8 10 Q11 10 13 4 L18 4', bell: 'M2 10 L6 10 Q10 1 14 10 L18 10', notch: 'M2 6 L7 6 Q10 18 13 6 L18 6', bp: 'M2 14 Q10 -2 18 14',
  };
  const kindIcon = (k) => `<svg viewBox="0 0 20 16" class="ki"><path d="${KIND_ICON[k] || KIND_ICON.bell}"/></svg>`;

  // --------------------------------------------------------------- EQ Eight
  function eqDisplay(bands) {
    const W = 520, H = 182, FMIN = 10, FMAX = 22000, R = 18;
    const x = (f) => Math.log(f / FMIN) / Math.log(FMAX / FMIN) * W;
    const fx = (X) => FMIN * Math.pow(FMAX / FMIN, X / W);
    const y = (db) => H / 2 - db / R * (H / 2 - 10);
    const dby = (Y) => (H / 2 - Y) / (H / 2 - 10) * R;
    let grid = logGrid(W, H, x, FMIN, FMAX);
    for (const db of [-12, -6, 6, 12]) grid += `<line x1="0" x2="${W}" y1="${y(db)}" y2="${y(db)}" class="gl"/><text x="3" y="${y(db) - 3}" class="gt">${db > 0 ? '+' : ''}${db}</text>`;
    grid += `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="gl1"/>`;
    const D = svgDisplay('eq', W, H, grid + '<path class="cf"/><path class="cs"/><path class="cl"/><g class="hs"></g>');
    const hs = D.q('.hs'), hEls = bands.map((b, j) => {
      const g = document.createElementNS(NS, 'g'); g.innerHTML = `<circle r="9"/><text dy="3.5">${j + 1}</text>`; hs.appendChild(g); return g;
    });
    const info = (b) => ({ on: b.freq >= 0 && pon(b.on), ...filterKind(pchoice(b.type)), f: pnum(b.freq, 1000), g: pnum(b.gain, 0), Q: Math.max(0.1, pnum(b.q, 0.71)) });
    const usesGain = (k) => k === 'bell' || k === 'ls' || k === 'hs';
    const N = 220;
    D.draw = () => {
      const infos = bands.map(info), sum = new Array(N + 1).fill(0), sel = new Array(N + 1).fill(0);
      for (let n = 0; n <= N; n++) {
        const f = fx(n / N * W);
        infos.forEach((b, j) => { if (!b.on) return; const d = respDb(b.k, f, b.f, b.g, b.Q, b.order); sum[n] += d; if (j === DV.band) sel[n] = d; });
      }
      const line = (arr) => arr.map((d, n) => `${n ? 'L' : 'M'}${(n / N * W).toFixed(1)} ${clamp(y(d), -2, H + 2).toFixed(1)}`).join('');
      const l = line(sum);
      D.q('.cl').setAttribute('d', l);
      D.q('.cf').setAttribute('d', l + `L${W} ${y(0)}L0 ${y(0)}Z`);
      D.q('.cs').setAttribute('d', infos[DV.band]?.on ? line(sel) : '');
      infos.forEach((b, j) => {
        const g = hEls[j]; if (bands[j].freq < 0) { g.style.display = 'none'; return; }
        g.setAttribute('transform', `translate(${x(clamp(b.f, FMIN, FMAX)).toFixed(1)} ${y(usesGain(b.k) ? clamp(b.g, -R, R) : 0).toFixed(1)})`);
        g.setAttribute('class', 'h' + (b.on ? '' : ' off') + (j === DV.band ? ' sel' : ''));
      });
    };
    // Drag the nearest band handle: x = frequency, y = gain. Double-tap a handle to switch the band on/off.
    let drag = null;
    DV.eqTap = DV.eqTap || { j: -1, t: 0 };
    dragOn(D.svg, (e) => {
      const [px, py] = svgPt(D.svg, e); let best = -1, bd = 26;
      bands.forEach((b, j) => {
        if (b.freq < 0) return; const i = info(b);
        const d = Math.hypot(x(i.f) - px, y(usesGain(i.k) ? i.g : 0) - py); if (d < bd) { bd = d; best = j; }
      });
      if (best < 0) return false;
      const t = now(), tap = DV.eqTap;
      if (tap.j === best && t - tap.t < 300 && bands[best].on >= 0) {
        const p = pp(bands[best].on); valSet(bands[best].on, pon(bands[best].on) ? p.mn : p.mx);
        DV.eqTap = { j: -1, t: 0 }; drag = null; redrawDev(); return false;
      }
      DV.eqTap = { j: best, t };
      drag = { j: best, changed: best !== DV.band };
      DV.band = best; D.draw();
    }, (e) => {
      if (!drag) return; const b = bands[drag.j], [px, py] = svgPt(D.svg, e);
      const f = clamp(fx(px), FMIN, FMAX); dispSet(b.freq, f, fmtHz(f), { lo: FMIN, hi: FMAX, log: true });
      if (usesGain(info(b).k) && b.gain >= 0) { const g = clamp(dby(py), -15, 15); dispSet(b.gain, g, fmtDb(g), { lo: -15, hi: 15 }); }
      D.draw(); DV.widgets.forEach((w) => w.draw());
    }, () => {
      if (drag && drag.changed) { DV.built = ''; renderDevice(); } // band section follows the selection
      drag = null;
    });
    return D;
  }
  function bandStrip(bands) {
    const el = h('div', 'bands'), items = [];
    bands.forEach((b, j) => {
      const col = h('div', 'band' + (j === DV.band ? ' sel' : ''));
      if (b.on >= 0) { const tg = makeToggle(b.on, String(j + 1)); col.appendChild(tg.el); items.push(tg); }
      const tb = h('button', 'tbtn');
      tb.addEventListener('click', (e) => {
        const p = pp(b.type); if (!p || !p.i) return;
        openMenu(e.currentTarget, p.i, Math.round(p.v - p.mn), (k) => { valSet(b.type, p.mn + k); p.s = p.i[k]; redrawDev(); });
      });
      col.appendChild(tb);
      col.addEventListener('click', () => { if (DV.band !== j) { DV.band = j; DV.built = ''; renderDevice(); } }, true);
      el.appendChild(col);
      items.push({ draw() { const k = filterKind(pchoice(b.type)).k, key = k + pchoice(b.type); if (tb._k !== key) { tb._k = key; tb.innerHTML = kindIcon(k); tb.title = pchoice(b.type); } } });
    });
    return { el, items };
  }

  // ------------------------------------------------------------- Compressor
  function compDisplay(ix) {
    const W = 190, H = 190, LO = -60, HI = 6;
    const x = (d) => (d - LO) / (HI - LO) * W, y = (d) => H - (d - LO) / (HI - LO) * H, xd = (X) => LO + X / W * (HI - LO);
    let grid = '';
    for (let d = -48; d <= 0; d += 12) grid += `<line x1="${x(d)}" x2="${x(d)}" y1="0" y2="${H}" class="gl"/><line y1="${y(d)}" y2="${y(d)}" x1="0" x2="${W}" class="gl"/>`;
    const D = svgDisplay('comp', W, H, grid + `<line x1="${x(LO)}" y1="${y(LO)}" x2="${x(HI)}" y2="${y(HI)}" class="diag"/><line class="thr"/><path class="cl"/><text class="lbl" x="6" y="14"></text>`);
    D.draw = () => {
      const T = pnum(ix.thr, -20), Rr = pnum(ix.ratio, 4), Kn = Math.max(0, pnum(ix.knee, 0)), G = pnum(ix.out, 0);
      const R = Number.isFinite(Rr) && Rr > 0 ? Rr : 1e6, expand = /expand/i.test(pchoice(ix.model));
      const out = (v) => {
        if (expand) return v >= T ? v : T + (v - T) * R;
        if (Kn > 0 && Math.abs(v - T) <= Kn / 2) return v + (1 / R - 1) * (v - T + Kn / 2) ** 2 / (2 * Kn);
        return v < T ? v : T + (v - T) / R;
      };
      let d = '';
      for (let n = 0; n <= 80; n++) { const v = LO + n / 80 * (HI - LO); d += `${n ? 'L' : 'M'}${x(v).toFixed(1)} ${clamp(y(out(v) + G), -2, H + 2).toFixed(1)}`; }
      D.q('.cl').setAttribute('d', d);
      const t = D.q('.thr'); t.setAttribute('x1', x(T)); t.setAttribute('x2', x(T)); t.setAttribute('y1', 0); t.setAttribute('y2', H);
      D.q('.lbl').textContent = `${T.toFixed(1)} dB  ${Number.isFinite(Rr) ? Rr.toFixed(Rr < 10 ? 2 : 1) : '∞'}:1`;
    };
    if (ix.thr >= 0) dragOn(D.svg, () => {}, (e) => {
      const T = clamp(xd(svgPt(D.svg, e)[0]), -60, 0); dispSet(ix.thr, T, fmtDb(T), { lo: -70, hi: 6 });
      D.draw(); DV.widgets.forEach((w) => w.draw());
    });
    return D;
  }

  // ---------------------------------------------------------------- layouts
  function finder(P) {
    const used = new Set(), norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
    const ok = (i, pat) => !used.has(i) && (pat instanceof RegExp ? pat.test(P[i].n) : norm(P[i].n) === norm(pat));
    return {
      find(...pats) { for (const pat of pats) for (let i = 0; i < P.length; i++) if (ok(i, pat)) { used.add(i); return i; } return -1; },
      all(re) { const out = []; for (let i = 0; i < P.length; i++) if (ok(i, re)) { used.add(i); out.push(i); } return out; },
      take(i) { used.add(i); },
      rest() { const out = []; for (let i = 0; i < P.length; i++) if (!used.has(i)) out.push(i); return out; },
    };
  }
  const sec = (title, items, o = {}) => Object.assign({ title, items: items.filter((i) => i >= 0), rows: 3 }, o);

  const LAYOUTS = {
    eq8(F) {
      const bands = [];
      for (let b = 1; b <= 8; b++) bands.push({
        on: F.find(`${b} Filter On A`, new RegExp(`^${b} Filter On`)),
        type: F.find(`${b} Filter Type A`, new RegExp(`^${b} Filter Type`)),
        freq: F.find(`${b} Frequency A`, new RegExp(`^${b} Freq`)),
        gain: F.find(`${b} Gain A`, new RegExp(`^${b} Gain`)),
        q: F.find(`${b} Resonance A`, new RegExp(`^${b} (Resonance|Q)`)),
      });
      DV.band = clamp(DV.band, 0, 7);
      const B = bands[DV.band];
      return [
        sec('', [], { col: true, disp: eqDisplay(bands), strip: bandStrip(bands) }),
        sec('Band ' + (DV.band + 1), [B.freq, B.gain, B.q], { rows: 3, labels: { [B.freq]: 'Freq', [B.gain]: 'Gain', [B.q]: 'Q' } }),
        sec('', [F.find('Scale'), F.find('Output Gain', 'Gain'), F.find('Adaptive Q'), F.find(/Mode$/), F.find(/^Edit/), F.find(/Oversampl|Hi Quality/)], { rows: 3 }),
      ];
    },
    comp(F) {
      const ix = { thr: F.find('Threshold'), ratio: F.find('Ratio'), knee: F.find('Knee'), out: F.find('Output Gain', 'Out Gain', 'Output'), model: F.find('Model') };
      return [
        sec('', [ix.thr, ix.ratio, F.find('Attack'), F.find('Release')], { rows: 2, disp: compDisplay(ix) }),
        sec('', [ix.knee, ix.out, F.find('Dry/Wet'), F.find('Makeup', /Makeup/)], { rows: 2 }),
        sec('Options', [ix.model, F.find(/Auto Release|Release Auto/), F.find(/Look ?ahead/i), F.find(/Env.*Mode|Log|Lin/), F.find(/Expansion/)], { rows: 5 }),
        sec('Sidechain', F.all(/^S\/?C|Sidechain|^SC /), { rows: 3 }),
      ];
    },
    rack(F) {
      // Macros come first in a rack's parameter list. Show 8, or 16 when the last 8 have been renamed.
      const mac = [];
      for (let j = 0; j < DV.P.length && mac.length < 16; j++) if (j !== DV.power && !/chain selector/i.test(DV.P[j].n)) mac.push(j);
      const show = mac.length > 8 && mac.slice(8).some((j) => !/^Macro \d+$/i.test(DV.P[j].n)) ? mac : mac.slice(0, 8);
      show.forEach((j) => F.take(j));
      return [sec('Macros', show, { cols: show.length <= 8 ? 4 : 8, as: 'knob' })];
    },
    generic(F) {
      // Any other device or plug-in: group parameters by their first word.
      const groups = new Map();
      F.rest().forEach((i) => { const m = DV.P[i].n.match(/^([A-Za-z]+(?: ?\d)?)[\s_:.-]/); const k = m ? m[1] : ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
      const main = [], out = [];
      groups.forEach((idxs, k) => { if (!k || idxs.length < 2) main.push(...idxs); else out.push(sec(k, idxs)); });
      main.sort((a, b) => a - b); main.forEach((i) => F.take(i)); out.forEach((s) => s.items.forEach((i) => F.take(i)));
      return [sec('', main), ...out];
    },
  };
  const BY_CLASS = [[/^Eq8$/, 'eq8'], [/^Compressor\d*$/, 'comp'], [/GroupDevice$/, 'rack']];

  // ------------------------------------------------------------------ build
  function commonPrefix(names) {
    if (names.length < 2) return '';
    const split = names.map((n) => n.split(' '));
    let k = 0;
    while (split.every((w) => w.length > k + 1 && w[k] === split[0][k])) k++;
    return k ? split[0].slice(0, k).join(' ') + ' ' : '';
  }
  function buildSection(s) {
    const el = h('div', 'sec' + (s.col ? ' col' : ''));
    if (s.title) el.appendChild(h('div', 'sec-t', esc(s.title)));
    const body = h('div', 'sec-b');
    if (s.disp) { body.appendChild(s.disp.el); DV.displays.push(s.disp); }
    if (s.strip) { body.appendChild(s.strip.el); DV.widgets.push(...s.strip.items); }
    const g = h('div', 'sec-g' + (s.cols ? ' byrow' : '')); g.style.setProperty('--rows', s.rows);
    if (s.cols) g.style.setProperty('--cols', s.cols);
    const strip = commonPrefix(s.items.map((i) => DV.P[i].n));
    s.items.forEach((i) => {
      const n = DV.P[i].n, label = s.labels?.[i] ?? (strip && n.startsWith(strip) ? n.slice(strip.length) : null);
      const w = widget(i, s.as, label); if (w) { g.appendChild(w.el); DV.widgets.push(w); }
    });
    if (g.children.length) body.appendChild(g);
    if (!body.children.length) return null;
    el.appendChild(body);
    return el;
  }
  function buildDevice() {
    const dev = h('div', 'dev'), title = h('div', 'dev-title');
    const cls = DS.cls[DS.sel] || '', name = DS.names[DS.sel] || '';
    const F = finder(DV.P);
    DV.power = F.find('Device On');
    const pw = h('button', 'power', '<svg viewBox="0 0 24 24"><path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1011.4 0"/></svg>');
    pw.title = 'Device on/off';
    pw.addEventListener('click', () => { if (DV.power >= 0) { const p = DV.P[DV.power]; valSet(DV.power, pon(DV.power) ? p.mn : p.mx); renderDevice(); } });
    title.append(pw, h('b', '', esc(name)));
    if (cls && cls !== name) title.appendChild(h('span', 'cls', esc(cls)));
    title.appendChild(h('span', 'spacer'));
    dev.appendChild(title);
    const body = h('div', 'dev-body');
    const lay = (BY_CLASS.find(([re]) => re.test(cls)) || [null, 'generic'])[1];
    let secs;
    try { secs = LAYOUTS[lay](F); } catch (e) { console.error(e); secs = LAYOUTS.generic(F); }
    const rest = F.rest();
    DV.leftover = rest.length;
    if (rest.length) {
      const mb = h('button', 'morebtn' + (DV.more ? ' on' : ''), `${DV.more ? 'Hide' : 'More'} <span>${rest.length}</span>`);
      mb.title = "Parameters this panel doesn't place";
      mb.addEventListener('click', () => { DV.more = !DV.more; DV.built = ''; renderDevice(); });
      title.appendChild(mb);
      if (DV.more) secs.push(sec('More', rest, { rows: 3 }));
    }
    secs.forEach((s) => { const el = buildSection(s); if (el) body.appendChild(el); });
    if (!body.children.length) body.appendChild(h('div', 'empty', 'This device has no parameters to show.'));
    dev.appendChild(body);
    DV.powerEl = pw;
    return dev;
  }

  // ------------------------------------------------------------------ view
  function renderDevice() {
    const root = $('#devicesView'); if (!root) return;
    const sig = [DS.t, DS.sel, DS.names.join('\u0001'), DS.cls.join('\u0001'), DV.P.map((p) => p.n).join('\u0001'), DV.more,
      DS.tracks.map((t) => t.name).join('\u0001'), DS.status].join('|');
    if (sig !== DV.built) {
      DV.built = sig; closeMenu(); root.innerHTML = ''; DV.widgets = []; DV.displays = []; DV.folds = []; DV.powerEl = null;
      const top = h('div', 'dtop');
      const sel = h('select', 'tsel'); sel.title = 'Track';
      if (!DS.tracks.length) sel.add(new Option('(no tracks yet)', -1));
      DS.tracks.forEach((t, j) => sel.add(new Option(`${j + 1}. ${t.name}`, j)));
      sel.value = DS.t; sel.addEventListener('change', () => selectTrack(+sel.value, 0));
      const sw = h('div', 'sw'); sw.style.background = DS.tracks[DS.t] ? hex(DS.tracks[DS.t].color) : '#444';
      const follow = h('button', 'dbtn', '⇲ Live selection'); follow.title = 'Show the track and device selected in Live';
      follow.addEventListener('click', followLive);
      const refresh = h('button', 'dbtn', '↻'); refresh.title = 'Reload tracks and devices';
      refresh.addEventListener('click', () => { loadTracks(); if (DS.t >= 0) selectTrack(DS.t, DS.sel); });
      top.append(sw, sel, follow, refresh);
      root.appendChild(top);
      if (DS.status) root.appendChild(h('div', 'empty', DS.status));
      else if (DS.t >= 0 && !DS.names.length) root.appendChild(h('div', 'empty', 'This track has no devices.'));
      else if (DS.sel >= 0) {
        const chain = h('div', 'chain');
        DS.names.forEach((name, j) => {
          if (j === DS.sel) { chain.appendChild(DV.P.length ? buildDevice() : h('div', 'dev loading', `<div class="dev-title"><b>${esc(name)}</b></div><div class="empty">Loading parameters…</div>`)); return; }
          const bar = h('button', 'fold', `<i></i><span>${esc(name)}</span>`);
          bar.title = name; bar.addEventListener('click', () => openDevice(j));
          chain.appendChild(bar); DV.folds[j] = bar;
        });
        const wrap = h('div', 'chain-wrap'); wrap.appendChild(chain); root.appendChild(wrap);
      }
    }
    if (DV.powerEl) DV.powerEl.classList.toggle('on', DV.power < 0 || pon(DV.power));
    redrawDev();
  }
  let renderRaf = 0;
  const renderSoon = () => { if (!renderRaf) renderRaf = requestAnimationFrame(() => { renderRaf = 0; renderDevice(); }); };

  // --------------------------------------------------------------- requests
  function loadTracks() { api.send('/live/song/get/track_data', [I(0), I(-1), S('track.name'), S('track.color')], true); }
  function followLive() { api.send('/live/view/get/selected_device', [], true); api.send('/live/view/get/selected_track', [], true); }
  function stopListening() {
    const L = DS.listening; if (!L) return;
    api.sendBatch(L.params.map((p) => ({ address: '/live/device/stop_listen/parameter/value', args: [I(L.t), I(L.d), I(p)] })));
    DS.listening = null;
  }
  function selectTrack(t, wantDev) {
    if (t < 0) return;
    stopListening();
    Object.assign(DS, { t, names: [], cls: [], sel: -1, want: wantDev ?? 0, status: '' }); DV.P = [];
    api.send('/live/track/get/devices/name', [I(t)], true);
    api.send('/live/track/get/devices/class_name', [I(t)], true);
    renderSoon();
  }
  function openDevice(d) {
    stopListening();
    DS.sel = d; DV.P = []; DV.band = 0; DV.more = false;
    DS.bulk = { t: DS.t, d, got: {} };
    for (const what of ['name', 'value', 'min', 'max', 'is_quantized']) api.send(`/live/device/get/parameters/${what}`, [I(DS.t), I(d)], true);
    renderSoon();
  }
  function bulkDone() {
    const g = DS.bulk.got, n = g.name.length;
    DV.P = g.name.map((name, i) => ({ n: String(name), v: +g.value[i], mn: +g.min[i], mx: +g.max[i], q: !!g.is_quantized[i], s: '' }));
    DV.P.forEach((p, i) => { p.i = itemsFor(i); p.lv = p.v; });
    DS.bulk = null;
    // Ask for every displayed value, and listen for changes (Live then sends value + display text).
    const msgs = [];
    for (let i = 0; i < n; i++) {
      msgs.push({ address: '/live/device/get/parameter/value_string', args: [I(DS.t), I(DS.sel), I(i)] });
      msgs.push({ address: '/live/device/start_listen/parameter/value', args: [I(DS.t), I(DS.sel), I(i)] });
    }
    api.sendBatch(msgs);
    DS.listening = { t: DS.t, d: DS.sel, params: [...Array(n).keys()] };
    renderSoon();
  }

  // --------------------------------------------------------------- incoming
  // Returns true when the message belonged to this tab ('quiet' = don't list it in the Monitor).
  function onOSC(address, args) {
    if (!address.startsWith('/live/')) return false;
    switch (address) {
      case '/live/song/get/track_data': {
        DS.tracks = [];
        for (let k = 0; k + 1 < args.length; k += 2) DS.tracks.push({ name: String(args[k]), color: args[k + 1] });
        if (DS.t < 0 && DS.tracks.length) selectTrack(0, 0);
        renderSoon(); return 'quiet';
      }
      case '/live/view/get/selected_track': if (args[0] !== DS.t) selectTrack(+args[0], DS.followDev ?? 0); DS.followDev = null; return 'quiet';
      case '/live/view/get/selected_device':
        if (args[0] === DS.t && DS.names.length) { if (args[1] !== DS.sel) openDevice(+args[1]); } else DS.followDev = +args[1];
        return 'quiet';
      case '/live/track/get/devices/name':
      case '/live/track/get/devices/class_name': {
        if (args[0] !== DS.t) return 'quiet';
        DS[address.endsWith('name') && !address.endsWith('class_name') ? 'names' : 'cls'] = args.slice(1).map(String);
        if (DS.names.length && DS.cls.length === DS.names.length && DS.sel < 0) openDevice(clamp(DS.want ?? 0, 0, DS.names.length - 1));
        renderSoon(); return 'quiet';
      }
    }
    const m = address.match(/^\/live\/device\/get\/parameters\/(name|value|min|max|is_quantized)$/);
    if (m) {
      const B = DS.bulk; if (!B || args[0] !== B.t || args[1] !== B.d) return 'quiet';
      B.got[m[1]] = args.slice(2);
      if (['name', 'value', 'min', 'max', 'is_quantized'].every((k) => B.got[k])) bulkDone();
      return 'quiet';
    }
    if (address === '/live/device/get/parameter/value' || address === '/live/device/get/parameter/value_string') {
      if (args[0] !== DS.t || args[1] !== DS.sel) return true;
      const i = args[2], p = DV.P[i]; if (!p) return true;
      const locked = now() < (p._lock || 0); // the user is moving this control: keep the local value on screen
      if (address.endsWith('value_string')) {
        const s = String(args[3]);
        learnLabel(i, p.lv, s); recordCal(i, p.lv, s); // Live sends the value just before its text
        if (!locked) { p.s = s; p._sl = false; } else if (!p._sl) p.s = s;
        renderSoon(); return 'quiet';
      }
      p.lv = +args[3]; if (!locked) p.v = p.lv;
      renderSoon(); return true;
    }
    return false;
  }

  window.Devices = {
    init(a) { api = a; },
    onOSC,
    show() { DS.visible = true; DS.status = ''; if (!DS.tracks.length) { loadTracks(); followLive(); } DV.built = ''; renderDevice(); },
    hide() { DS.visible = false; closeMenu(); },
    setStatus(msg) { DS.status = msg || ''; DV.built = ''; renderDevice(); },
    reconnect() { if (DS.visible) { loadTracks(); if (DS.t >= 0) selectTrack(DS.t, DS.sel); } },
    _state: { DS, DV, LEARN },
  };
})();
