param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$address = 'http://127.0.0.1:35071'
$data = if ($env:SHOP_DATA_DIR) { $env:SHOP_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'MasscomShop\data' }
$runtime = Join-Path $PSScriptRoot 'node.exe'
$server = Join-Path $PSScriptRoot 'desktop\server.mjs'
function Test-Shop {
  try {
    $request = [System.Net.WebRequest]::Create("$address/__masscom_shop_local")
    $request.Proxy = $null
    $request.Timeout = 1000
    $response = $request.GetResponse()
    try {
      $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
      try { return $reader.ReadToEnd().Trim() -eq 'masscom-shop-offline' }
      finally { $reader.Dispose() }
    } finally { $response.Dispose() }
  } catch { return $false }
}
try {
  if (-not (Test-Shop)) {
    New-Item -ItemType Directory -Force -Path $data | Out-Null
    if (-not (Test-Path -LiteralPath $runtime) -or -not (Test-Path -LiteralPath $server)) {
      throw 'The offline runtime is missing. Reinstall Masscom Shop Offline.'
    }
    if (-not (Test-Path (Join-Path $data 'initialized')) -and -not $env:SHOP_LOCAL_PASSWORD) {
      Write-Host 'Choose an admin password for Masscom Shop Offline (8 to 20 characters).'
      $secure = Read-Host 'Offline admin password' -AsSecureString
      $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
      try { $env:SHOP_LOCAL_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
      finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
      if ($env:SHOP_LOCAL_PASSWORD.Length -lt 8 -or $env:SHOP_LOCAL_PASSWORD.Length -gt 20) { throw 'Password must contain 8 to 20 characters.' }
    }
    try {
      $process = Start-Process -PassThru -FilePath $runtime -ArgumentList ('--use-system-ca "{0}"' -f $server) -WindowStyle Hidden -RedirectStandardError (Join-Path $data 'server-error.log') -RedirectStandardOutput (Join-Path $data 'server.log')
    } finally { Remove-Item Env:SHOP_LOCAL_PASSWORD -ErrorAction SilentlyContinue }
    for ($attempt=0; $attempt -lt 40; $attempt++) {
      if ((Test-Shop) -or $process.HasExited) { break }
      Start-Sleep -Milliseconds 250
    }
    if (-not (Test-Shop)) {
      $log = Join-Path $data 'server-error.log'
      $details = if (Test-Path -LiteralPath $log) { (Get-Content -LiteralPath $log -Tail 12) -join [Environment]::NewLine } else { '' }
      if ($process.HasExited) { throw "Shop exited with code $($process.ExitCode). $details" }
      throw "Shop did not answer at $address. Process ID: $($process.Id). $details"
    }
  }
  if ($NoBrowser) { Write-Output 'masscom-shop-offline'; return }
  Start-Process "$address/#dashboard"
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  if (-not $NoBrowser) { Read-Host 'Press Enter to close' }
  exit 1
}
