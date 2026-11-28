$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$api = $null
try {
    $api = Start-Process -FilePath 'python' `
        -ArgumentList '-m uvicorn backend.main:app --host 127.0.0.1 --port 8000' `
        -WorkingDirectory $root -PassThru -NoNewWindow
    Push-Location (Join-Path $root 'frontend')
    npm run dev
}
finally {
    if ((Get-Location).Path -ne $root) {
        Pop-Location
    }
    if ($null -ne $api -and -not $api.HasExited) {
        Stop-Process -Id $api.Id
    }
    Pop-Location
}
