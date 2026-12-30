# =====================================================================================
# MINERVA STUDY LOCK (Windows) - institute PCs: during study hours only Safe Exam Browser with the
# allowed websites; outside them the PC is normal. Settings live on the website (Admin -> IT Security),
# so a change there reaches every PC within about a minute: this PC is set up only once.
#
#   -Install -PresetCmd <file>  (admin, once per PC)  the setup file downloaded from IT Security
#                       carries the branch and its PC key. Every sign-in starts a hidden checker.
#   -Run      (every signed-in user, hidden) asks the website every minute:
#                       lock time      -> opens Safe Exam Browser with the branch settings
#                                         (fetched fresh from the website each time) and keeps it open
#                       not lock time  -> closes the Safe Exam Browser that this lock opened
#                       2 minutes before a lock: a notice to save work
#                       SEB closed during a lock: a red screen; it reopens SEB, unless the quit
#                       password is typed (then this PC stays open until the end of this lock)
#                       a Safe Exam Browser started with OTHER settings (e.g. made in the SEB Configuration
#                       Tool): closed in study hours, and the branch's own settings open instead
#                       no internet in study hours: the PC stays blocked (last timings seen) until the quit password
#                       time: the website's clock + Windows' running counter (the PC's date / time is not used)
#                       an exam lock (Minerva exam guard) running its exam on this PC: this lock does nothing
#                       switch-off ON (website): when the day's last study hours end, a PC that was on before
#                       then switches itself off (1-minute notice; the quit password keeps it on today).
#                       A PC switched on after the study hours stays on.
#                       websites / quit password changed on the website: the study browser restarts with the
#                       new settings within a minute (not only at the next lock)
#                       EXAM MODE (website: IT Security -> Online exam in the lab): while an online exam of a
#                       section seated in this PC's room runs (Exam Manager timings + extra minutes), the exam
#                       browser opens instead: our student login (with this PC's lab token) and the exam
#                       websites only. It reopens after a restart / power cut / closing (with a warning sound),
#                       the PC never switches itself off during the exam, and it ends by itself.
#   -System   (SYSTEM, every 15 minutes and at start, hidden):
#                       updates this program from the website (only a newer, complete script; at most every
#                       6 hours), and switches off a PC that nobody is signed in to after the study hours
#   Nothing is logged; the only files written are the last timings seen (this user's own folder) and the
#   SYSTEM task's small state file (program folder, only Administrators / SYSTEM may change it).
#   -Remove   (admin)   undo: tasks + files
# =====================================================================================
param([switch]$Install, [switch]$Run, [switch]$Remove, [switch]$System, [string]$PresetCmd)

# raise by 1 with every change: installed PCs update themselves to a higher number (also in minerva-study-lock.version)
$ScriptVersion = 12
$TaskLayout = 2                 # raise when the scheduled tasks change: the SYSTEM task registers them again
$SiteUrl = 'https://minervaacademy.web.app'

$Dir = Join-Path $env:ProgramData 'MinervaStudyLock'
$Cfg = Join-Path $Dir 'lock.json'
$TaskName = 'MinervaStudyLock'
$SysTask = 'MinervaStudyLockSystem'
$SysState = Join-Path $Dir 'system.json'
$ExamGuardCfg = Join-Path $env:ProgramData 'MinervaExamGuard\guard.json'
$SebNames = 'SafeExamBrowser', 'SafeExamBrowser.Client'
# SEB's Windows service (it locks Ctrl+Alt+Del during a session). When SEB is closed by force at the
# end of a lock, the service still thinks that session is running and REFUSES the next one
# ("SEB failed to start a new session"). So this lock restarts the service (which ends the old session
# cleanly) after closing SEB and before opening it. The setup lets signed-in users start/stop only
# this one service (nothing else), because the checker runs as the student.
$SebSvc = 'SafeExamBrowser'
$SvcAce = '(A;;RPWPLCLORC;;;BU)'
function Set-SebServiceAccess([bool]$allow) {
    try {
        $sd = (& sc.exe sdshow $SebSvc | Out-String).Trim()
        if (-not $sd -or $sd -notmatch '^D:') { return }
        $new = $sd.Replace($SvcAce, '')
        if ($allow) { $i = $new.IndexOf('S:'); if ($i -ge 0) { $new = $new.Substring(0, $i) + $SvcAce + $new.Substring($i) } else { $new += $SvcAce } }
        if ($new -ne $sd) { & sc.exe sdset $SebSvc $new | Out-Null }
    } catch { }
}
# SEB shows itself on its OWN Windows desktop and switches back to the normal one only when it quits
# normally. Closed by force, the screen stays on SEB's empty desktop and the PC looks frozen. So after
# closing SEB this switches the screen back to the normal desktop ("Default") itself.
# SEB's browser part (SafeExamBrowser.Client) and how many of its windows are open
function Get-SebWindows {
    try {
        if (-not ('MinervaWin' -as [type])) {
            Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class MinervaWin {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    public static int Count(int[] pids) {
        int n = 0;
        EnumWindows((h, l) => {
            if (IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero && GetWindowTextLength(h) > 0) {
                uint p; GetWindowThreadProcessId(h, out p); if (Array.IndexOf(pids, (int)p) >= 0) n++;
            }
            return true;
        }, IntPtr.Zero);
        return n;
    }
}
'@
        }
        $ids = @(Get-Process -Name 'SafeExamBrowser.Client' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
        if (-not $ids.Count) { return -1 }                    # the browser part is not running
        return [MinervaWin]::Count([int[]]$ids)
    } catch { return 0 }                                      # cannot count: never restart because of this
}

function Restore-Desktop {
    try {
        if (-not ('MinervaDesk' -as [type])) {
            Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class MinervaDesk {
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SwitchDesktop(IntPtr h);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool CloseDesktop(IntPtr h);
}
'@
        }
        $h = [MinervaDesk]::OpenDesktop('Default', 0, $false, 0x0100)   # DESKTOP_SWITCHDESKTOP
        if ($h -ne [IntPtr]::Zero) { [void][MinervaDesk]::SwitchDesktop($h); [void][MinervaDesk]::CloseDesktop($h) }
    } catch { }
}
# SEB runs on the normal desktop and hides the taskbar (Windows Explorer) while it runs. Closed by force,
# it cannot bring the taskbar back: this starts it again for this signed-in user when SEB is not running.
function Start-ExplorerIfMissing {
    try {
        if (Get-Process -Name $SebNames -ErrorAction SilentlyContinue) { return }
        $sid = (Get-Process -Id $PID).SessionId
        if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid })) { Start-Process explorer.exe }
    } catch { }
}
function Reset-SebService {
    try { $s = Get-Service -Name $SebSvc -ErrorAction Stop } catch { return }   # SEB without its service: nothing to do
    try {
        if ($s.Status -ne 'Stopped') { $s.Stop(); $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }
    } catch { }
    try {
        $s.Refresh()
        if ($s.Status -ne 'Running') { $s.Start(); $s.WaitForStatus('Running', [TimeSpan]::FromSeconds(20)) }
        Start-Sleep -Seconds 2
    } catch { }
}

