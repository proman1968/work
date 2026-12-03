@echo off
setlocal
set "WORK_DIR=%~dp0"
if "%WORK_DIR:~-1%"=="\" set "WORK_DIR=%WORK_DIR:~0,-1%"
pushd "%WORK_DIR%" >nul

where node >nul 2>nul
if errorlevel 1 (
    echo [WORK] Node.js не найден в PATH. Установите Node.js 22+ и повторите запуск.
    popd >nul
    exit /b 1
)

set "WD_SCRIPT=%WORK_DIR%\scripts\watchdog.mjs"
if not exist "%WD_SCRIPT%" set "WD_SCRIPT=%WORK_DIR%\node_modules\odant-work\scripts\watchdog.mjs"
if not exist "%WD_SCRIPT%" (
    echo [WORK] Не найден scripts\watchdog.mjs
    popd >nul
    exit /b 1
)

node "%WD_SCRIPT%" --start "--root=%WORK_DIR%"
set "RC=%ERRORLEVEL%"
popd >nul
exit /b %RC%
