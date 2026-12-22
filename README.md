# Muru3D

A 3D modeller for printing, in the browser: **[muru3d.henare.dev](https://muru3d.henare.dev/)**

![A bracket with its post lit up, beside the code that makes it](site/preview.jpg)

A model is a short program in [Murulang](https://murulang.henare.dev/). Pull a surface and the number in the code changes.
Change the code and the surface moves.

```muru
import "solid.muru"

export shape : (f64, f64, f64) -> f64
shape(x, y, z) =
  p = (x, y, z)
  plate = solid.rounded_box(p, (70, 32, 6), 2)
  hole = solid.cylinder(p, 5, 20)
  plate |> solid.cut(hole)
```

`shape` gives the distance from a point to the surface, negative inside. Sizes are in millimetres and z is up.

- Press a surface to see every number that moves it, and pull it or type a value. Pulls can go in round steps, and a line
  that ends with `# locked` keeps its numbers.
- Drag a shape to move it, and press an edge to round or bevel it.
- Add shapes where you press the model: boxes, cylinders, holes, slots, letters, holes for screws and threaded inserts.
- Draw outlines and give them a height, cut threads, and repeat things with lists and recursion.
- Measure, cut the model open, lay it on another side, and see which walls are thin and which undersides need support.
- Make a picture with real light and shadows, in a studio, on a table or in your own photo, in plastic, metal or clear resin.
- Import STL files. Each one stays in its own file, and the code uses it as one shape: `bracket.shape(p)`.
- Split a model into parts. `import "knob.muru"` uses the functions that `knob.muru` exports.
- Export 3MF or STL, with all parts side by side in one file if you like. Save everything in one `.muru3d` file, which is a zip, or send a link that holds the model.

![A chess rook in glossy blue plastic on a wooden table, made with Picture](tests/picture.jpg)

Everything runs in the browser. Models are kept there and aren't sent anywhere.

## With Claude

```sh
claude mcp add muru3d -- npx -y https://muru3d.henare.dev/muru3d-0.2.0.tgz ~/models
```

This runs a small program on your computer (`local/`, for Node.js 22 or later) that opens a folder of models. Claude gets
tools to write a model, look at it, measure it, take a realistic picture of it and export it. You see the same files in
the page: what Claude writes appears there, and what you pull changes the file. Pictures are taken by the open page, or by
a hidden Chrome or Edge if no page is open. The program also works alone:
`npx https://muru3d.henare.dev/muru3d-0.2.0.tgz ~/models`.

## How it works

The Murulang compiler turns `shape` into a flat list of operations in which every number of the source is an input. That
list is used in five ways:

| Use | Where |
| --- | --- |
| GLSL, to draw the model by walking along a ray for each pixel | `site/render.js` |
| The same GLSL, to follow light as it bounces, for pictures | `site/photo.js` |
| Slopes for each number, to find which numbers move a surface and what a pull changes them to | `src/drag.rs` |
| Ranges over a whole box, to skip empty space | `src/mesh.rs` |
| Distances for many points at once, to make triangles by dual contouring | `src/mesh.rs` |

An STL file becomes a tree of triangles that answers the same question, how far is it to the surface (`src/stl.rs`).

## Working on it

```sh
cargo test                              # the geometry
./build.sh                              # the site, in dist/
python3 -m http.server -d dist          # look at it
npm install --no-save playwright@1.66.0 && npx playwright install chromium
node --test tests/*.test.mjs            # the code that the page writes, and the page in a browser
BROWSER=webkit node --test tests/browser.test.mjs   # or firefox
node tools/pictures.mjs                 # take the pictures of the examples again
```

A push to `main` publishes the site when its tests pass.
