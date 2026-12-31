#!/bin/sh
# Local development bundles for the native Rust and Electron examples.
set -eu
cd "$(dirname "$0")"
out=../../.build
mkdir -p "$out"
stage=$(mktemp -d "$out/desktop.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT

cargo build --locked --release --manifest-path tauri/Cargo.toml
app="$stage/Cove Tauri.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
install -m 755 "${CARGO_TARGET_DIR:-tauri/target}/release/cove-tauri" "$app/Contents/MacOS/cove-tauri"
plutil -create xml1 "$app/Contents/Info.plist"
plutil -insert CFBundleExecutable -string cove-tauri "$app/Contents/Info.plist"
plutil -insert CFBundlePackageType -string APPL "$app/Contents/Info.plist"
plutil -insert LSMinimumSystemVersion -string 13.0 "$app/Contents/Info.plist"

(cd electron && npm ci --no-audit --no-fund && node_modules/.bin/install-electron)
electron=electron/node_modules/electron/dist
app="$stage/Cove Electron.app"
ditto "$electron/Electron.app" "$app"
assets="$app/Contents/Resources"
cp "$electron/LICENSE" "$assets/Electron-LICENSE"
cp "$electron/LICENSES.chromium.html" "$assets/"
mkdir -p "$assets/app/electron" "$assets/app/dist"
cp electron/main.mjs electron/drafts.mjs electron/preload.cjs "$assets/app/electron/"
cp dist/client.mjs "$assets/app/dist/"
cp -R ui "$assets/app/"
echo '{"name":"cove-electron","version":"0.1.0","main":"electron/main.mjs"}' > "$assets/app/package.json"

for host in Electron Tauri; do
  name="Cove $host"
  app="$stage/$name.app"
  identifier=$(echo "$host" | tr '[:upper:]' '[:lower:]')
  plist="$app/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "io.github.tokenfunplus.cove.example.$identifier" "$plist"
  plutil -replace CFBundleName -string "$name" "$plist"
  plutil -replace CFBundleDisplayName -string "$name" "$plist"
  plutil -replace CFBundleShortVersionString -string 0.1.0 "$plist"
  plutil -replace CFBundleVersion -string 1 "$plist"
  cp ../../LICENSE "$app/Contents/Resources/CoveSDK-LICENSE"
  codesign --force --deep --sign - --timestamp=none "$app"
  codesign --verify --strict --deep "$app"
  rm -rf "$out/$name.app"
  mv "$app" "$out/"
  echo "Built .build/$name.app"
done
