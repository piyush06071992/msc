# =====================================================================================
# MINERVA EXAM GUARD (Windows) - keeps Safe Exam Browser open until the exam ends, even
# after a restart. Set up on the student's laptop a few minutes before the exam by the
# invigilator (START-EXAM-GUARD.bat, needs the laptop's admin password once).
#
#   -Install  (admin)   asks the exam end time + an invigilator PIN, then:
#                       - power button / lid / sleep button do nothing until the end
#                       - every sign-in (also after a restart) opens SEB with exam.seb
#                       - if SEB closes, a full-screen cover reopens it after 5 seconds;
#                         only the invigilator PIN on that cover stops the guard
#                       - at the end time everything is removed by itself
#   -Install -PresetCmd <file>   the same with no questions: the one-file "exam lock" a student
#                       downloads from the exam page carries the end time, the PIN check, the
#                       date's SEB file address and the live-screen key (only "Yes" clicks)
#   -Run      (student) the loop above (started by Task Scheduler, hidden); tells the invigilator
#                       screen every ~20 s whether SEB is open, and stops on a remote unlock
#   -Remove   (admin / system) undo now: tasks, power settings, files
#
# A hard power-off (holding the button 5+ seconds) cannot be blocked by any software; the
# guard makes SEB come back right after the restart instead.
# =====================================================================================
param([switch]$Install, [switch]$Run, [switch]$Remove, [string]$PresetCmd)

$Dir = Join-Path $env:ProgramData 'MinervaExamGuard'
$Cfg = Join-Path $Dir 'guard.json'
$TaskName = 'MinervaExamGuard'
$CleanName = 'MinervaExamGuardCleanup'
# power settings switched to "Do nothing" (0) while the guard is on
$PowerSet = @(@('SUB_BUTTONS', 'PBUTTONACTION'), @('SUB_BUTTONS', 'LIDACTION'), @('SUB_BUTTONS', 'SBUTTONACTION'))

