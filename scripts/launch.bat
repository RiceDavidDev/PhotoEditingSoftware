@echo off
rem Sets up, builds and opens one program: launch.bat lightroom, or launch.bat photoshop.
setlocal
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo This needs Node.js, which is not installed yet.
  echo Install the LTS version from the page that opens, then run this file again.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)

rem Both programs share node_modules and out, so only one launch may write to them
rem at a time. Windows lets one window hold launch.lock open for writing, and lets
rem go of it when that window finishes or is closed. That is the lock.
set "WAITING="
:prepare
set "HELD="
set "FAILED="
8>&2 2>nul (
  9>launch.lock (
    set "HELD=1"
    call :setup 2>&8
  )
)
if not defined HELD (
  if not defined WAITING echo The other program is being set up. This one opens when that is done.
  set "WAITING=1"
  ping -n 3 127.0.0.1 >nul
  goto prepare
)
if defined FAILED (
  pause
  exit /b 1
)

call npm run start:%1
if errorlevel 1 pause
exit /b

:setup
rem An update can add new parts to download. The copy of package-lock.json is made
rem last, so a missing or different copy means the install is unfinished or old.
fc /b package-lock.json node_modules\.installed-lock >nul 2>nul
if errorlevel 1 (
  echo Setting up. This happens after some updates and can take a few minutes.
  call npm install
  if errorlevel 1 goto failed
  copy /y package-lock.json node_modules\.installed-lock >nul
)
rem Downloads Electron itself, or does nothing if it is already here.
node node_modules\electron\install.js
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed
exit /b 0

:failed
set "FAILED=1"
exit /b 1
