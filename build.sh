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
# npx keeps what it once downloaded from an address, so each version has its own.
version=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' local/package.json)
tar -czf "dist/muru3d-$version.tgz" -C target/package package
cp "dist/muru3d-$version.tgz" dist/muru3d.tgz
cp local/package.json dist/version.json
