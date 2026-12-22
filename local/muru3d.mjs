#!/usr/bin/env node
// Opens a folder of models in Muru3D on this computer, and gives Claude, or another program that speaks the Model Context
// Protocol, tools to look at them. The files in the folder are the models: whoever changes one, everyone sees it.
import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { load } from '../engine.js';
import { pack3mf } from '../project.js';
import { lookOf, materials, settings, starting } from '../photo.js';
import { openHidden } from './hidden.mjs';
import { picture, views } from './picture.mjs';

const site = new URL('../', import.meta.url);
const folder = resolve(process.argv[2] ?? '.');
const { version: VERSION, homepage } = JSON.parse(await readFile(new URL('package.json', site)));
let update = '';
fetch(new URL('version.json', process.env.MURU3D_SITE ?? homepage)).then(r => r.json()).then(({ version }) => {
  if (version === VERSION) return;
  update = `\nMuru3D ${version} is out, and this is ${VERSION}. To update, the person runs:\nclaude mcp remove muru3d\nclaude mcp add muru3d -- npx -y ${homepage}muru3d-${version}.tgz ${folder}`;
  console.error(update);
}).catch(() => { /* offline */ });
const NAME = /^[a-z][a-z0-9_]*\.(muru|stl)$/;
await mkdir(folder, { recursive: true });
const engine = await load(await readFile(new URL('muru3d.wasm', site)));

// The folder

let files = {}; // text, or the bytes of an STL
const same = (a, b) => a === b || (a instanceof Uint8Array && b instanceof Uint8Array && Buffer.compare(a, b) === 0);

async function readFolder() {
  const next = {};
  for (const name of (await readdir(folder)).filter(n => NAME.test(n)).sort()) {
    try {
      const bytes = await readFile(join(folder, name));
      const content = name.endsWith('.muru') ? bytes.toString() : new Uint8Array(bytes);
      next[name] = same(files[name], content) ? files[name] : content;
    } catch { /* it went away while reading */ }
  }
  return next;
}
files = await readFolder();

const pages = new Map(); // the open pages, by the id that each one chose
const tell = (message, except) => {
  for (const [id, page] of pages) if (id !== except) page.write(`data: ${JSON.stringify(message)}\n\n`);
};
let looking = Promise.resolve();
/** Reads the folder again, and tells the pages which files changed. */
function refresh(except) {
  looking = looking.then(async () => {
    const next = await readFolder();
    const changed = [...new Set([...Object.keys(files), ...Object.keys(next)])].filter(n => files[n] !== next[n]);
    files = next;
    if (changed.length) tell({ changed }, except);
  }).catch(e => console.error(e.message));
  return looking;
}
let soon = 0;
watch(folder, () => {
  clearTimeout(soon);
  soon = setTimeout(refresh, 60);
});

/** Writes a file in one go, so that nobody reads half of it. */
async function store(name, content, from) {
  const draft = join(folder, `.${name}.${process.pid}`);
  await writeFile(draft, content);
  await rename(draft, join(folder, name));
  await refresh(from);
}

