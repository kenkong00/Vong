@echo off
setlocal
cd /d "%~dp0"
title vong video site
powershell -NoProfile -ExecutionPolicy Bypass -File ".vong\launch.ps1" %*
if errorlevel 1 pause
