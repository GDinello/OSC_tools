@echo off
REM Double-click to start the OSC bridge (Windows).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed yet. Opening https://nodejs.org ...
  echo   Install the LTS version, then double-click this file again.
  start "" "https://nodejs.org"
  pause
  exit /b 1
)
node bridge\osc-bridge.js --open %*
pause