// The page

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
const escape = s => s.replace(/[&<"]/g, c => ({ '&': '&amp;', '<': '&lt;', '"': '&quot;' })[c]);
let address = '';

async function bodyOf(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > 1e8) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

let shot = null; // the picture that a browser is taking for Claude
/** Has a browser take a picture: the open page, or else a hidden one. Gives the PNG, a small JPEG, and how far it got. */
async function shoot(job, photo) {
  const id = randomUUID();
  let hidden = null, slow = 0;
  try {
    return await new Promise((yes, no) => {
      shot = { id, job: JSON.stringify(job), photo, yes, no };
      const hide = async () => {
        if (shot.taken) return;
        hidden = await openHidden(`${address}pictures/${id}/page`, () => no(new Wrong(`The hidden browser closed too early. Ask the person to open ${address} and try again.`)));
        if (!hidden) no(new Wrong(`A picture needs a browser. Ask the person to open ${address} and try again.`));
      };
      const page = [...pages.values()].at(-1);
      if (page) page.write(`data: ${JSON.stringify({ picture: id })}\n\n`);
      setTimeout(() => hide().catch(no), page ? 5000 : 0);
      slow = setTimeout(() => no(new Wrong('The browser took too long over the picture. Try a smaller size.')), 120_000);
    });
  } finally {
    clearTimeout(slow);
    shot = null;
    await hidden?.();
  }
}
async function answerPicture(request, response, [, id, part], query) {
  if (id !== shot?.id) return response.writeHead(404).end();
  const now = shot;
  const reply = (type, body) => response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
  if (request.method === 'PUT') {
    const body = await bodyOf(request);
    if (!body) return response.writeHead(413).end();
    if (query.has('small')) now.small = body;
    if (query.has('error')) now.no(new Wrong(`The browser couldn't take the picture. ${body}`));
    if (query.has('done')) now.yes({ whole: body, small: now.small, done: Number(query.get('done')) });
    return response.writeHead(204).end();
  }
  if (part === '/page') return reply('text/html', `<!doctype html><title>Muru3D</title><script type="module">import { shoot } from '/shoot.js'; shoot('${id}');</script>`);
  if (part === '/photo') return now.photo ? reply('application/octet-stream', now.photo) : response.writeHead(404).end();
  if (now.taken) return response.writeHead(409).end();
  now.taken = true;
  return reply('application/json', now.job);
}

async function answer(request, response) {
  // Other web sites can't use this: not under another name for this computer, and not from their own pages.
  const { host, origin } = request.headers;
  const mine = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
  if (!mine.includes(host) || (origin && !mine.includes(origin.replace('http://', '')))) return response.writeHead(403).end();
  const url = new URL(request.url, `http://${host}`);
  const from = url.searchParams.get('page');
  const wanted = url.pathname.match(/^\/pictures\/([\w-]+)(\/page|\/photo)?$/);
  if (wanted) return answerPicture(request, response, wanted, url.searchParams);
  if (url.pathname === '/folder/') {
    return response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(Object.keys(files)));
  }
  if (url.pathname === '/folder/events') {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }).write(': hello\n\n');
    pages.set(from, response);
    return request.on('close', () => pages.get(from) === response && pages.delete(from));
  }
  if (url.pathname.startsWith('/folder/')) {
    const name = url.pathname.slice(8);
    if (!NAME.test(name)) return response.writeHead(400).end();
    if (request.method === 'PUT') {
      const body = await bodyOf(request);
      if (!body) return response.writeHead(413).end();
      await store(name, body, from);
      return response.writeHead(204).end();
    }
    if (request.method === 'DELETE') {
      await rm(join(folder, name), { force: true });
      await refresh(from);
      return response.writeHead(204).end();
    }
    if (!(name in files)) return response.writeHead(404).end();
    return response.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }).end(files[name]);
  }
  const path = url.pathname.slice(1) || 'index.html';
  if (request.method !== 'GET' || !/^[\w-]+(\/[\w-]+)?\.\w+$/.test(path) || !types[extname(path)]) return response.writeHead(404).end();
  let body = await readFile(new URL(path, site));
  if (path === 'index.html') body = body.toString().replace('<html lang="en">', `<html lang="en" data-folder="${escape(basename(folder))}">`);
  response.writeHead(200, { 'content-type': types[extname(path)], 'cache-control': 'no-cache' }).end(body);
}
const server = createServer((request, response) => answer(request, response).catch(e => {
  if (!response.headersSent) response.writeHead(e.code === 'ENOENT' ? 404 : 500);
  response.end();
}));
const listen = port => new Promise((yes, no) => server.once('error', no).listen(port, '127.0.0.1', yes));
await listen(Number(process.env.PORT ?? 7333)).catch(() => listen(0));
address = `http://127.0.0.1:${server.address().port}/`;
console.error(`Muru3D shows ${folder} at ${address}`);

