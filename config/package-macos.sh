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
codesign --force --deep --sign - "$app"

destination="out/make/zip/darwin/$arch"
version=$(node -p "require('./package.json').version")
mkdir -p "$destination"
archive="$destination/YTM Desktop-darwin-$arch-$version.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$archive"

# Verify the application as users receive it. A valid staging signature alone
# cannot catch lost executable bits, broken framework links or a stale ZIP.
scratch=$(mktemp -d out/mac-check.XXXXXXXX)
trap 'rm -r -- "$scratch"' EXIT
ditto -x -k "$archive" "$scratch"
restored="$scratch/YTM Desktop.app"
contents="$restored/Contents"
codesign --verify --deep --strict --verbose=2 "$restored"
[[ "$(plutil -extract CFBundleShortVersionString raw -o - "$contents/Info.plist")" == "$version" ]] ||
  { echo "Unexpected application version in $archive" >&2; exit 1; }
executable=$(plutil -extract CFBundleExecutable raw -o - "$contents/Info.plist")
for binary in "$contents/MacOS/$executable" "$contents/Frameworks/Electron Framework.framework/Electron Framework"; do
  [[ -x "$binary" ]] || { echo "Missing executable: $binary" >&2; exit 1; }
  lipo "$binary" -verify_arch "$cpu"
done
node tests/verify-fuses.mjs "$restored"
[[ -s "$contents/Resources/app.asar" && ! -L "$contents/Resources/app.asar" ]]
cmp "$app/Contents/Resources/app.asar" "$contents/Resources/app.asar"
cmp LICENSE "$contents/Resources/LICENSE"
echo "PASS: macOS $version $arch archive, ad-hoc signature, runtime and application contents"
