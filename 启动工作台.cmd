@echo off
cd /d "%~dp0"
"%~dp0runtime\node.exe" --disable-warning=ExperimentalWarning server/index.mjs --open
if errorlevel 1 pause