// The tools

class Wrong extends Error {}
const round = (n, digits = 2) => Number(n.toFixed(digits));
const point = p => `(${p.map(c => round(c)).join(', ')})`;

function pickFile(name) {
  const found = Object.keys(files).filter(n => n.endsWith('.muru'));
  if (name === undefined && found.length === 1) [name] = found;
  if (name === undefined) throw new Wrong(found.length ? `Say which file: ${found.join(', ')}.` : 'There are no .muru files in the folder yet.');
  if (!found.includes(name)) throw new Wrong(`There is no ${name}. The folder has: ${found.join(', ') || 'no .muru files'}.`);
  return name;
}

function compile(name) {
  engine.setFiles(files);
  const model = engine.compile(name);
  if (!model.ok) {
    const list = model.errors.map(e => `Line ${e.line}: ${e.message}${e.help ? ` ${e.help}` : ''}`);
    throw new Wrong(`${name} has mistakes:\n${list.join('\n') || 'It is empty.'}`);
  }
  return model;
}
function build(name, across = 150) {
  const made = engine.make(across, false);
  if (!made.ok) throw new Wrong(`${name}: ${made.error}.`);
  return made;
}

/** What somebody who prints this wants to know. */
function facts(name, made, mesh) {
  const size = made.low.map((l, i) => round(made.high[i] - l));
  const lines = [`${name}: ${size.join(' × ')} mm (x × y × z), from ${point(made.low)} to ${point(made.high)}, ${round(made.volume / 1000)} cm³.`];
  lines.push(made.pieces > 1 ? `It is in ${made.pieces} pieces that don't touch.` : 'It is one piece.');
  const { corners, triangles } = mesh;
  const every = Math.max(1, Math.floor(triangles.length / 3 / 3000));
  let [steep, lowest, thin] = [0, null, null];
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => corners.subarray(triangles[t + k] * 3, triangles[t + k] * 3 + 3));
    const [u, v] = [b, c].map(o => [o[0] - a[0], o[1] - a[1], o[2] - a[2]]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const long = Math.hypot(...n);
    if (!long) continue;
    const middle = [0, 1, 2].map(k => (a[k] + b[k] + c[k]) / 3);
    if (n[2] / long < -0.72 && middle[2] > made.low[2] + 0.3) {
      steep += long / 2;
      if (!lowest || middle[2] < lowest[2]) lowest = middle;
    }
    if (t / 3 % every) continue;
    const out = n.map(x => x / long);
    const hit = engine.pick(middle.map((c, k) => c + out[k] * made.step), out.map(x => -x), made.step * 3);
    const thick = hit && engine.thickness(hit.point, hit.normal, 50);
    if (!Number.isFinite(thick) || (thin && thick >= thin.thick)) continue;
    // A wall has two sides that face away from each other. Without this, every sharp edge would be a thin wall.
    const other = engine.pick(hit.point.map((c, k) => c - hit.normal[k] * (thick + made.step)), hit.normal, made.step * 2);
    if (other && other.normal.reduce((sum, c, k) => sum + c * hit.normal[k], 0) < -0.7) thin = { thick, at: hit.point };
  }
  lines.push(steep > 1 ? `${Math.round(steep)} mm² leans out more than 45° and may need support, starting at ${point(lowest)}.` : 'Nothing leans out more than 45°, so it needs no support as it stands.');
  if (thin) lines.push(`The thinnest wall found is ${round(thin.thick)} mm, at ${point(thin.at)}.`);
  return lines.join('\n');
}

function examine(name) {
  compile(name);
  const made = build(name);
  return [made, engine.triangles()];
}

const file = { type: 'string', description: 'A .muru file in the folder. Not needed if there is only one.' };
const vector = about => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: about });
const text = t => ({ type: 'text', text: t });

