// The compiler and the geometry, in WebAssembly. The page and the worker each have one.

async function download() {
  const response = await fetch(new URL('muru3d.wasm', import.meta.url));
  if (!response.ok) throw new Error(`muru3d.wasm: ${response.status}`);
  return response.arrayBuffer();
}

export async function load(file) {
  const { instance } = await WebAssembly.instantiate(file ?? await download(), {});
  const wasm = instance.exports;
  const encoder = new TextEncoder();
  const numbers = () => new Float64Array(wasm.memory.buffer, wasm.buffer(), 4096);

  const send = (...parts) => {
    const bytes = parts.map(p => typeof p === 'string' ? encoder.encode(p) : p);
    const total = bytes.reduce((n, b) => n + b.length, 0);
    let at = wasm.alloc(total);
    for (const b of bytes) {
      new Uint8Array(wasm.memory.buffer, at, b.length).set(b);
      at += b.length;
    }
    return total;
  };
  const bytes = n => new Uint8Array(wasm.memory.buffer, wasm.data(), n).slice();
  const json = n => JSON.parse(new TextDecoder().decode(bytes(n)));

  let files = {};
  return {
    /** Takes the project's files: text, or the bytes of an STL. Returns what it found in new STL files, by name. */
    setFiles(next) {
      if (Object.keys(files).some(n => !(n in next))) {
        wasm.clear();
        files = {};
      }
      const found = {};
      for (const [name, content] of Object.entries(next)) {
        if (files[name] === content) continue;
        const result = json(wasm.set_file(encoder.encode(name).length, send(name, content)));
        if (typeof content !== 'string') found[name] = result;
      }
      files = { ...next };
      return found;
    },
    compile: name => json(wasm.compile(send(name))),
    highlight: source => new TextDecoder().decode(bytes(wasm.highlight(send(source)))),
    library: () => json(wasm.describe_library()),
    setKnob: (k, value) => wasm.set_knob(k, value),
    /** The surface under a ray: the point, the way it faces, and the numbers that move it, best first. */
    pick(eye, ray, far) {
      numbers().set([...eye, ...ray, far]);
      const n = wasm.pick_surface();
      if (n < 0) return null;
      const out = numbers();
      const movers = Array.from({ length: n }, (_, i) => ({ knob: out[6 + 2 * i], speed: out[7 + 2 * i] }));
      return { point: [...out.slice(0, 3)], normal: [...out.slice(3, 6)], movers };
    },
    /** The value that makes the surface pass through a point, or NaN. */
    solve(knob, target, scale) {
      numbers().set([...target, scale]);
      return wasm.solve_knob(knob);
    },
    distance(point) {
      numbers().set(point);
      return wasm.distance_at();
    },
    /** The way that a number moves the shape around a point. `guess` is for when that can't be told. */
    way(knob, point, guess, size) {
      numbers().set([...point, ...guess, size]);
      wasm.way_of(knob);
      return [...numbers().slice(0, 3)];
    },
    /** How thick the shape is below a point on its surface. NaN if it is thicker than `far`. */
    thickness(point, normal, far) {
      numbers().set([...point, ...normal, far]);
      return wasm.thickness_at();
    },
    /** Makes triangles, and describes them. */
    make: (across, fewer) => json(wasm.make(across, fewer)),
    /** Puts what `make` made in the file to export. */
    keep: name => wasm.keep_part(send(name)),
    /** The kept parts: an STL file, or the model for a 3MF file. */
    export: format => bytes(wasm.export(format === 'stl')),
    /** What `make` made: three numbers for each corner, and three corners for each triangle. */
    triangles() {
      const data = bytes(wasm.corners());
      const [corners] = numbers();
      return { corners: new Float32Array(data.buffer, 0, corners * 3), triangles: new Uint32Array(data.buffer, corners * 12) };
    },
    /** Distances to an STL on a grid, for the graphics card. */
    grid(index, most) {
      const data = bytes(wasm.mesh_grid(index, most));
      const out = numbers();
      return { count: [...out.slice(0, 3)], low: [...out.slice(3, 6)], step: out[6], distances: new Float32Array(data.buffer) };
    },
  };
}
