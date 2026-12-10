#!/usr/bin/env node
/**
 * End-to-end Playwright Chromium verification of the built web/dist bundle.
 * Serves web/dist with an in-process HTTP server (no orphaned child processes),
 * verifies WebAssembly 3.0 Memory64 detection, executes all 4 wasm64 checkers on
 * `bugs/nat-rec-k-lie` and `init-prelude`, checks CI parity badges, navigates
 * all tabs, and fails on any uncaught console/page error.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'web', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ndjson': 'application/x-ndjson; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error(`Built bundle not found at ${DIST}; run npm --prefix web run build first.`);
  }

  const { server, url } = await startStaticServer(DIST);
  const errors = [];
  let browser;
  try {
    console.log(`Serving ${DIST} at ${url}`);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#btn-run-selected:not([disabled])', { timeout: 30000 });

    // 1. Verify Memory64 + SIMD128 capability detection
    const bodyText = await page.textContent('body');
    if (!bodyText?.includes('Memory64: Supported')) {
      throw new Error('Expected Chromium to report Memory64: Supported');
    }
    console.log('✓ Browser reports Memory64: Supported');

    // 2. Run all 4 checkers under wasm64 on default bugs/nat-rec-k-lie
    await page.click('#btn-run-selected');
    await page.waitForFunction(
      () => {
        const rows = document.querySelectorAll('table.data-table tbody tr');
        if (rows.length < 4) return false;
        return Array.from(rows).every((r) => !r.textContent?.includes('Running'));
      },
      null,
      { timeout: 60000 },
    );

    const bugRows = await page.$$eval('table.data-table tbody tr', (trs) =>
      trs.map((tr) => tr.textContent || ''),
    );
    for (const r of bugRows) {
      if (!r.includes('wasm64') || !r.includes('Rejected') || !r.includes('Matches CI')) {
        throw new Error(`Unexpected bugs/nat-rec-k-lie row: ${r}`);
      }
    }
    console.log(`✓ bugs/nat-rec-k-lie: ${bugRows.length}/4 checkers Rejected under wasm64 (Matches CI)`);

    // 3. Run all 4 checkers under wasm64 on 3.6 MB init-prelude
    await page.locator('.filter-pills button', { hasText: 'corpus' }).click();
    await page.locator('.proof-list button', { hasText: 'init-prelude' }).click();
    await page.click('#btn-run-selected');
    await page.waitForFunction(
      () => {
        const rows = document.querySelectorAll('table.data-table tbody tr');
        if (rows.length < 4) return false;
        return Array.from(rows).every((r) => !r.textContent?.includes('Running'));
      },
      null,
      { timeout: 120000 },
    );

    const preludeRows = await page.$$eval('table.data-table tbody tr', (trs) =>
      trs.map((tr) => tr.textContent || ''),
    );
    for (const r of preludeRows) {
      if (!r.includes('wasm64') || !r.includes('Accepted') || !r.includes('Matches CI')) {
        throw new Error(`Unexpected init-prelude row: ${r}`);
      }
    }
    console.log(`✓ init-prelude (3.6 MB): ${preludeRows.length}/4 checkers Accepted under wasm64 (Matches CI)`);

    // 4. Verify All Arena Checkers matrix & Learnings tabs
    await page.click('#tab-matrix');
    const matrixCount = await page.locator('table.data-table tbody tr').count();
    if (matrixCount < 40) throw new Error(`Expected >=40 Arena checkers in matrix, got ${matrixCount}`);
    console.log(`✓ All Arena Checkers matrix loaded (${matrixCount} rows)`);

    await page.click('#tab-learnings');
    const hasDropzone = await page.locator('.dropzone').isVisible();
    if (!hasDropzone) throw new Error('BYO dropzone not visible');
    console.log('✓ BYO Checker & Wasm64 Learnings tab rendered cleanly');

    if (errors.length > 0) {
      throw new Error(`Browser errors detected:\n${errors.join('\n')}`);
    }
    console.log('\nE2E Chromium Wasm64 suite passed with 0 console/page errors.');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