const GUIDE = `A model is a Murulang file whose function \`shape\` gives the distance from a point to the surface, negative inside. Millimetres; z is up.

import "solid.muru"

export shape : (f64, f64, f64) -> f64
shape(x, y, z) =
  p = (x, y, z)
  plate = solid.rounded_box(p, (70, 32, 6), 2)
  post = solid.cylinder(solid.move(p, (0, 0, 15)), 9, 24)
  solid.blend(plate, post, 6)
    |> solid.cut(solid.cylinder(p, 5, 80))

- Shapes are centred on the point they are given, in height too: a box 6 high goes from z = -3 to z = 3. Only screw_hole and insert_hole go down from it.
- Print flat sides down. solid.plate has square lower edges, so it needs no support; solid.rounded_box rounds them.
- Every shape takes the point first. Move or turn the point, not the shape: solid.sphere(solid.move(p, (10, 0, 0)), 5) is a sphere at (10, 0, 0).
- Every number in the code can be pulled in the page, so write sizes as plain numbers, and give a name to a number that is used more than once.
- solid.blend rounds outwards on every side, so it can also bulge out under a flat base. Cut that off, or blend shapes that start higher.
- Let shapes that join go into each other a little; shapes that only touch can come out as separate pieces.
- A line that ends in "# locked" has numbers that the person wants to keep. Don't change them unless asked.
- Repeat with a list: import std/list, then list.fold([(10, 5), (-10, 5)], plate, (all, (a, b)) =>
    solid.cut(all, solid.cylinder(solid.move(p, (a, b, 0)), 2, 20)))
- A file can export functions for others: import "knob.muru", then knob.knob(p, 15). import "part.stl" gives part.shape(p).
- For parts that fit together, leave a gap of about 0.2 mm on each side.

Functions:
`;

