@echo off
setlocal
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 or later.
  pause
  exit /b 1
)
node.exe "%~dp0server.mjs" --open
if errorlevel 1 pause
