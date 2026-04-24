param(
    [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
    $ExtensionId = Read-Host "Chrome extension ID"
}

$ExtensionId = $ExtensionId.Trim()
if ($ExtensionId -notmatch "^[a-p]{32}$") {
    throw "Extension ID must be 32 Chrome extension ID characters, a-p only."
}

$hostName = "com.livestreamprocessor.host"
$hostBat = Join-Path $PSScriptRoot "host.bat"
$manifestPath = Join-Path $PSScriptRoot "$hostName.json"

$manifest = [ordered]@{
    name = $hostName
    description = "Livestream Call Processor native yt-dlp host"
    path = $hostBat
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

$registryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Path $registryPath -Force | Out-Null
Set-Item -Path $registryPath -Value $manifestPath

Write-Host "Installed $hostName for chrome-extension://$ExtensionId/"
Write-Host "Manifest: $manifestPath"
