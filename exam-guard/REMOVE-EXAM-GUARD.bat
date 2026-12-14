@echo off
title Minerva exam guard - remove
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath \"%~f0\" -Verb RunAs"
  exit /b
)
if exist "%ProgramData%\MinervaExamGuard\minerva-guard.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ProgramData%\MinervaExamGuard\minerva-guard.ps1" -Remove
) else if exist "%~dp0minerva-guard.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0minerva-guard.ps1" -Remove
) else (
  echo   The exam guard is not on this laptop.
)
echo.
pause
