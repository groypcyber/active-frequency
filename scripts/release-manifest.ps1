# Generates the OTA manifest in the same shape/formatting as the published
# `latest.json` (PowerShell ConvertTo-Json uses CRLF and two spaces after ':').
#
# Example:
#   pwsh ./scripts/release-manifest.ps1 -Version 2.1.1 `
#     -AppImage ./src-tauri/target/release/bundle/appimage/ActiveFrequency-Linux-x64.AppImage `
#     -WindowsExe ./src-tauri/target/release/ActiveFrequency-Windows-x64.exe `
#     -MacDmg ./src-tauri/target/release/bundle/dmg/ActiveFrequency-macOS-Universal.dmg

param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$AppImage,
  [string]$WindowsExe,
  [string]$MacDmg,
  [string]$BaseUrl = "https://active-frequency.pages.dev",
  [string]$OutFile = "site/latest.json",
  [string]$OtaDir = "site/ota",
  [int]$PartSize = 18874368
)

$ErrorActionPreference = "Stop"

function Get-Sha256([string]$Path) {
  (Get-FileHash -Algorithm SHA256 -Path $Path).Hash.ToLowerInvariant()
}

$otaVersionDir = Join-Path $OtaDir "v$Version"
New-Item -ItemType Directory -Force -Path $otaVersionDir | Out-Null

$manifest = [ordered]@{
  version          = $Version
  releasedAt       = (Get-Date -Format "yyyy-MM-dd")
  summary          = "Active Frequency v$Version."
  download_url     = "$BaseUrl/downloads/ActiveFrequency-Windows-x64.exe"
  macos_dmg_url    = "$BaseUrl/downloads/ActiveFrequency-macOS-Universal.dmg"
  linux_appimage_url = "$BaseUrl/downloads/ActiveFrequency-Linux-x64.AppImage"
  linux_deb_url    = "$BaseUrl/downloads/ActiveFrequency-Linux-x64.deb"
  linux_rpm_url    = "$BaseUrl/downloads/ActiveFrequency-Linux-x64.rpm"
  notes_url        = "$BaseUrl/releases"
}

if ($WindowsExe -and (Test-Path $WindowsExe)) {
  $dest = Join-Path $otaVersionDir "af-win.part0"
  Copy-Item -Force $WindowsExe $dest
  $manifest.parts_win = "$BaseUrl/ota/v$Version/af-win.part0"
  $manifest.sha256_win = Get-Sha256 $WindowsExe
  $manifest.sizeBytesWin = (Get-Item $WindowsExe).Length
}

if ($AppImage -and (Test-Path $AppImage)) {
  $bytes = [System.IO.File]::ReadAllBytes($AppImage)
  $parts = [System.Collections.Generic.List[string]]::new()
  $index = 0
  for ($offset = 0; $offset -lt $bytes.Length; $offset += $PartSize) {
    $count = [Math]::Min($PartSize, $bytes.Length - $offset)
    $chunk = New-Object byte[] $count
    [Array]::Copy($bytes, $offset, $chunk, 0, $count)
    $name = "af-linux-x64.part$index"
    [System.IO.File]::WriteAllBytes((Join-Path $otaVersionDir $name), $chunk)
    $parts.Add("$BaseUrl/ota/v$Version/$name")
    $index++
  }
  $manifest.parts_linux_x64 = $parts
  $manifest.sha256_linux_x64 = Get-Sha256 $AppImage
  $manifest.sizeBytesLinuxX64 = $bytes.Length
}

if ($MacDmg -and (Test-Path $MacDmg)) {
  $manifest.macos_sha256 = Get-Sha256 $MacDmg
  $manifest.sizeBytesMac = (Get-Item $MacDmg).Length
}

$json = $manifest | ConvertTo-Json -Depth 6
$dir = Split-Path -Parent $OutFile
if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$json | Out-File -Encoding utf8 -FilePath $OutFile
Write-Host "wrote $OutFile"
