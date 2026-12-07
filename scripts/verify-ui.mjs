#!/usr/bin/env node
/**
 * Visual and runtime verification harness.
 *
 * Drives a real Chromium against a running app, screenshots every route in
 * each requested appearance, and fails loudly on console errors, uncaught
 * page errors or failed network requests.
 *
 *   node scripts/verify-ui.mjs --base http://127.0.0.1:3111 --routes /,/app
 *
 * Screenshots land in --out so they can be opened and reviewed by eye; the
 * script alone only proves the page rendered without throwing.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

function parseArgs(argv) {
  const args = {
    base: 'http://127.0.0.1:3111',
    out: 'artifacts/ui',
    routes: '/',
    viewports: '1440x900',
    appearances: 'dark:cobalt',
    locale: 'en',
    fullPage: 'false',
  };
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const value = argv[i + 1];
    if (!(key in args) || value === undefined) {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
    }
    args[key] = value;
  }
  return args;
}

const slug = (value) => value.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'root';

async function main() {
  const args = parseArgs(process.argv);
  const routes = args.routes.split(',').filter(Boolean);
  const viewports = args.viewports.split(',').map((v) => {
    const [width, height] = v.split('x').map(Number);
    return { width, height };
  });
  const appearances = args.appearances.split(',').map((a) => {
    const [mode, accent] = a.split(':');
    return { mode, accent: accent ?? 'cobalt' };
  });

  await mkdir(args.out, { recursive: true });
  const browser = await chromium.launch();
  const problems = [];
  const shots = [];

  for (const viewport of viewports) {
    for (const appearance of appearances) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      await context.addCookies([{ name: 'NEXT_LOCALE', value: args.locale, url: args.base }]);
      await context.addInitScript((a) => {
        window.localStorage.setItem('greenwave-appearance', JSON.stringify(a));
      }, appearance);

      for (const route of routes) {
        const page = await context.newPage();
        const tag = `${slug(route)}__${viewport.width}x${viewport.height}__${appearance.mode}-${appearance.accent}`;
        const consoleErrors = [];
        const pageErrors = [];
        const failedRequests = [];

        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', (err) => pageErrors.push(String(err)));
        page.on('requestfailed', (req) => {
          const error = req.failure()?.errorText ?? '';
          // Next.js cancels in-flight RSC prefetches when a page is torn down,
          // and the dev server's HMR socket closes with it. Neither is a defect.
          if (req.url().includes('_rsc=') && error.includes('ERR_ABORTED')) return;
          if (req.url().includes('/_next/webpack-hmr')) return;
          failedRequests.push(`${req.method()} ${req.url()} — ${error}`);
        });

        const url = `${args.base}${route}`;
        let status = 0;
        try {
          const response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
          status = response?.status() ?? 0;
          await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(400);
          const file = path.join(args.out, `${tag}.png`);
          await page.screenshot({ path: file, fullPage: args.fullPage === 'true' });
          shots.push(file);
        } catch (err) {
          pageErrors.push(`navigation failed: ${err.message}`);
        }

        if (status >= 400) problems.push(`${url} → HTTP ${status}`);
        for (const e of consoleErrors) problems.push(`${url} console.error: ${e}`);
        for (const e of pageErrors) problems.push(`${url} pageerror: ${e}`);
        for (const e of failedRequests) problems.push(`${url} requestfailed: ${e}`);

        await page.close();
      }
      await context.close();
    }
  }

  await browser.close();

  console.log(`\nScreenshots (${shots.length}):`);
  for (const s of shots) console.log(`  ${s}`);

  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s):`);
    for (const p of problems) console.error(`  ✗ ${p}`);
    process.exit(1);
  }
  console.log('\nNo console errors, page errors or failed requests.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
