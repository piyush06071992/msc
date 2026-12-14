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
#   -Run      (student) the loop above (started by Task Scheduler, hidden)
#   -Remove   (admin / system) undo now: tasks, power settings, files
#
# A hard power-off (holding the button 5+ seconds) cannot be blocked by any software; the
# guard makes SEB come back right after the restart instead.
# =====================================================================================
param([switch]$Install, [switch]$Run, [switch]$Remove)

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
    $sebExe = Find-Seb
    if (-not $sebExe) { Write-Host ''; Write-Host '  Safe Exam Browser is not installed on this laptop. Install it first (safeexambrowser.org), then run this again.' -ForegroundColor Red; exit 1 }
    $sebFile = Get-ChildItem -Path $here -Filter *.seb -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $sebFile) { Write-Host ''; Write-Host '  No .seb file next to this script. Put the exam .seb file in this folder and run again.' -ForegroundColor Red; exit 1 }

    Write-Host ''
    Write-Host '  MINERVA EXAM GUARD - setup' -ForegroundColor Cyan
    Write-Host '  SEB will reopen by itself until the exam ends, also after a restart.'
    Write-Host ''
    $end = $null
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

    [pscustomobject]@{ end = $end.ToString('o'); sebExe = $sebExe; sebFile = (Join-Path $Dir 'exam.seb'); pin = (Get-PinHash $pin); power = $power; userSid = $userSid; taskMgrOld = $tmOld } |
        ConvertTo-Json -Depth 4 | Set-Content -Path $Cfg -Encoding UTF8

    $script = Join-Path $Dir 'minerva-guard.ps1'
    # the guard: every sign-in + every minute until the end, as the signed-in user (hidden)
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -Run"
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

    Write-Host ''
    Write-Host ("  Exam guard is ON until {0}. Safe Exam Browser opens in a few seconds." -f $end.ToString('HH:mm')) -ForegroundColor Green
    Write-Host '  Power button / lid: do nothing. After a restart SEB opens again at sign-in.'
    Write-Host '  To stop early: when SEB is closed, type the invigilator PIN on the red screen,'
    Write-Host '  or run REMOVE-EXAM-GUARD.bat.'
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
    if ((Test-Path $stopFlag) -and ((Get-Content $stopFlag -Raw).Trim() -eq $c.end)) { exit 0 }   # stopped by the invigilator for this exam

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
            if ((Get-PinHash $box.Text) -eq $c.pin) { $script:stopped = $true; $timer.Stop(); $script:allowClose = $true; $f.Close() }
            else { $box.Text = ''; $hint.Text = 'Wrong PIN:' }
        })
        $f.AcceptButton = $btn
        $f.Add_FormClosing({ param($s, $e) if (-not $script:allowClose) { $e.Cancel = $true } })   # no Alt+F4
        $f.Add_Shown({ $f.Activate(); $box.Focus() | Out-Null; $timer.Start() })
        [void]$f.ShowDialog()
        $f.Dispose()
        return $script:stopped
    }

    $first = $true
    while ((Get-Date) -lt $end -and (Test-Path $Cfg)) {
        $seb = Get-Process -Name 'SafeExamBrowser', 'SafeExamBrowser.Client' -ErrorAction SilentlyContinue
        if (-not $seb) {
            if (Show-Cover ($(if ($first) { 3 } else { 5 }))) {
                Set-Content -Path $stopFlag -Value $c.end -Encoding ASCII
                break
            }
            try { Start-Process -FilePath $c.sebExe -ArgumentList ('"' + $c.sebFile + '"') } catch { }
            Start-Sleep -Seconds 12                     # SEB takes a few seconds to start
        } else {
            Start-Sleep -Seconds 2
        }
        $first = $false
    }
    $mutex.ReleaseMutex()
    exit 0
}

Write-Host 'Use START-EXAM-GUARD.bat to set up, REMOVE-EXAM-GUARD.bat to remove.'
