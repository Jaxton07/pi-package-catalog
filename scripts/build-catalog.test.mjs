import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://pi.dev/packages';
const CLI = fileURLToPath(new URL('./build-catalog.mjs', import.meta.url));
const TEMP_PREFIX = fileURLToPath(new URL('../.catalog-validator-', import.meta.url));

function row(name, overrides = {}) {
  return { name, description: '', author: '', types: [], downloads: '0', updatedAt: '0', ...overrides };
}

function rows(total) {
  return Array.from({ length: total }, (_, i) => row(`pkg-${String(i + 1).padStart(3, '0')}`));
}

function pages(packages) {
  const total = packages.length;
  return Array.from({ length: Math.ceil(total / 50) }, (_, i) => ({
    url: `${SOURCE}?sort=name${i ? `&page=${i + 1}` : ''}`,
    range: `${i * 50 + 1}-${Math.min((i + 1) * 50, total)} / ${total}`,
    packages: packages.slice(i * 50, (i + 1) * 50),
  }));
}

function fixture(t, capture) {
  // Keep generated fixtures in this repository, with no implicit output or OS temp path.
  const root = mkdtempSync(TEMP_PREFIX);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const captureDir = join(root, 'pages');
  const output = join(root, 'catalog.json');
  mkdirSync(captureDir);
  capture.forEach((page, i) => {
    writeFileSync(join(captureDir, `${String(i + 1).padStart(4, '0')}.json`), JSON.stringify(page));
  });
  const run = () => spawnSync(process.execPath, [CLI, 'pages', '--output', 'catalog.json'], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
  });
  return { root, captureDir, output, run };
}

function assertSuccess(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
}

function assertRejected(result, message) {
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.equal(result.stdout, '');
}

test('combines a full capture into sorted, compact JSON with typed fields only', (t) => {
  const packages = rows(101).reverse();
  packages[100] = row('@scope/one._-2', {
    description: 'Literal <b>, quotes " and a newline\n', author: 'Example author',
    types: ['theme', 'skill', 'prompt', 'extension'], downloads: '42', updatedAt: '9007199254740991',
    url: 'ignored', install: 'ignored', repository: 'ignored',
  });
  const capture = pages(packages);
  capture[1].url = `${SOURCE}?page=2&sort=name`;
  const { output, root, run } = fixture(t, capture);
  const result = run();
  assertSuccess(result);
  assert.match(result.stdout, /101 added, 0 removed, 0 classification changes/);
  const text = readFileSync(output, 'utf8');
  const { generatedAt, ...catalog } = JSON.parse(text);
  assert.equal(new Date(generatedAt).toISOString(), generatedAt);
  assert.deepEqual(Object.keys(catalog), ['schemaVersion', 'source', 'total', 'packages']);
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.source, SOURCE);
  assert.equal(catalog.total, 101);
  assert.deepEqual(catalog.packages.map(({ name }) => name), packages.map(({ name }) => name).sort());
  assert.deepEqual(catalog.packages[0], {
    name: '@scope/one._-2', description: packages[100].description, author: 'Example author',
    types: ['extension', 'prompt', 'skill', 'theme'], downloads: 42, updatedAt: Number.MAX_SAFE_INTEGER,
  });
  assert.deepEqual(catalog.packages[1], { ...row('pkg-002'), downloads: 0, updatedAt: 0 });
  assert.equal(text.split('\n').filter((line) => line.startsWith('    {')).length, 101);
  assert.deepEqual(readdirSync(root).sort(), ['catalog.json', 'pages']);
});

test('compares against the previous catalog and ignores type order and metric changes', (t) => {
  const { output, captureDir, run } = fixture(t, pages([
    row('old'), row('changed', { types: ['extension'] }), row('same', { types: ['theme', 'prompt'] }),
  ]));
  assertSuccess(run());
  writeFileSync(join(captureDir, '0001.json'), JSON.stringify(pages([
    row('new'), row('changed', { types: [] }), row('same', { types: ['prompt', 'theme'], downloads: '123' }),
  ])[0]));
  const result = run();
  assertSuccess(result);
  assert.match(result.stdout, /1 added, 1 removed, 1 classification changes/);
  assert.match(result.stdout, /^Removed: old$/m);
  assert.match(result.stdout, /^Classification changed: changed \(extension -> none\)$/m);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')).packages.map(({ name }) => name), ['changed', 'new', 'same']);
});

