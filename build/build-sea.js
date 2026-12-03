#!/usr/bin/env node
/*
 * Builds the OSC bridge as a double-clickable app that has Node.js and the web page built in
 * (a Node "single executable application").
 *
 *   node build/build-sea.js [targets…]
 *
 * targets: win-x64  linux-x64  darwin-arm64  darwin-x64   (default: this computer's platform)
 * Output goes to dist/OSC-Bridge-<target>[.exe]. Packaging (zip, macOS universal binary) is done by
 * .github/workflows/build-bridge.yml.
 *
 * The Node runtime for each target is downloaded from nodejs.org, at the same version as the Node
 * running this script (the bundled code must match the runtime exactly).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const WEB_FILES = ['index.html', 'app.js', 'style.css', 'qr.js', 'devices.js']; // keep in sync with bridge/osc-bridge.js
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const POSTJECT = 'postject@1.0.0-alpha.6';
const V = process.version;

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const here = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
const targets = process.argv.slice(2).length ? process.argv.slice(2) : [here];

async function download(url, dest) {
  console.log(`  downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

async function nodeBinary(target) {
  if (target === here) return process.execPath;
  const cache = path.join(DIST, 'cache', `${V}-${target}`);
  fs.mkdirSync(cache, { recursive: true });
  if (target.startsWith('win-')) {
    const exe = path.join(cache, 'node.exe');
    if (!fs.existsSync(exe)) await download(`https://nodejs.org/dist/${V}/${target}/node.exe`, exe);
    return exe;
  }
  const name = `node-${V}-${target}`;
  const bin = path.join(cache, name, 'bin', 'node');
  if (!fs.existsSync(bin)) {
    const tgz = path.join(cache, `${name}.tar.gz`);
    await download(`https://nodejs.org/dist/${V}/${name}.tar.gz`, tgz);
    run('tar', ['-xzf', tgz, '-C', cache, `${name}/bin/node`]);
  }
  return bin;
}

(async () => {
  fs.mkdirSync(DIST, { recursive: true });

  // 1. Bundle the bridge script + web files into a "blob".
  const config = {
    main: path.join(ROOT, 'bridge', 'osc-bridge.js'),
    output: path.join(DIST, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useCodeCache: false, // keeps the blob portable across platforms
    useSnapshot: false,
    assets: Object.fromEntries(WEB_FILES.map((f) => [f, path.join(ROOT, f)])),
  };
  const cfgPath = path.join(DIST, 'sea-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2));
  console.log(`Node ${V}: building blob`);
  run(process.execPath, ['--experimental-sea-config', cfgPath]);

  // 2. Inject the blob into a copy of the Node runtime for each target.
  for (const target of targets) {
    const isMac = target.startsWith('darwin-'), isWin = target.startsWith('win-');
    const out = path.join(DIST, `OSC-Bridge-${target}${isWin ? '.exe' : ''}`);
    console.log(`\n${target} → ${path.relative(ROOT, out)}`);
    fs.copyFileSync(await nodeBinary(target), out);
    fs.chmodSync(out, 0o755);
    if (isMac && process.platform === 'darwin') run('codesign', ['--remove-signature', out]);
    run('npx', ['--yes', POSTJECT, out, 'NODE_SEA_BLOB', config.output, '--sentinel-fuse', FUSE,
      ...(isMac ? ['--macho-segment-name', 'NODE_SEA'] : [])], { shell: process.platform === 'win32' });
    if (isMac && process.platform === 'darwin') run('codesign', ['--sign', '-', '--force', out]);
  }
  console.log('\nDone.');
})().catch((e) => { console.error(e); process.exit(1); });
