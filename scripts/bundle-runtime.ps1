$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$runtime = Join-Path (Get-Location) '.runtime'
$source = Join-Path $runtime 'services-root'
$archive = Join-Path $runtime 'services.zip'
$checksum = Join-Path $runtime 'services.sha256'

if (-not (Test-Path (Join-Path $source 'bin') -PathType Container)) {
  throw "Missing $source. Prepare a Windows services-root with bin, python and context-insight before packaging."
}

if (Test-Path $archive) { Remove-Item $archive -Force }
Compress-Archive -Path (Join-Path $source '*') -DestinationPath $archive -CompressionLevel Optimal
(Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant() | Set-Content -NoNewline $checksum
Write-Host "Created $archive"
