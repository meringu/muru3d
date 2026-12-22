/** The examples: a name, what it shows, and its files. The first file is opened. */
export const examples = [
  ['Bracket', 'A plate, a hollow post and screw holes. Start here.', ['bracket.muru']],
  ['Enclosure', 'Half a case for a circuit board, sized by four numbers.', ['enclosure.muru']],
  ['Pipe flange', 'Bolt holes and ribs, repeated in a circle.', ['flange.muru']],
  ['Box with a lid', 'Both come from the same numbers, so they always fit.', ['box.muru']],
  ['Phone stand', 'Drawn from the side as a list of corners.', ['stand.muru']],
  ['Cable clip', 'Set the radius of the cable. Holds with one M3 screw.', ['clip.muru']],
  ['Gears', 'Choose the number of teeth of each. They turn together.', ['gears.muru']],
  ['Bolt and nut', 'A thread that turns, with a gap you can set.', ['bolt.muru']],
  ['Hook', 'A flat outline with a height. Pull its sides.', ['hook.muru']],
  ['Sign', 'Raised letters. Change the words in the code.', ['sign.muru']],
  ['Panel', 'Uses another file as a part, twice.', ['panel.muru', 'knob.muru']],
  ['Rook', 'An STL file with a hole cut and a ring added.', ['rook.muru', 'rook.stl']],
  ['Twisted vase', 'Its radius is a function of the height.', ['vase.muru']],
  ['Gyroid coaster', 'A lattice from one line of maths.', ['lattice.muru']],
].map(([name, about, files]) => ({ name, about, files, picture: `examples/${files[0].replace('.muru', '.jpg')}` }));

export async function fetchExample({ name, files }) {
  const contents = await Promise.all(files.map(async file => {
    const response = await fetch(`examples/${file}`);
    if (!response.ok) throw new Error(`Can't load ${file}.`);
    return [file, file.endsWith('.stl') ? new Uint8Array(await response.arrayBuffer()) : await response.text()];
  }));
  return { name, files: Object.fromEntries(contents), open: files[0] };
}

export const blank = () => ({
  name: 'New model',
  open: 'model.muru',
  files: {
    'model.muru': `import "solid.muru"

# Sizes are in millimetres.
export shape : (f64, f64, f64) -> f64
shape(x, y, z) =
  p = (x, y, z)
  solid.rounded_box(p, (40, 40, 10), 2)
`,
  },
});
