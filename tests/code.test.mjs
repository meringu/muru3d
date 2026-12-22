// Checks the code that the page writes, with the real compiler. Run `./build.sh` first.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { load } from '../site/engine.js';
import { append, edgeChoices, layFlat, moves, toggleLock } from '../site/project.js';
import { outline, placed, shapeCode, shapes } from '../site/shapes.js';

const engine = await load(await readFile(new URL('../dist/muru3d.wasm', import.meta.url)));
const head = 'import "solid.muru"\nimport "text.muru"\n\nexport shape : (f64, f64, f64) -> f64\n';
const block = `${head}shape(x, y, z) =\n  p = (x, y, z)\n  solid.box(p, (40, 30, 20))\n`;
function compile(source) {
  engine.setFiles({ 'a.muru': source });
  const result = engine.compile('a.muru');
  assert.ok(result.ok, `${JSON.stringify(result.errors)}\n${source}`);
  return result;
}
const size = () => {
  const { low, high } = engine.make(60, false);
  return low.map((l, i) => Math.round((high[i] - l) * 10) / 10);
};
const half = [20, 15, 10];
const six = [0, 1, 2].flatMap(axis => [1, -1].map(way => [0, 1, 2].map(i => i === axis ? way : 0)));

test('every shape goes on every side, where its preview is', () => {
  for (const kind of Object.keys(shapes)) {
    for (const normal of six) {
      const place = placed(kind, { point: normal.map((n, i) => n * half[i] + (n ? 0 : 2)), normal }, 40);
      const { ending } = compile(block);
      compile(append(block, ending, place.shape.cut ? 'cut' : 'join', shapeCode(place, 'solid', 'p')).source);
      compile(`${head}shape(x, y, z) =\n  p = (x, y, z)\n  ${shapeCode(place, 'solid', 'p')}\n`);
      const lines = outline(place).flat();
      // The size of the preview is the size of the shape, if it doesn't go right through.
      if (!place.shape.cut && kind !== 'letters') {
        const drawn = [0, 1, 2].map(i => Math.max(...lines.map(p => p[i])) - Math.min(...lines.map(p => p[i])));
        size().forEach((s, i) => assert.ok(Math.abs(s - drawn[i]) < (kind === 'ring' ? 1.1 : 0.2), `${kind} on ${normal}: ${size()} drawn as ${drawn}`));
      }
      if (place.shape.cut) {
        const inward = normal.map((n, i) => place.at[i] - n * 1);
        const up = engine.pick(inward.map((c, i) => c + normal[i] * 0.5), normal.map(n => -n || 0), 1);
        assert.equal(up, null, `${kind} on ${normal} is open below the surface`);
      }
    }
  }
});

test('any side can be laid flat, again and again', () => {
  const start = `${head}shape(x, y, z) =\n  p = (x, y, z)\n  solid.cone(p, 8, 3, 30)\n`;
  let source = start;
  for (const normal of [...six, [0.6, 0, 0.8], [0.48, -0.6, 0.64], [-0.36, 0.8, -0.48]]) {
    compile(source);
    const before = engine.pick(normal.map(n => n * 200), normal.map(n => -n || 0), 400);
    source = layFlat(source, before.normal, 'solid');
    compile(source);
    // The shape has no hollows, so the side that was pressed is now the lowest part.
    const depth = before.point.reduce((sum, c, i) => sum + c * before.normal[i], 0);
    const { low } = engine.make(100, false);
    assert.ok(Math.abs(low[2] + depth) < 0.05, `${normal}: ${low}, not ${-depth}\n${source}`);
  }
  // Opposite turns leave the code as it was, apart from its spacing.
  assert.equal(layFlat(layFlat(start, [0, 1, 0], 'solid'), [0, -1, 0], 'solid'), start);
  const short = 'export shape : (f64, f64, f64) -> f64\nshape(x, y, z) = sqrt(x * x + y * y + z * z) - 5\n';
  compile(layFlat(short, [1, 0, 0], undefined));
});

test('locking a line and unlocking it leaves it as it was', () => {
  for (const line of ['  a = 5', '  a = 5  # wide', 'a = 5 # x']) {
    const source = `one\n${line}\nlast`;
    const on = toggleLock(source, 6);
    assert.match(on, /locked\nlast$/);
    assert.equal(toggleLock(on, 6), source);
  }
});

test('each call can have its edges changed', () => {
  const source = `${head}shape(x, y, z) =
  p = (x, y, z)
  # solid.box(p, (1, 1, 1))
  solid.box(p, (40, 30, 20))
    |> solid.join(solid.cylinder(solid.move(p, (0, 0, 10)), 6, 20))
    |> solid.cut(text.letters(p, "solid.cut(", 8, 1, 30))
`;
  for (const [kind, names] of [['round', ['rounded_box', 'blend', 'rounded_cylinder', 'blend_cut']], ['bevel', ['chamfered_box', 'chamfer', 'chamfer_cut']]]) {
    const choices = edgeChoices(source, kind, 2, 'solid');
    assert.deepEqual(choices.map(c => names.find(n => c.source.includes(`solid.${n}(`))), names);
    for (const c of choices) {
      const model = compile(c.source);
      assert.ok(model.knobs.some(k => k.start === c.number && k.value === 2), c.source);
    }
  }
});

test('the numbers of each move are found', () => {
  const source = `${head}shape(x, y, z) =
  p = (x, y, z)
  far = 9
  solid.sphere(solid.move(p, (1, -2, 3)), 5)
    |> solid.join(solid.sphere(solid.move(p, (far, 4, 5)), 5))
    |> solid.join(solid.sphere(solid.move(solid.move(p, (6, 7, 8)), (10, 11, 12)), 5))
`;
  const { knobs } = compile(source);
  assert.deepEqual(moves(source, knobs).map(g => g.map(m => [m.axis, knobs[m.knob].value])),
    [[[0, 1], [1, -2], [2, 3]], [[1, 4], [2, 5]], [[0, 6], [1, 7], [2, 8]], [[0, 10], [1, 11], [2, 12]]]);
});