function Find-Seb {
    $c = @("$env:ProgramFiles\SafeExamBrowser\Application\SafeExamBrowser.exe")
    if (${env:ProgramFiles(x86)}) { $c += "${env:ProgramFiles(x86)}\SafeExamBrowser\Application\SafeExamBrowser.exe" }
    foreach ($p in $c) { if (Test-Path $p) { return $p } }
    return $null
}
function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Get-Sha256Hex([string]$s) {
    $sha = [Security.Cryptography.SHA256]::Create()
    return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)))).Replace('-', '').ToLowerInvariant()
}
function Get-State($c, [string]$extra = '') {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    # the PC's name: the website finds this PC's room for the exam mode
    $u = ('{0}?b={1}&k={2}&pc={3}' -f $c.url, [uri]::EscapeDataString($c.branch), [uri]::EscapeDataString($c.key), [uri]::EscapeDataString($env:COMPUTERNAME)) + $extra
    # 1) straight to the website, ignoring the Windows proxy setting: a student can change that setting
    #    without admin rights so that only our website fails ("offline" = no study browser). Only a real
    #    network problem can stop this direct call.
    # 2) only if that fails: through the PC's proxy setting (for a network that really needs a proxy).
    foreach ($direct in @($true, $false)) {
        try {
            $req = [Net.HttpWebRequest]::Create($u)
            if ($direct) { $req.Proxy = New-Object Net.WebProxy }
            $req.Method = 'GET'; $req.Timeout = 10000; $req.ReadWriteTimeout = 10000
            $resp = $req.GetResponse()
            try { $txt = (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd() } finally { $resp.Close() }
            $r = $txt | ConvertFrom-Json
            if ($r -and $r.ok) { return $r }
        } catch { }
    }
    return $null
}
$Epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
function Get-NowMs { return [int64](([DateTime]::UtcNow - $Epoch).TotalMilliseconds) }   # the PC clock (only before the first answer)
# Windows' "milliseconds since start" counter: changing the PC's date / time does not move it. It is 32-bit and wraps
# every 49.7 days; only differences of minutes are used, so the wrap is simply added back.
function Get-Tick { return [int64][Environment]::TickCount }
function Get-TickSince([int64]$t0) { $d = (Get-Tick) - $t0; if ($d -lt 0) { $d += 4294967296 }; return $d }
# the Minerva exam guard's end time (ms), or 0. Trusted only when the guard's setup wrote it: only Administrators /
# SYSTEM may change the file (a file a student makes, or changes, does not count).
function Get-ExamGuardEnd {
    try {
        if (-not (Test-Path $ExamGuardCfg)) { return 0 }
        $writeBits = 0x2 -bor 0x4 -bor 0x40000 -bor 0x80000 -bor 0x10000000 -bor 0x40000000   # write / append / permissions / owner / generic all / generic write
        foreach ($r in (Get-Acl $ExamGuardCfg).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($r.AccessControlType -ne 'Allow') { continue }
            if ((([int64]$r.FileSystemRights) -band $writeBits) -eq 0) { continue }
            if (@('S-1-5-32-544', 'S-1-5-18') -notcontains $r.IdentityReference.Value) { return 0 }
        }
        $g = Get-Content $ExamGuardCfg -Raw | ConvertFrom-Json
        return [DateTimeOffset]::Parse([string]$g.end, [Globalization.CultureInfo]::InvariantCulture).ToUnixTimeMilliseconds()
    } catch { return 0 }
}
function Format-Ist([int64]$ms) { return $Epoch.AddMilliseconds($ms).AddHours(5.5).ToString('HH:mm') }
function Invoke-Shutdown {
    try { & shutdown.exe /s /f /t 0 } catch { }
    Start-Sleep -Seconds 20
    try { Stop-Computer -Force } catch { }
}
# a text file from the website (straight first, then through the PC's proxy setting), or $null
function Get-WebText([string]$u) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    foreach ($direct in @($true, $false)) {
        try {
            $req = [Net.HttpWebRequest]::Create($u)
            if ($direct) { $req.Proxy = New-Object Net.WebProxy }
            $req.Method = 'GET'; $req.Timeout = 20000; $req.ReadWriteTimeout = 20000
            $resp = $req.GetResponse()
            try { if ([int]$resp.StatusCode -eq 200) { return (New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8)).ReadToEnd() } } finally { $resp.Close() }
        } catch { }
    }
    return $null
}
# a newer program from this institute's own website replaces the installed one (SYSTEM only). Taken only when
# it is a higher version, complete (its last line arrived) and free of syntax errors.
function Update-Self {
    $t = [DateTime]::UtcNow.Ticks
    $v = Get-WebText "$SiteUrl/it-security/minerva-study-lock.version?t=$t"
    if (-not $v -or $v.Trim() -notmatch '^\d{1,6}$' -or [int]$v.Trim() -le $ScriptVersion) { return }
    $txt = Get-WebText "$SiteUrl/it-security/minerva-study-lock.ps1?t=$t"
    if (-not $txt) { return }
    $m = [regex]::Match($txt, '(?m)^\$ScriptVersion = (\d+)\s*$')
    if (-not $m.Success -or [int]$m.Groups[1].Value -le $ScriptVersion) { return }
    if (-not $txt.StartsWith('# ====') -or $txt -notmatch '(?m)^# MINERVA STUDY LOCK \(Windows\)' -or $txt.TrimEnd() -notmatch '##END-OF-SCRIPT$') { return }
    $tk = $null; $er = $null
    [void][Management.Automation.Language.Parser]::ParseInput($txt, [ref]$tk, [ref]$er)
    if ($er -and $er.Count) { return }
    try {
        $tmp = Join-Path $Dir 'update.tmp'
        [IO.File]::WriteAllText($tmp, $txt, (New-Object Text.UTF8Encoding $true))
        Move-Item -Path $tmp -Destination (Join-Path $Dir 'minerva-study-lock.ps1') -Force
    } catch { }
}
function Read-SysState {
    $o = $null
    try { if (Test-Path $SysState) { $o = Get-Content $SysState -Raw | ConvertFrom-Json } } catch { }
    $d = [ordered]@{ layout = 0; checkedAt = 0; lastRun = 0; dayFor = ''; dayEnd = 0; shutdown = $false }
    if ($o) { foreach ($k in @($d.Keys)) { if ($null -ne $o.$k) { $d[$k] = $o.$k } } }
    return [pscustomobject]$d
}
function Save-SysState($o) { try { [IO.File]::WriteAllText($SysState, ($o | ConvertTo-Json -Compress)) } catch { } }
# the two scheduled tasks: the hidden checker for every signed-in user, and the SYSTEM task (update + switch-off)
function Register-LockTasks {
    $script = Join-Path $Dir 'minerva-study-lock.ps1'
    $vbs = Join-Path $Dir 'run-hidden.vbs'
    $psCmd = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$script"" -Run"
    Set-Content -Path $vbs -Encoding ASCII -Value ('CreateObject("WScript.Shell").Run "' + $psCmd.Replace('"', '""') + '", 0, False')
    $act = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //NoLogo `"$vbs`""
    # every sign-in, and every minute (starts the checker again if it was stopped)
    $tLogon = New-ScheduledTaskTrigger -AtLogOn
    $tEvery = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(10) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $usersGroup = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value   # "Users" in any language
    $prin = New-ScheduledTaskPrincipal -GroupId $usersGroup -RunLevel Limited
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
    Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger $tLogon, $tEvery -Principal $prin -Settings $set -Force | Out-Null

    $sysAct = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -System"
    $sStart = New-ScheduledTaskTrigger -AtStartup
    $sEvery = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
    $sysName = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18').Translate([Security.Principal.NTAccount]).Value    # SYSTEM in any language
    $sPrin = New-ScheduledTaskPrincipal -UserId $sysName -LogonType ServiceAccount -RunLevel Highest
    $sSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
    Register-ScheduledTask -TaskName $SysTask -Action $sysAct -Trigger $sStart, $sEvery -Principal $sPrin -Settings $sSet -Force | Out-Null
}
# the lock periods of today (India time) from the last timings seen: used only when the website cannot be reached
function Get-OfflineUntil($s, [int64]$nowMs) {
    if (-not $s -or -not $s.enabled) { return 0 }
    $ist = $Epoch.AddMilliseconds($nowMs).AddHours(5.5)     # the trusted time, not the PC clock
    $date = $ist.ToString('yyyy-MM-dd'); $wd = [int]$ist.DayOfWeek
    if (@($s.skip) -contains $date) { return 0 }
    $day0 = [int64](($ist.Date - $Epoch).TotalMilliseconds) - [int64](5.5 * 3600000)
    $per = @()
    foreach ($w in @($s.windows)) {
        if (-not $w) { continue }
        if (@($w.days) -notcontains $wd) { continue }
        if ($w.from -and $date -lt $w.from) { continue }
        if ($w.to -and $date -gt $w.to) { continue }
        $per += , @($w.start, $w.end)
    }
    foreach ($x in @($s.extra)) { if ($x -and $x.date -eq $date) { $per += , @($x.start, $x.end) } }
    foreach ($p in $per) {
        $a = $day0 + ([int]$p[0].Substring(0, 2) * 60 + [int]$p[0].Substring(3, 2)) * 60000
        $b = $day0 + ([int]$p[1].Substring(0, 2) * 60 + [int]$p[1].Substring(3, 2)) * 60000
        if ($nowMs -ge $a -and $nowMs -lt $b) { return $b }
    }
    return 0
}

