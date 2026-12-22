# Muru3D

Read `README.md` first: what it is, how it works, and the commands.

- The geometry is ours, and so is the page: no geometry crates, no JavaScript packages, no bundler. Playwright is only for
  tests.
- `src/web.rs` is the whole interface between Rust and the page. `site/engine.js` is the only file that calls it.
- `local/` is the program that opens a folder and talks to Claude (Model Context Protocol, without packages). `build.sh`
  packs it with the site in `dist/muru3d-<version>.tgz`. A change that its users should get needs a new version in
  `local/package.json`, and the same one in the commands in `README.md` and `site/index.html`. The page talks to it through `site/folder.js`.
- The compiler is pinned by commit in `Cargo.toml`. The operations list (`tape.rs`) is in
  [murulang](https://github.com/meringu/murulang). The libraries that models import, `solid` and `text`, are in `library/`.
- A new example needs a line in `site/examples.js` and a picture from `tools/pictures.mjs`. The tests open every example.
- Browser support: Baseline Widely available, and WebGL 2.
- Text on the page is plain and says what to do. No history in docs or comments.
- Before a push: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `./build.sh` and the
  browser tests. Look at the screenshots after changing the page (`PICTURES=<folder>`).
