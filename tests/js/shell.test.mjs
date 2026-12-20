// Static checks on the shipped files: the strict Content-Security-Policy, the module lists that
// must stay in step with the files on disk, the web app manifest and the service worker.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');
const read = (path) => readFileSync(join(PUBLIC, path), 'utf8');

function listFiles(dir, extension) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...listFiles(full, extension));
    else if (name.endsWith(extension)) found.push(full);
  }
  return found;
}

const jsFiles = listFiles(join(PUBLIC, 'js'), '.js');
const jsUrls = jsFiles.map((file) => '/' + relative(PUBLIC, file).split('\\').join('/')).sort();
const html = read('index.html');
const sw = read('sw.js');
const css = read('styles.css');

test('index.html obeys the strict CSP: no inline script, style or handlers, nothing external', () => {
  assert.doesNotMatch(html, /<style/i);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  for (const tag of html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []) {
    assert.match(tag, /^<script type="module" src="\/js\/[a-z./]+"><\/script>$/);
  }
  assert.doesNotMatch(html, /https?:\/\//i, 'no external requests');
  assert.doesNotMatch(css, /url\(\s*['"]?https?:/i);
  assert.doesNotMatch(css, /@import/i);
});

test('no shipped script builds HTML from strings or sets style attributes', () => {
  for (const file of jsFiles.concat([join(PUBLIC, 'sw.js')])) {
    const source = readFileSync(file, 'utf8');
    const name = relative(PUBLIC, file);
    assert.doesNotMatch(source, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/, name);
    assert.doesNotMatch(source, /setAttribute\(\s*['"]style['"]/, name);
    assert.doesNotMatch(source, /\beval\(|new Function\(/, name);
    assert.doesNotMatch(source, /https?:\/\//, name + ' makes no external requests');
  }
});

test('index.html: viewport, theme colours and install tags', () => {
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="#[0-9a-f]{6}">/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#[0-9a-f]{6}">/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon\.png">/);
});

test('theme-color metas match the page background in each theme', () => {
  const light = /--bg:\s*(#[0-9a-f]{6})/i.exec(css)[1];
  const darkBlock = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}/.exec(css)[1];
  const dark = /--bg:\s*(#[0-9a-f]{6})/i.exec(darkBlock)[1];
  assert.ok(html.includes('media="(prefers-color-scheme: light)" content="' + light + '"'));
  assert.ok(html.includes('media="(prefers-color-scheme: dark)" content="' + dark + '"'));
});

test('every module is preloaded by index.html', () => {
  const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((match) => match[1]);
  const entry = /<script type="module" src="([^"]+)">/.exec(html)[1];
  assert.deepEqual(preloaded.concat([entry]).sort(), jsUrls);
});

test('every module is in the service worker shell, and every shell file exists', () => {
  const shell = [.../const SHELL = \[([\s\S]*?)\];/.exec(sw)[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(shell.filter((url) => url.startsWith('/js/')).sort(), jsUrls);
  assert.ok(shell.includes('/'));
  assert.ok(shell.includes('/styles.css'));
  for (const url of shell) {
    if (url === '/') continue;
    assert.ok(existsSync(join(PUBLIC, url)), url + ' exists');
  }
});

test('every relative import points at a real file', () => {
  for (const file of jsFiles) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
      assert.ok(existsSync(resolve(dirname(file), match[1])), relative(PUBLIC, file) + ' imports ' + match[1]);
    }
  }
});

test('the pure modules stay free of DOM and browser globals', () => {
  const pure = ['srs.js', 'session.js', 'progress.js', 'merge.js', 'stats.js', 'util.js', 'sync.js'];
  for (const name of pure) {
    const source = readFileSync(join(PUBLIC, 'js', name), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(source, /\b(document|window|navigator|localStorage|location|fetch)\b/, name);
  }
});

test('service worker: leaves /api/ and non-GET requests alone, versions its cache', () => {
  assert.match(sw, /request\.method !== 'GET'\) return;/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\) return;/);
  assert.match(sw, /url\.origin !== self\.location\.origin\) return;/);
  assert.match(sw, /const VERSION = 'v\d+';/);
  assert.match(sw, /skipWaiting\(\)/);
  assert.match(sw, /clients\.claim\(\)/);
  assert.match(sw, /caches\.delete\(name\)/);
});

test('web app manifest: standalone, named, with icons that exist', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'System Design Drill');
  assert.equal(manifest.short_name, 'SD Drill');
  assert.equal(manifest.display, 'standalone');
  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  for (const icon of manifest.icons) {
    const bytes = readFileSync(join(PUBLIC, icon.src));
    assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG', icon.src);
    const size = icon.sizes.split('x').map(Number);
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], size, icon.src + ' has the size it claims');
  }
  const touch = readFileSync(join(PUBLIC, 'icons/apple-touch-icon.png'));
  assert.deepEqual([touch.readUInt32BE(16), touch.readUInt32BE(20)], [180, 180]);
});

test('styles: dvh not vh, safe areas, hover only where hovering exists', () => {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /\d(vh|svh|lvh)\b/, 'use dvh');
  assert.match(noComments, /100dvh/);
  for (const side of ['top', 'right', 'bottom', 'left']) assert.match(noComments, new RegExp('env\\(safe-area-inset-' + side));
  assert.match(noComments, /touch-action:\s*manipulation/);
  assert.match(noComments, /-webkit-tap-highlight-color:\s*transparent/);
  assert.match(noComments, /@media \(prefers-color-scheme: dark\)/);
  assert.match(noComments, /@media \(prefers-reduced-motion: reduce\)/);

  // Every :hover rule must sit inside the (hover: hover) block.
  const hoverBlockStart = noComments.indexOf('@media (hover: hover)');
  assert.ok(hoverBlockStart > 0);
  const hoverBlockEnd = noComments.indexOf('@media', hoverBlockStart + 10);
  const outside = noComments.slice(0, hoverBlockStart) + noComments.slice(hoverBlockEnd);
  assert.doesNotMatch(outside, /:hover/);
});

test('a chosen theme uses the same dark colours as the device dark mode', () => {
  const mediaBlock = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\}/.exec(css)[1];
  const forcedBlock = /:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/.exec(css)[1];
  const vars = (block) => [...block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => m[1] + '=' + m[2].trim()).sort();
  assert.deepEqual(vars(forcedBlock), vars(mediaBlock));
});
