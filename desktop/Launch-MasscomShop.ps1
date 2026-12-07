$ErrorActionPreference = 'Stop'
$address = 'http://localhost:35071'
$data = Join-Path $env:LOCALAPPDATA 'MasscomShop\data'
$runtime = Join-Path $PSScriptRoot 'node.exe'
$server = Join-Path $PSScriptRoot 'desktop\server.mjs'
function Test-Shop {
  try { return (Invoke-WebRequest "$address/__masscom_shop_local" -UseBasicParsing -TimeoutSec 1).Content -eq 'masscom-shop-offline' }
  catch { return $false }
}
try {
  if (-not (Test-Shop)) {
    New-Item -ItemType Directory -Force -Path $data | Out-Null
    if (-not (Test-Path (Join-Path $data 'initialized'))) {
      Write-Host 'Choose an admin password for Masscom Shop Offline (8 to 20 characters).'
      $secure = Read-Host 'Offline admin password' -AsSecureString
      $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
      try { $env:SHOP_LOCAL_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
      finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
      if ($env:SHOP_LOCAL_PASSWORD.Length -lt 8 -or $env:SHOP_LOCAL_PASSWORD.Length -gt 20) { throw 'Password must contain 8 to 20 characters.' }
    }
    try {
      Start-Process -FilePath $runtime -ArgumentList ('"{0}"' -f $server) -WindowStyle Hidden -RedirectStandardError (Join-Path $data 'server-error.log') -RedirectStandardOutput (Join-Path $data 'server.log')
    } finally { Remove-Item Env:SHOP_LOCAL_PASSWORD -ErrorAction SilentlyContinue }
    for ($attempt=0; $attempt -lt 24; $attempt++) {
      if (Test-Shop) { break }
      Start-Sleep -Milliseconds 250
    }
    if (-not (Test-Shop)) { throw "Shop could not start. See $data\server-error.log" }
  }
  Start-Process "$address/#dashboard"
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
