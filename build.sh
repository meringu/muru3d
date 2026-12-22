#!/bin/sh
# Builds the site in dist/.
set -eu
cd "$(dirname "$0")"
cargo build --locked --release --target wasm32-unknown-unknown
rm -rf dist
cp -r site dist
cp -r examples dist/examples
cp target/wasm32-unknown-unknown/release/muru3d.wasm dist/
# The program that opens a folder of models: `npx` runs it from this file.
rm -rf target/package
mkdir -p target/package
cp -r dist target/package/package
cp -r local target/package/package/local
mv target/package/package/local/package.json target/package/package/
tar -czf dist/muru3d.tgz -C target/package package
