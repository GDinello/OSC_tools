#!/usr/bin/env node
/*
 * OSC Bridge — browser ⇄ OSC (UDP)
 * ---------------------------------
 * Web browsers can't send UDP, so they can't speak OSC directly.
 * This tiny program sits in the middle:
 *
 *   Browser (WebSocket, JSON)  →  this bridge  →  OSC over UDP  →  Ableton
 *   Browser                    ←  this bridge  ←  OSC replies   ←  Ableton
 *
 * It also serves the controller web page on your local network, so phones
 * and tablets on the same Wi-Fi can open it.
 *
 * Zero dependencies: only needs Node.js (https://nodejs.org). No npm install.
 *
 * Usage:  node osc-bridge.js [--open] [--no-qr] [--http 8080] [--osc-host 127.0.0.1] [--osc-port 11000] [--listen 11001]
 */
'use strict';

const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const QR = require('../qr.js');

// ---------- settings ----------
const argv = process.argv.slice(2);
function opt(name, def) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const HTTP_PORT = Number(opt('http', 8080));
const LISTEN_PORT = Number(opt('listen', 11001)); // where replies from Ableton arrive (AbletonOSC replies to 11001)
const target = { host: opt('osc-host', '127.0.0.1'), port: Number(opt('osc-port', 11000)) };
const WEB_ROOT = path.resolve(__dirname, '..');

// ---------- OSC encode / decode ----------
function oscString(s) {
  const b = Buffer.from(String(s) + '\0', 'utf8');
  const pad = (4 - (b.length % 4)) % 4;
  return Buffer.concat([b, Buffer.alloc(pad)]);
}

function encodeOSC(address, args) {
  let tags = ',';
  const parts = [];
  for (const a of args || []) {
    let type = a.type;
    let v = a.value;
    if (!type) type = typeof v === 'string' ? 's' : Number.isInteger(v) ? 'i' : 'f';
    if (type === 'i') {
      const b = Buffer.alloc(4); b.writeInt32BE(Math.round(Number(v)) | 0); parts.push(b);
    } else if (type === 'f') {
      const b = Buffer.alloc(4); b.writeFloatBE(Number(v)); parts.push(b);
    } else if (type === 's') {
      parts.push(oscString(v));
    } else if (type === 'T' || type === 'F') {
      // booleans carry no data
    } else continue;
    tags += type;
  }
  return Buffer.concat([oscString(address), oscString(tags), ...parts]);
}

function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  const s = buf.toString('utf8', off, end);
  return [s, (end + 4) & ~3];
}

function decodeOSC(buf, out = []) {
  if (buf.length >= 8 && buf.toString('ascii', 0, 7) === '#bundle') {
    let off = 16;
    while (off + 4 <= buf.length) {
      const size = buf.readInt32BE(off); off += 4;
      decodeOSC(buf.subarray(off, off + size), out); off += size;
    }
    return out;
  }
  let [address, off] = readString(buf, 0);
  let tags = '';
  if (off < buf.length && buf[off] === 44 /* , */) [tags, off] = readString(buf, off);
  const args = [];
  for (const t of tags.slice(1)) {
    if (t === 'i') { args.push(buf.readInt32BE(off)); off += 4; }
    else if (t === 'f') { args.push(buf.readFloatBE(off)); off += 4; }
    else if (t === 'd') { args.push(buf.readDoubleBE(off)); off += 8; }
    else if (t === 'h') { args.push(Number(buf.readBigInt64BE(off))); off += 8; }
    else if (t === 's' || t === 'S') { let s; [s, off] = readString(buf, off); args.push(s); }
    else if (t === 'T') args.push(true);
    else if (t === 'F') args.push(false);
    else if (t === 'N') args.push(null);
    else if (t === 'b') { const n = buf.readInt32BE(off); off += 4 + n + ((4 - (n % 4)) % 4); args.push('[blob]'); }
    else break;
  }
  out.push({ address, args });
  return out;
}

// ---------- UDP ----------
const udp = dgram.createSocket('udp4');
let udpReady = false;
udp.on('error', (err) => {
  if (!udpReady && err.code === 'EADDRINUSE') {
    console.log(`  (port ${LISTEN_PORT} is busy — replies from Ableton won't be shown, sending still works)`);
    udp.bind(0);
  } else console.error('UDP error:', err.message);
});
udp.on('listening', () => { udpReady = true; });
udp.on('message', (msg, rinfo) => {
  try {
    for (const m of decodeOSC(msg)) broadcast({ t: 'osc', from: `${rinfo.address}:${rinfo.port}`, ...m });
  } catch (e) { /* ignore malformed packets */ }
});
udp.bind(LISTEN_PORT);

function sendOSC(address, args) {
  if (typeof address !== 'string' || address[0] !== '/') return;
  udp.send(encodeOSC(address, args), target.port, target.host);
}

