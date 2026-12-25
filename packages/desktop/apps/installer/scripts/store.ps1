# Builds the Microsoft Store package from the staged install folder:
#
#   pwsh apps/installer/scripts/store.ps1 -Stage <folder> -Out <file.msix> -Version 1.0.3 -Name <identity> -Publisher <CN=...>
#
# -Stage holds the app, `hittab-cli.exe` and the `HitTab Browser Engine` folder. The Store signs the package, so everything
# the app runs has to be inside it. -Name and -Publisher come from Partner Center, under Product identity.
param(
    [Parameter(Mandatory)] [string] $Stage,
    [Parameter(Mandatory)] [string] $Out,
    [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $Version,
    [Parameter(Mandatory)] [string] $Name,
    [Parameter(Mandatory)] [string] $Publisher,
    [string] $PublisherName = 'HitTab'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
foreach ($file in 'hittab-desktop.exe', 'hittab-cli.exe', 'HitTab Browser Engine/hittab-browser-engine.exe') {
    if (-not (Test-Path -LiteralPath (Join-Path $Stage $file))) { throw "missing $file" }
}

Add-Type -AssemblyName System.Drawing
$art = [Drawing.Image]::FromFile((Join-Path $root 'apps/desktop/assets/icon-prod/art-512.png'))
New-Item -ItemType Directory -Force (Join-Path $Stage 'store') | Out-Null
foreach ($icon in @('StoreLogo', 50), @('Square44x44Logo', 44), @('Square150x150Logo', 150), @('Square44x44Logo.targetsize-256_altform-unplated', 256)) {
    $image = New-Object Drawing.Bitmap $icon[1], $icon[1]
    $canvas = [Drawing.Graphics]::FromImage($image)
    $canvas.InterpolationMode = 'HighQualityBicubic'
    $canvas.DrawImage($art, 0, 0, $icon[1], $icon[1])
    $image.Save((Join-Path $Stage "store/$($icon[0]).png"))
    $canvas.Dispose(); $image.Dispose()
}
$art.Dispose()

$text = { param($value) [Security.SecurityElement]::Escape($value) }
$manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="$(& $text $Name)" Publisher="$(& $text $Publisher)" Version="$Version.0" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>HitTab</DisplayName>
    <PublisherDisplayName>$(& $text $PublisherName)</PublisherDisplayName>
    <Logo>store\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources><Resource Language="en-us" /></Resources>
  <Applications>
    <Application Id="HitTab" Executable="hittab-desktop.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="HitTab" Description="The open source coding tool that works with every AI"
        BackgroundColor="transparent" Square150x150Logo="store\Square150x150Logo.png" Square44x44Logo="store\Square44x44Logo.png" />
      <Extensions>
        <uap:Extension Category="windows.protocol"><uap:Protocol Name="hittab"><uap:DisplayName>HitTab</uap:DisplayName></uap:Protocol></uap:Extension>
      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient" />
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
[IO.File]::WriteAllText((Join-Path $Stage 'AppxManifest.xml'), $manifest)

$kit = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\makeappx.exe" | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $kit) { throw 'makeappx.exe not found; install the Windows SDK' }
& $kit.FullName pack /o /d $Stage /p $Out
if ($LASTEXITCODE -ne 0) { throw "makeappx ended with $LASTEXITCODE" }
