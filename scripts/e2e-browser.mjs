#!/usr/bin/env node
/**
 * End-to-end Playwright Chromium verification of the built web/dist bundle.
 * Starts `vite preview`, verifies WebAssembly 3.0 Memory64 detection, executes
 * all 4 wasm64 checkers on `bugs/nat-rec-k-lie` and `init-prelude`, checks
 * CI parity badges, navigates all tabs, and fails on any uncaught console/page error.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4173;
const URL = `http://127.0.0.1:${PORT}/`;

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server at ${url} did not start within ${timeoutMs}ms`);
}

async function main() {
  const server = spawn('npm', ['--prefix', 'web', 'run', 'preview', '--', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: 'pipe',
  });

  const errors = [];
  let browser;
  try {
    await waitForServer(URL);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(URL, { waitUntil: 'networkidle' });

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
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
