@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22 first: https://nodejs.org/en/download & goto :fail)
node -e "if(process.versions.node.split('.')[0]!=='22')process.exit(1)" || (echo Node.js 22 is required. & goto :fail)
where firebase >nul 2>nul || (echo Install Firebase CLI with: npm install -g firebase-tools & goto :fail)
echo Minerva student pull v2 - project shop-portal-bbbbb
echo Original MSC repository must remain outside this folder.
echo This deploys HEALTH mode only, with no student data or writes.
set /p OK=Type CONNECT-ONLY to continue: 
if /i not "%OK%"=="CONNECT-ONLY" goto :fail
call firebase login || goto :fail
call firebase projects:list || goto :fail
echo Paste the newly generated matching ERP key at the Firebase secret prompt.
call firebase functions:secrets:set MPS2_PAIRING_KEY --project shop-portal-bbbbb || goto :fail
>functions\.env.shop-portal-bbbbb echo MPS2_MODE=health
>>functions\.env.shop-portal-bbbbb echo MPS2_WRITE_GATE=NO
pushd functions
call npm install
if errorlevel 1 (popd & goto :fail)
popd
echo If asked to delete any existing function, answer No or cancel.
call firebase deploy --only functions:minerva-student-pull-v2 --project shop-portal-bbbbb || goto :fail
call firebase functions:list --project shop-portal-bbbbb
 echo Look for minervaStudentPullV2 in asia-south1.
echo Open WordPress Minerva ERP - Student Sync v2 and check Last worker report.
pause
exit /b 0
:fail
echo Setup stopped. Read the error above; do not enable student export.
pause
exit /b 1
