// Uses the site as a person would. Run `./build.sh` first, then `node --test tests/browser.test.mjs`.
// With PICTURES=<folder> it also takes screenshots.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { unzip } from '../site/zip.js';
import { engine, launch, serve, settled } from './serve.mjs';

let site, browser;
before(async () => { [site, browser] = [await serve(), await launch()]; });
after(async () => { await browser.close(); site.close(); });

async function visit(options = {}, path = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, ...options });
  const page = await context.newPage();
  // Not every browser lets a test read what was copied.
  await page.addInitScript(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
  page.problems = [];
  page.on('pageerror', e => page.problems.push(e.message));
  page.on('console', m => ['error', 'warning'].includes(m.type()) && !/GPU stall|GL Driver Message|execution of microtasks/.test(m.text()) && page.problems.push(m.text()));
  await page.goto(site.url + path);
  await settled(page);
  return page;
}
const code = page => page.inputValue('#code');
const picture = (page, name) => process.env.PICTURES && page.screenshot({ path: `${process.env.PICTURES}/${name}.png` });
const middle = async page => {
  const box = await page.locator('#canvas').boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
};
async function drag(page, from, to) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 6 });
}
async function example(page, name) {
  await page.click('#models-button');
  await page.locator('#examples button', { hasText: name }).click();
  await page.waitForFunction(n => document.getElementById('name').value === n, name);
  await settled(page);
}
const done = async page => {
  assert.deepEqual(page.problems, []);
  await page.context().close();
};

test('pulling changes one number, and undo puts it back', async () => {
  const page = await visit();
  await picture(page, 'start');
  assert.match(await page.textContent('#size'), /^70 × 32 × 30 mm, /);
  const first = await code(page);
  const [x, y] = await middle(page);
  await drag(page, [x, y - 60], [x + 50, y - 50]);
  await page.waitForTimeout(500);
  await picture(page, 'pulling');
  await page.mouse.up();
  const next = await code(page);
  const changed = next.split('\n').filter((l, i) => l !== first.split('\n')[i]);
  assert.equal(changed.length, 1, changed.join('\n'));
  await page.keyboard.press('Control+z');
  assert.equal(await code(page), first);
  await page.click('#redo');
  assert.equal(await code(page), next);
  await drag(page, [x, y - 60], [x + 30, y - 90]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await code(page), next, 'Escape stops a pull');
  await done(page);
});

test('a number can be changed from the code', async () => {
  const page = await visit();
  await page.evaluate(() => {
    const code = document.getElementById('code');
    code.focus();
    code.setSelectionRange(code.value.indexOf('70,') + 1, code.value.indexOf('70,') + 1);
  });
  await page.waitForSelector('#choices button[aria-pressed=true]');
  await picture(page, 'lit');
  await page.fill('#value', '95');
  await page.press('#value', 'Enter');
  assert.match(await code(page), /\(95, 32, 6\)/);
  await page.waitForFunction(() => document.getElementById('size').textContent.startsWith('95 ×'));
  await done(page);
});

test('mistakes are shown where they are', async () => {
  const page = await visit();
  const first = await code(page);
  await page.fill('#code', first.replace('solid.blend', 'solid.blond'));
  assert.match(await page.textContent('#errors'), /Line \d+/);
  assert.equal(await page.locator('#marks .bad').first().textContent(), 'solid.blond');
  await picture(page, 'mistake');
  await page.click('#undo');
  assert.equal(await page.textContent('#errors'), '');
  await done(page);
});