function Find-Seb {
    $c = @("$env:ProgramFiles\SafeExamBrowser\Application\SafeExamBrowser.exe")
    if (${env:ProgramFiles(x86)}) { $c += "${env:ProgramFiles(x86)}\SafeExamBrowser\Application\SafeExamBrowser.exe" }
    foreach ($p in $c) { if (Test-Path $p) { return $p } }
    return $null
}
# PBKDF2-SHA256 (same as the website, the server and the Android app); C# so 150000 rounds take well under a second
function Get-Pbkdf2Hex([string]$pin, [string]$saltHex, [int]$iter) {
    if (-not ('MinervaPbkdf2' -as [type])) {
        Add-Type -TypeDefinition @'
using System; using System.Security.Cryptography;
public static class MinervaPbkdf2 {
    public static string Hex(string pin, string saltHex, int iter) {
        byte[] salt = new byte[saltHex.Length / 2];
        for (int i = 0; i < salt.Length; i++) salt[i] = Convert.ToByte(saltHex.Substring(i * 2, 2), 16);
        using (var h = new HMACSHA256(System.Text.Encoding.UTF8.GetBytes(pin))) {
            byte[] blk = new byte[salt.Length + 4]; Buffer.BlockCopy(salt, 0, blk, 0, salt.Length); blk[blk.Length - 1] = 1;
            byte[] u = h.ComputeHash(blk), t = (byte[])u.Clone();
            for (int r = 1; r < iter; r++) { u = h.ComputeHash(u); for (int j = 0; j < t.Length; j++) t[j] ^= u[j]; }
            return BitConverter.ToString(t).Replace("-", "").ToLowerInvariant();
        }
    }
}
'@
    }
    return [MinervaPbkdf2]::Hex($pin, $saltHex, $iter)
}
function Test-Pin($c, [string]$pin) {
    if ($c.pinMode -eq 'pbkdf2') { return ((Get-Pbkdf2Hex $pin $c.pinSalt ([int]$c.pinIter)) -eq ([string]$c.pin).ToLower()) }
    return ((Get-PinHash $pin) -eq $c.pin)
}
# "still here" to the invigilator's live screen; returns the server answer or $null
function Send-Ping($c, [string]$state, [string]$note = '') {
    if (-not $c.ping -or -not $c.ping.url) { return $null }
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        $b = @{ action = 'ping'; prefix = $c.ping.prefix; id = $c.ping.id; key = $c.ping.key; device = 'guard'; state = $state; note = $note } | ConvertTo-Json -Compress
        return Invoke-RestMethod -Uri $c.ping.url -Method Post -Body $b -ContentType 'application/json' -TimeoutSec 6 -UseBasicParsing
    } catch { return $null }
}
function Get-PinHash([string]$pin) {
    $sha = [Security.Cryptography.SHA256]::Create()
    return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('minerva-guard|' + $pin)))).Replace('-', '')
}
# current AC / DC index of a power setting (the last two 0x........ values of powercfg /q; works in any language)
function Get-PowerIndex($sub, $set) {
    $o = (powercfg /q SCHEME_CURRENT $sub $set) | Out-String
    $m = [regex]::Matches($o, '0x([0-9a-fA-F]{8})')
    if ($m.Count -lt 2) { return $null }
    return @([Convert]::ToInt32($m[$m.Count - 2].Groups[1].Value, 16), [Convert]::ToInt32($m[$m.Count - 1].Groups[1].Value, 16))
}
function Set-PowerIndex($sub, $set, $ac, $dc) {
    powercfg /setacvalueindex SCHEME_CURRENT $sub $set $ac | Out-Null
    powercfg /setdcvalueindex SCHEME_CURRENT $sub $set $dc | Out-Null
}
# Task Manager off for the student's account while the guard is on (the account using the desktop)
function Get-DesktopUserSid {
    try {
        $ex = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction Stop | Select-Object -First 1
        if ($ex) { return (Invoke-CimMethod -InputObject $ex -MethodName GetOwnerSid).Sid }
    } catch { }
    return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
}
function Set-TaskMgr($sid, $value) {
    $k = "Registry::HKEY_USERS\$sid\Software\Microsoft\Windows\CurrentVersion\Policies\System"
    if (-not (Test-Path "Registry::HKEY_USERS\$sid")) { return $false }          # account not signed in
    if ($null -eq $value) { Remove-ItemProperty -Path $k -Name DisableTaskMgr -ErrorAction SilentlyContinue; return $true }
    if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
    Set-ItemProperty -Path $k -Name DisableTaskMgr -Value $value -Type DWord
    return $true
}
function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# ------------------------------------------------------------------ REMOVE
function Invoke-Remove {
    if (Test-Path $Cfg) {
        try {
            $c = Get-Content $Cfg -Raw | ConvertFrom-Json
            foreach ($p in $c.power) { if ($null -ne $p.ac) { Set-PowerIndex $p.sub $p.set $p.ac $p.dc } }
            powercfg /setactive SCHEME_CURRENT | Out-Null
            if ($c.userSid) { [void](Set-TaskMgr $c.userSid $c.taskMgrOld) }
        } catch { }
    }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $CleanName -Confirm:$false -ErrorAction SilentlyContinue
    try {
        Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*minerva-guard.ps1*-Run*' -and $_.ProcessId -ne $PID } |
            ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate | Out-Null }
    } catch { }
    if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue }
}

if ($Remove) {
    Invoke-Remove
    Write-Host ''
    Write-Host '  Exam guard removed. The laptop is back to normal.' -ForegroundColor Green
    exit 0
}

