@echo off
setlocal
set "PH_NODE=%~dp0tools\node.exe"
if not exist "%PH_NODE%" set "PH_NODE=node"
"%PH_NODE%" "%~dp0scripts\bin\ph.mjs" verify "%~dp0verify.example.json" --profile practice08 %*
set "PH_RESULT=%errorlevel%"
if not "%PH_RESULT%"=="0" pause
exit /b %PH_RESULT%