test('shapes are added where the model is pressed', async () => {
  const page = await visit();
  const [x, y] = await middle(page);
  for (const [tool, call] of [['Box', 'solid.join(solid.box('], ['Hole', 'solid.cut(solid.cylinder('], ['Sphere', 'solid.join(solid.sphere(']]) {
    const lines = (await code(page)).split('\n').length;
    await page.locator('#tools').getByRole('button', { name: tool, exact: true }).click();
    await page.mouse.click(x - 150, y + 45);
    const now = await code(page);
    assert.equal(now.split('\n').length, lines + 1, now);
    assert.ok(now.includes(call), now);
    assert.equal(await page.textContent('#errors'), '');
    assert.notEqual(await page.locator('#choices button').count(), 0);
    await settled(page);
    await picture(page, `added-${tool}`);
  }
  await page.locator('#tools').getByRole('button', { name: 'Cylinder', exact: true }).click();
  await page.click('#middle');
  assert.match(await code(page), /solid\.join\(solid\.cylinder\(solid\.move\(p, \(\S+, \S+, 3\d/);
  await done(page);
});

test('every example works', async () => {
  const page = await visit();
  await page.click('#models-button');
  await page.waitForSelector('#models[open]');
  const names = await page.locator('#examples b').allTextContents();
  await picture(page, 'models');
  await page.keyboard.press('Escape');
  for (const name of names) {
    await example(page, name);
    assert.equal(await page.textContent('#errors'), '', name);
    await picture(page, `example-${name}`);
  }
  await done(page);
});

test('an STL joins the model', async () => {
  const page = await visit();
  await page.setInputFiles('#stl-picker', new URL('../examples/rook.stl', import.meta.url).pathname);
  await page.waitForFunction(() => document.getElementById('code').value.includes('import "rook.stl"'));
  await settled(page);
  assert.match(await code(page), /\|> solid\.join\(rook\.shape\(solid\.move\(p, \(0, 0, 0\)\)\)\)/);
  await picture(page, 'stl');
  // Pulling an STL moves it.
  const [x, y] = await middle(page);
  const joined = await code(page);
  await drag(page, [x, y + 125], [x + 30, y + 135]);
  await page.mouse.up();
  assert.notEqual(await code(page), joined);
  await page.click('#undo');
  assert.equal(await code(page), joined);
  await page.click('#share');
  assert.match(await page.textContent('#toast'), /can't hold an STL/);

  const saving = page.waitForEvent('download');
  await page.click('#save');
  const saved = await saving;
  assert.equal(saved.suggestedFilename(), 'Bracket.muru3d');
  const files = await unzip(new Uint8Array(await readFile(await saved.path())));
  assert.deepEqual(files.map(f => f[0]), ['bracket.muru', 'rook.stl']);

  await page.click('#models-button');
  await page.click('#new');
  await settled(page);
  await page.setInputFiles('#picker', { name: 'Copy.muru3d', mimeType: 'application/zip', buffer: await readFile(await saved.path()) });
  await page.waitForFunction(() => document.getElementById('name').value === 'Copy');
  await settled(page);
  assert.match(await code(page), /rook\.shape/);

  await page.setInputFiles('#stl-picker', { name: 'bad.stl', mimeType: 'model/stl', buffer: Buffer.from('nothing') });
  await page.waitForFunction(() => /Can't read bad\.stl/.test(document.getElementById('toast').textContent));
  assert.doesNotMatch(await code(page), /bad/);
  await settled(page);
  await done(page);
});

test('exports are files that a slicer can read', async () => {
  const page = await visit();
  await page.click('#export-button');
  await picture(page, 'export');
  let saving = page.waitForEvent('download');
  await page.click('#make');
  let saved = await saving;
  assert.equal(saved.suggestedFilename(), 'Bracket.3mf');
  const files = await unzip(new Uint8Array(await readFile(await saved.path())));
  assert.deepEqual(files.map(f => f[0]), ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
  assert.match(new TextDecoder().decode(files[2][1].slice(0, 500)), /unit="millimeter"/);
  await page.getByLabel('STL, for everything else').check();
  await page.getByLabel('Draft').check();
  saving = page.waitForEvent('download');
  await page.click('#make');
  saved = await saving;
  const stl = await readFile(await saved.path());
  assert.equal(stl.length, 84 + 50 * stl.readUInt32LE(80));
  await page.waitForFunction(() => /Done/.test(document.getElementById('export-status').textContent));
  await done(page);
});

test('changes are kept, and a link carries a copy', async () => {
  const page = await visit();
  await page.fill('#name', 'Shelf holder');
  await page.fill('#code', (await code(page)).replace('(70, 32, 6)', '(80, 32, 6)'));
  await page.waitForTimeout(700);
  await page.reload();
  await settled(page);
  assert.equal(await page.inputValue('#name'), 'Shelf holder');
  assert.match(await code(page), /\(80, 32, 6\)/);
  await page.click('#share');
  await page.waitForFunction(() => /Copied/.test(document.getElementById('toast').textContent));
  const link = await page.evaluate(() => window.copied);
  await page.click('#models-button');
  await page.waitForSelector('#models[open]');
  assert.deepEqual(await page.locator('#yours li button:first-child').allTextContents(), ['Shelf holder']);
  await page.locator('#yours').getByRole('button', { name: /^Delete/ }).click();
  await page.locator('#yours').getByRole('button', { name: /^Really/ }).click();
  await page.waitForFunction(() => !document.querySelector('#yours li'));
  await done(page);

  const other = await visit({}, link.slice(site.url.length));
  assert.equal(await other.inputValue('#name'), 'Shelf holder');
  assert.match(await code(other), /\(80, 32, 6\)/);
  await done(other);
});

test('a locked line keeps its numbers, and steps are round', async () => {
  const page = await visit();
  const [x, y] = await middle(page);
  await page.selectOption('#steps', '5');
  await drag(page, [x, y - 60], [x + 50, y - 50]);
  await page.mouse.up();
  const value = Number(await page.inputValue('#value'));
  assert.equal(value % 5, 0);
  await page.click('#lock');
  assert.match(await code(page), /# locked/);
  const before = await code(page);
  await page.waitForTimeout(600);
  await drag(page, [x, y - 60], [x + 50, y - 50]);
  await page.mouse.up();
  const line = text => text.split('\n').find(l => l.includes('# locked'));
  assert.equal(line(await code(page)), line(before));
  assert.match(await page.textContent('#choices'), /\(locked\)/);
  await done(page);
});

test('a shape is moved by dragging it', async () => {
  const page = await visit();
  const [x, y] = await middle(page);
  const move = async text => (await code(page)).match(new RegExp(`${text} = .*?move\\(p, \\(([^)]*)\\)`))[1].split(', ').map(Number);
  await page.click('[data-tool=move]');
  await drag(page, [x, y - 60], [x + 60, y - 60]);
  await picture(page, 'moving');
  await page.mouse.up();
  const [right, back, up] = await move('post');
  assert.ok(right > 3 && back > 1 && up === 15, `${right} ${back} ${up}`);
  await page.waitForTimeout(700);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await move('post'), [0, 0, 15]);
  await page.waitForTimeout(700);
  await page.keyboard.down('Shift');
  await drag(page, [x, y - 60], [x, y - 90]);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const lifted = await move('post');
  assert.ok(lifted[0] === 0 && lifted[1] === 0 && lifted[2] > 17, String(lifted));
  await done(page);
});

test('pressing an edge rounds or bevels it', async () => {
  const page = await visit();
  // From above, the rim of the post is a circle with a radius of 9 mm around the middle.
  await page.click('[data-look=top]');
  await page.waitForTimeout(600);
  const [x, y] = await middle(page);
  const width = await page.evaluate(() => document.getElementById('canvas').clientHeight);
  await page.selectOption('#more', 'round');
  await page.mouse.click(x, y + 1);
  assert.match(await page.textContent('#toast'), /no (edge|surface) here/);
  await picture(page, 'top');
  let found = false;
  for (let r = 0.02; r < 0.2 && !found; r += 0.004) {
    await page.selectOption('#more', 'round');
    await page.mouse.click(x, y - r * width);
    found = /rounded_cylinder|blend_cut/.test(await code(page));
  }
  assert.ok(found, await code(page));
  assert.equal(await page.textContent('#errors'), '');
  await settled(page);
  await picture(page, 'rounded');
  await done(page);
});

test('measuring, cutting open, checking and laying flat', async () => {
  const page = await visit();
  const [x, y] = await middle(page);
  await page.click('#sizes');
  await page.waitForFunction(() => /70.*32.*30/.test(document.getElementById('lines').textContent));
  await picture(page, 'sizes');
  await page.click('[data-tool=measure]');
  await page.mouse.click(x - 100, y + 45);
  assert.match(await page.textContent('#hint-text'), /mm thick here/);
  await page.mouse.click(x + 5, y - 70);
  assert.match(await page.textContent('#hint-text'), /mm apart: .* along x/);
  await picture(page, 'measure');
  await page.click('#cut');
  await page.click('#check');
  await page.waitForTimeout(900);
  await picture(page, 'cut');
  await page.click('#cut');
  await page.click('[data-look=front]');
  await page.click('[data-tool=flat]');
  await page.mouse.click(x, y + 40);
  await settled(page);
  assert.match(await code(page), /\(x, y, z\) = solid\.turn_x\(\(a, b, c\), 90\)/);
  assert.match(await page.textContent('#size'), /^70 × 30 × 32 mm/);
  await picture(page, 'flat');
  await done(page);
});

test('other shapes show where they will go', async () => {
  const page = await visit();
  const [x, y] = await middle(page);
  await page.selectOption('#more', 'letters');
  await page.mouse.move(x - 100, y + 45);
  await page.waitForFunction(() => document.querySelector('#lines .new'));
  await picture(page, 'preview');
  await page.mouse.click(x - 100, y + 45);
  await settled(page);
  assert.match(await code(page), /import "text\.muru"[^]*text\.letters\(/);
  await picture(page, 'letters');
  await done(page);
});

test('several parts go in one file', async () => {
  const page = await visit();
  await example(page, 'Panel');
  await page.click('#export-button');
  await page.check('[name=parts][value=all]');
  await page.check('[name=detail][value="100"]');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#make')]);
  const files = Object.fromEntries(await unzip(new Uint8Array(await readFile(await download.path()))));
  const model = new TextDecoder().decode(files['3D/3dmodel.model']);
  assert.deepEqual([...model.matchAll(/<object [^>]*name="(\w+)"/g)].map(m => m[1]), ['panel', 'knob']);
  assert.equal(model.match(/<item /g).length, 2);
  await done(page);
});

test('parts can be made, renamed and deleted', async () => {
  const page = await visit();
  await page.click('#add-part');
  await page.fill('#naming-input', 'foot');
  await page.click('#naming button[value=ok]');
  await settled(page);
  assert.match(await code(page), /export foot/);
  assert.equal(await page.textContent('#errors'), '');
  await page.locator('#files button', { hasText: 'bracket.muru' }).click();
  await page.fill('#code', `import "foot.muru"\n${(await code(page)).trimEnd()}\n    |> solid.join(foot.foot(p, 12))\n`);
  assert.equal(await page.textContent('#errors'), '');
  await page.locator('#files button', { hasText: 'foot.muru' }).click();
  await page.click('#file-button');
  await page.fill('#naming-input', 'leg');
  await page.click('#naming button[value=ok]');
  await page.locator('#files button', { hasText: 'bracket.muru' }).click();
  assert.match(await code(page), /import "leg\.muru" as foot/);
  assert.equal(await page.textContent('#errors'), '');
  await settled(page);
  await done(page);
});

test('help lists the library', async () => {
  const page = await visit({ colorScheme: 'dark' });
  await picture(page, 'dark');
  await page.click('#help-button');
  assert.ok(await page.locator('#library tr').count() > 20);
  await picture(page, 'help');
  await done(page);
});

test('pictures are taken, in a photo too, and downloaded', async () => {
  const page = await visit();
  await page.click('#photo-button');
  await page.selectOption('#photo [name=size]', '800x600');
  const passes = () => page.waitForFunction(() => /^[1-9]\d*% done/.test(document.getElementById('photo-status').textContent), null, { timeout: 90_000 });
  const fresh = async change => {
    await page.evaluate(() => document.getElementById('photo-status').textContent = '');
    await change();
    await passes();
  };
  await fresh(() => page.selectOption('#photo [name=setting]', 'wood'));
  await picture(page, 'picture-wood');
  const chooser = page.waitForEvent('filechooser');
  await page.selectOption('#photo [name=setting]', 'photo');
  const blue = await page.evaluate(() => {
    const sheet = Object.assign(document.createElement('canvas'), { width: 80, height: 60 });
    const c = sheet.getContext('2d');
    c.fillStyle = '#4070c0';
    c.fillRect(0, 0, 80, 60);
    return sheet.toDataURL('image/png').split(',')[1];
  });
  await fresh(async () => (await chooser).setFiles({ name: 'blue.png', mimeType: 'image/png', buffer: Buffer.from(blue, 'base64') }));
  await picture(page, 'picture-photo');
  const save = page.waitForEvent('download');
  await page.click('#photo-save');
  const file = await save;
  assert.equal(file.suggestedFilename(), 'Bracket.png');
  const bytes = await readFile(await file.path());
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [800, 600]);
  // The photo keeps its colour where there is no model.
  const seen = await page.evaluate(async data => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const sheet = new OffscreenCanvas(800, 600).getContext('2d', { willReadFrequently: true });
    sheet.drawImage(image, 0, 0);
    return [[20, 20], [400, 330]].map(([x, y]) => [...sheet.getImageData(x, y, 1, 1).data.slice(0, 3)]);
  }, bytes.toString('base64'));
  [64, 112, 192].forEach((c, i) => assert.ok(Math.abs(seen[0][i] - c) < 8, `${seen[0]}`));
  assert.ok(seen[1][0] > seen[1][2], `the model is orange, not ${seen[1]}`);
  await page.click('#photo-close');
  await fresh(() => page.click('#photo-button'));
  await done(page);
});

test('it fits a phone, and turns by touch', async () => {
  const page = await visit({ viewport: { width: 390, height: 780 }, hasTouch: true, ...(engine !== 'firefox' && { isMobile: true }), deviceScaleFactor: 2 });
  await picture(page, 'phone');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const [x, y] = await middle(page);
  await page.touchscreen.tap(x, y);
  assert.notEqual(await page.locator('#choices button').count(), 0);
  await page.waitForTimeout(600);
  await picture(page, 'phone-touched');
  await done(page);
});