// ---------- WebSocket (minimal, RFC 6455) ----------
const clients = new Set();

function wsFrame(str) {
  const payload = Buffer.from(str);
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

function send(sock, obj) { if (!sock.destroyed) sock.write(wsFrame(JSON.stringify(obj))); }
function broadcast(obj) { const f = wsFrame(JSON.stringify(obj)); for (const s of clients) if (!s.destroyed) s.write(f); }

function hello() { return { t: 'hello', target, listen: udp.address().port, clients: clients.size, urls: lanUrls() }; }

function handleMessage(sock, text) {
  let m;
  try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'osc') sendOSC(m.address, m.args);
  else if (m.t === 'batch' && Array.isArray(m.msgs)) for (const x of m.msgs) sendOSC(x.address, x.args);
  else if (m.t === 'config') {
    if (m.host) target.host = String(m.host).trim();
    if (m.port) target.port = Number(m.port);
    console.log(`  → now sending OSC to ${target.host}:${target.port}`);
    broadcast(hello());
  }
}

function onUpgrade(req, sock) {
  const key = req.headers['sec-websocket-key'];
  if (!key) return sock.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
             `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  clients.add(sock);
  const who = (req.socket.remoteAddress || '').replace('::ffff:', '');
  console.log(`  + controller connected (${who}) — ${clients.size} total`);
  send(sock, hello());

  let buf = Buffer.alloc(0);
  let fragments = [];
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const maskOff = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const data = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) data[i] ^= buf[maskOff + (i % 4)];
      buf = buf.subarray(off + len);

      if (op === 0x8) { sock.end(Buffer.from([0x88, 0])); return; }            // close
      if (op === 0x9) { sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; } // ping→pong
      if (op === 0xa) continue;                                                   // pong
      if (op === 0x1 || op === 0x0) {
        fragments.push(data);
        if (fin) { handleMessage(sock, Buffer.concat(fragments).toString('utf8')); fragments = []; }
      }
    }
  });
  const bye = () => {
    if (clients.delete(sock)) console.log(`  - controller disconnected — ${clients.size} left`);
  };
  sock.on('close', bye);
  sock.on('error', bye);
}

// ---------- HTTP (serves the controller page) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
               '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
               '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(WEB_ROOT, path.normalize(p));
  const ext = path.extname(file);
  if (!file.startsWith(WEB_ROOT + path.sep) || !MIME[ext] || file.includes(`${path.sep}.`)) {
    res.writeHead(404); return res.end('Not found');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});
server.on('upgrade', onUpgrade);
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${HTTP_PORT} is already in use. Is the bridge already running in another window?`);
    console.error(`  Close it, or start with a different port:  node osc-bridge.js --http 8081\n`);
    process.exit(1);
  }
  throw err;
});

// Local-network addresses for phones, best guess first (home/school Wi-Fi ranges before VPNs and virtual adapters).
function lanUrls() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      let score = /^192\.168\./.test(a.address) ? 0 : /^10\./.test(a.address) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 2 : 3;
      if (/docker|veth|vmnet|vbox|virtual|vethernet|utun|tun|tap|wsl|hyper-v|zt|tailscale/i.test(name)) score += 10;
      found.push({ url: `http://${a.address}:${HTTP_PORT}`, score });
    }
  return found.sort((x, y) => x.score - y.score).map((f) => f.url);
}

server.listen(HTTP_PORT, '0.0.0.0', () => {
  const urls = lanUrls();
  console.log('\n  ┌──────────────────────────────────────────────┐');
  console.log('  │  OSC Bridge is running — leave this open!    │');
  console.log('  └──────────────────────────────────────────────┘\n');
  if (urls.length && !argv.includes('--no-qr')) {
    console.log('  📱 Phones & tablets: join the same Wi-Fi, then scan:\n');
    try { console.log(QR.toTerminal(urls[0]).replace(/^/gm, '  ')); } catch (e) { /* URL too long for a QR: just print it */ }
    console.log(`\n     ${urls[0]}\n`);
    for (const u of urls.slice(1)) console.log(`     (if that doesn't load, try ${u})`);
  } else if (!urls.length) {
    console.log('  (No network found: phones can\'t connect. Join Wi-Fi and restart the bridge.)\n');
  }
  console.log(`  💻 On this computer:      http://localhost:${HTTP_PORT}`);
  console.log(`\n  Sending OSC to:           ${target.host}:${target.port}`);
  console.log(`  Listening for replies on: UDP ${LISTEN_PORT}`);
  console.log('\n  Press Ctrl+C to stop.\n');
  if (argv.includes('--open')) {
    const url = `http://localhost:${HTTP_PORT}`;
    const cmd = process.platform === 'darwin' ? `open "${url}"` : process.platform === 'win32' ? `start "" "${url}"` : `xdg-open "${url}"`;
    require('child_process').exec(cmd, () => {});
  }
});
