@echo off
chcp 65001 >nul
title BOTbuddy
rem Silent launch: VBS starts Electron directly, no console window.
start "" wscript.exe "%~dp0launch.vbs"
exit /b