test('rejects inconsistent captures without modifying the previous catalog', async (t) => {
  const cases = [
    ['missing last page', (data) => data.pop(), /expected 3 pages/],
    ['missing numbered page', (data) => { delete data[1]; }, /expected 3 pages/],
    ['extra page', (data) => data.push(data[2]), /expected 3 pages/],
    ['wrong page URL', (data) => { data[1].url = `${SOURCE}?sort=name&page=3`; }, /0002\.json: expected URL/],
    ['filtered URL', (data) => { data[0].url += '&q=name'; }, /0001\.json: expected URL/],
    ['explicit first page URL', (data) => { data[0].url += '&page=1'; }, /0001\.json: expected URL/],
    ['changed total', (data) => { data[1].range = '51-100 / 102'; }, /listing total changed/],
    ['incorrect final range', (data) => { data[2].range = '100-101 / 101'; }, /expected range 101-101/],
    ['invalid range', (data) => { data[0].range = '1-50/101'; }, /invalid range/],
    ['short page', (data) => data[1].packages.pop(), /expected 50 packages/],
    ['repeated package across pages', (data) => { data[2].packages[0] = data[0].packages[0]; }, /duplicate package pkg-001/],
  ];
  for (const [label, mutate, message] of cases) {
    await t.test(label, (sub) => {
      const capture = pages(rows(101));
      mutate(capture);
      const { output, root, run } = fixture(sub, capture);
      const prior = '{"schemaVersion":1,"source":"https://pi.dev/packages","total":0,"packages":[]}\n';
      writeFileSync(output, prior);
      assertRejected(run(), message);
      assert.equal(readFileSync(output, 'utf8'), prior);
      assert.deepEqual(readdirSync(root).sort(), ['catalog.json', 'pages']);
    });
  }
});

test('rejects malformed rows without publishing a first catalog', async (t) => {
  const cases = [
    ['uppercase names', { name: '@scope/Upper' }, /invalid package name/],
    ['unsafe names', { name: 'name\n' }, /invalid package name/],
    ['overlong names', { name: 'a'.repeat(215) }, /invalid package name/],
    ['reserved names', { name: 'node_modules' }, /invalid package name/],
    ['reserved favicon', { name: 'favicon.ico' }, /invalid package name/],
    ['nonstring author', { author: null }, /expected string description and author/],
    ['missing description', { description: undefined }, /expected string description and author/],
    ['unknown type', { types: ['other'] }, /invalid type tags/],
    ['missing tags', { types: undefined }, /invalid type tags/],
    ['duplicate tags', { types: ['prompt', 'prompt'] }, /invalid type tags/],
    ['numeric input instead of a string', { downloads: 0 }, /invalid downloads/],
    ['negative number', { downloads: '-1' }, /invalid downloads/],
    ['fractional number', { updatedAt: '1.5' }, /invalid updatedAt/],
    ['overflowing number', { updatedAt: '9007199254740992' }, /invalid updatedAt/],
    ['empty number', { updatedAt: '' }, /invalid updatedAt/],
  ];
  for (const [label, overrides, message] of cases) {
    await t.test(label, (sub) => {
      const { output, run } = fixture(sub, pages([row('one', overrides)]));
      assertRejected(run(), message);
      assert.equal(existsSync(output), false);
    });
  }
});

test('does not replace a corrupted previous catalog', (t) => {
  const { output, run } = fixture(t, pages([row('one')]));
  writeFileSync(output, '{');
  assertRejected(run(), /catalog\.json: invalid JSON/);
  assert.equal(readFileSync(output, 'utf8'), '{');
});

test('rejects malformed capture JSON and noncanonical JSON filenames', (t) => {
  const { captureDir, output, run } = fixture(t, pages([row('one')]));
  writeFileSync(join(captureDir, '0001.json'), '{');
  assertRejected(run(), /0001\.json: invalid JSON/);
  writeFileSync(join(captureDir, '1.json'), '{}');
  assertRejected(run(), /expected 4-digit page filenames/);
  assert.equal(existsSync(output), false);
});