# ------------------------------------------------------------------ INSTALL
if ($Install) {
    if (-not (Test-Admin)) { Write-Host 'Run START-EXAM-GUARD.bat (it asks for the admin password).' -ForegroundColor Red; exit 1 }
    $here = Split-Path -Parent $PSCommandPath
    Write-Host ''
    Write-Host '  MINERVA EXAM LOCK - setup' -ForegroundColor Cyan
    Write-Host '  Safe Exam Browser will reopen by itself until the exam ends, also after a restart.'
    Write-Host ''
    $sebExe = Find-Seb
    if (-not $sebExe) {
        Write-Host '  Safe Exam Browser is not installed on this laptop.' -ForegroundColor Red
        Write-Host '  Opening the download page: install it, then open this file again.' -ForegroundColor Yellow
        try { Start-Process 'https://safeexambrowser.org/download_en.html' } catch { }
        exit 1
    }
    $preset = $null
    if ($PresetCmd) {
        try {
            $m = [regex]::Match([IO.File]::ReadAllText($PresetCmd), '::MG-PRESET ([A-Za-z0-9+/=]+)')
            $preset = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($m.Groups[1].Value)) | ConvertFrom-Json
        } catch { Write-Host '  This exam lock file is damaged. Download it again from the exam page.' -ForegroundColor Red; exit 1 }
    }
    $sebFile = $null
    if ($preset) {
        $sebFile = Join-Path $env:TEMP 'minerva-exam.seb'
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri $preset.sebUrl -OutFile $sebFile -UseBasicParsing -TimeoutSec 60
        } catch { Write-Host '  Could not download the exam settings (SEB file). Check the internet and open this file again.' -ForegroundColor Red; exit 1 }
        $sebFile = Get-Item $sebFile
    } else {
        $sebFile = Get-ChildItem -Path $here -Filter *.seb -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $sebFile) { Write-Host '  No .seb file next to this script. Put the exam .seb file in this folder and run again.' -ForegroundColor Red; exit 1 }
    }
    $end = $null
    if ($preset) {
        $end = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$preset.endMs).LocalDateTime
        $startAt = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$preset.startMs).LocalDateTime
        $left = ($end - (Get-Date)).TotalMinutes
        if ($left -lt 1) { Write-Host '  This exam is already over.' -ForegroundColor Red; exit 1 }
        if ($left -gt 720) { Write-Host '  The laptop clock looks wrong (exam end is more than 12 hours away). Fix the date / time and try again.' -ForegroundColor Red; exit 1 }
        if ((Get-Date) -lt $startAt.AddMinutes(-30)) { Write-Host ("  Too early: open this file again after {0}." -f $startAt.AddMinutes(-30).ToString('HH:mm')) -ForegroundColor Yellow; exit 1 }
    }
    while (-not $end) {
        $t = Read-Host '  Exam ends today at (24-hour, e.g. 12:00)'
        $d = [datetime]::MinValue
        if ([datetime]::TryParseExact($t.Trim(), [string[]]@('H:mm', 'HH:mm', 'H.mm', 'HH.mm'), [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$d)) {
            $cand = (Get-Date).Date.Add($d.TimeOfDay)
            $left = ($cand - (Get-Date)).TotalMinutes
            if ($left -ge 3 -and $left -le 720) { $end = $cand } else { Write-Host '  That time is not between 3 minutes and 12 hours from now. Try again.' -ForegroundColor Yellow }
        } else { Write-Host '  Type the time like 12:00 or 14:30.' -ForegroundColor Yellow }
    }
    $pin = ''
    if ($preset) { $pin = '0000' }       # not used: the PIN check comes from the school (hash only)
    while ($pin -notmatch '^\d{4,8}$') {
        $ss = Read-Host '  Invigilator PIN (4-8 digits, not shown)' -AsSecureString
        $pin = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))
        if ($pin -notmatch '^\d{4,8}$') { Write-Host '  Use 4 to 8 digits.' -ForegroundColor Yellow }
    }

    Invoke-Remove      # a guard left from an earlier exam
    New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    Copy-Item -Path $PSCommandPath -Destination (Join-Path $Dir 'minerva-guard.ps1') -Force
    Copy-Item -Path $sebFile.FullName -Destination (Join-Path $Dir 'exam.seb') -Force
    # students may read and run, not change: Administrators + SYSTEM full, Users read
    icacls $Dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

    $power = @()
    foreach ($p in $PowerSet) {
        $old = Get-PowerIndex $p[0] $p[1]
        if ($old) { $power += [pscustomobject]@{ sub = $p[0]; set = $p[1]; ac = $old[0]; dc = $old[1] }; Set-PowerIndex $p[0] $p[1] 0 0 }
    }
    powercfg /setactive SCHEME_CURRENT | Out-Null

    $userSid = Get-DesktopUserSid
    $tmOld = $null
    try { $tmOld = (Get-ItemProperty -Path "Registry::HKEY_USERS\$userSid\Software\Microsoft\Windows\CurrentVersion\Policies\System" -Name DisableTaskMgr -ErrorAction Stop).DisableTaskMgr } catch { }
    [void](Set-TaskMgr $userSid 1)

    $cfgObj = [ordered]@{ stamp = [string](Get-Date).Ticks; end = $end.ToString('o'); sebExe = $sebExe; sebFile = (Join-Path $Dir 'exam.seb'); pin = (Get-PinHash $pin); pinMode = 'local'; power = $power; userSid = $userSid; taskMgrOld = $tmOld }
    if ($preset) {
        if ($preset.pin -and $preset.pin.hash) { $cfgObj.pin = $preset.pin.hash; $cfgObj.pinSalt = $preset.pin.salt; $cfgObj.pinIter = $preset.pin.iter; $cfgObj.pinMode = 'pbkdf2' }
        else { $cfgObj.pin = 'none'; $cfgObj.pinMode = 'none' }
        if ($preset.ping) { $cfgObj.ping = $preset.ping }
        $cfgObj.seat = $preset.seat
    }
    [pscustomobject]$cfgObj | ConvertTo-Json -Depth 5 | Set-Content -Path $Cfg -Encoding UTF8
    # the key in guard.json lets this laptop report to the live screen: only Administrators / SYSTEM / Users may read it
    if ($preset) { Remove-Item $sebFile.FullName -Force -ErrorAction SilentlyContinue }

    $script = Join-Path $Dir 'minerva-guard.ps1'
    # the guard: every sign-in + every minute until the end, as the signed-in user (hidden)
    # started through a tiny VBScript so no black window flashes every minute
    $vbs = Join-Path $Dir 'run-hidden.vbs'
    $psCmd = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$script"" -Run"
    Set-Content -Path $vbs -Encoding ASCII -Value ('CreateObject("WScript.Shell").Run "' + $psCmd.Replace('"', '""') + '", 0, False')
    $act = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //NoLogo `"$vbs`""
    $tLogon = New-ScheduledTaskTrigger -AtLogOn
    $tEvery = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(5) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration ($end - (Get-Date))
    $usersGroup = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value   # "Users" in any language
    $prin = New-ScheduledTaskPrincipal -GroupId $usersGroup -RunLevel Limited
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
    Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger $tLogon, $tEvery -Principal $prin -Settings $set -Force | Out-Null
    # clean-up at the end (as SYSTEM; if the laptop is off then, at its next start)
    $cAct = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -Remove"
    $cTrig = New-ScheduledTaskTrigger -Once -At $end.AddMinutes(2)
    $system = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18').Translate([Security.Principal.NTAccount]).Value
    $cPrin = New-ScheduledTaskPrincipal -UserId $system -LogonType ServiceAccount -RunLevel Highest
    $cSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName $CleanName -Action $cAct -Trigger $cTrig -Principal $cPrin -Settings $cSet -Force | Out-Null
    try { Start-ScheduledTask -TaskName $TaskName } catch { }        # open SEB now, do not wait for the 5 s trigger

    Write-Host ''
    Write-Host ("  Exam guard is ON until {0}. Safe Exam Browser opens in a few seconds." -f $end.ToString('HH:mm')) -ForegroundColor Green
    Write-Host '  Power button / lid: do nothing. After a restart SEB opens again at sign-in.'
    if ($preset) {
        Write-Host '  To stop early: ask the invigilator (Unlock on their screen, or their PIN on the red screen).'
    } else {
        Write-Host '  To stop early: when SEB is closed, type the invigilator PIN on the red screen,'
        Write-Host '  or run REMOVE-EXAM-GUARD.bat.'
    }
    exit 0
}

