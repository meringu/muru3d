// The local program: a folder, its tools for Claude, and the page, all showing the same files. Run `./build.sh` first.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, launch, settled } from './serve.mjs';

const BRACKET = await readFile(new URL('../examples/bracket.muru', import.meta.url), 'utf8');
let folder, program, address, browser, news;
const waiting = new Map();
let count = 0;
function ask(method, params) {
  const id = ++count;
  program.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return new Promise(done => waiting.set(id, done));
}
async function use(name, args = {}) {
  const { result } = await ask('tools/call', { name, arguments: args });
  if (process.env.PICTURES && /look|take/.test(name) && !result.isError) {
    await writeFile(`${process.env.PICTURES}/${name}-${args.from ?? args.setting ?? 'all'}.png`, Buffer.from(result.content[0].data, 'base64'));
  }
  return { ...result, text: result.content.map(c => c.text ?? '').join('') };
}

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'muru3d-'));
  // A web site that has a newer version
  news = createServer((q, response) => response.end('{"version":"99.0.0"}'));
  await new Promise(done => news.listen(0, '127.0.0.1', done));
  news.url = `http://127.0.0.1:${news.address().port}/`;
  // A container has no sandbox for a browser.
  const hidden = join(folder, 'browser.sh');
  await writeFile(hidden, `#!/bin/sh\nexec "${chromium()}" --no-sandbox "$@"\n`, { mode: 0o755 });
  program = spawn(process.execPath, [fileURLToPath(new URL('../target/package/package/local/muru3d.mjs', import.meta.url)), folder],
    { env: { ...process.env, PORT: '0', MURU3D_BROWSER: hidden, MURU3D_SITE: news.url }, stdio: ['pipe', 'pipe', 'pipe'] });
  createInterface({ input: program.stdout }).on('line', line => {
    const message = JSON.parse(line);
    waiting.get(message.id)(message);
  });
  address = await new Promise(done => createInterface({ input: program.stderr }).on('line', line => {
    const found = line.match(/http:\S+/);
    if (found) done(found[0]); else console.error(line);
  }));
  browser = await launch();
});
after(async () => {
  await browser?.close();
  const ended = new Promise(done => program.on('exit', done));
  program.stdin.end();
  assert.equal(await ended, 0);
  await rm(folder, { recursive: true });
  news.close();
});

