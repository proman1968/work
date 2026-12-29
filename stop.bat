@echo off
setlocal
set "WORK_DIR=%~dp0"
if "%WORK_DIR:~-1%"=="\" set "WORK_DIR=%WORK_DIR:~0,-1%"
pushd "%WORK_DIR%" >nul

rem Node: приватный рантайм инсталлятора (..\bin\node\current) либо системный из PATH.
set "NODE_EXE=node"
if exist "%WORK_DIR%\..\bin\node\current\node.exe" set "NODE_EXE=%WORK_DIR%\..\bin\node\current\node.exe"
if "%NODE_EXE%"=="node" (
    where node >nul 2>nul
    if errorlevel 1 (
        echo [WORK] Node.js не найден в PATH.
        popd >nul
        exit /b 1
    )
)

set "AS_SCRIPT=%WORK_DIR%\scripts\autostart.mjs"
if not exist "%AS_SCRIPT%" set "AS_SCRIPT=%WORK_DIR%\node_modules\odant-work\scripts\autostart.mjs"
if not exist "%AS_SCRIPT%" (
    echo [WORK] Не найден scripts\autostart.mjs
    popd >nul
    exit /b 1
)

rem Ручная остановка с маршрутизацией по владельцу (служба / задача / watchdog) + маркер остановки.
"%NODE_EXE%" "%AS_SCRIPT%" stop "--root=%WORK_DIR%"
set "RC=%ERRORLEVEL%"
popd >nul
exit /b %RC%
