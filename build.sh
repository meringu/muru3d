#!/bin/sh
# Builds the site in dist/.
set -eu
cd "$(dirname "$0")"
cargo build --locked --release --target wasm32-unknown-unknown
rm -rf dist
cp -r site dist
cp -r examples dist/examples
cp target/wasm32-unknown-unknown/release/muru3d.wasm dist/
