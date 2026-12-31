#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
swift build -c release --product LocalDraft
binary="$(swift build -c release --show-bin-path)/LocalDraft"
app=".build/Local Draft.app"
mkdir -p "$app/Contents/MacOS"
install -m 755 "$binary" "$app/Contents/MacOS/LocalDraft"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Local Draft</string>
    <key>CFBundleIdentifier</key><string>io.github.tokenfunplus.cove-sdk.local-draft</string>
    <key>CFBundleExecutable</key><string>LocalDraft</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>CFBundleShortVersionString</key><string>0.1</string>
    <key>LSMinimumSystemVersion</key><string>13.0</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"
echo "Built $app"
