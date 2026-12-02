@echo off
setlocal enabledelayedexpansion
title GlyphReel Launcher
cd /d "%~dp0"

echo.
echo   G L Y P H R E E L
echo   Starting local app...
echo.

REM ==========================================================================
REM 1. First-run setup: download portable Node + FFmpeg if they are missing.
REM    Later runs reuse tools\env.bat and start almost instantly.
REM ==========================================================================
set "NEED_SETUP=0"
if not exist "tools\env.bat" set "NEED_SETUP=1"

if "%NEED_SETUP%"=="1" goto :run_setup

REM env.bat exists - make sure its Node path is still valid.
call "tools\env.bat"
if not defined NODE_EXE set "NEED_SETUP=1"
if defined NODE_EXE if not exist "%NODE_EXE%" set "NEED_SETUP=1"

if "%NEED_SETUP%"=="1" goto :run_setup
goto :setup_done

:run_setup
echo   [setup] Checking tools (first run only)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"
if errorlevel 1 (
  echo.
  echo   Setup failed. This usually means there is no internet connection.
  echo   Connect to the internet and run run.bat again.
  echo.
  pause
  exit /b 1
)

:setup_done
call "tools\env.bat"

REM ==========================================================================
REM 2. Start the server in its own window so its logs stay visible.
REM    Closing that window stops the server cleanly.
REM ==========================================================================
if not exist "server\server.js" (
  echo   Could not find server\server.js - the repo may be incomplete.
  pause
  exit /b 1
)

if not exist "temp" mkdir "temp"
if exist "temp\server.port" del "temp\server.port" >nul 2>&1

echo   Starting server...
start "GlyphReel Server" "%NODE_EXE%" "%~dp0server\server.js"

REM ==========================================================================
REM 3. Wait for the server to write its chosen port, then open the browser.
REM ==========================================================================
set "PORT="
set /a TRIES=0

:wait_for_port
if exist "temp\server.port" (
  set /p PORT=<temp\server.port
  set "PORT=!PORT: =!"
  goto :port_ready
)
set /a TRIES+=1
if !TRIES! GEQ 60 goto :port_timeout
REM ping is used as a 1-second delay because it also works when this
REM launcher is started from a shell with redirected console input.
ping -n 2 127.0.0.1 >nul
goto :wait_for_port

:port_timeout
echo.
echo   The server did not start in time. Check the "GlyphReel Server" window
echo   for an error message, then try again.
echo.
pause
exit /b 1

:port_ready
echo   Opening http://127.0.0.1:!PORT! in your browser...
start "" "http://127.0.0.1:!PORT!/"

echo.
echo   GlyphReel is running. Keep the "GlyphReel Server" window open.
echo   Close that window whenever you want to stop the app.
echo.
ping -n 4 127.0.0.1 >nul
exit /b 0
