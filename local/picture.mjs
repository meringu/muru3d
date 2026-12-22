// Pictures of a model without a browser: triangles, drawn by hand into a PNG.
import { crc32, deflateSync } from 'node:zlib';
import { camera, distanceFor, dot } from '../render.js';

const LENS = 0.4;
export const views = {
  corner: [-1.05, 0.55], front: [-Math.PI / 2, 0], back: [Math.PI / 2, 0], right: [0, 0], left: [Math.PI, 0],
  top: [-Math.PI / 2, 1.5707], under: [-Math.PI / 2, -1.5707],
};

/** Draws triangles into a square of `side` pixels. `cut` is a plane; nothing beyond it is drawn. */
function draw({ corners, triangles }, { low, high }, [turn, tilt], side, cut, steep) {
  const centre = low.map((l, i) => (l + high[i]) / 2);
  const radius = Math.hypot(...low.map((l, i) => high[i] - l)) / 2;
  const cam = camera({ turn, tilt, centre, distance: distanceFor(radius, 1, 1) * 1.02 });
  const depths = new Float32Array(side * side);
  const colours = new Uint8Array(side * side * 3).fill(244);
  const count = corners.length / 3;
  const seen = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const d = [0, 1, 2].map(k => corners[3 * i + k] - cam.eye[k]);
    const depth = dot(d, cam.forward);
    seen[3 * i] = (1 + dot(d, cam.right) / depth / LENS) / 2 * side;
    seen[3 * i + 1] = (1 - dot(d, cam.up) / depth / LENS) / 2 * side;
    seen[3 * i + 2] = 1 / depth;
  }
  const light = [0.41, -0.5, 0.76];
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t] * 3, triangles[t + 1] * 3, triangles[t + 2] * 3];
    const [ax, ay, bx, by, cx, cy] = [seen[a], seen[a + 1], seen[b], seen[b + 1], seen[c], seen[c + 1]];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) continue;
    const [u, v] = [b, c].map(o => [0, 1, 2].map(k => corners[o + k] - corners[a + k]));
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const long = Math.hypot(...n) || 1;
    const facing = -dot(n, [0, 1, 2].map(k => corners[a + k] - cam.eye[k])) > 0;
    // The back of a surface is only seen through a cut, where it stands for solid material.
    const lit = 0.42 + 0.14 * n[2] / long + 0.44 * Math.max(0, dot(n, light) / long);
    const base = steep && n[2] / long < -0.72 && corners[a + 2] > low[2] + 0.3 ? [236, 74, 60] : [165, 185, 205];
    const colour = facing ? base.map(x => x * Math.min(1.15, lit * 1.2)) : [214, 164, 76];
    const [left, right] = [Math.max(0, Math.floor(Math.min(ax, bx, cx))), Math.min(side - 1, Math.ceil(Math.max(ax, bx, cx)))];
    const [top, bottom] = [Math.max(0, Math.floor(Math.min(ay, by, cy))), Math.min(side - 1, Math.ceil(Math.max(ay, by, cy)))];
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const wa = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const wb = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const near = wa * seen[a + 2] + wb * seen[b + 2] + wc * seen[c + 2];
        const at = y * side + x;
        if (near <= depths[at]) continue;
        if (cut) {
          let ahead = -cut[3];
          for (let k = 0; k < 3; k++) {
            ahead += cut[k] * (wa * corners[a + k] * seen[a + 2] + wb * corners[b + k] * seen[b + 2] + wc * corners[c + k] * seen[c + 2]) / near;
          }
          if (ahead > 0) continue;
        }
        depths[at] = near;
        for (let k = 0; k < 3; k++) colours[at * 3 + k] = Math.min(255, colour[k]);
      }
    }
  }
  return colours;
}

function png(width, height, colours) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(colours.buffer, y * width * 3, width * 3).copy(rows, y * (width * 3 + 1) + 1);
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A PNG with one or four views of a model, side by side. */
export function picture(mesh, bounds, names, { cut, steep }) {
  const wide = names.length > 1 ? 2 : 1;
  const tall = Math.ceil(names.length / wide);
  const side = names.length > 1 ? 400 : 720;
  const all = new Uint8Array(side * side * wide * tall * 3).fill(244);
  names.forEach((name, n) => {
    // Twice the size, and then each pixel is the average of four
    const big = draw(mesh, bounds, views[name], side * 2, cut, steep);
    const [left, top] = [n % wide * side, Math.floor(n / wide) * side];
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        for (let k = 0; k < 3; k++) {
          const at = (4 * y * side + 2 * x) * 3 + k;
          all[((top + y) * side * wide + left + x) * 3 + k] = (big[at] + big[at + 3] + big[at + 6 * side] + big[at + 6 * side + 3]) / 4;
        }
      }
    }
  });
  return png(side * wide, side * tall, all);
}
