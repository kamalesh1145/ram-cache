# RAM extension - empties the Windows standby list (the file cache Task Manager shows as "Cached").
# Runs from the scheduled task "\RAM\Clear Standby Cache" with highest privileges.
# Running programs keep all their memory; Windows only re-reads some files from disk afterwards.
# Writes the outcome to %LOCALAPPDATA%\RAM\last-clear.json so the extension can report it.
$ErrorActionPreference = 'Stop'
$resultDir = Join-Path $env:LOCALAPPDATA 'RAM'
New-Item -ItemType Directory -Force -Path $resultDir | Out-Null
$resultFile = Join-Path $resultDir 'last-clear.json'
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RamExtStandby {
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct TokPriv1Luid { public int Count; public long Luid; public int Attr; }
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LookupPrivilegeValue(string host, string name, ref long luid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TokPriv1Luid newState, int len, IntPtr prev, IntPtr retLen);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")]
    static extern int NtSetSystemInformation(int infoClass, ref int info, int length);

    const int TOKEN_ADJUST_PRIVILEGES = 0x20, TOKEN_QUERY = 0x8, SE_PRIVILEGE_ENABLED = 2;
    const int SystemMemoryListInformation = 80, MemoryPurgeStandbyList = 4;

    public static int Purge() {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, out token)) return -1;
        try {
            TokPriv1Luid tp; tp.Count = 1; tp.Luid = 0; tp.Attr = SE_PRIVILEGE_ENABLED;
            if (!LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", ref tp.Luid)) return -2;
            if (!AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero)) return -3;
            if (Marshal.GetLastWin32Error() != 0) return -4; // ERROR_NOT_ALL_ASSIGNED: not elevated
        } finally { CloseHandle(token); }
        int command = MemoryPurgeStandbyList;
        return NtSetSystemInformation(SystemMemoryListInformation, ref command, sizeof(int));
    }
}
"@
    $before = (Get-CimInstance Win32_PerfRawData_PerfOS_Memory)
    $code = [RamExtStandby]::Purge()
    $after = (Get-CimInstance Win32_PerfRawData_PerfOS_Memory)
    $standby = { param($m) [int64]$m.StandbyCacheCoreBytes + [int64]$m.StandbyCacheNormalPriorityBytes + [int64]$m.StandbyCacheReserveBytes }
    $freed = (& $standby $before) - (& $standby $after)
    if ($code -eq 0) {
        $result = @{ ok = $true; message = ('standby list emptied ({0:N1} GB)' -f ($freed / 1GB)); freed = $freed }
    } else {
        $result = @{ ok = $false; message = ('NtSetSystemInformation failed: {0} (needs administrator)' -f $code) }
    }
} catch {
    $result = @{ ok = $false; message = $_.Exception.Message }
}
$result.time = (Get-Date).ToString('o')
$result | ConvertTo-Json -Compress | Set-Content -Path $resultFile -Encoding UTF8
