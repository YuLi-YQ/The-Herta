$ErrorActionPreference = 'Stop'

# Kept as the entry point for re-rendering the app icon. Since R195 the icon is
# a portrait tile, not the geometric mark this name refers to: render-icons.cjs
# scales build/icon.png (48 px and up) and build/icon-small-master.png (16-32 px)
# with Electron's own image scaler. Sources and authorisation: assets/ASSET_MANIFEST.md.
$taskGuiRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskElectron = Join-Path $taskGuiRoot 'node_modules/electron/dist/electron.exe'
& $taskElectron (Join-Path $PSScriptRoot 'render-icons.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Icon rendering failed.' }
Write-Output 'Rendered resources/herta-icon.png and build/icon.ico.'
