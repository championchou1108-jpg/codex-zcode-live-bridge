[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ZCodeExe,
  [ValidateRange(1, 65535)]
  [int]$Port = 9227,
  [ValidateNotNullOrEmpty()]
  [string]$ShortcutName = 'ZCode Bridge',
  [string]$ShortcutDirectory = [Environment]::GetFolderPath('DesktopDirectory')
)

$ErrorActionPreference = 'Stop'
$exe = Get-Item -LiteralPath $ZCodeExe
if ($exe.PSIsContainer -or $exe.Name -ne 'ZCode.exe') {
  throw 'Pass the path to the installed ZCode.exe.'
}
if ([string]::IsNullOrWhiteSpace($ShortcutName) -or
    $ShortcutName.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
    $ShortcutName.EndsWith('.') -or $ShortcutName.EndsWith(' ') -or
    $ShortcutName.EndsWith('.lnk', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Set ShortcutName to a file name without the .lnk extension.'
}
if (!(Test-Path -LiteralPath $ShortcutDirectory -PathType Container)) {
  throw 'The shortcut directory must already exist.'
}

$directory = (Get-Item -LiteralPath $ShortcutDirectory).FullName
$shortcutPath = Join-Path $directory ($ShortcutName + '.lnk')
$arguments = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=$Port"
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcutPath)
if (Test-Path -LiteralPath $shortcutPath) {
  if ($link.TargetPath -ne $exe.FullName -or $link.Arguments -cne $arguments) {
    throw 'An existing shortcut has a different target or arguments. Choose another name.'
  }
  $status = 'already-present'
} else {
  $link.TargetPath = $exe.FullName
  $link.Arguments = $arguments
  $link.WorkingDirectory = $exe.DirectoryName
  $link.IconLocation = "$($exe.FullName),0"
  $link.Description = "ZCode bridge (localhost:$Port). Quit any running ZCode before opening."
  $link.Save()
  $saved = $shell.CreateShortcut($shortcutPath)
  if ($saved.TargetPath -ne $exe.FullName -or $saved.Arguments -cne $arguments) {
    throw 'The saved shortcut did not match the requested target and arguments.'
  }
  $status = 'created'
}

[pscustomobject]@{ Status = $status; Shortcut = $shortcutPath; Port = $Port }
