# Install DSH Link source into a stable directory, then add it from the DSH UI.
# This script never edits the DSH profile; Plugins -> Add plugin does that.
param(
  [string]$Version = "v0.2.0",
  [string]$Dest = "$HOME\.dsh\plugins\dsh-link"
)

$ErrorActionPreference = "Stop"
$repo = "https://github.com/inkwindA/dsh-link.git"

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "git is required. Install git, or download the tag archive from https://github.com/inkwindA/dsh-link/archive/refs/tags/$Version.zip"
}

if (Test-Path (Join-Path $Dest ".git")) {
  Write-Host "Updating $Dest to $Version"
  git -C $Dest fetch --tags --force origin
  git -C $Dest checkout -q $Version
} elseif (Test-Path $Dest) {
  throw "Destination exists but is not a git checkout: $Dest. Move it away or pass -Dest with another path."
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $Dest) | Out-Null
  git clone --depth 1 --branch $Version $repo $Dest
}

Write-Host ""
Write-Host "DSH Link $Version is at:"
Write-Host "  $Dest"
Write-Host ""
Write-Host "Next:"
Write-Host "  1. Open the DSH Web GUI -> Plugins -> Add plugin"
Write-Host "  2. Select $Dest"
Write-Host "  3. Open Settings -> Remote link to configure role and workspace"
Write-Host "  4. Keep this directory: it is linked into the DSH profile"
Write-Host ""
Write-Host "Do not move or delete this directory after installation."
