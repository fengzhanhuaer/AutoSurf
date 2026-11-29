param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-p]{32}$')]
    [string]$ExtensionId
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.netsurf.webdav'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework compiler is required.' }

$installation = Join-Path $env:LOCALAPPDATA 'NetSurf\WebDavHost'
New-Item -ItemType Directory -Path $installation -Force | Out-Null
$program = Join-Path $installation 'NetSurf.WebDavHost.exe'
$sourceFile = Join-Path $PSScriptRoot 'WebDavHost.cs'
& $compiler '/nologo' '/target:winexe' '/optimize+' "/out:$program" "/reference:$framework\System.Net.Http.dll" "/reference:$framework\System.Web.Extensions.dll" $sourceFile
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the NetSurf WebDAV host.' }

$manifest = Join-Path $installation "$hostName.json"
$config = @{
    name = $hostName
    description = 'NetSurf WebDAV client'
    path = $program
    type = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
[System.IO.File]::WriteAllText($manifest, ($config | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Google\Chrome\NativeMessagingHosts\$hostName")
try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) }
finally { $key.Dispose() }
Write-Output 'NetSurf WebDAV host installed for Chrome.'
