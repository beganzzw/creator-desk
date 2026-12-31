#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$deskFolder = Split-Path -Parent $PSScriptRoot
$desktopFolder = [Environment]::GetFolderPath('DesktopDirectory')
$linkPath = Join-Path $desktopFolder '风筝.lnk'
$launcherPath = Join-Path $deskFolder '启动工作台.cmd'
$iconPath = Join-Path $deskFolder 'favicon.ico'
$shell = New-Object -ComObject WScript.Shell
foreach ($oldName in @('洞察.lnk', '自媒体工作台.lnk')) {
    $previousLink = Join-Path $desktopFolder $oldName
    if (!(Test-Path -LiteralPath $linkPath) -and (Test-Path -LiteralPath $previousLink)) {
        $previous = $shell.CreateShortcut($previousLink)
        if ($previous.TargetPath -eq $launcherPath -and $previous.Arguments -eq 'start --app') {
            Move-Item -LiteralPath $previousLink -Destination $linkPath
        }
    }
}
$link = $shell.CreateShortcut($linkPath)
if ((Test-Path -LiteralPath $linkPath) -and $link.TargetPath -ne $launcherPath) {
    throw "同名快捷方式已指向另一个程序：$linkPath"
}
$link.TargetPath = $launcherPath
$link.Arguments = 'start --app'
$link.WorkingDirectory = (Get-Location).Path
$link.IconLocation = "$iconPath,0"
$link.WindowStyle = 7
$link.Description = '启动或打开风筝'
$link.Save()
Write-Output $linkPath