test('it says what it can do', async () => {
  const { result } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(result.serverInfo.name, 'muru3d');
  const { tools } = (await ask('tools/list')).result;
  assert.deepEqual(tools.map(t => t.name), ['guide', 'models', 'read_model', 'write_model', 'look', 'take_picture', 'surface', 'export_model']);
  assert.match((await use('guide')).text, /solid\.rounded_box\(p, size, radius\)|solid\.rounded_box\(p, /);
  assert.equal((await ask('nothing')).error.code, -32601);
});

test('it says when there is a newer version', async () => {
  assert.match((await use('models')).text, /Muru3D 99\.0\.0 is out[^]*muru3d-99\.0\.0\.tgz/);
  const { version } = JSON.parse(await readFile(new URL('../local/package.json', import.meta.url)));
  for (const page of ['../README.md', '../site/index.html']) {
    const named = (await readFile(new URL(page, import.meta.url), 'utf8')).match(/muru3d-[\d.]+\.tgz/g);
    assert.deepEqual([...new Set(named)], [`muru3d-${version}.tgz`]);
  }
});

test('Claude writes a model, looks at it, and measures it', async () => {
  assert.match((await use('look')).text, /no \.muru files/);
  const broken = await use('write_model', { file: 'bracket.muru', code: BRACKET.replace('(70, 32, 6)', '(70, 32)') });
  assert.ok(broken.isError);
  assert.match(broken.text, /Line \d+/);
  assert.match((await use('write_model', { file: 'bracket.muru', code: BRACKET })).text, /70 × 32 × 30 mm[^]*one piece[^]*thinnest wall/);
  assert.equal(await readFile(join(folder, 'bracket.muru'), 'utf8'), BRACKET);
  const look = await use('look');
  assert.equal(look.content[0].mimeType, 'image/png');
  assert.ok(look.content[0].data.length > 5000);
  await use('look', { from: 'under' });
  await use('look', { from: 'front', cut: { axis: 'y', at: 0 } });
  const top = await use('surface', { from: [0, 7, 100], towards: [0, 0, -1] });
  assert.match(top.text, /\(0, 7, 27\)[^]*height 24; adding 1 moves the surface 0\.5 mm out/);
  assert.match((await use('surface', { from: [100, 0, 100], towards: [0, 0, 1] })).text, /meets nothing/);
  assert.ok((await use('write_model', { file: '../up.muru', code: '' })).isError);
  await use('export_model', { files: ['bracket.muru'], detail: 'draft' });
  assert.deepEqual(await readdir(join(folder, 'export')), ['bracket.3mf']);
});

/** The size of a PNG. */
const sizeOf = async path => {
  const bytes = await readFile(path);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};
const small = { file: 'bracket.muru', width: 320, height: 240 };

test('Claude takes a picture without a page', async () => {
  const taken = await use('take_picture', { ...small, setting: 'wood', material: 'gloss', colour: '#2a6fb0', layer: 0.2 });
  assert.ok(!taken.isError, taken.text);
  assert.equal(taken.content[0].mimeType, 'image/jpeg');
  assert.deepEqual(await sizeOf(taken.text.match(/Saved (.*\.png)/)[1]), [320, 240]);
  assert.match((await use('take_picture', { ...small, setting: 'moon' })).text, /setting can be: studio, wood/);
  assert.match((await use('take_picture', { ...small, photo_file: '../secret.png' })).text, /name of a JPEG/);
  assert.match((await use('take_picture', { ...small, photo_file: 'none.png' })).text, /There is no none\.png/);
});

test('Claude takes a picture in a photo with the open page', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  const taking = page.waitForRequest(/\/pictures\/[\w-]+\/photo$/);
  await page.goto(address);
  await settled(page);
  // The photo is a picture that was taken before.
  const [before] = await readdir(join(folder, 'pictures'));
  await writeFile(join(folder, 'table.png'), await readFile(join(folder, 'pictures', before)));
  const [taken] = await Promise.all([use('take_picture', { ...small, photo_file: 'table.png', zoom: 0.5, shift: [0.25, -0.1] }), taking]);
  assert.match(taken.text, /The horizon is/);
  await writeFile(join(folder, 'broken.png'), 'nothing');
  assert.match((await use('take_picture', { ...small, photo_file: 'broken.png' })).text, /couldn't take the picture/);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the page, the folder and Claude see the same files', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  await page.goto(address);
  await settled(page);
  assert.equal(await page.inputValue('#code'), BRACKET);
  // Another program changes the file.
  await writeFile(join(folder, 'bracket.muru'), BRACKET.replace('(70, 32, 6)', '(90, 32, 6)'));
  await page.waitForFunction(() => document.getElementById('code').value.includes('(90, 32, 6)'));
  await page.waitForFunction(() => document.getElementById('size').textContent.startsWith('90 ×'));
  // The person pulls.
  await page.waitForTimeout(800);
  const box = await page.locator('#canvas').boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y - 60);
  await page.mouse.down();
  await page.mouse.move(x + 50, y - 50, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  const pulled = await page.inputValue('#code');
  assert.notEqual(pulled, BRACKET.replace('(70, 32, 6)', '(90, 32, 6)'));
  for (let i = 0; i < 50 && (await use('read_model')).text !== pulled; i++) await page.waitForTimeout(200);
  assert.equal((await use('read_model')).text, pulled);
  // A new file from Claude is shown, and undo works across all of it.
  await use('write_model', { file: 'ball.muru', code: 'export shape : (f64, f64, f64) -> f64\nshape(x, y, z) = sqrt(x * x + y * y + z * z) - 8\n' });
  await page.waitForFunction(() => document.getElementById('tab-open').dataset.file === 'ball.muru');
  assert.match((await use('models')).text, /open now[^]*ball\.muru, bracket\.muru/);
  assert.deepEqual(problems, []);
  await page.close();
});

test('other web sites are kept out', async () => {
  const status = (headers, method = 'GET') => new Promise((done, no) =>
    request(`${address}folder/bracket.muru`, { headers, method }, r => { r.resume(); done(r.statusCode); }).on('error', no).end());
  assert.equal(await status({}), 200);
  assert.equal(await status({ host: 'elsewhere.example' }), 403);
  assert.equal(await status({ origin: 'https://elsewhere.example' }, 'DELETE'), 403);
  assert.equal((await fetch(`${address}folder/..%2f..%2fetc%2fpasswd`)).status, 400);
  assert.equal((await fetch(`${address}package.json`)).status, 404);
});
