# Fetch only the pinned Windows x64 release. Never execute the downloaded file here.
$ErrorActionPreference = 'Stop'
$cache = [IO.Directory]::CreateDirectory((Join-Path $PSScriptRoot '../.cache')).FullName
$zip = Join-Path $cache 'mihomo-v1.19.36.zip'
$target = Join-Path $cache 'mihomo.exe'
$sha = 'b52a72e207ada0074425e75e7bdf8c0cfdf30d5db507a6d9bc52acd7efa1a74b'
$url = 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.36/mihomo-windows-amd64-compatible-v1.19.36.zip'
if (![IO.File]::Exists($zip)) { Invoke-WebRequest -Uri $url -OutFile $zip }
if ((Get-FileHash -LiteralPath $zip).Hash -ne 'db4f54de11ebc2e8dcfeb1fe5bee722a4cdcafe66c5f79fc652a55ad98911609') {
    throw "Invalid Mihomo archive at $zip"
}
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
$temp = Join-Path $cache ([guid]::NewGuid().ToString('N') + '.tmp')
try {
    $entry = $archive.GetEntry('mihomo-windows-amd64-compatible.exe')
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $temp)
    if ((Get-FileHash -LiteralPath $temp).Hash -ne $sha) { throw 'Invalid Mihomo executable' }
    if (![IO.File]::Exists($target)) { [IO.File]::Move($temp, $target) }
    if ((Get-FileHash -LiteralPath $target).Hash -ne $sha) { throw "Unexpected existing file at $target" }
} finally {
    $archive.Dispose()
    [IO.File]::Delete($temp)
}
Write-Output 'Verified Mihomo v1.19.36 (windows-amd64-compatible)'
