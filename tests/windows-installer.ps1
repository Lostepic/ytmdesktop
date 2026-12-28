param(
    [string]$Root = (Split-Path -Parent $PSScriptRoot),
    [switch]$RequireSigning
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath $Root).Path
$manifest = Get-Content -Raw -LiteralPath "$Root/package.json" | ConvertFrom-Json
$version = $manifest.version
$vendor = "$Root/node_modules/electron-winstaller/vendor"
$output = "$Root/out/make/squirrel.windows/x64"
$installer = "$output/YTM Desktop-$version Setup.exe"
$staging = "$Root/out/YTM Desktop-win32-x64"
$app = "$staging/youtube-music-desktop-app.exe"
$package = "youtube_music_desktop_app-$version-full.nupkg"

$runtimeVersion = (Get-Content -Raw -LiteralPath "$staging/version").Trim()
if ($runtimeVersion -cne $manifest.devDependencies.electron) { throw "Unexpected Electron runtime: $runtimeVersion" }
# Check the app's native architecture. The Squirrel setup bootstrapper itself
# can be 32-bit even when it installs an x64 application.
$stream = [IO.File]::OpenRead($app)
try {
    $pe = [Reflection.PortableExecutable.PEReader]::new($stream)
    try {
        if ($pe.PEHeaders.CoffHeader.Machine -ne [Reflection.PortableExecutable.Machine]::Amd64) {
            throw 'Expected an x64 Windows application.'
        }
    } finally { $pe.Dispose() }
} finally { $stream.Dispose() }
node "$PSScriptRoot/verify-fuses.mjs" $app
if ($LASTEXITCODE -ne 0) { throw 'Packaged Electron fuse verification failed.' }

$expectedStatus = if ($RequireSigning) { 'Valid' } else { 'NotSigned' }
$signer = $null
foreach ($file in @($installer, $app)) {
    if ((Get-Item -LiteralPath $file).VersionInfo.ProductVersion -cne $version) { throw "Unexpected product version: $file" }
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    $digest = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    Write-Host "$(Split-Path -Leaf $file): $($signature.Status), SHA256 $digest"
    if ($signature.Status -ne $expectedStatus) { throw "Expected $expectedStatus for $file" }
    if ($RequireSigning) {
        $thumbprint = $signature.SignerCertificate.Thumbprint
        if (!$thumbprint -or ($signer -and $signer -ne $thumbprint)) { throw 'Installer and app must have the same signer.' }
        $signer = $thumbprint
    }
}

# Reject extra or duplicate payloads, not just mismatches in the three files
# consumed by the updater. -ba omits the header describing Setup.exe itself.
function Assert-InstallerEntries {
    $listing = & "$vendor/7z.exe" l -ba -slt -tzip -spd -- $installer
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the installer payload.' }
    $entries = @($listing -cmatch '^Path = ' -creplace '^Path = ', '')
    $allowed = @('background.gif', 'RELEASES', 'Update.exe', $package)
    if ($entries.Count -ne $allowed.Count -or (Compare-Object $allowed $entries -CaseSensitive)) {
        throw 'Unexpected or duplicate installer payload.'
    }
}

# Read exact bytes from Setup without running it, extracting to disk, or decoding binary output as text.
function Assert-EmbeddedFile([string]$Entry, [string]$Path) {
    if ((Get-Item -LiteralPath $Path).Length -le 0) { throw "Empty reference file: $Path" }
    $expected = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
    $info = [System.Diagnostics.ProcessStartInfo]::new("$vendor/7z.exe")
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $true
    foreach ($argument in @('e', '-so', '-tzip', '-spd', '--', $installer, $Entry)) {
        $info.ArgumentList.Add($argument)
    }
    $reader = [System.Diagnostics.Process]::Start($info)
    try {
        $actual = (Get-FileHash -InputStream $reader.StandardOutput.BaseStream -Algorithm SHA256).Hash
        $reader.WaitForExit()
        if ($reader.ExitCode -ne 0 -or $actual -ne $expected) { throw "Embedded $Entry does not match $Path" }
        Write-Host "Verified embedded $Entry, SHA256 $actual"
    } finally {
        $reader.Dispose()
    }
}

function Assert-UpdateFeed([string[]]$Records, [IO.FileInfo]$PackageFile) {
    # Squirrel uses SHA-1 here; the independent comparisons below use SHA-256.
    $sha1 = (Get-FileHash -LiteralPath $PackageFile.FullName -Algorithm SHA1).Hash
    if ($Records.Count -ne 1 -or !$Records[0].Equals("$sha1 $($PackageFile.Name) $($PackageFile.Length)")) {
        throw 'RELEASES must contain exactly one matching package hash, filename and byte count.'
    }
}

