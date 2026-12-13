import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SOURCE = 'https://pi.dev/packages';
const PAGE_SIZE = 50;
const SCHEMA_VERSION = 1;
const TYPES = new Set(['extension', 'skill', 'prompt', 'theme']);
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const DEFAULT_OUTPUT = fileURLToPath(new URL('../catalog-v1.json', import.meta.url));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(path, { optional = false } = {}) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path}: invalid JSON`);
  }
}

function parsePackage(entry, label, fromCapture) {
  check(entry && typeof entry === 'object' && !Array.isArray(entry), `${label}: expected a package object`);
  const { name, description, author, types, downloads, updatedAt } = entry;
  check(typeof name === 'string' && name.length <= 214 && PACKAGE_NAME.test(name) &&
    name !== 'favicon.ico' && name !== 'node_modules', `${label}: invalid package name ${JSON.stringify(name)}`);
  check(typeof description === 'string' && typeof author === 'string', `${label}: expected string description and author`);
  check(Array.isArray(types) && types.every((type) => TYPES.has(type)) &&
    new Set(types).size === types.length, `${label}: invalid type tags`);

  function number(value, field) {
    const message = `${label}: invalid ${field}; expected a nonnegative safe integer${fromCapture ? ' string' : ''}`;
    if (fromCapture) {
      check(typeof value === 'string' && /^[0-9]+$/.test(value), message);
      value = Number(value);
    }
    check(Number.isSafeInteger(value) && value >= 0, message);
    return value;
  }

  return {
    name, description, author, types: [...types].sort(),
    downloads: number(downloads, 'downloads'), updatedAt: number(updatedAt, 'updatedAt'),
  };
}

function addPackage(packages, entry, label, fromCapture) {
  const row = parsePackage(entry, label, fromCapture);
  check(!packages.has(row.name), `${label}: duplicate package ${row.name}`);
  packages.set(row.name, row);
}

function readCapture(directory) {
  const files = readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
  check(files.length && files.every((name) => /^[0-9]{4}\.json$/.test(name)),
    `${directory}: expected 4-digit page filenames (0001.json, ...)`);

  const packages = new Map();
  let total;
  for (const [index, file] of files.entries()) {
    const page = index + 1;
    const expectedFile = `${String(page).padStart(4, '0')}.json`;
    check(file === expectedFile, `${directory}: expected ${expectedFile}, found ${file}`);
    const capture = readJson(join(directory, file));
    const url = `${SOURCE}?sort=name${page === 1 ? '' : `&page=${page}`}`;
    const alternateUrl = page === 1 ? url : `${SOURCE}?page=${page}&sort=name`;
    check(capture?.url === url || capture?.url === alternateUrl, `${file}: expected URL ${url}`);
    const range = typeof capture.range === 'string' && /^([0-9]+)-([0-9]+) \/ ([0-9]+)$/.exec(capture.range);
    check(range, `${file}: invalid range; expected "start-end / total"`);
    const [start, end, pageTotal] = range.slice(1).map(Number);
    check(Number.isSafeInteger(pageTotal) && pageTotal > 0, `${file}: invalid listing total`);
    total ??= pageTotal;
    check(pageTotal === total, `${file}: listing total changed from ${total} to ${pageTotal}`);
    check(files.length === Math.ceil(total / PAGE_SIZE),
      `${directory}: expected ${Math.ceil(total / PAGE_SIZE)} pages for ${total} packages, found ${files.length}`);
    const expectedStart = index * PAGE_SIZE + 1;
    const expectedEnd = Math.min(page * PAGE_SIZE, total);
    check(start === expectedStart && end === expectedEnd, `${file}: expected range ${expectedStart}-${expectedEnd} / ${total}`);
    check(Array.isArray(capture.packages) && capture.packages.length === end - start + 1,
      `${file}: expected ${end - start + 1} packages`);
    capture.packages.forEach((entry, i) => addPackage(packages, entry, `${file} package ${i + 1}`, true));
  }
  check(packages.size === total, `expected ${total} unique packages, found ${packages.size}`);
  return packages;
}

function readPrevious(path) {
  const previous = readJson(path, { optional: true });
  const packages = new Map();
  if (previous === undefined) return packages;
  check(previous?.schemaVersion === SCHEMA_VERSION && previous.source === SOURCE &&
    Array.isArray(previous.packages) && previous.total === previous.packages.length,
    `${path}: invalid previous catalog`);
  previous.packages.forEach((row, i) => addPackage(packages, row, `${path} package ${i + 1}`, false));
  return packages;
}

function reportChanges(previous, current) {
  const removed = [...previous.keys()].filter((name) => !current.has(name)).sort();
  const added = [...current.keys()].filter((name) => !previous.has(name)).sort();
  const changed = [...current.keys()].filter((name) => previous.has(name) &&
    current.get(name).types.join(',') !== previous.get(name).types.join(',')).sort();
  console.log(`Compared with previous catalog (${previous.size} packages): ${added.length} added, ${removed.length} removed, ${changed.length} classification changes.`);
  if (previous.size) for (const name of added) console.log(`Added: ${name}`);
  for (const name of removed) console.log(`Removed: ${name}`);
  for (const name of changed) {
    console.log(`Classification changed: ${name} (${previous.get(name).types.join(', ') || 'none'} -> ${current.get(name).types.join(', ') || 'none'})`);
  }
}

function publish(output, packages) {
  const rows = [...packages.keys()].sort().map((name) => `    ${JSON.stringify(packages.get(name))}`);
  const json = [
    '{',
    `  "schemaVersion": ${SCHEMA_VERSION},`,
    `  "source": ${JSON.stringify(SOURCE)},`,
    `  "generatedAt": ${JSON.stringify(new Date().toISOString())},`,
    `  "total": ${packages.size},`,
    '  "packages": [',
    rows.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
  const temp = mkdtempSync(join(dirname(output), '.catalog-candidate-'));
  try {
    const candidate = join(temp, 'catalog-v1.json');
    writeFileSync(candidate, json, { flag: 'wx' });
    renameSync(candidate, output);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { output: { type: 'string' } },
  });
  check(positionals.length === 1 && values.output !== '', 'usage: node scripts/build-catalog.mjs <capture-dir> [--output <path>]');
  const output = values.output === undefined ? DEFAULT_OUTPUT : resolve(values.output);
  const packages = readCapture(resolve(positionals[0]));
  const previous = readPrevious(output);
  publish(output, packages);
  reportChanges(previous, packages);
  console.log(`Wrote ${packages.size} packages to ${output}`);
} catch (error) {
  console.error(`build-catalog: ${error.message}`);
  process.exitCode = 1;
}
