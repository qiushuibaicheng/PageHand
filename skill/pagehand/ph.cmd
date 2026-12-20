@echo off
setlocal
set "PH_NODE=%~dp0tools\node.exe"
if not exist "%PH_NODE%" set "PH_NODE=node"
if "%~1"=="" (
  "%PH_NODE%" "%~dp0scripts\bin\ph.mjs" pages
  if errorlevel 1 pause
) else (
  "%PH_NODE%" "%~dp0scripts\bin\ph.mjs" %*
)
exit /b %errorlevel%