# ------------------------------------------------------------------ REMOVE
function Invoke-Remove {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $SysTask -Confirm:$false -ErrorAction SilentlyContinue
    Set-SebServiceAccess $false
    try {
        Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
            Where-Object { ($_.CommandLine -like '*minerva-study-lock.ps1*-Run*' -or $_.CommandLine -like '*minerva-study-lock.ps1*-System*') -and $_.ProcessId -ne $PID } |
            ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate | Out-Null }
    } catch { }
    if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue }
}
if ($Remove) {
    if (-not (Test-Admin)) { Write-Host '  Run the remove file as administrator (it asks by itself).' -ForegroundColor Red; exit 1 }
    Invoke-Remove
    Write-Host ''
    Write-Host '  Study lock removed from this PC. It works normally now.' -ForegroundColor Green
    Write-Host '  (If Safe Exam Browser is open right now, close it with the quit password.)'
    exit 0
}

# ------------------------------------------------------------------ INSTALL
if ($Install) {
    if (-not (Test-Admin)) { Write-Host '  Run the setup file as administrator (it asks by itself).' -ForegroundColor Red; exit 1 }
    Write-Host ''
    Write-Host '  MINERVA STUDY LOCK - PC setup' -ForegroundColor Cyan
    Write-Host '  In study hours this PC opens only the allowed websites. The timings come from the website.'
    Write-Host ''
    $preset = $null
    try {
        $m = [regex]::Match([IO.File]::ReadAllText($PresetCmd), '::SL-PRESET ([A-Za-z0-9+/=]+)')
        $preset = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($m.Groups[1].Value)) | ConvertFrom-Json
    } catch { }
    if (-not $preset -or -not $preset.url -or -not $preset.branch -or -not $preset.key) {
        Write-Host '  This setup file is damaged. Download it again from Admin -> IT Security.' -ForegroundColor Red; exit 1
    }
    if (-not (Find-Seb)) {
        Write-Host '  Safe Exam Browser is not installed on this PC.' -ForegroundColor Red
        Write-Host '  Opening the download page: install it, then open this setup file again.' -ForegroundColor Yellow
        try { Start-Process 'https://safeexambrowser.org/download_en.html' } catch { }
        exit 1
    }
    $c = [pscustomobject]@{ url = [string]$preset.url; branch = [string]$preset.branch; key = [string]$preset.key }
    $st = Get-State $c
    if (-not $st) {
        Write-Host '  Could not reach the website with this file (no internet, or the PC key was changed).' -ForegroundColor Red
        Write-Host '  Check the internet; if it works, download a new setup file from Admin -> IT Security.' -ForegroundColor Yellow
        exit 1
    }

    Invoke-Remove      # an older setup
    New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    Copy-Item -Path $PSCommandPath -Destination (Join-Path $Dir 'minerva-study-lock.ps1') -Force
    $c | Add-Member -NotePropertyName installedAt -NotePropertyValue ((Get-Date).ToString('o'))
    $c | ConvertTo-Json | Set-Content -Path $Cfg -Encoding UTF8
    # students may read and run, not change: Administrators + SYSTEM full, Users read
    icacls $Dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

    Register-LockTasks
    $ss = Read-SysState; $ss.layout = $TaskLayout; $ss.checkedAt = [int64](([DateTime]::UtcNow - $Epoch).TotalMilliseconds); Save-SysState $ss
    Set-SebServiceAccess $true
    if (-not (Get-Process -Name $SebNames -ErrorAction SilentlyContinue)) { Reset-SebService }   # clears an old stuck session
    try { Start-ScheduledTask -TaskName $TaskName } catch { }

    Write-Host ''
    Write-Host ("  Study lock is set up on this PC (branch {0})." -f $c.branch) -ForegroundColor Green
    if (-not $st.enabled) { Write-Host '  The lock system is OFF on the website right now: the PC works normally until it is switched ON.' }
    elseif ($st.active) { Write-Host ("  Study hours now: Safe Exam Browser opens in a few seconds (until {0})." -f (Format-Ist $st.until)) }
    elseif ($st.next) { Write-Host ("  Next study hours start at {0}." -f (Format-Ist $st.next)) }
    Write-Host '  Change timings / websites / quit password on the website: this PC follows within a minute.'
    Write-Host '  Later versions of this program reach this PC by themselves (no need to set it up again).'
    exit 0
}

