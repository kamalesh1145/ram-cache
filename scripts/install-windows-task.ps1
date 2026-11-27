# RAM extension - one-time setup on Windows (run elevated; the extension starts it with a UAC prompt).
# 1. Copies clear-standby.ps1 to %ProgramData%\RAM, writable only by Administrators/SYSTEM, so the
#    script that runs with highest privileges cannot be changed by a normal user.
# 2. Registers the scheduled task "\RAM\Clear Standby Cache" for the given user with RunLevel Highest.
#    The user can then start it with `schtasks /Run` without a UAC prompt.
# Undo: schtasks /Delete /TN "\RAM\Clear Standby Cache" /F ; Remove-Item "$env:ProgramData\RAM" -Recurse
param(
    [Parameter(Mandatory = $true)][string]$User,
    [Parameter(Mandatory = $true)][string]$ScriptPath
)
$ErrorActionPreference = 'Stop'
try {
    $dir = Join-Path $env:ProgramData 'RAM'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    & icacls $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    $dest = Join-Path $dir 'clear-standby.ps1'
    Copy-Item -LiteralPath $ScriptPath -Destination $dest -Force

    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $dest)
    $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName 'Clear Standby Cache' -TaskPath '\RAM\' -Action $action -Principal $principal -Settings $settings -Force | Out-Null
    Write-Host 'RAM: cache clearing is set up.'
} catch {
    Write-Host ('RAM setup failed: ' + $_.Exception.Message)
    Start-Sleep -Seconds 8
    exit 1
}