function Assert-PackageContents([IO.Compression.ZipArchive]$Archive) {
    # Never extract or use an archive path to open files. Derive every allowed path from
    # the staged build and Squirrel's known metadata, including nested resource folders.
    $expected = [hashtable]::new([StringComparer]::Ordinal)
    $directories = @('lib/', 'lib/net45/', '_rels/', 'package/', 'package/services/',
        'package/services/metadata/', 'package/services/metadata/core-properties/')
    foreach ($item in Get-ChildItem -LiteralPath $staging -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link: $item" }
        $name = 'lib/net45/' + [IO.Path]::GetRelativePath($staging, $item.FullName).Replace('\', '/')
        if ($item.PSIsContainer) { $directories += "$name/" } else { $expected.Add($name, $item) }
    }
    $count = $expected.Count
    $properties = @($Archive.Entries.FullName -cmatch '\Apackage/services/metadata/core-properties/[0-9a-f]{32}\.psmdcp\z')
    if ($properties.Count -ne 1) { throw 'Expected exactly one NuGet properties file.' }
    # The execution stub is generated with application-specific resources by Squirrel.
    foreach ($name in @('[Content_Types].xml', '_rels/.rels', 'youtube_music_desktop_app.nuspec',
            $properties[0], 'lib/net45/youtube-music-desktop-app_ExecutionStub.exe')) {
        $expected.Add($name, $null)
    }
    $updater = if (!$RequireSigning) { Get-Item -LiteralPath "$vendor/Squirrel.exe" }
    $expected.Add('lib/net45/squirrel.exe', $updater)

    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $Archive.Entries) {
        $name = $entry.FullName
        if (!$seen.Add($name)) { throw "Duplicate package entry: $name" }
        if ($name -match '[\\:\x00-\x1f]|^/|//|(^|/)\.{1,2}(/|$)' -or
            ($entry.ExternalAttributes -band 0x400) -or (($entry.ExternalAttributes -shr 16) -band 0xf000) -eq 0xa000) {
            throw "Unsafe package path or link: $name"
        }
        if ($name -cin $directories -and $entry.Length -eq 0) { continue }
        if (!$expected.ContainsKey($name)) { throw "Unexpected package entry: $name" }
        $source = $expected[$name]
        $expected.Remove($name)
        if (!$source) {
            if (!$entry.Length) { throw "Empty package entry: $name" }
            continue
        }
        if ($entry.Length -ne $source.Length) { throw "Package size mismatch: $name" }
        $stream = $entry.Open()
        try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ($hash -ne (Get-FileHash -LiteralPath $source.FullName -Algorithm SHA256).Hash) { throw "Package hash mismatch: $name" }
    }
    if ($expected.Count) { throw "Missing package entries: $($expected.Keys -join ', ')" }
    # The updater identifies the installed product via NuGet metadata, not the
    # filename. Read only the already validated, unique manifest.
    $spec = $Archive.GetEntry('youtube_music_desktop_app.nuspec')
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.MaxCharactersInDocument = 65536
    $settings.CloseInput = $true
    $reader = [Xml.XmlReader]::Create($spec.Open(), $settings)
    try {
        $document = [Xml.XmlDocument]::new()
        $document.Load($reader)
        $metadata = $document.package.metadata
        if ($metadata.id -cne 'youtube_music_desktop_app' -or $metadata.version -cne $version -or $metadata.title -cne $manifest.productName) {
            throw 'NuGet identity does not match the app and release version.'
        }
    } finally { $reader.Dispose() }
    Write-Host "Verified $count staged files in the Windows package."
}

Assert-UpdateFeed ([IO.File]::ReadAllLines("$output/RELEASES")) (Get-Item -LiteralPath "$output/$package")
foreach ($required in @('LICENSE', 'LICENSES.chromium.html', 'version', 'resources/app.asar', 'resources/LICENSE')) {
    if ((Get-Item -LiteralPath "$staging/$required").Length -le 0) { throw "Empty staged file: $required" }
}
if ((Get-FileHash -LiteralPath "$staging/resources/LICENSE").Hash -ne (Get-FileHash -LiteralPath "$Root/LICENSE").Hash) {
    throw 'Staged application licence differs from the repository LICENSE.'
}
$archive = [IO.Compression.ZipFile]::OpenRead("$output/$package")
try { Assert-PackageContents $archive }
finally { $archive.Dispose() }

Assert-InstallerEntries
Assert-EmbeddedFile 'background.gif' "$Root/node_modules/electron-winstaller/resources/install-spinner.gif"
Assert-EmbeddedFile $package "$output/$package"
Assert-EmbeddedFile 'RELEASES' "$output/RELEASES"
# Code signing changes the updater bytes. Only unsigned builds match the locked vendor copy.
if (!$RequireSigning) { Assert-EmbeddedFile 'Update.exe' "$vendor/Squirrel.exe" }