const tools = {
  guide: {
    about: 'How to write a model, and every function in the libraries. Read it before writing a model.',
    input: {},
    run: () => [text(GUIDE + engine.library().map(([call, about]) => `${call}  ${about}`).join('\n'))],
  },
  models: {
    about: 'The files in the folder, and the address of the page where the person can see and pull them.',
    input: {},
    run: () => [text(`Folder: ${folder}\nPage: ${address} (${pages.size ? 'open now' : 'not open; tell the person the address'})\nFiles: ${Object.keys(files).join(', ') || 'none yet'}${update}`)],
  },
  read_model: {
    about: 'The code of a model.',
    input: { file },
    run: args => [text(files[pickFile(args.file)])],
  },
  write_model: {
    about: 'Writes the whole code of a model, checks it, and shows it in the page at once. For a small change you can also edit the file in the folder; look checks it afterwards.',
    input: { file: { type: 'string', description: 'A name such as bracket.muru: small letters, digits and _.' }, code: { type: 'string' } },
    required: ['file', 'code'],
    async run({ file: name, code }) {
      if (!NAME.test(name) || !name.endsWith('.muru')) throw new Wrong('Use a name such as bracket.muru: small letters, digits and _.');
      if (/^(solid|text)\.muru$/.test(name)) throw new Wrong(`${name} is a library of Muru3D. Choose another name.`);
      await store(name, code);
      tell({ show: name });
      if (!/^export shape\b/m.test(code)) return [text(`Wrote ${name}. It has no \`shape\`, so only other files can use it.`)];
      return [text(`Wrote ${name}.\n${facts(name, ...examine(name))}`)];
    },
  },
  look: {
    about: 'A picture of a model, with its size, volume, pieces, overhangs and thinnest wall. Red parts lean out more than 45°. Look after every change.',
    input: {
      file,
      from: { type: 'string', enum: Object.keys(views), description: 'One large view. Without it: corner, front, right and top together.' },
      cut: { type: 'object', description: 'Cuts the model open, to see inside. Material is drawn yellow where it is cut.', properties: {
        axis: { type: 'string', enum: ['x', 'y', 'z'] }, at: { type: 'number', description: 'Where on that axis, in mm' } }, required: ['axis', 'at'] },
    },
    run({ file: name, from, cut }) {
      name = pickFile(name);
      if (from !== undefined && !Object.hasOwn(views, from)) throw new Wrong(`from can be: ${Object.keys(views).join(', ')}.`);
      const [made, mesh] = examine(name);
      let plane = null;
      if (cut) {
        const axis = 'xyz'.indexOf(cut.axis);
        if (axis < 0 || cut.axis?.length !== 1 || !Number.isFinite(cut.at)) throw new Wrong('A cut needs an axis (x, y or z) and a place (at).');
        // The side that is taken away is the one that faces the viewer.
        const sign = (axis === 1) !== (['back', 'left', 'under'].includes(from)) ? -1 : 1;
        plane = [0, 1, 2].map(i => i === axis ? sign : 0).concat(cut.at * sign);
      }
      const names = from ? [from] : ['corner', 'front', 'right', 'top'];
      const image = picture(mesh, made, names, { cut: plane, steep: true });
      tell({ show: name });
      return [{ type: 'image', data: image.toString('base64'), mimeType: 'image/png' },
        text(`${from ? `Seen from: ${from}.` : 'Top left: corner. Top right: front. Bottom left: right side. Bottom right: top.'}\n${facts(name, made, mesh)}`)];
    },
  },
  take_picture: {
    about: 'A realistic picture of a model, with real light, shadows and materials, as for a shop or a web page. It can stand in a photo. Takes up to a minute. To check your work, use look: it is quicker, and shows overhangs. The picture is also saved in the folder `pictures`.',
    input: {
      file,
      setting: { type: 'string', enum: settings, description: 'studio unless given. photo needs photo_file.' },
      photo_file: { type: 'string', description: 'A JPEG, PNG or WebP file in the folder. The model stands in it. Choose tilt and lens so that the horizon, where the lines of the table or floor would meet, is as high as in the photo; the answer says where it is. A phone has a lens of about 10. Then place the model with zoom and shift.' },
      material: { type: 'string', enum: materials, description: 'satin unless given: plastic is matte, satin or gloss, and clear is resin.' },
      colour: { type: 'string', description: 'Of the model, such as #d9601c' },
      backdrop: { type: 'string', description: 'The colour of the studio, such as #e9e6df' },
      layer: { type: 'number', description: 'Shows print layers of this height in mm, such as 0.2. Smooth without it.' },
      turn: { type: 'number', description: 'Where the camera is, in degrees around the model: 0 is the front, 90 the right side. 30 unless given.' },
      tilt: { type: 'number', description: 'How high the camera is, in degrees: 1 is level, 85 is from the top. 24 unless given.' },
      zoom: { type: 'number', description: '1 fits the whole model. 2 is twice as large, 0.5 half.' },
      shift: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'Moves the model in the picture, right and up: [0.25, -0.1] is a quarter of the width to the right and a tenth of the height down.' },
      light: { type: 'number', description: 'Where the main light is, in degrees around from the camera: -50 (unless given) and 50 are on either side, 180 is behind.' },
      lens: { type: 'number', description: '0 is wide, 100 is long. 60 unless given.' },
      blur: { type: 'number', description: 'Blur in front of and behind the model, 0 to 100. 10 unless given.' },
      width: { type: 'integer', description: 'In pixels, 200 to 3840. 1200 unless given.' },
      height: { type: 'integer', description: 'In pixels, 200 to 3840. 900 unless given.' },
    },
    async run(args) {
      const name = pickFile(args.file);
      const { setting = args.photo_file ? 'photo' : 'studio', material = 'satin', shift = [0, 0] } = args;
      const one = (key, usual, least, most) => {
        const n = args[key] ?? usual;
        if (!Number.isFinite(n) || n < least || n > most) throw new Wrong(`${key} is a number from ${least} to ${most}.`);
        return n;
      };
      if (!settings.includes(setting)) throw new Wrong(`setting can be: ${settings.join(', ')}.`);
      if (!materials.includes(material)) throw new Wrong(`material can be: ${materials.join(', ')}.`);
      for (const key of ['colour', 'backdrop']) if (args[key] !== undefined && !/^#[0-9a-f]{6}$/i.test(args[key])) throw new Wrong(`${key} is written like #d9601c.`);
      if (!Array.isArray(shift) || shift.length !== 2 || !shift.every(Number.isFinite)) throw new Wrong('shift is two numbers.');
      let photo = null;
      if (setting === 'photo') {
        if (!/^[^/\\]+\.(jpe?g|png|webp)$/i.test(args.photo_file ?? '')) throw new Wrong('photo_file is the name of a JPEG, PNG or WebP file in the folder.');
        photo = await readFile(join(folder, args.photo_file)).catch(() => { throw new Wrong(`There is no ${args.photo_file} in ${folder}.`); });
      }
      const form = { setting, material, layer: one('layer', 0, 0, 2), light: one('light', -50, -360, 360), lens: one('lens', 60, 0, 100), blur: one('blur', 10, 0, 100),
        size: `${Math.round(one('width', 1200, 200, 3840))}x${Math.round(one('height', 900, 200, 3840))}`,
        ...(args.colour && { colour: args.colour }), ...(args.backdrop && { backdrop: args.backdrop }) };
      const view = { turn: (one('turn', 30, -360, 360) - 90) * Math.PI / 180, tilt: one('tilt', 24, 1, 85) * Math.PI / 180, zoom: one('zoom', 1, 0.05, 20), shift };
      const { glsl, knobs, meshes } = compile(name);
      const { low, high } = build(name);
      const grids = Object.fromEntries(meshes.map(([index, mesh]) => {
        const grid = engine.grid(index, 112);
        return [mesh, { ...grid, distances: Buffer.from(grid.distances.buffer).toString('base64') }];
      }));
      tell({ show: name });
      const { whole, small, done } = await shoot({ model: { glsl, knobs, meshes, grids }, values: knobs.map(k => k.value), low, high, form, ...view }, photo);
      const cleaner = form.size.split('x').map(n => Math.max(200, Math.round(n * Math.sqrt(done / 60) / 20) * 20)).join(' × ');
      const above = Math.tan(view.tilt) / lookOf({ ...starting, ...form }).lens;
      const horizon = above > 1 ? 'The horizon is above the picture.' : `The horizon is ${Math.round((1 - above) * 50)}% down from the top of the picture.`;
      await mkdir(join(folder, 'pictures'), { recursive: true });
      const path = join(folder, 'pictures', `${name.replace('.muru', '')}_${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.png`);
      await writeFile(path, whole);
      return [{ type: 'image', data: small.toString('base64'), mimeType: 'image/jpeg' },
        text(`Saved ${path}, ${form.size.replace('x', ' × ')} pixels.${done < 50 ? ` It is still grainy, because this computer is slow at it. ${cleaner} would come out clean.` : ''}${photo ? ` ${horizon}` : ''}`)];
    },
  },
  surface: {
    about: 'Follows a straight line until it meets the model. Gives the place, how thick the model is there, and which numbers in the code move that surface. Use it to measure, and to find what to change.',
    input: { file, from: vector('Where the line starts, outside the model'), towards: vector('Its direction, such as [0, 0, -1] for down') },
    required: ['from', 'towards'],
    run({ file: name, from, towards }) {
      name = pickFile(name);
      for (const v of [from, towards]) if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Wrong('from and towards are three numbers each.');
      const long = Math.hypot(...towards);
      if (!long) throw new Wrong('towards can\'t be zero.');
      const model = compile(name);
      const hit = engine.pick(from, towards.map(c => c / long), 5000);
      if (!hit) return [text('The line meets nothing, or it starts inside the model.')];
      const thick = engine.thickness(hit.point, hit.normal, 4000);
      const source = files[name];
      const movers = hit.movers.slice(0, 12).map(({ knob, speed }) => {
        const k = model.knobs[knob];
        const line = source.slice(0, k.start).split('\n').length;
        return `- line ${line}: ${k.label || 'number'} ${k.value}; adding 1 moves the surface ${round(Math.abs(speed))} mm ${speed > 0 ? 'out' : 'in'}`;
      });
      return [text([`Meets the surface at ${point(hit.point)}, ${round(Math.hypot(...hit.point.map((c, i) => c - from[i])))} mm along. It faces ${point(hit.normal)}.`,
        Number.isFinite(thick) ? `The model is ${round(thick)} mm thick there.` : '',
        movers.length ? `Numbers in ${name} that move it:\n${movers.join('\n')}` : `No number in ${name} moves it.`].filter(Boolean).join('\n'))];
    },
  },
  export_model: {
    about: 'Writes a file for a slicer in the folder `export`. Several models go in one file side by side.',
    input: {
      files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'The .muru files to export' },
      format: { type: 'string', enum: ['3mf', 'stl'], description: '3mf unless the person wants STL' },
      detail: { type: 'string', enum: ['draft', 'normal', 'fine'] },
    },
    required: ['files'],
    async run({ files: names, format = '3mf', detail = 'normal' }) {
      const across = { draft: 100, normal: 200, fine: 400 }[detail];
      if (!Array.isArray(names) || !names.length || !across || !['3mf', 'stl'].includes(format)) throw new Wrong('Use files, format (3mf or stl) and detail (draft, normal or fine).');
      names = names.map(pickFile);
      const out = `${names[0].replace('.muru', '')}.${format}`;
      let count = 0;
      for (const name of names) {
        compile(name);
        const made = engine.make(across, true);
        if (!made.ok) throw new Wrong(`${name}: ${made.error}.`);
        count += made.triangles;
        engine.keep(name.replace('.muru', ''));
      }
      const bytes = engine.export(format);
      // Not beside the models: an STL there is a part that they can import.
      await mkdir(join(folder, 'export'), { recursive: true });
      const path = join(folder, 'export', out);
      await writeFile(path, format === 'stl' ? bytes : new Uint8Array(await (await pack3mf(bytes)).arrayBuffer()));
      return [text(`Wrote ${path}: ${count} triangles.`)];
    },
  },
};

