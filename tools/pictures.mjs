// Takes the pictures of the examples, and the one that links to the site show. Run `./build.sh` first.
import { examples } from '../site/examples.js';
import { launch, serve, settled } from '../tests/serve.mjs';

const [site, browser] = [await serve(), await launch()];
const clean = '#view > :not(canvas) { display: none !important; }';
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2 });
await page.goto(site.url);
await settled(page);
const box = await page.locator('#canvas').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 30);
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(1500);
await page.screenshot({ path: 'site/preview.jpg', quality: 85, scale: 'css' });
const small = await browser.newPage({ viewport: { width: 720, height: 520 }, deviceScaleFactor: 2 });
await small.goto(site.url);
await small.addStyleTag({ content: `${clean} body { display: block; } header, #side { display: none !important; } main { display: block; } #view { width: 400px; height: 300px; }` });
for (const { name, picture } of examples) {
  await small.evaluate(async name => {
    const button = [...document.querySelectorAll('#examples button')].find(b => b.textContent.startsWith(name));
    button.click();
  }, name);
  await small.waitForFunction(n => document.getElementById('name').value === n, name);
  await settled(small);
  await small.locator('#canvas').screenshot({ path: picture, quality: 82 });
}
await browser.close();
site.close();
