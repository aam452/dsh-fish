# link-install.ps1 -- install this local dsh-fish source tree into a DSH profile
#
# Why: installing from npm/GitHub puts a *copy* under the profile's node_modules.
# Editing this repo then changes nothing until the package is reinstalled, and the
# version DSH actually runs quietly drifts away from the local source.
# `link:` makes the profile point straight at this directory instead.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\scripts\link-install.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\link-install.ps1 -Profile web
#   powershell -ExecutionPolicy Bypass -File .\scripts\link-install.ps1 -Method 2   # install from GitHub
#   powershell -ExecutionPolicy Bypass -File .\scripts\link-install.ps1 -Method 3   # update installed copy
#
# Options:
#   -Profile <name>     DSH profile to install into. Default: web
#   -Method  <1|2|3>    1 = link (local source, live), 2 = GitHub, 3 = update. Default: ask
#   -GithubSource <s>   Override the GitHub spec. Default: github:aam452/dsh-fish
#
# Notes:
#   * Run this with DSH fully closed when using -Method 1. Replacing a package that a
#     running host has already loaded can fail with EPERM and leave a half-written dir.
#   * No build step: lib/ is plain JS and lib/client.js is committed. Only if you edit
#     lib/client/*.js do you need `node scripts/build-client.mjs` before it takes effect.
#   * Restart DSH after installing; plugin layers load at boot.

param(
    [string]$Profile = 'web',
    [ValidateSet('1', '2', '3')][string]$Method = '',
    [string]$GithubSource = 'github:aam452/dsh-fish'
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ProfileDir = Join-Path $env:USERPROFILE ".dsh\profiles\$Profile"
$ManifestPath = Join-Path $ProfileDir 'package.json'
$Plugin = '@ssamurias/dsh-fish'

# Windows PowerShell 5.1 reads a BOM-less file as the ANSI codepage. A project path
# with non-ASCII characters then comes back garbled, the "already linked" check
# misses, and the script removes + reinstalls a package that was already correct.
# Always read UTF-8 explicitly.
function Read-Manifest {
    $text = [System.IO.File]::ReadAllText($ManifestPath, [System.Text.Encoding]::UTF8)
    return $text | ConvertFrom-Json
}

# The settings page ships as ONE file: the host loads package.json's `./client`
# (lib/client.js) and never looks inside lib/client/. Those 14 shards are stitched
# together by scripts/build-client.mjs, so a shard edit alone changes nothing.
# Server-side lib/*.js needs no build at all -- it is imported as-is.
# Run the stitch here so linking always leaves a consistent tree, the same way a
# TypeScript plugin's install script compiles src/ -> lib/ first.
function Build-ClientIfStale {
    $out = Join-Path $ProjectRoot 'lib\client.js'
    $shards = Get-ChildItem (Join-Path $ProjectRoot 'lib\client') -Filter *.js -ErrorAction SilentlyContinue
    if (-not (Test-Path $out)) {
        Write-Host '[link-install] lib/client.js missing; building ...'
    } elseif ($shards) {
        $newest = ($shards | Measure-Object -Property LastWriteTime -Maximum).Maximum
        if ($newest -le (Get-Item $out).LastWriteTime) {
            Write-Host '[link-install] client bundle is up to date (settings page)'
            return
        }
        Write-Host '[link-install] settings-page shards changed; rebuilding lib/client.js ...'
    } else {
        return
    }
    Push-Location $ProjectRoot
    try {
        node scripts/build-client.mjs
        if ($LASTEXITCODE -ne 0) { throw 'build-client failed' }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path $ManifestPath)) {
    Write-Error "[link-install] profile not found: $ProfileDir (open DSH once to initialize it, then quit)"
    exit 1
}

$manifest = Read-Manifest

if ($Method -eq '') {
    if ([Console]::IsInputRedirected) {
        Write-Error '[link-install] non-interactive terminal; pass -Method 1 (link) or 2 (GitHub) or 3 (update)'
        exit 1
    }
    while ($Method -ne '1' -and $Method -ne '2' -and $Method -ne '3') {
        Write-Host ''
        Write-Host 'Choose an action:'
        Write-Host '  [1] Link install (local source, edits take effect on restart)'
        Write-Host "  [2] GitHub install ($GithubSource, uses committed lib/)"
        Write-Host "  [3] Update installed copy ($Plugin)"
        $Method = Read-Host 'Enter 1, 2 or 3'
    }
}
Write-Host ''

if ($Method -eq '3') {
    Write-Host "[link-install] updating $Plugin ..."
    dsh plugin --profile $Profile update "$Plugin"
    if ($LASTEXITCODE -ne 0) { Write-Error '[link-install] update failed'; exit 1 }
    Write-Host "[link-install] done: $Plugin updated"
    exit 0
}

$installed = $null
if ($null -ne $manifest.dependencies) {
    $installed = ($manifest.dependencies.PSObject.Properties | Where-Object Name -EQ $Plugin | Select-Object -First 1).Value
}

$targetSpec = $null
if ($Method -eq '1') {
    $spec = 'link:' + ($ProjectRoot.Replace('\', '/'))
    $targetSpec = $spec
    Build-ClientIfStale
} else {
    $targetSpec = $GithubSource
}

if ($null -ne $installed) {
    if ($Method -eq '1' -and $installed -eq $targetSpec) {
        Write-Host "[link-install] already linked to this tree: $installed"
        Write-Host '  Edit lib/*.js, then restart DSH -- no rebuild, no reinstall.'
        Write-Host '  Only lib/client/*.js needs the bundle step, and it just ran above.'
        exit 0
    }
    Write-Host "[link-install] $Plugin is already installed as: $installed"
    Write-Host "[link-install] switching it to: $targetSpec"
    Write-Host '  (quit DSH first if it is running; replacing a loaded package can fail with EPERM)'
    dsh plugin --profile $Profile remove "$Plugin"
    if ($LASTEXITCODE -ne 0) { Write-Error '[link-install] remove failed; switch it manually in the DSH plugin page'; exit 1 }
    $manifest = Read-Manifest
}

Write-Host "[link-install] installing $targetSpec into profile '$Profile' ..."
dsh plugin --profile $Profile add $targetSpec
if ($LASTEXITCODE -ne 0) { Write-Error '[link-install] install failed'; exit 1 }

$linkDir = Join-Path $ProfileDir ("node_modules\" + $Plugin)
if (-not (Test-Path $linkDir)) {
    Write-Error "[link-install] $linkDir not found; check the install output above"
    exit 1
}

$after = Read-Manifest
$bundles = @()
if ($null -ne $after.dsh -and $null -ne $after.dsh.profile -and $null -ne $after.dsh.profile.bundles) {
    $bundles = @($after.dsh.profile.bundles)
}

Write-Host ''
Write-Host "[link-install] done: $Plugin -> $linkDir"
if ($Method -eq '1') {
    Write-Host "  Real path: $ProjectRoot"
    Write-Host '  Restart DSH to load it. Later edits only need a restart (no build).'
} else {
    Write-Host '  This is a copy from GitHub; local edits will NOT show up until you reinstall.'
}

if (-not ($bundles -contains $Plugin)) {
    Write-Warning "[link-install] '$Plugin' is not in dsh.profile.bundles -- the layer will not load."
    Write-Host "  Add it to $ManifestPath under dsh.profile.bundles, or enable it on the DSH plugin page."
    exit 2
}

Write-Host "[link-install] bundles entry present. Restart DSH Desktop / the web host to apply."