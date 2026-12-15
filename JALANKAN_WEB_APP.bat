@echo off
title BOT RAPIKAN PDF PRO - Web App
cd /d "%~dp0"
echo ========================================================
echo   MEMBUKA BOT RAPIKAN PDF PRO DI BROWSER...
echo   Jangan tutup jendela ini selama memakai aplikasi.
echo ========================================================
node server.mjs --open
pause
