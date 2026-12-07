@echo off
node "%~dp0desk.mjs" %*
if errorlevel 1 (
  pause
  exit /b 1
)
