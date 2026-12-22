// A model is a name and some files: .muru files as text and .stl files as bytes. This reads and writes them.
import { squeeze, unsqueeze, unzip, zip } from './zip.js';

const NAME = /^[a-z][a-z0-9_]*\.(muru|stl)$/;
const TAKEN = ['solid', 'text', 'list', 'math', 'wasi', 'shape', 'import', 'export', 'from', 'if', 'then', 'else', 'match', 'true', 'false', 'and', 'or', 'not', 'type',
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

/** Whether a pull leaves the numbers on a line alone. */
export const locked = line => /#.*\blocked\W*$/.test(line);

/** Locks or unlocks the line that a place in the source is on. */
export function toggleLock(source, at) {
  const start = source.lastIndexOf('\n', at - 1) + 1;
  const end = (source.indexOf('\n', at) + 1 || source.length + 1) - 1;
  const line = source.slice(start, end);
  const next = locked(line) ? line.replace(/\s*(#\s*|,\s*|\s)\(?locked\W*$/, '')
    : line.trimEnd() + (line.includes('#') ? ', locked' : '  # locked');
  return source.slice(0, start) + next + source.slice(end);
}

/** Turns the model so that a side that faces `normal` lies on the print bed. Null if the code isn't written in a known way. */
export function layFlat(source, normal, lib) {
  const head = source.match(/^shape\((\w+), (\w+), (\w+)\) *= */m);
  if (!head) return null;
  const degrees = r => String(Number((r * 180 / Math.PI).toFixed(3)) + 0);
  const [x, y, z] = normal;
  // One turn around x and one around y take the direction down to this one.
  const turns = [['turn_y', degrees(Math.asin(Math.max(-1, Math.min(1, x))))], ['turn_x', degrees(Math.hypot(y, z) < 1e-6 ? 0 : Math.atan2(-y, -z))]]
    .filter(([, angle]) => angle !== '0' && angle !== '-0');
  if (!turns.length) return source;
  const imports = lib ? '' : 'import "solid.muru"\n';
  lib ??= 'solid';
  const start = head.index + head[0].length;
  const rest = source.slice(start);
  // A model that was turned before begins with a line that does it.
  const before = rest.match(/^\n  \(x, y, z\) = (.*)(\(\w+, \w+, \w+\))(.*)\n/);
  const again = before && before[2].slice(1, -1) === head.slice(1, 4).join(', ');
  let [names, inner, outer, body] = again ? [before[2], before[1], before[3], rest.slice(before[0].length)]
    : [null, '', '', rest.startsWith('\n') ? rest.slice(1) : `  ${rest}`];
  if (!again) {
    if (head.slice(1, 4).join() !== 'x,y,z') return null;
    const free = ['a, b, c', 'u, v, w', 'x0, y0, z0'].find(n => !n.split(', ').some(w => new RegExp(`\\b${w}\\b`).test(body)));
    if (!free) return null;
    names = `(${free})`;
  }
  // The new turns happen before the old ones, so they go inside.
  for (const [turn, angle] of turns.toReversed()) {
    const same = new RegExp(`${lib}\\.${turn}\\($`);
    const old = same.test(inner) && outer.match(/^, (-?[\d.]+)\)/);
    if (old) {
      const sum = Number(((Number(old[1]) + Number(angle)) % 360).toFixed(3));
      outer = outer.slice(old[0].length);
      if (sum) outer = `, ${sum})${outer}`; else inner = inner.replace(same, '');
    } else [inner, outer] = [`${inner}${lib}.${turn}(`, `, ${angle})${outer}`];
  }
  const line = inner ? `  (x, y, z) = ${inner}${names}${outer}\n` : '';
  const heading = `shape${inner ? names : '(x, y, z)'} =\n`;
  return `${imports}${source.slice(0, head.index)}${heading}${line}${body}`;
}

/** The source without comments and text, with everything else where it was. */
const bare = source => source.replace(/"(?:[^"\\\n]|\\.)*"|#.*/g, s => ' '.repeat(s.length));

// What takes the place of each function when its edges are changed. Each takes one more number at the end.
const edges = {
  round: { join: 'blend', cut: 'blend_cut', box: 'rounded_box', cylinder: 'rounded_cylinder' },
  bevel: { join: 'chamfer', cut: 'chamfer_cut', box: 'chamfered_box' },
};

/** The source with one call changed at a time, so that its edges are round or bevelled. */
export function edgeChoices(source, kind, size, lib) {
  if (!lib) return [];
  const code = bare(source);
  const out = [];
  for (const call of code.matchAll(new RegExp(`\\b${lib}\\.(${Object.keys(edges[kind]).join('|')})\\(`, 'g'))) {
    let [at, depth] = [call.index + call[0].length, 1];
    for (; at < code.length && depth; at++) depth += { '(': 1, ')': -1 }[code[at]] ?? 0;
    if (depth) continue;
    const head = `${source.slice(0, call.index)}${lib}.${edges[kind][call[1]]}(${source.slice(call.index + call[0].length, at - 1)}, `;
    out.push({ source: `${head}${size}${source.slice(at - 1)}`, number: head.length });
  }
  return out;
}

/** The numbers of `move` in groups: each has the places of its knobs, by axis. */
export function moves(source, knobs) {
  const names = ['right', 'back', 'up'];
  const code = bare(source);
  const out = [];
  let last = null;
  knobs.map((k, i) => ({ ...k, i, axis: names.indexOf(k.label) })).filter(k => k.axis >= 0).sort((a, b) => a.start - b.start).forEach(k => {
    const between = last && code.slice(last.end, k.start);
    if (!last || k.axis <= last.axis || /[)\n]/.test(between)) out.push([]);
    out.at(-1).push({ knob: k.i, axis: k.axis });
    last = k;
  });
  return out;
}

/** Adds a step to the end of a shape. Returns the new source and where the step is in it. */
export function append(source, ending, how, code, imports = '') {
  const lib = ending.solid ?? 'solid';
  let before = source.slice(0, ending.end);
  if (ending.brackets) before = `${source.slice(0, ending.start)}(${source.slice(ending.start, ending.end)})`;
  const last = before.slice(before.lastIndexOf('\n') + 1);
  const indent = last.match(/^ */)[0] + (/^ *\|>/.test(last) ? '' : '  ');
  const head = (ending.solid ? '' : 'import "solid.muru"\n') + imports;
  const step = `${indent}|> ${lib}.${how}(${code})`;
  const start = head.length + before.length + 1;
  return { source: `${head}${before}\n${step}${source.slice(ending.end)}`, start, end: start + step.length };
}
