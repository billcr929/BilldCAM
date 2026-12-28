# Signs the package for this computer only, installs it, cuts a pocket in it, checks where it keeps
# its files, runs Microsoft's own check and removes it. Needs an administrator. For CI.
param([Parameter(Mandatory)] [string] $Package)
$ErrorActionPreference = 'Stop'

$cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=BilldCAM Test' -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
Export-Certificate -Cert $cert -FilePath "$env:TEMP/billdcam-test.cer" | Out-Null
Import-Certificate "$env:TEMP/billdcam-test.cer" -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
$kit = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/10.*/x64/signtool.exe" | Sort-Object { [version] $_.Directory.Parent.Name } | Select-Object -Last 1
$signed = "$env:TEMP/billdcam-test.msix"
Copy-Item $Package $signed
& $kit.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $signed
if ($LASTEXITCODE) { throw 'signtool failed' }

Add-AppxPackage $signed
$app = Get-AppxPackage BilldCAM.Test
"Installed $($app.PackageFullName)"
node e2e-app/cut.mjs "shell:AppsFolder\$($app.PackageFamilyName)!BilldCAM"
if ($LASTEXITCODE) { throw 'The packaged program failed' }
# Windows keeps a packaged program's files apart and removes them with it.
$files = "$env:LOCALAPPDATA/Packages/$($app.PackageFamilyName)/LocalCache/Local"
Get-ChildItem $files -Recurse -Depth 1 | ForEach-Object FullName
if (-not (Test-Path "$files/com.billdcam.app")) { throw 'Not running as a package' }
Remove-AppxPackage $app.PackageFullName

$kitCheck = "${env:ProgramFiles(x86)}/Windows Kits/10/App Certification Kit/appcert.exe"
$report = Join-Path (Resolve-Path (Split-Path $Package)) 'certification.xml'
& $kitCheck reset
& $kitCheck test -appxpackagepath $signed -reportoutputpath $report
if (Test-Path $report) {
  $xml = [xml] (Get-Content $report -Raw)
  "Certification kit: $($xml.REPORT.OVERALL_RESULT)"
  $xml.SelectNodes('//TEST') | Where-Object { $_.RESULT.InnerText -ne 'PASS' } | ForEach-Object { "$($_.RESULT.InnerText) $($_.NAME): $(($_.MESSAGES.MESSAGE | ForEach-Object TEXT) -join ' | ')" }
} else { Write-Warning 'The certification kit wrote no report.' }