// The Model Context Protocol: one JSON message on each line

const INSTRUCTIONS = `Muru3D makes models for 3D printing. Each model is a short program in ${folder}. The person sees the same files at ${address} and can pull surfaces there, which changes numbers in the code: read a file again before you change it. Call guide before writing a model, and look after every change.`;

async function handle({ method, params }) {
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'muru3d', title: 'Muru3D', version: VERSION }, instructions: INSTRUCTIONS };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: Object.entries(tools).map(([name, { about, input, required = [] }]) =>
      ({ name, description: about, inputSchema: { type: 'object', properties: input, required, additionalProperties: false } })) };
  }
  if (method === 'tools/call') {
    const tool = Object.hasOwn(tools, params?.name) && tools[params.name];
    if (!tool) throw Object.assign(new Error(`There is no tool called ${params?.name}.`), { code: -32602 });
    try {
      await refresh();
      return { content: await tool.run(params.arguments ?? {}) };
    } catch (e) {
      if (!(e instanceof Wrong)) console.error(e);
      return { content: [text(e.message)], isError: true };
    }
  }
  throw Object.assign(new Error(`Muru3D doesn't know ${method}.`), { code: -32601 });
}

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
if (!process.stdin.isTTY) {
  let queue = Promise.resolve();
  createInterface({ input: process.stdin }).on('line', line => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: 'That is not JSON.' } });
    }
    if (message.id === undefined || !message.method) return;
    queue = queue.then(async () => {
      try {
        send({ id: message.id, result: await handle(message) });
      } catch (e) {
        send({ id: message.id, error: { code: e.code ?? -32603, message: e.message } });
      }
    });
  }).on('close', () => queue.then(() => process.exit(0)));
}
