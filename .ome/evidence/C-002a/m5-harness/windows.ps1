param(
  [Parameter(Mandatory)][ValidateSet('credential', 'stop-tree')][string]$Action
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

# The caller provides a fresh home and one file containing only the model reference.
$source = [IO.Path]::GetFullPath($env:M5_CREDENTIAL_SOURCE)
$destination = [IO.Path]::GetFullPath($env:M5_CREDENTIAL_DESTINATION)
$contents = [IO.File]::ReadAllText($source)
if ($contents -notmatch '(?m)^  OPENCODE_GO_API_KEY:' -or
    $contents -match '(?m)^  (?!OPENCODE_GO_API_KEY:)[^ #\r\n][^\r\n]*:') {
  throw 'Use a dedicated credential file with only OPENCODE_GO_API_KEY.'
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetOwner($user)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
$file = [IO.FileInfo]::new($destination)
$stream = [IO.FileSystemAclExtensions]::Create(
  $file, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl,
  [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl
)
try {
  $bytes = [Text.Encoding]::UTF8.GetBytes($contents)
  $stream.Write($bytes, 0, $bytes.Length)
} finally {
  $stream.Dispose()
}
