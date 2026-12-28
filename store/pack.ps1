# Makes the Microsoft Store's package (MSIX) from an installed BilldCAM.
# The defaults are for testing; the real name and publisher come from Partner Center.
param(
  [Parameter(Mandatory)] [string] $Program,
  [Parameter(Mandatory)] [string] $Out,
  [string] $Name = 'BilldCAM.Test',
  [string] $Publisher = 'CN=BilldCAM Test',
  [string] $PublisherName = 'BilldCAM Test'
)
$ErrorActionPreference = 'Stop'

$layout = Join-Path $Out 'layout'
New-Item -ItemType Directory -Force $layout | Out-Null
Copy-Item "$Program/*" $layout -Recurse -Exclude 'uninstall.exe'
Copy-Item "$PSScriptRoot/Assets" $layout -Recurse
Copy-Item "$PSScriptRoot/../LICENSE" $layout

$version = (Get-Content "$PSScriptRoot/../package.json" -Raw | ConvertFrom-Json).version
if ($version.StartsWith('0.')) { Write-Warning "The Store refuses version $version; it has to start at 1." }
$manifest = Get-Content "$PSScriptRoot/AppxManifest.xml" -Raw
foreach ($word in @{ name = $Name; publisher = $Publisher; publisherName = $PublisherName; version = "$version.0" }.GetEnumerator()) {
  $manifest = $manifest.Replace("{$($word.Key)}", [Security.SecurityElement]::Escape($word.Value))
}
Set-Content "$layout/AppxManifest.xml" $manifest -Encoding utf8

$kit = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/10.*/x64/makeappx.exe" | Sort-Object { [version] $_.Directory.Parent.Name } | Select-Object -Last 1
& $kit.FullName pack /o /d $layout /p "$Out/BilldCAM.msix"
if ($LASTEXITCODE) { throw 'makeappx failed' }
Get-ChildItem $layout -Recurse -File | ForEach-Object { "$($_.Length) $($_.FullName.Substring((Resolve-Path $layout).Path.Length))" }
Remove-Item $layout -Recurse
