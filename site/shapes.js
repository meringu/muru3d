// The shapes that the tools add: their code, and the lines that show where one will go.

const nice = n => {
  const ten = 10 ** Math.floor(Math.log10(n));
  return [5, 2, 1].find(k => k * ten <= n * 1.0001) * ten;
};
const text = (n, digits) => String(Number(n.toFixed(digits)));

const ring = (radius, z, sides = 40, from = 0) => Array.from({ length: sides + 1 }, (_, i) => {
  const angle = from + i / sides * 2 * Math.PI;
  return [radius * Math.cos(angle), radius * Math.sin(angle), z];
});
const oblong = (w, d, z) => [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => [x * w / 2, y * d / 2, z]);
const joined = (bottom, top, every) => [bottom, top, ...bottom.slice(0, -1).map((p, i) => [p, top[i]]).filter((_, i) => i % every === 0)];
const upright = (bottom, top, height, sides) =>
  joined(ring(bottom, -height / 2, sides), ring(top, height / 2, sides), sides ? 1 : 10);
const upwards = lines => lines.map(line => line.map(([x, y, z]) => [x, z, y]));

// `s` is a size that suits the model. `lift` is how far the middle is above the surface: a part of each shape goes into the
// model, so that the two are one. `faces` shapes have a top. `n` writes a number, and `at` is the code for the point.
export const shapes = {
  box: { name: 'Box', lift: 0.4, code: (at, s, n) => `box(${at}, (${n(s)}, ${n(s)}, ${n(s)}))`,
    lines: s => joined(oblong(s, s, -s / 2), oblong(s, s, s / 2), 1) },
  plate: { name: 'Plate', lift: 0.2, code: (at, s, n) => `plate(${at}, (${n(s)}, ${n(s)}, ${n(s * 0.4)}), ${n(s / 10)})`,
    lines: s => joined(oblong(s, s, -s / 5), oblong(s, s, s / 5), 1) },
  cylinder: { name: 'Cylinder', lift: 0.4, code: (at, s, n) => `cylinder(${at}, ${n(s / 2)}, ${n(s)})`, lines: s => upright(s / 2, s / 2, s) },
  sphere: { name: 'Sphere', lift: 0, any: true, code: (at, s, n) => `sphere(${at}, ${n(s / 2)})`,
    lines: s => [ring(s / 2, 0), ...upwards([ring(s / 2, 0)]), ring(s / 2, 0).map(([x, y]) => [0, x, y])] },
  hole: { name: 'Hole', cut: true, lift: 0, code: (at, s, n) => `cylinder(${at}, ${n(s / 4)}, ${n(s * 20)})`, lines: s => upright(s / 4, s / 4, s * 1.2) },
  cone: { name: 'Cone', faces: true, lift: 0.4, code: (at, s, n) => `cone(${at}, ${n(s / 2)}, ${n(s / 5)}, ${n(s)})`, lines: s => upright(s / 2, s / 5, s) },
  tube: { name: 'Tube', lift: 0.4, code: (at, s, n) => `tube(${at}, ${n(s / 2)}, ${n(s / 10)}, ${n(s)})`,
    lines: s => [...upright(s / 2, s / 2, s), ring(s * 0.4, s / 2)] },
  hexagon: { name: 'Hexagon', lift: 0.2, code: (at, s, n) => `hexagon(${at}, ${n(s)}, ${n(s / 2)})`,
    lines: s => joined(ring(s / Math.sqrt(3), -s / 4, 6, Math.PI / 6), ring(s / Math.sqrt(3), s / 4, 6, Math.PI / 6), 1) },
  ring: { name: 'Ring', lift: 0, code: (at, s, n) => `torus(${at}, ${n(s / 2)}, ${n(s / 10)})`, lines: s => [ring(s * 0.6, 0), ring(s * 0.4, 0), ring(s / 2, s / 10)] },
  letters: { name: 'Letters', faces: true, lift: 0, imports: true, code: (at, s, n) => `letters(${at}, "TEXT", ${n(s / 2)}, ${n(s / 10)}, ${n(s / 10)})`,
    lines: s => [oblong(s * 1.6, s / 2, s / 20)] },
  slot: { name: 'Slot', cut: true, lift: 0, code: (at, s, n) => `slot(${at}, ${n(s)}, ${n(s / 6)}, ${n(s * 20)})`,
    lines: s => {
      const end = (side, from) => ring(s / 6, 0, 40, from).slice(0, 21).map(([x, y, z]) => [x + side * s / 3, y, z]);
      const line = [...end(1, -Math.PI / 2), ...end(-1, Math.PI / 2)];
      return [[...line, line[0]]];
    } },
  screw: { name: 'M3 screw hole', cut: true, faces: true, lift: 0, code: at => `screw_hole(${at}, 1.7, 3.2, 20)`, lines: () => [ring(3.2, 0), ring(1.7, -1.5), ring(1.7, -20), ...[0, 1, 2, 3].map(i => {
    const [x, y] = ring(1, 0, 4)[i];
    return [[x * 3.2, y * 3.2, 0], [x * 1.7, y * 1.7, -1.5], [x * 1.7, y * 1.7, -20]];
  })] },
  insert: { name: 'M3 insert hole', cut: true, faces: true, lift: 0, code: at => `insert_hole(${at}, 2.1, 6)`, lines: () => joined(ring(2.1, -6), ring(2.6, 0), 10) },
};

