@echo off
chcp 65001 >nul
title VoiceStudio
cd /d "%~dp0frontend"

echo ============================================
echo   VoiceStudio (Tauri 2 / React / Python Sidecar)
echo ============================================
echo.

:: Kill conflicting processes on common ports (5173, 8765, 5055)
for %%p in (5173 8765 5055) do (
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":%%p"') do (
        taskkill /F /PID %%a >nul 2>&1
    )
)

:: Kill specific app/runtime processes
taskkill /F /IM voicestudio-ui.exe >nul 2>&1
taskkill /F /IM camoufox.exe >nul 2>&1

:: CHI giet python CUA THU MUC NAY (server.py / voice_pro), khong dung den
:: cac tien trinh python khac dang chay tren may nhu truoc day.
powershell -NoProfile -Command "$r='%~dp0'; Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'python.exe' -or $_.Name -eq 'pythonw.exe') -and $_.CommandLine -like ('*' + $r + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

if not exist "node_modules\@tauri-apps" (
  echo [1/2] Cai dat thu vien lan dau, vui long doi vai phut...
  call npm.cmd install
) else (
  echo [1/2] Thu vien: OK
)

echo [2/2] Dang mo app voi Tauri 2...
call npm.cmd run dev:tauri

echo.
echo App da dong.
pause