# ------------------------------------------------------------------ SYSTEM (every 15 minutes, hidden)
if ($System) {
    if (-not (Test-Path $Cfg)) { exit 0 }
    $c = Get-Content $Cfg -Raw | ConvertFrom-Json
    $ss = Read-SysState
    $pcNow = [int64](([DateTime]::UtcNow - $Epoch).TotalMilliseconds)
    # 1) the tasks of a newer layout (after an update), and an update at most every hour
    if ([int]$ss.layout -ne $TaskLayout) { try { Register-LockTasks; $ss.layout = $TaskLayout } catch { } }
    if ($pcNow - [int64]$ss.checkedAt -ge 3600000 -or $pcNow -lt [int64]$ss.checkedAt) {
        $ss.checkedAt = $pcNow; Save-SysState $ss
        Update-Self
    }
    # 2) switch-off for a PC nobody is signed in to (a signed-in user's checker does it with a countdown).
    #    Only a PC that has been on without a break since before the end of today's study hours: a gap
    #    of more than 40 minutes between these runs means it was off or asleep (then it was switched on
    #    again later, and stays on).
    $istDay = [DateTime]::UtcNow.AddHours(5.5).ToString('yyyy-MM-dd')
    $gap = $pcNow - [int64]$ss.lastRun
    if ($gap -lt 0 -or $gap -gt 40 * 60000 -or $ss.dayFor -ne $istDay) {
        # just switched on / woke up / a new day: today's end time, but only while it is still ahead
        $ss.dayFor = $istDay; $ss.dayEnd = 0; $ss.shutdown = $false
        $r = Get-State $c
        if ($r -and $r.shutdown -and [int64]$r.dayEnd -gt [int64]$r.serverTime) { $ss.dayEnd = [int64]$r.dayEnd; $ss.shutdown = $true }
    }
    $ss.lastRun = $pcNow
    if ($ss.shutdown -and [int64]$ss.dayEnd -gt 0 -and $pcNow -ge [int64]$ss.dayEnd + 60000) {
        $user = $null
        try { $user = (Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).UserName } catch { $user = 'unknown' }
        if (-not $user) {
            # ask once more (timings / switch may have changed today), then switch off
            $r = Get-State $c
            if ($r -and $r.shutdown -and [int64]$r.dayEnd -gt 0 -and [int64]$r.serverTime -ge [int64]$r.dayEnd + 60000) {
                $ss.shutdown = $false; Save-SysState $ss
                Invoke-Shutdown
                exit 0
            }
            if ($r -and -not $r.shutdown) { $ss.shutdown = $false }
            elseif ($r -and [int64]$r.dayEnd -gt [int64]$r.serverTime) { $ss.dayEnd = [int64]$r.dayEnd }
        }
        if ($pcNow -ge [int64]$ss.dayEnd + 12 * 3600000) { $ss.shutdown = $false }
    }
    Save-SysState $ss
    exit 0
}

