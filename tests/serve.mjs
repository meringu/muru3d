// Serves dist/ for the browser tests, and opens a browser that draws without a graphics card.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
const playwright = createRequire(import.meta.url)('playwright');

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
const dist = new URL('../dist/', import.meta.url);

export async function serve() {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://x').pathname.slice(1) || 'index.html';
    try {
      const body = await readFile(new URL(path, dist));
      response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

/** BROWSER can be firefox or webkit. */
export const engine = process.env.BROWSER ?? 'chromium';
export const launch = () => playwright[engine].launch(engine === 'chromium'
  ? { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }
  : engine === 'firefox' ? { firefoxUserPrefs: { 'webgl.force-enabled': true } } : {});

/** Where Chromium is, for a program that opens it itself. */
export const chromium = () => [playwright.chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);

/** Waits until the model is measured, drawn and smooth. */
export async function settled(page) {
  await page.waitForSelector('html[data-ready]', { timeout: 60_000 });
  await page.waitForFunction(() => /mm,/.test(document.getElementById('size').textContent), null, { timeout: 60_000 });
  await page.waitForFunction(() => !document.getElementById('busy').textContent, null, { timeout: 60_000 });
  await page.waitForTimeout(1200);
}
