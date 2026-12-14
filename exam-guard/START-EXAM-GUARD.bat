@echo off
title Minerva exam guard - setup
if not exist "%~dp0minerva-guard.ps1" (
  echo.
  echo   Extract the ZIP first ^(right-click - Extract All^), then run this file from the extracted folder.
  echo.
  pause
  exit /b
)
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath \"%~f0\" -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0minerva-guard.ps1" -Install
echo.
pause
