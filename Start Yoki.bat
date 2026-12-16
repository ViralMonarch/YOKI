@echo off
title Yoki (close this window to stop the app)
cd /d "%~dp0"
if not exist ".next\BUILD_ID" (
  echo First run: building the app...
  call npm run build
)
echo Checking the YouTube downloader for updates...
if exist "tools\yt-dlp.exe" (
  "tools\yt-dlp.exe" -U >nul 2>&1
) else (
  python -m pip install --quiet --upgrade "yt-dlp[default]" >nul 2>&1
)
echo Yoki is running at http://localhost:3210
echo Keep this window open while you sing. Close it to stop.
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3210"
call npx next start -p 3210