# ------------------------------------------------------------------ RUN (student session)
if ($Run) {
    if (-not (Test-Path $Cfg)) { exit 0 }
    $c = Get-Content $Cfg -Raw | ConvertFrom-Json
    $end = [datetime]::Parse($c.end, $null, [Globalization.DateTimeStyles]::RoundtripKind)
    if ((Get-Date) -ge $end) {
        # exam over: Task Manager back for this account if the clean-up could not reach it (best effort)
        if ($null -eq $c.taskMgrOld) { Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System' -Name DisableTaskMgr -ErrorAction SilentlyContinue }
        exit 0
    }
    $created = $false
    $mutex = New-Object Threading.Mutex($true, 'Local\MinervaExamGuard', [ref]$created)
    if (-not $created) { exit 0 }                       # already running in this session
    $stopFlag = Join-Path $env:LOCALAPPDATA 'MinervaExamGuard.stop'
    $stopId = $(if ($c.stamp) { [string]$c.stamp } else { [string]$c.end })
    if ((Test-Path $stopFlag) -and ((Get-Content $stopFlag -Raw).Trim() -eq $stopId)) { exit 0 }   # stopped by the invigilator for this setup

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing

    # full-screen cover while SEB is (re)opening; returns $true when the invigilator PIN stopped the guard
    function Show-Cover([int]$seconds) {
        $script:stopped = $false
        $f = New-Object Windows.Forms.Form
        $f.FormBorderStyle = 'None'; $f.WindowState = 'Maximized'; $f.TopMost = $true; $f.ShowInTaskbar = $false
        $f.BackColor = [Drawing.Color]::FromArgb(185, 28, 28); $f.KeyPreview = $true
        $lbl = New-Object Windows.Forms.Label
        $lbl.Dock = 'Top'; $lbl.Height = 260; $lbl.ForeColor = [Drawing.Color]::White; $lbl.TextAlign = 'MiddleCenter'
        $lbl.Font = New-Object Drawing.Font('Segoe UI', 26, [Drawing.FontStyle]::Bold)
        $f.Controls.Add($lbl)
        $panel = New-Object Windows.Forms.FlowLayoutPanel
        $panel.Dock = 'Top'; $panel.Height = 70; $panel.FlowDirection = 'LeftToRight'; $panel.Padding = New-Object Windows.Forms.Padding(20, 10, 20, 10)
        $hint = New-Object Windows.Forms.Label
        $hint.Text = 'Invigilator PIN:'; $hint.AutoSize = $true; $hint.ForeColor = [Drawing.Color]::White
        $hint.Font = New-Object Drawing.Font('Segoe UI', 14); $hint.Margin = New-Object Windows.Forms.Padding(0, 8, 8, 0)
        $box = New-Object Windows.Forms.TextBox
        $box.UseSystemPasswordChar = $true; $box.Width = 160; $box.Font = New-Object Drawing.Font('Segoe UI', 14)
        $btn = New-Object Windows.Forms.Button
        $btn.Text = 'Stop guard'; $btn.AutoSize = $true; $btn.Font = New-Object Drawing.Font('Segoe UI', 12, [Drawing.FontStyle]::Bold)
        $btn.BackColor = [Drawing.Color]::White
        $panel.Controls.AddRange(@($hint, $box, $btn))
        $f.Controls.Add($panel); $panel.BringToFront()
        $script:left = $seconds
        $script:allowClose = $false
        $setText = { $lbl.Text = "EXAM IN PROGRESS until $($end.ToString('HH:mm'))`n`nSafe Exam Browser opens again in $($script:left) s`n(this is recorded)" }
        & $setText
        $timer = New-Object Windows.Forms.Timer
        $timer.Interval = 1000
        $timer.Add_Tick({
            $script:left--
            if ($script:left -le 0 -and $box.Text.Length -eq 0) { $timer.Stop(); $script:allowClose = $true; $f.Close() }
            elseif ($script:left -le 0) { $script:left = 1 } else { & $setText }
        })
        $btn.Add_Click({
            if ($c.pinMode -ne 'none' -and (Test-Pin $c $box.Text)) { $script:stopped = $true; $timer.Stop(); $script:allowClose = $true; $f.Close() }
            else { $box.Text = ''; $hint.Text = 'Wrong PIN:' }
        })
        $f.AcceptButton = $btn
        $f.Add_FormClosing({ param($s, $e) if (-not $script:allowClose) { $e.Cancel = $true } })   # no Alt+F4
        $f.Add_Shown({ $f.Activate(); $box.Focus() | Out-Null; $timer.Start() })
        [void]$f.ShowDialog()
        $f.Dispose()
        return $script:stopped
    }

    $sebNames = 'SafeExamBrowser', 'SafeExamBrowser.Client'
    $startSeb = { try { Start-Process -FilePath $c.sebExe -ArgumentList ('"' + $c.sebFile + '"') } catch { } }
    # just after a restart / sign-in: tell the live screen
    $bootMin = 99
    try { $bootMin = ((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalMinutes } catch { }
    $nextPing = [datetime]::MinValue
    $pingState = $(if ($bootMin -lt 6) { 'restarted' } else { 'entered' })
    $first = $true
    while ((Get-Date) -lt $end -and (Test-Path $Cfg)) {
        $seb = Get-Process -Name $sebNames -ErrorAction SilentlyContinue
        if ((Get-Date) -ge $nextPing) {
            $st = $(if ($pingState) { $pingState } elseif ($seb) { 'writing' } else { 'closed' })
            $r = Send-Ping $c $st
            $pingState = $null
            $nextPing = (Get-Date).AddSeconds(20)
            if ($r -and $r.unlock) {
                # the invigilator pressed Unlock on the live screen
                Set-Content -Path $stopFlag -Value $stopId -Encoding ASCII
                Get-Process -Name $sebNames -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
                [void](Send-Ping $c 'left' 'unlock')
                break
            }
        }
        if (-not $seb) {
            if ($first) {
                # sign-in / setup: SEB starts at once, the cover hides the desktop while it loads
                & $startSeb
                if (Show-Cover 6) { Set-Content -Path $stopFlag -Value $stopId -Encoding ASCII; [void](Send-Ping $c 'left' 'pin'); break }
                Start-Sleep -Seconds 6
            } else {
                [void](Send-Ping $c 'closed'); $nextPing = (Get-Date).AddSeconds(20)
                if (Show-Cover 5) { Set-Content -Path $stopFlag -Value $stopId -Encoding ASCII; [void](Send-Ping $c 'left' 'pin'); break }
                & $startSeb
                Start-Sleep -Seconds 10                 # SEB takes a few seconds to start
            }
        } else {
            Start-Sleep -Seconds 2
        }
        $first = $false
    }
    $mutex.ReleaseMutex()
    exit 0
}

Write-Host 'Use START-EXAM-GUARD.bat to set up, REMOVE-EXAM-GUARD.bat to remove.'
