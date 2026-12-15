@echo off
title BOT RAPIKAN PDF PRO - Auto Folder Batch
cd /d "%~dp0"
echo ========================================================
echo   MERAPIKAN SEMUA FILE PDF SECARA OTOMATIS...
echo   (Taruh PDF di folder INPUT_PDF atau folder ini)
echo ========================================================
node cli.mjs
echo.
echo Membuka folder HASIL_RAPI...
explorer.exe "%~dp0HASIL_RAPI"
pause
