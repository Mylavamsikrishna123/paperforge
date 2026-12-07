<#
.SYNOPSIS
Installs Tectonic and Pandoc for PaperForge on Windows and adds them to the User PATH.
#>
$ErrorActionPreference = "Stop"

$binDir = Join-Path $env:LOCALAPPDATA "PaperForge\bin"
New-Item -ItemType Directory -Path $binDir -Force | Out-Null

# 1. Install Tectonic if missing
$tectonicExe = Join-Path $binDir "tectonic.exe"
if (-not (Get-Command tectonic -ErrorAction SilentlyContinue) -and -not (Test-Path $tectonicExe)) {
  Write-Host "Fetching latest Tectonic Windows release metadata from GitHub..."
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/tectonic-typesetting/tectonic/releases/latest"
  $asset = $release.assets | Where-Object { $_.name -match "x86_64-pc-windows-msvc\.zip$" } | Select-Object -First 1
  if (-not $asset) {
    throw "Could not find Windows Tectonic release asset."
  }
  $zipPath = Join-Path $env:TEMP $asset.name
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipPath
  Expand-Archive -Path $zipPath -DestinationPath $binDir -Force
  Remove-Item $zipPath -Force
}

# 2. Install Pandoc if missing
if (-not (Get-Command pandoc -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing Pandoc via winget..."
    winget install --id JohnMacFarlane.Pandoc --exact --accept-package-agreements --accept-source-agreements
  } else {
    Write-Host "Fetching latest Pandoc Windows ZIP release from GitHub..."
    $pRel = Invoke-RestMethod -Uri "https://api.github.com/repos/jgm/pandoc/releases/latest"
    $pAsset = $pRel.assets | Where-Object { $_.name -match "windows-x86_64\.zip$" } | Select-Object -First 1
    if ($pAsset) {
      $pZip = Join-Path $env:TEMP $pAsset.name
      $pTmp = Join-Path $env:TEMP "paperforge-pandoc-extract"
      Invoke-WebRequest -Uri $pAsset.browser_download_url -OutFile $pZip
      Expand-Archive -Path $pZip -DestinationPath $pTmp -Force
      $foundExe = Get-ChildItem -Path $pTmp -Recurse -Filter "pandoc.exe" | Select-Object -First 1
      if ($foundExe) { Copy-Item $foundExe.FullName -Destination (Join-Path $binDir "pandoc.exe") -Force }
      Remove-Item $pZip, $pTmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

# 3. Persist %LOCALAPPDATA%\PaperForge\bin on User PATH
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($userPath -split ";" | Where-Object { $_ -eq $binDir })) {
  $nextPath = if ([string]::IsNullOrWhiteSpace($userPath)) { $binDir } else { "$userPath;$binDir" }
  [Environment]::SetEnvironmentVariable("Path", $nextPath, "User")
  $env:Path = "$env:Path;$binDir"
  Write-Host "Added $binDir to User PATH."
}

Write-Host "`nDone. Open a fresh PowerShell window and run:"
Write-Host "  tectonic --version"
Write-Host "  pandoc --version"
