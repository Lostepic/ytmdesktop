#!/usr/bin/env bash
# Inspect the actual installers without installing packages or running maintainer scripts.
set -euo pipefail
export LC_ALL=C

name=$(node -p "require('./package.json').name")
version=$(node -p "require('./package.json').version")
staging="out/YTM Desktop-linux-x64"
deb="out/make/deb/x64/${name}_${version}_amd64.deb"
rpm="out/make/rpm/x64/$name-$version-1.x86_64.rpm"

fail() {
  echo "Linux package check: $*" >&2
  exit 1
}

[[ "$(dpkg-deb --field "$deb" Package)" == "$name" &&
   "$(dpkg-deb --field "$deb" Version)" == "$version" &&
   "$(dpkg-deb --field "$deb" Architecture)" == amd64 ]] || fail "Wrong package, version or architecture in $deb"
[[ "$(rpm -qp --queryformat '%{NAME} %{VERSION}-%{RELEASE} %{ARCH}' "$rpm")" == "$name $version-1 x86_64" ]] ||
  fail "Wrong package, version or architecture in $rpm"
rpm --checksig "$rpm"

scratch=$(mktemp -d out/linux-check.XXXXXXXX)
trap 'rm -r -- "$scratch"' EXIT
dpkg-deb --extract "$deb" "$scratch/deb"
mkdir "$scratch/rpm"
rpm2cpio "$rpm" | (
  cd "$scratch/rpm"
  cpio --extract --make-directories --quiet --no-absolute-filenames --no-preserve-owner
)

for format in deb rpm; do
  usr="$scratch/$format/usr"
  app="$usr/lib/$name"
  binary="$app/$name"
  desktop="$usr/share/applications/$name.desktop"
  [[ -f "$binary" && -x "$binary" && ! -L "$binary" && "$usr/bin/$name" -ef "$binary" ]] ||
    fail "$format has a missing or broken launcher"
  grep -Fxq "Exec=$name %U" "$desktop" || fail "$format desktop command is incorrect"
  grep -Fq 'x-scheme-handler/ytmd;' "$desktop" || fail "$format lacks the ytmd protocol"

  # rpmbuild can strip ELF sections. Check the resulting runtime itself rather
  # than expecting its binary hash to be identical to the pre-RPM staging tree.
  [[ "$(file -b "$binary")" == "ELF 64-bit LSB "*"executable, x86-64,"* ]] || fail "$format does not contain an x86-64 executable"
  node tests/verify-fuses.mjs "$binary"
  for file in resources/app.asar resources/LICENSE version LICENSES.chromium.html; do
    [[ -s "$app/$file" && ! -L "$app/$file" ]] || fail "Missing or invalid $format file: $file"
    cmp "$staging/$file" "$app/$file"
  done
  cmp LICENSE "$app/resources/LICENSE"
  echo "PASS: $format $version x64 launcher, runtime and application contents"
done