# ------------------------------------------------------------------ RUN (each signed-in user, hidden)
if ($Run) {
    if (-not (Test-Path $Cfg)) { exit 0 }
    $c = Get-Content $Cfg -Raw | ConvertFrom-Json
    $created = $false
    $mutex = New-Object Threading.Mutex($true, 'Local\MinervaStudyLock', [ref]$created)
    if (-not $created) { exit 0 }                        # already running in this session
    $sebExe = Find-Seb                     # looked up again every minute (a missing SEB blocks the PC in study hours)
    $alertAt = [datetime]::MinValue

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing

    # a small notice in the corner that closes by itself
    function Show-Notice([string]$text, [int]$seconds) {
        $f = New-Object Windows.Forms.Form
        $f.FormBorderStyle = 'FixedToolWindow'; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.Text = 'Minerva study hours'
        $f.Width = 460; $f.Height = 170; $f.StartPosition = 'Manual'
        $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $f.Left = $wa.Right - $f.Width - 20; $f.Top = $wa.Bottom - $f.Height - 20
        $l = New-Object Windows.Forms.Label
        $l.Dock = 'Fill'; $l.TextAlign = 'MiddleCenter'; $l.Font = New-Object Drawing.Font('Segoe UI', 12, [Drawing.FontStyle]::Bold); $l.Text = $text
        $f.Controls.Add($l)
        $t = New-Object Windows.Forms.Timer; $t.Interval = $seconds * 1000; $t.Add_Tick({ $t.Stop(); $f.Close() })
        $f.Add_Shown({ $t.Start() })
        [void]$f.ShowDialog(); $f.Dispose()
    }
    # full-screen cover while SEB (re)opens; returns $true when the quit password was typed
    # $doneWhen: closes the cover early once it returns $true (SEB's window is up)
    function Show-Cover([int]$seconds, [string]$untilText, [string]$quitHash, [string]$msg = '', [scriptblock]$doneWhen = $null) {
        $script:paused = $false
        $f = New-Object Windows.Forms.Form
        $f.FormBorderStyle = 'None'; $f.WindowState = 'Maximized'; $f.TopMost = $true; $f.ShowInTaskbar = $false
        $f.BackColor = [Drawing.Color]::FromArgb(30, 27, 75)
        $lbl = New-Object Windows.Forms.Label
        $lbl.Dock = 'Top'; $lbl.Height = 260; $lbl.ForeColor = [Drawing.Color]::White; $lbl.TextAlign = 'MiddleCenter'
        $lbl.Font = New-Object Drawing.Font('Segoe UI', 24, [Drawing.FontStyle]::Bold)
        $f.Controls.Add($lbl)
        $panel = New-Object Windows.Forms.FlowLayoutPanel
        $panel.Dock = 'Top'; $panel.Height = 70; $panel.Padding = New-Object Windows.Forms.Padding(20, 10, 20, 10)
        $hint = New-Object Windows.Forms.Label
        $hint.Text = 'Quit password (staff):'; $hint.AutoSize = $true; $hint.ForeColor = [Drawing.Color]::White
        $hint.Font = New-Object Drawing.Font('Segoe UI', 13); $hint.Margin = New-Object Windows.Forms.Padding(0, 8, 8, 0)
        $box = New-Object Windows.Forms.TextBox
        $box.UseSystemPasswordChar = $true; $box.Width = 200; $box.Font = New-Object Drawing.Font('Segoe UI', 13)
        $btn = New-Object Windows.Forms.Button
        $btn.Text = 'Open this PC'; $btn.AutoSize = $true; $btn.Font = New-Object Drawing.Font('Segoe UI', 11, [Drawing.FontStyle]::Bold)
        $btn.BackColor = [Drawing.Color]::White
        $panel.Controls.AddRange(@($hint, $box, $btn))
        $f.Controls.Add($panel); $panel.BringToFront()
        $script:left = $seconds; $script:allowClose = $false
        $setText = { if ($msg) { $lbl.Text = "$msg`n`n$($script:coverTitle) until $untilText" } else { $lbl.Text = "$($script:coverTitle) until $untilText`n`nOnly the allowed websites are open.`nSafe Exam Browser opens in $($script:left) s" } }
        & $setText
        $timer = New-Object Windows.Forms.Timer; $timer.Interval = 1000
        $timer.Add_Tick({
            $script:left--
            if ($doneWhen -and $box.Text.Length -eq 0) { $ok = $false; try { $ok = [bool](& $doneWhen) } catch { }; if ($ok) { $timer.Stop(); $script:allowClose = $true; $f.Close(); return } }
            if ($script:left -le 0 -and $box.Text.Length -eq 0) { $timer.Stop(); $script:allowClose = $true; $f.Close() }
            elseif ($script:left -le 0) { $script:left = 1 } else { & $setText }
        })
        $btn.Add_Click({
            if ($quitHash -and $box.Text.Length -gt 0 -and (Get-Sha256Hex $box.Text) -eq $quitHash.ToLowerInvariant()) { $script:paused = $true; $timer.Stop(); $script:allowClose = $true; $f.Close() }
            else { $box.Text = ''; $hint.Text = 'Wrong password:' }
        })
        $f.AcceptButton = $btn
        $f.Add_FormClosing({ param($s, $e) if (-not $script:allowClose) { $e.Cancel = $true } })   # no Alt+F4
        $f.Add_Shown({ $f.Activate(); $box.Focus() | Out-Null; $timer.Start() })
        [void]$f.ShowDialog(); $f.Dispose()
        return $script:paused
    }

    # study hours are over: a countdown, then the PC switches off. Returns $true when the quit password was typed
    function Show-Shutdown([int]$seconds, [string]$quitHash) {
        $script:keep = $false; $script:allowClose = $false; $script:left = $seconds
        $f = New-Object Windows.Forms.Form
        $f.FormBorderStyle = 'FixedDialog'; $f.ControlBox = $false; $f.TopMost = $true; $f.ShowInTaskbar = $true
        $f.Text = 'Minerva: switching off'; $f.Width = 620; $f.Height = 330; $f.StartPosition = 'CenterScreen'
        $f.BackColor = [Drawing.Color]::FromArgb(30, 27, 75)
        $lbl = New-Object Windows.Forms.Label
        $lbl.Dock = 'Top'; $lbl.Height = 170; $lbl.ForeColor = [Drawing.Color]::White; $lbl.TextAlign = 'MiddleCenter'
        $lbl.Font = New-Object Drawing.Font('Segoe UI', 17, [Drawing.FontStyle]::Bold)
        $f.Controls.Add($lbl)
        $panel = New-Object Windows.Forms.FlowLayoutPanel
        $panel.Dock = 'Top'; $panel.Height = 110; $panel.Padding = New-Object Windows.Forms.Padding(16, 6, 16, 6)
        $hint = New-Object Windows.Forms.Label
        $hint.Text = 'Quit password (staff):'; $hint.AutoSize = $true; $hint.ForeColor = [Drawing.Color]::White
        $hint.Font = New-Object Drawing.Font('Segoe UI', 11); $hint.Margin = New-Object Windows.Forms.Padding(0, 6, 6, 0)
        $box = New-Object Windows.Forms.TextBox
        $box.UseSystemPasswordChar = $true; $box.Width = 160; $box.Font = New-Object Drawing.Font('Segoe UI', 11)
        $keepBtn = New-Object Windows.Forms.Button
        $keepBtn.Text = 'Keep this PC on today'; $keepBtn.AutoSize = $true; $keepBtn.BackColor = [Drawing.Color]::White
        $offBtn = New-Object Windows.Forms.Button
        $offBtn.Text = 'Switch off now'; $offBtn.AutoSize = $true; $offBtn.BackColor = [Drawing.Color]::FromArgb(254, 202, 202)
        $offBtn.Margin = New-Object Windows.Forms.Padding(0, 10, 0, 0)
        $panel.Controls.AddRange(@($hint, $box, $keepBtn, $offBtn))
        $f.Controls.Add($panel); $panel.BringToFront()
        $setText = { $lbl.Text = ("STUDY HOURS ARE OVER`n`nThis PC switches off in {0}:{1:00}`nSave your work now." -f [math]::Floor($script:left / 60), ($script:left % 60)) }
        & $setText
        $timer = New-Object Windows.Forms.Timer; $timer.Interval = 1000
        $timer.Add_Tick({
            $script:left--
            if ($script:left -le 0) { $timer.Stop(); $script:allowClose = $true; $f.Close() } else { & $setText }
        })
        $keepBtn.Add_Click({
            if ($quitHash -and $box.Text.Length -gt 0 -and (Get-Sha256Hex $box.Text) -eq $quitHash.ToLowerInvariant()) { $script:keep = $true; $timer.Stop(); $script:allowClose = $true; $f.Close() }
            else { $box.Text = ''; $hint.Text = 'Wrong password:' }
        })
        $offBtn.Add_Click({ $timer.Stop(); $script:allowClose = $true; $f.Close() })
        $f.AcceptButton = $keepBtn
        $f.Add_FormClosing({ param($s, $e) if (-not $script:allowClose) { $e.Cancel = $true } })   # no Alt+F4
        $f.Add_Shown({ $f.Activate(); $timer.Start() })
        [void]$f.ShowDialog(); $f.Dispose()
        return $script:keep
    }

    $studyUrl = 'sebs://' + ($c.url -replace '^https://', '') + ('?b={0}&k={1}&seb=1' -f [uri]::EscapeDataString($c.branch), [uri]::EscapeDataString($c.key))
    # exam mode: the exam browser (student login with this PC's lab token + the exam websites)
    # (its own order: the study link must not be a part of it, so the two are never mixed up)
    $examUrl = 'sebs://' + ($c.url -replace '^https://', '') + ('?exam=1&pc={2}&b={0}&k={1}&seb=1' -f [uri]::EscapeDataString($c.branch), [uri]::EscapeDataString($c.key), [uri]::EscapeDataString($env:COMPUTERNAME))
    $sebUrl = $studyUrl         # the settings link of the current mode (study / exam)
    $mode = ''; $sebMode = ''   # what is due now / what the open browser was started for
    $coverTitle = 'STUDY HOURS'
    # the settings version of the current mode (study: websites + password; exam: also the exam websites)
    $verOf = { if ($mode -eq 'exam' -and $state.exam) { [int]$state.exam.version } else { [int]$state.version } }
    # a fresh service session every time: restart the service first (SEB is not running at this point)
    $sebVer = -1               # the settings version the open browser was started with
    $startSeb = { if ($state) { $script:sebVer = & $verOf }; $script:sebMode = $mode; Reset-SebService; try { $p = Start-Process -FilePath $sebExe -ArgumentList ('"' + $sebUrl + '"') -PassThru; $script:sebSeen[$p.Id] = $true } catch { } }
    # is the running Safe Exam Browser ours (this branch's settings link, nothing else)? One started with other
    # settings (a .seb made in the SEB Configuration Tool, another link) is not. Checked once per SEB start.
    $sebSeen = @{}
    function Test-OurSeb {
        $list = @(Get-Process -Name 'SafeExamBrowser' -ErrorAction SilentlyContinue)
        if (-not $list.Count) { $script:sebSeen.Clear(); return $true }
        foreach ($p in $list) {
            if (-not $script:sebSeen.ContainsKey($p.Id)) {
                $ok = $false
                try {
                    $cl = [string](Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p.Id) -ErrorAction Stop).CommandLine
                    $i = $cl.IndexOf($sebUrl)
                    if ($i -ge 0) { $ok = -not ($cl.Remove($i, $sebUrl.Length) -match '(?i)\.seb\b|sebs?://|https?://|file:|\.xml\b') }
                } catch { }
                $script:sebSeen[$p.Id] = $ok
            }
            if (-not $script:sebSeen[$p.Id]) { return $false }
        }
        return $true
    }
    # closing by force leaves the service's session open (Ctrl+Alt+Del stays locked, the next start fails):
    # restart the service once SEB is gone, so the PC is fully normal again
    $stopSeb = {
        Get-Process -Name $SebNames -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        for ($i = 0; $i -lt 10 -and (Get-Process -Name $SebNames -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Seconds 1 }
        Restore-Desktop
        Reset-SebService
        Start-ExplorerIfMissing
    }

    # the last timings seen, kept for a start without internet (this user's own folder; the only file written)
    $cacheFile = Join-Path $env:LOCALAPPDATA 'MinervaStudyLock\state.json'
    $state = $null; $cached = ''
    try { if (Test-Path $cacheFile) { $state = Get-Content $cacheFile -Raw | ConvertFrom-Json; if (-not $state.ok) { $state = $null } } } catch { $state = $null }
    # time = the website's time at its last answer + Windows' running counter since then (the PC's date / time is
    # not used). Only before the first answer since sign-in (no internet at all) is the PC clock used.
    $baseMs = 0; $baseTick = 0
    $online = $false; $fails = 0; $pollTick = $null; $examEnd = 0
    $openedByUs = $false        # SEB opened by this lock (only that one is closed at the end)
    $pausedUntil = 0            # quit password typed: this PC stays open until then (this lock only)
    $pausedMode = ''            # ... for this mode only (study hours / exam)
    $examNoticeFor = 0          # the exam start already announced
    $noticeFor = 0              # the lock start already announced
    $armedEnd = 0               # switch-off: end of today's study hours, seen while still ahead (this PC was on before it)
    $selfStamp = $null; try { $selfStamp = (Get-Item -LiteralPath $PSCommandPath).LastWriteTimeUtc } catch { }
    $first = $true
    $noClient = 0               # checks in a row with SEB's manager running but its browser part gone (it crashed)
    $sebSince = $null           # when this SEB run was first seen (its first minute: never called a crash)
    $clientSeen = $false        # this SEB run's browser part has been fully open (a window shown) at least once
    $sendAlert = ''             # a problem to tell the website at the next check (crash / too many windows)
    $sebUp = { [bool](Get-Process -Name $SebNames -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }) }
    $opening = "SAFE EXAM BROWSER IS OPENING`nPlease wait."
    while (Test-Path $Cfg) {
        if ($null -eq $pollTick -or (Get-TickSince $pollTick) -ge $(if ($online) { 60000 } else { 10000 })) {
            $pollTick = Get-Tick
            # the program was updated: stop here, the task starts the new one within a minute
            try { if ($selfStamp -and (Get-Item -LiteralPath $PSCommandPath).LastWriteTimeUtc -ne $selfStamp) { break } } catch { }
            $sebExe = Find-Seb
            $extra = ''
            # SEB missing (deleted / uninstalled): tell the website (at most every 30 minutes) -> admin page
            if (-not $sebExe -and (Get-Date) -ge $alertAt) { $extra = '&alert=noseb'; $alertAt = (Get-Date).AddMinutes(30) }
            elseif ($sendAlert) { $extra = '&alert=' + $sendAlert; $sendAlert = '' }
            $r = Get-State $c $extra
            if ($r) {
                $state = $r; $baseMs = [int64]$r.serverTime; $baseTick = Get-Tick; $online = $true; $fails = 0
                if (-not $r.shutdown) { $armedEnd = 0 }
                elseif ([int64]$r.dayEnd -gt [int64]$r.serverTime) { $armedEnd = [int64]$r.dayEnd }
                $ex = $null; if ($r.exam) { $ex = [pscustomobject]@{ active = [bool]$r.exam.active; until = [int64]$r.exam.until; version = [int]$r.exam.version } }
                $js = [pscustomobject]@{ ok = $true; enabled = $r.enabled; windows = @($r.windows); extra = @($r.extra); skip = @($r.skip); quitHash = $r.quitHash; version = $r.version; exam = $ex } | ConvertTo-Json -Depth 6 -Compress
                if ($js -ne $cached) {
                    try { New-Item -ItemType Directory -Force -Path (Split-Path $cacheFile) | Out-Null; [IO.File]::WriteAllText($cacheFile, $js); $cached = $js } catch { }
                }
            } else { $online = $false; $fails++ }
            $examEnd = Get-ExamGuardEnd
        }
        $now = $(if ($baseMs) { $baseMs + (Get-TickSince $baseTick) } else { Get-NowMs })
        # the exam lock is in charge of SEB only while its exam runs (a left-over file does not stop this lock)
        $examOn = ($examEnd -gt $now) -and ($examEnd -lt $now + 12 * 3600000)
        $until = 0
        if ($state) {
            if ($online) { if ($state.active -and $now -lt [int64]$state.until) { $until = [int64]$state.until } }
            else { $until = Get-OfflineUntil $state $now }
        }
        # exam mode (online exam in this PC's room) comes before study hours. Without internet: the exam end seen last
        $examUntil = 0
        if ($state -and $state.exam -and [int64]$state.exam.until -gt $now -and [int64]$state.exam.until -lt $now + 12 * 3600000) {
            if ($online) { if ($state.exam.active) { $examUntil = [int64]$state.exam.until } } else { $examUntil = [int64]$state.exam.until }
        }
        if ($examUntil -gt 0) { $mode = 'exam'; $until = $examUntil } elseif ($until -gt 0) { $mode = 'study' } else { $mode = '' }
        $sebUrl = $(if ($mode -eq 'exam') { $examUrl } else { $studyUrl })
        $coverTitle = $(if ($mode -eq 'exam') { 'ONLINE EXAM' } else { 'STUDY HOURS' })
        if ($pausedUntil -and $mode -and $pausedMode -ne $mode) { $pausedUntil = 0 }      # the quit password counted for the other mode only
        $lockOn = ($until -gt 0) -and ($now -ge $pausedUntil) -and -not $examOn
        $seb = Get-Process -Name $SebNames -ErrorAction SilentlyContinue

        if ($lockOn) {
            # SEB's Reset Utility (installed with SEB) undoes SEB's locks: not during study hours
            Get-Process -Name 'SafeExamBrowser.ResetUtility' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
            if ($seb -and -not (Test-OurSeb)) {
                # Safe Exam Browser with OTHER settings (e.g. websites changed in the SEB Configuration Tool): close it;
                # the branch's own settings open next
                & $stopSeb; $openedByUs = $false; $seb = $null
            } elseif ($seb) {
                $openedByUs = $true                       # ours (also after this checker restarted): closed at the end
                if (-not $sebMode) { $sebMode = $mode }   # (after a restart of this checker: it matched this mode's link)
                if ($sebMode -ne $mode) {
                    # study hours -> exam, or exam over in study hours: the other browser opens now
                    Show-Notice $(if ($mode -eq 'exam') { "ONLINE EXAM TIME.`nThe exam browser opens now." } else { "The exam is over.`nThe study browser opens now." }) 6
                    & $stopSeb; $seb = $null; $openedByUs = $false
                }
                # websites / quit password changed on the website: restart the browser with the new settings
                elseif ($online -and $sebVer -ge 0 -and (& $verOf) -ne $sebVer) {
                    Show-Notice "The allowed websites were changed.`nThe browser restarts now." 6
                    & $stopSeb; $seb = $null; $openedByUs = $false
                }
                elseif ($sebVer -lt 0 -and $state) { $sebVer = & $verOf }
                if ($seb) {
                    $wins = Get-SebWindows
                    if (-not $sebSince) { $sebSince = Get-Date }
                    if ($wins -gt 0) { $clientSeen = $true }
                    # SEB's manager is running but its browser crashed (e.g. too many windows): the normal desktop
                    # would stay open. Only when the browser HAD fully opened in this run, never in the first minute
                    # (while SEB starts, the manager loads the settings before the browser opens: that is no crash).
                    # After 2 checks in a row: closed here, then reopened like a closed SEB below
                    if ($wins -lt 0 -and $clientSeen -and ((Get-Date) - $sebSince).TotalSeconds -ge 60) { $noClient++ } else { $noClient = 0 }
                    if ($noClient -ge 2) {
                        $noClient = 0; & $stopSeb; $seb = $null; $sendAlert = 'sebcrash'
                    } else {
                        # one window per allowed website (+ the start page and SEB's own bar): more -> a clean restart
                        $maxWin = $(if ($mode -eq 'exam') { [int]$state.examMaxWindows } else { [int]$state.maxWindows })
                        if ($maxWin -gt 0 -and $wins -gt $maxWin) {
                            Show-Notice "Too many windows are open.`nOnly one window per website is allowed.`nThe browser restarts now." 6
                            & $stopSeb; $seb = $null; $openedByUs = $false; $sendAlert = 'windows'
                        }
                    }
                }
            }
            if (-not $seb) { $sebSince = $null; $clientSeen = $false; $noClient = 0 }      # the next SEB run starts fresh
            if (-not $seb -and -not $sebExe) {
                # Safe Exam Browser is missing on this PC: block the screen until the quit password (staff)
                if (Show-Cover 60 (Format-Ist $until) $state.quitHash "SAFE EXAM BROWSER IS MISSING ON THIS PC`nThis PC stays blocked in study hours.`nTell the lab attendant.") { $pausedUntil = $until; $pausedMode = $mode }
            } elseif (-not $seb) {
                if (-not $online) {
                    # no internet (or the website blocked on this PC) for 2 checks: SEB cannot load its settings, so
                    # the screen stays blocked until the end of study hours, or the quit password (staff)
                    # just switched on: the Wi-Fi may still be connecting. The screen is covered at once (checks every 10 s)
                    if ($fails -ge 6) {
                        if (Show-Cover 60 (Format-Ist $until) $state.quitHash "NO INTERNET ON THIS PC`nThis PC stays blocked in study hours.`nTell the lab attendant.") { $pausedUntil = $until; $pausedMode = $mode; $openedByUs = $false }
                    } elseif (Show-Cover 10 (Format-Ist $until) $state.quitHash "CONNECTING TO THE INTERNET`nSafe Exam Browser opens as soon as this PC is online.") { $pausedUntil = $until; $pausedMode = $mode; $openedByUs = $false }
                } elseif (-not $openedByUs) {
                    & $startSeb; $openedByUs = $true
                    # covered until SEB's window is up (slow PCs need up to a minute), not only 8 s
                    if (Show-Cover 90 (Format-Ist $until) $state.quitHash $opening $sebUp) { $pausedUntil = $until; $pausedMode = $mode; $openedByUs = $false; & $stopSeb }
                    Start-Sleep -Seconds 2
                } else {
                    # SEB was closed during study hours (if it crashed, the screen may still be on its desktop)
                    Restore-Desktop
                    if ($mode -eq 'exam') { try { [Media.SystemSounds]::Hand.Play() } catch { } }    # closed during the exam: a warning sound
                    if (Show-Cover 8 (Format-Ist $until) $state.quitHash) { $pausedUntil = $until; $pausedMode = $mode; $openedByUs = $false }
                    else { & $startSeb; if (Show-Cover 90 (Format-Ist $until) $state.quitHash $opening $sebUp) { $pausedUntil = $until; $pausedMode = $mode; $openedByUs = $false; & $stopSeb }; Start-Sleep -Seconds 2 }
                }
            } else { Start-Sleep -Seconds 2 }
        } else {
            # our settings still open after study hours (e.g. this checker restarted meanwhile): closed like ours
            if ($seb -and -not $openedByUs -and -not $examOn -and $now -ge $pausedUntil -and (Test-OurSeb)) { $openedByUs = $true }
            if ($seb -and $openedByUs -and -not $examOn -and $now -ge $pausedUntil) { & $stopSeb; Start-Sleep -Seconds 2 }
            if ($seb -and $openedByUs -and $now -lt $pausedUntil) { }        # staff opened the PC: leave SEB as it is
            if (-not (Get-Process -Name $SebNames -ErrorAction SilentlyContinue)) { $openedByUs = $false; $sebMode = '' }
            if ($pausedUntil -and $now -ge $pausedUntil) { $pausedUntil = 0 }
            if (-not $examOn) { Start-ExplorerIfMissing }                 # taskbar back after SEB
            # switch-off after the day's last study hours (only when this PC was on before they ended)
            if ($armedEnd -and $now -ge $armedEnd) {
                $endWas = $armedEnd; $armedEnd = 0
                if (-not $examOn -and $examUntil -eq 0 -and $now -lt $endWas + 2 * 3600000 -and -not (Get-Process -Name $SebNames -ErrorAction SilentlyContinue)) {
                    if (-not (Show-Shutdown 60 $state.quitHash)) { Invoke-Shutdown }
                }
            }
            # 2 minutes before the next lock: save your work
            if ($online -and $state -and $state.enabled -and -not $state.active -and $state.next -and -not $examOn) {
                $left = [int64]$state.next - $now
                if ($left -gt 0 -and $left -le 120000 -and $noticeFor -ne [int64]$state.next) {
                    $noticeFor = [int64]$state.next
                    Show-Notice ("Study hours start at {0}.`nSave your work: this PC will switch to the study browser." -f (Format-Ist $state.next)) 25
                }
            }
            # 2 minutes before an online exam in this room
            if ($online -and $state -and $state.exam -and -not $state.exam.active -and [int64]$state.exam.next -gt 0 -and -not $examOn) {
                $left = [int64]$state.exam.next - $now
                if ($left -gt 0 -and $left -le 120000 -and $examNoticeFor -ne [int64]$state.exam.next) {
                    $examNoticeFor = [int64]$state.exam.next
                    Show-Notice ("Online exam in this room at {0}.`nSave your work: this PC will switch to the exam browser." -f (Format-Ist $state.exam.next)) 25
                }
            }
            Start-Sleep -Seconds 5
        }
        $first = $false
    }
    $mutex.ReleaseMutex()
    exit 0
}

Write-Host 'Use the setup file from Admin -> IT Security.'
##END-OF-SCRIPT
