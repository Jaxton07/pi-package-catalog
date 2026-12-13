import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const source = 'https://pi.dev/packages';
const pageSize = 50;

async function browse(command, options) {
  const { stdout } = await exec('browse', [command, '--json', JSON.stringify(options)], {
    timeout: 30_000, maxBuffer: 1024 * 1024,
  });
  return stdout;
}

function listingPage(url, page) {
  if (!url) return false;
  const target = new URL(url);
  return target.origin + target.pathname === source && !target.hash && !target.username && !target.password &&
    target.searchParams.get('sort') === 'name' &&
    target.searchParams.get('page') === (page === 1 ? null : String(page)) &&
    target.searchParams.size === (page === 1 ? 1 : 2);
}

async function collect(directory) {
  // Don't mix pages from different runs, including an interrupted run.
  await mkdir(directory);
  const reader = await readFile(new URL('./read-listing.js', import.meta.url), 'utf8');
  const { tab } = JSON.parse(await browse('tabs', { action: 'new', allowedOrigins: ['https://pi.dev'] }));
  if (!tab) throw new Error('Could not open a fresh pi.dev browser tab');
  try {
    let url = `${source}?sort=name`;
    let total;
    for (let page = 1; ; page++) {
      if (!listingPage(url, page)) throw new Error(`No valid link to page ${page}; capture stopped`);
      if (page > 1) await sleep(1_250);
      const stdout = await browse('execute', {
        tab, timeoutMs: 20_000,
        code: `await page.goto(${JSON.stringify(url)}, { waitUntil: 'domcontentloaded', timeout: 15_000 }); return await page.evaluate(${reader});`,
      });
      // The first line after the tab header is the JSON return value, not page text.
      const json = /^tab: [^\r\n]+\r?\n\r?\n({[^\r\n]*})/m.exec(stdout)?.[1];
      if (!json) throw new Error(`Page ${page}: no readable listing; capture stopped`);
      const capture = JSON.parse(json);
      const range = /^(\d+)-(\d+) \/ (\d+)$/.exec(capture.range);
      if (!range || !listingPage(capture.url, page)) {
        throw new Error(`Page ${page}: no listing at the expected URL; capture stopped`);
      }
      const [start, end, pageTotal] = range.slice(1).map(Number);
      total ??= pageTotal;
      if (total !== pageTotal) throw new Error(`Page ${page}: listing changed from ${total} to ${pageTotal}; start a fresh capture later`);
      if (!Number.isSafeInteger(total) || total < 1 || start !== (page - 1) * pageSize + 1 ||
          end !== Math.min(page * pageSize, total) || capture.packages.length !== end - start + 1) {
        throw new Error(`Page ${page}: inconsistent range or row count; capture stopped`);
      }
      const file = `${String(page).padStart(4, '0')}.json`;
      await writeFile(join(directory, file), `${json}\n`, { flag: 'wx' });
      if (page === 1 || page % 10 === 0 || end === total) console.log(`Saved ${end}/${total} rows (page ${page})`);
      if (end === total) return;
      url = capture.next;
    }
  } finally {
    await browse('tabs', { action: 'close', tab }).catch(() => console.error(`Close browser tab ${tab} manually`));
  }
}

try {
  if (process.argv.length !== 3) throw new Error('usage: node scripts/collect-catalog.mjs <new-capture-dir> (parent must exist)');
  await collect(resolve(process.argv[2]));
} catch (error) {
  console.error(`collect-catalog: ${error.killed ? 'browser timed out' : error.stderr?.trim() || error.message}`);
  process.exitCode = 1;
}
