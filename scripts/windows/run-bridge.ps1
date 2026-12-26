# Runs the bridge in the foreground and appends output to run\bridge.log.
# Intended as the action of a Windows Task Scheduler "At log on" task (see docs/WINDOWS.md); it is NOT registered automatically.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
Set-Location $root
New-Item -ItemType Directory -Force -Path run | Out-Null
# Wait for Tailscale to come up after logon (up to ~60 s) so the bridge can bind to the Tailscale IP
for ($i = 0; $i -lt 30; $i++) {
  $ip = (& tailscale ip -4 2>$null)
  if ($ip) { break }
  Start-Sleep -Seconds 2
}
node bridge/server.mjs *>> run/bridge.log
