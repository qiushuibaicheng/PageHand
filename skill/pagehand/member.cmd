@echo off
setlocal
set "PH_NODE=%~dp0tools\node.exe"
if not exist "%PH_NODE%" set "PH_NODE=node"
"%PH_NODE%" "%~dp0scripts\bin\ph.mjs" open "file:///%~dp0scripts\tests\team.html" --profile member06 %*
if errorlevel 1 pause
