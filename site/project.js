// A model is a name and some files: .muru files as text and .stl files as bytes. This reads and writes them.
import { squeeze, unsqueeze, unzip, zip } from './zip.js';

const NAME = /^[a-z][a-z0-9_]*\.(muru|stl)$/;
const TAKEN = ['solid', 'math', 'wasi', 'shape', 'import', 'export', 'from', 'if', 'then', 'else', 'match', 'true', 'false', 'and', 'or', 'not', 'type',
  'x', 'y', 'z', 'p'];

/** A name that code can use, made from a file's name, that `used` doesn't have. */
export function nameFor(file, used) {
  let base = file.replace(/\.[^.]*$/, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `part_${base}`;
  base = base.slice(0, 26).replace(/_+$/, '');
  if (TAKEN.includes(base)) base = `${base}_part`;
  let name = base;
  for (let n = 2; used(name); n++) name = `${base}_${n}`;
  return name;
}

export const stem = file => file.replace(/\.[^.]*$/, '');

/** Code that shows an STL by itself. */
export const showing = names => `import "solid.muru"
${names.map(n => `import "${n}.stl"\n`).join('')}
# Each STL is centred on the origin. Sizes are in millimetres.
export shape : (f64, f64, f64) -> f64
shape(x, y, z) =
  p = (x, y, z)
  ${names.map((n, i) => i ? `\n    |> solid.join(${n}.shape(p))` : `${n}.shape(p)`).join('')}
`;

/** Imports in the form that Murulang 0.2 had. */
const modern = code => code.replace(/^import (\w+) from "(\w+)\.(wasm|stl)"/gm, (_, name, file, kind) => {
  if (kind === 'wasm' && file === 'math') return name === 'math' ? 'import std/math' : `import std/math as ${name}`;
  return `import "${file}.${kind === 'stl' ? 'stl' : 'muru'}"${name === file ? '' : ` as ${name}`}`;
});

export function check({ name, files, open, ...rest }) {
  const names = Object.keys(files);
  for (const n of names) {
    if (!NAME.test(n) || (typeof files[n] === 'string') !== n.endsWith('.muru')) throw new Error(`Muru3D can't use a file called ${n}.`);
  }
  const code = names.filter(n => n.endsWith('.muru'));
  if (!code.length) throw new Error('There is no .muru file in it.');
  files = Object.fromEntries(names.map(n => [n, typeof files[n] === 'string' ? modern(files[n]) : files[n]]));
  return { ...rest, name: String(name || 'Model').slice(0, 60), files, open: code.includes(open) ? open : code[0] };
}

/** A .muru3d file is a zip with the open file first. */
export const pack = ({ files, open }) =>
  zip([[open, files[open]], ...Object.entries(files).filter(([n]) => n !== open)]);

export async function unpack(bytes, name) {
  const found = (await unzip(bytes)).filter(([n]) => !n.endsWith('/'));
  const files = Object.fromEntries(found.map(([n, b]) => [n, n.endsWith('.stl') ? b : new TextDecoder().decode(b)]));
  return check({ name, files });
}

/** A model as text for a link. Only for models without STL files. */
export async function toLink({ name, files, open }) {
  const small = await squeeze(new TextEncoder().encode(JSON.stringify({ name, files, open })));
  let text = '';
  for (const b of small) text += String.fromCharCode(b);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function fromLink(text) {
  try {
    const small = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    return check(JSON.parse(new TextDecoder().decode(await unsqueeze(small))));
  } catch {
    throw new Error('This link is damaged, or part of it is missing.');
  }
}

/** A 3MF file around the model that the engine wrote. */
export const pack3mf = model => zip([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
  ['3D/3dmodel.model', model],
]);

const nice = n => {
  const ten = 10 ** Math.floor(Math.log10(n));
  return [5, 2, 1].find(k => k * ten <= n * 1.0001) * ten;
};
const text = (n, digits) => String(Number(n.toFixed(digits)));

/** Code for a new shape where a surface was pressed, for a model whose longest side is `widest`. */
export function shapeCode(tool, { point, normal }, widest, lib, p) {
  const size = nice(widest / 4);
  const fine = Math.max(0, 1 - Math.floor(Math.log10(size)));
  const axis = normal.map(Math.abs).reduce((best, n, i, all) => n > all[best] + 1e-6 ? i : best, 0);
  const at = [...point];
  // A box or a cylinder goes a little way in, so that the two shapes are one.
  if (tool === 'box' || tool === 'cylinder') at[axis] += Math.sign(normal[axis]) * size * 0.4;
  let where = `${lib}.move(${p}, (${at.map(c => text(c, fine)).join(', ')}))`;
  if (axis < 2 && (tool === 'cylinder' || tool === 'hole')) where = `${lib}.along_${'xy'[axis]}(${where})`;
  const n = f => text(size * f, fine + 1);
  return {
    box: () => `${lib}.box(${where}, (${n(1)}, ${n(1)}, ${n(1)}))`,
    cylinder: () => `${lib}.cylinder(${where}, ${n(0.5)}, ${n(1)})`,
    sphere: () => `${lib}.sphere(${where}, ${n(0.5)})`,
    hole: () => `${lib}.cylinder(${where}, ${n(0.25)}, ${text(size * 20, fine)})`,
  }[tool]();
}

/** Adds a step to the end of a shape. Returns the new source and where the step is in it. */
export function append(source, ending, how, code) {
  const lib = ending.solid ?? 'solid';
  let before = source.slice(0, ending.end);
  if (ending.brackets) before = `${source.slice(0, ending.start)}(${source.slice(ending.start, ending.end)})`;
  const last = before.slice(before.lastIndexOf('\n') + 1);
  const indent = last.match(/^ */)[0] + (/^ *\|>/.test(last) ? '' : '  ');
  const head = ending.solid ? '' : 'import "solid.muru"\n';
  const step = `${indent}|> ${lib}.${how}(${code})`;
  const start = head.length + before.length + 1;
  return { source: `${head}${before}\n${step}${source.slice(ending.end)}`, start, end: start + step.length };
}
