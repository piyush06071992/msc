@echo off
cd /d "%~dp0"
call firebase functions:log --only minervaStudentPullV2 --project shop-portal-bbbbb
pause
