@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Litora 1.0.7 - Development

where node >nul 2>nul
if errorlevel 1 goto no_node
node -e "const v=process.versions.node.split('.').map(Number); process.exit(v[0]>22 || (v[0]===22 && v[1]>=12) ? 0 : 1)"
if errorlevel 1 goto old_node
where npm >nul 2>nul
if errorlevel 1 goto no_npm

if not exist node_modules (
  echo Installing dependencies...
  call npm ci
  if errorlevel 1 goto failed
)
call npm run dev
if errorlevel 1 goto failed
exit /b 0

:no_node
echo ERROR: Node.js 22.12 or newer was not found.
goto failed
:old_node
echo ERROR: Node.js 22.12 or newer is required.
node -v
goto failed
:no_npm
echo ERROR: npm was not found.
goto failed
:failed
echo.
echo Development launch failed. See the error above.
pause
exit /b 1
