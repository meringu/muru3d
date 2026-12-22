// Slow work, away from the page: measuring, exporting, and preparing STL files for the graphics card.
import { load } from './engine.js';

const ready = load();
// The page sends only the files that changed.
let files = {};

onmessage = async ({ data: { id, names, changed, task, ...ask } }) => {
  files = Object.fromEntries(names.map(n => [n, changed[n] ?? files[n]]));
  try {
    const engine = await ready;
    engine.setFiles(files);
    const compiled = engine.compile(ask.file);
    if (!compiled.ok) throw new Error('The model has a mistake in it.');
    if (task === 'grid') {
      const index = compiled.meshes.find(m => m[1] === ask.mesh)?.[0];
      const grid = engine.grid(index, 112);
      postMessage({ id, result: grid }, [grid.distances.buffer]);
      return;
    }
    const result = engine.make(ask.across, task === 'export');
    if (!result.ok) throw new Error(sentence(result.error));
    if (task === 'export') {
      result.bytes = ask.format === 'stl' ? engine.stl() : engine.model3mf();
      postMessage({ id, result }, [result.bytes.buffer]);
    } else postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};

const sentence = s => `${s[0].toUpperCase()}${s.slice(1)}.`;
