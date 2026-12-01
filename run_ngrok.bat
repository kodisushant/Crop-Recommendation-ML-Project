@echo off
setlocal
title Crop Advisor - ngrok Public Tunnel
cd /d "%~dp0"

echo.
echo ========================================
echo       CROP ADVISOR - PUBLIC TUNNEL
echo ========================================
echo.

if not exist "ngrok.exe" (
    echo ERROR: ngrok.exe was not found in this folder.
    pause
    exit /b 1
)

echo Checking local Crop Advisor backend on port 8000...
netstat -ano | findstr ":8000 " | findstr "LISTENING" >nul
if errorlevel 1 (
    if exist ".venv\Scripts\python.exe" (
        echo Backend not running yet. Starting Crop Advisor server + SQLite DB...
        start "Crop Advisor Backend" cmd /k ".venv\Scripts\python.exe -m uvicorn src.crop_advisor.main:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips *"
        timeout /t 4 /nobreak >nul
    )
)

echo Starting ngrok tunnel to port 8000 (exposes UI, Backend API, and Portal DB)...
echo Public URL will open the Crop Advisor UI at /, Portal at /login, and API Docs at /docs.
echo Keep this window open while sharing your public URL!
echo.

ngrok.exe http 8000
pause
