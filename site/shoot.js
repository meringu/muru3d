// Takes a picture that Claude asked for, with this browser's graphics card, and hands it to the local program.
import { Photo, lookOf, starting } from './photo.js';
import { camera, distanceFor, pixelAt } from './render.js';

const PASSES = 400;
const SECONDS = 40;

export async function shoot(id) {
  const place = `/pictures/${id}`;
  const response = await fetch(place);
  if (!response.ok) return; // another browser took it
  const send = (what, body) => fetch(`${place}?${what}`, { method: 'PUT', body });
  let photo;
  try {
    const { model, values, low, high, form, turn, tilt, zoom, shift } = await response.json();
    photo = new Photo(document.createElement('canvas'));
    for (const [name, grid] of Object.entries(model.grids)) {
      const bytes = Uint8Array.from(atob(grid.distances), c => c.charCodeAt(0));
      photo.setMesh(name, { ...grid, distances: new Float32Array(bytes.buffer) });
    }
    if (form.setting === 'photo') await photo.openPhoto(await (await fetch(`${place}/photo`)).blob());
    await photo.use(model);
    const look = lookOf({ ...starting, ...form });
    const centre = low.map((l, i) => (l + high[i]) / 2);
    const radius = Math.hypot(...low.map((l, i) => high[i] - l)) / 2;
    const view = { turn, tilt, centre, distance: distanceFor(radius, look.width, look.height) / zoom };
    // Moving the camera one way moves the model the other way.
    const cam = camera(view);
    const pixel = pixelAt(cam, centre, look.height);
    view.centre = centre.map((c, i) => c - (shift[0] * look.width * cam.right[i] + shift[1] * look.height * cam.up[i]) * pixel);
    const start = performance.now();
    let passes = 0;
    await photo.take({ ...look, view, values, low, high }, PASSES, done => {
      passes = done;
      if (performance.now() - start > SECONDS * 1000) photo.stop();
    });
    if (!passes) throw new Error('The graphics card stopped.');
    const whole = await photo.file();
    const scale = Math.min(1, 1000 / Math.max(look.width, look.height));
    const small = Object.assign(document.createElement('canvas'), { width: Math.round(look.width * scale), height: Math.round(look.height * scale) });
    const sheet = small.getContext('2d');
    sheet.imageSmoothingQuality = 'high';
    sheet.drawImage(photo.canvas, 0, 0, small.width, small.height);
    await send('small', await new Promise(done => small.toBlob(done, 'image/jpeg', 0.9)));
    await send(`done=${Math.round(passes / PASSES * 100)}`, whole);
  } catch (e) {
    await send('error', e.message);
  } finally {
    photo?.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
