param(
  [Parameter(Mandatory)][ValidateSet('stop-tree')][string]$Action
)

$ErrorActionPreference = 'Stop'
if ($Action -eq 'stop-tree') {
  $ownedPid = [int]$env:M5_OWNED_PID
  if (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue) {
    & taskkill.exe /PID $ownedPid /T /F | Out-Null
    if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)) {
      throw 'Could not stop the owned process tree.'
    }
  }
  exit 0
}
