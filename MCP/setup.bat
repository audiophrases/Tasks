@echo off
rem Google Tasks connector for Claude - guided setup. Double-click to run; safe to run again.
setlocal
cd /d "%~dp0"
title Google Tasks connector setup

where node >nul 2>nul
if errorlevel 1 goto nonode

if not exist "node_modules\wrangler\bin\wrangler.js" (
  echo Installing what the setup needs. This takes a minute...
  call npm install --no-audit --no-fund
  if errorlevel 1 goto npmfailed
)

node "scripts\setup.mjs"
set "RESULT=%ERRORLEVEL%"
echo.
pause
exit /b %RESULT%

:nonode
echo Node.js is needed but isn't installed.
echo Opening https://nodejs.org - install the LTS version, then run this file again.
start "" "https://nodejs.org"
echo.
pause
exit /b 1

:npmfailed
echo.
echo Installing failed. Check your internet connection and run this file again.
echo.
pause
exit /b 1
