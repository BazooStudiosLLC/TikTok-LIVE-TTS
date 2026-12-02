@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 or 24 LTS from https://nodejs.org/ and open this launcher again.
  pause
  exit /b 1
)
if not exist "node_modules\tiktok-live-connector\package.json" goto install
if not exist "node_modules\franc\package.json" goto install
goto launch
:install
where npm.cmd >nul 2>nul
if errorlevel 1 goto demo
call npm.cmd install --omit=dev
if not errorlevel 1 goto launch
:demo
echo LIVE dependencies are unavailable. The desk will open with local test features.
:launch
node server.mjs --open
if errorlevel 1 pause
