# Even Orca (Windows) helper.  Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\windows\even-orca.ps1 <start|stop|restart|status|pair|doctor|build|test>
# 'start' runs the bridge hidden in the background (PID: run\bridge.pid, log: run\bridge.log).
param([Parameter(Position = 0)][string]$Command = 'status')
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
Set-Location $root
switch ($Command) {
  'start'   { node scripts/daemon.mjs start }
  'stop'    { node scripts/daemon.mjs stop }
  'restart' { node scripts/daemon.mjs restart }
  'status'  { node scripts/daemon.mjs status }
  'pair'    { node scripts/pair.mjs @args }
  'doctor'  { node scripts/doctor.mjs }
  'build'   { node scripts/build-app.mjs }
  'test'    { npm test }
  default   { Write-Host "unknown command: $Command (start|stop|restart|status|pair|doctor|build|test)"; exit 2 }
}
exit $LASTEXITCODE
