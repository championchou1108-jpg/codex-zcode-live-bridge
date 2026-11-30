$ErrorActionPreference = 'Stop'
$bridgeRoot = $PSScriptRoot
$nodePath = (Get-Command node -ErrorAction Stop).Source
$scriptPath = Join-Path $bridgeRoot 'src\codex_push_daemon.js'
$configPath = Join-Path $bridgeRoot 'push-routes.local.json'
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$port = [int]$config.port
if (-not $env:CODEX_APP_TOOLS_PIPE_PATH) {
  throw 'Run from an active Codex Desktop tool process; its app tools pipe must be inherited.'
}
$listener = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
if ($listener.Count -gt 1) { throw 'Unexpected multiple bridge listeners.' }
if ($listener.Count -eq 1) {
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener[0].OwningProcess)"
  if ($owner.CommandLine -notlike '*codex_push_daemon.js*') { throw 'Port is owned by another process.' }
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 5
  if ($health.running) {
    [pscustomobject]@{ status = 'already-running'; pid = $owner.ProcessId; routes = $health.routes }
    return
  }
  throw 'Existing bridge process is unhealthy; inspect it before restarting.'
}
$process = Start-Process -FilePath $nodePath -ArgumentList @($scriptPath) -WorkingDirectory $bridgeRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $bridgeRoot 'push-daemon.stdout.log') -RedirectStandardError (Join-Path $bridgeRoot 'push-daemon.stderr.log') -PassThru
for ($attempt = 0; $attempt -lt 20; $attempt++) {
  Start-Sleep -Milliseconds 250
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2
    if ($health.running) {
      [pscustomobject]@{ status = 'started'; pid = $process.Id; routes = $health.routes }
      return
    }
  } catch {}
}
throw "Bridge process $($process.Id) did not become healthy. Check push-daemon.stderr.log."