// How to stand something on each side of a model: its own x, y and z as directions of the model, and the code that does it.
// Letters on a wall are upright.
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
const minus = v => v.map(c => 0 - c);
const sides = {
  '2+': [X, Y, Z, p => p],
  '2-': [X, minus(Y), minus(Z), (p, lib) => `${lib}.turn_x(${p}, 180)`],
  '1-': [X, Z, minus(Y), (p, lib) => `${lib}.turn_x(${p}, 90)`],
  '1+': [minus(X), Z, Y, (p, lib) => `${lib}.turn_x(${lib}.turn_z(${p}, 180), 90)`],
  '0+': [Y, Z, X, (p, lib) => `${lib}.turn_x(${lib}.turn_z(${p}, 90), 90)`],
  '0-': [minus(Y), Z, minus(X), (p, lib) => `${lib}.turn_x(${lib}.turn_z(${p}, -90), 90)`],
};

/** Where a shape goes when a surface is pressed, for a model whose longest side is `widest`. */
export function placed(kind, { point, normal }, widest) {
  const shape = shapes[kind];
  const size = nice(widest / 4);
  const digits = Math.max(0, 1 - Math.floor(Math.log10(size)));
  const axis = normal.map(Math.abs).reduce((best, n, i, all) => n > all[best] + 1e-6 ? i : best, 0);
  const up = normal[axis] >= 0;
  const at = point.map((c, i) => Number((i === axis ? c + (up ? 1 : -1) * size * shape.lift : c).toFixed(digits)));
  const side = sides[`${axis}${up ? '+' : '-'}`];
  return { shape, size, digits, axis, at, side };
}

/** The code for it. */
export function shapeCode({ shape, size, digits, axis, at, side }, lib, p, letters = 'text') {
  let where = `${lib}.move(${p}, (${at.join(', ')}))`;
  if (shape.faces) where = side[3](where, lib);
  else if (axis < 2 && !shape.any) where = `${lib}.along_${'xy'[axis]}(${where})`;
  return `${shape.imports ? letters : lib}.${shape.code(where, size, v => text(v, digits + 1))}`;
}

/** Lines around it, for a preview. */
export function outline({ shape, size, axis, at, side }) {
  // `along_x` gives a shape y, z and x; `along_y` gives it z, x and y.
  const [right, back, up] = shape.faces ? side : [[Y, Z, X], [Z, X, Y], [X, Y, Z]][shape.any ? 2 : axis];
  return shape.lines(size).map(line => line.map(([a, b, c]) => at.map((o, i) => o + a * right[i] + b * back[i] + c * up[i])));
}
