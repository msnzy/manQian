@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo [FonTags] Node.js not found in PATH. Install Node.js or add it to PATH first.
  exit /b 1
)
node "%~dp0hot-update.js" --watch %*
