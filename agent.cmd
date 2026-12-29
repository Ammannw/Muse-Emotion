@echo off
setlocal
if /i "%~1"=="web" (
  "%~dp0runtime\node.exe" --disable-warning=ExperimentalWarning "%~dp0server\index.mjs" --open
) else (
  "%~dp0runtime\node.exe" --disable-warning=ExperimentalWarning "%~dp0tools\workbench.mjs" %*
)
exit /b %errorlevel%
