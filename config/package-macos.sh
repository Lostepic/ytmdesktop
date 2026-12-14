#!/usr/bin/env bash
set -euo pipefail

arch="${1:-}"
case "$arch" in
  x64) cpu=x86_64 ;;
  arm64) cpu=arm64 ;;
  *) echo "Usage: bash config/package-macos.sh x64|arm64" >&2; exit 1 ;;
esac

yarn package --arch "$arch"
app="out/YTM Desktop-darwin-$arch/YTM Desktop.app"
executable=$(plutil -extract CFBundleExecutable raw -o - "$app/Contents/Info.plist")
lipo "$app/Contents/MacOS/$executable" -verify_arch "$cpu"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict --verbose=2 "$app"

destination="out/make/zip/darwin/$arch"
version=$(node -p "require('./package.json').version")
mkdir -p "$destination"
ditto -c -k --sequesterRsrc --keepParent "$app" "$destination/YTM Desktop-darwin-$arch-$version.zip"
