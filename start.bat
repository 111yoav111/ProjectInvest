@echo off
rem ProjectInvest on Windows: double-click this file, or run start.bat (add -Dev for the dev server).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
if errorlevel 1 pause
