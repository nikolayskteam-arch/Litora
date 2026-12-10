@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Litora 1.10.1 - Portable EXE Builder

echo.
echo  LITORA 1.10.1 - сборка Portable EXE для Windows x64
echo  ================================================
echo.

where node >nul 2>nul
if errorlevel 1 goto no_node

node -e "const v=process.versions.node.split('.').map(Number); process.exit(v[0]>22 || (v[0]===22 && v[1]>=12) ? 0 : 1)"
if errorlevel 1 goto old_node

where npm >nul 2>nul
if errorlevel 1 goto no_npm

echo Node.js:
node -v
echo npm:
call npm -v
echo.

echo [1/3] Установка зависимостей...
call npm ci
if errorlevel 1 goto failed

echo.
echo [2/3] Проверка исходников и тестов...
call npm run check
if errorlevel 1 goto failed

echo.
echo [3/3] Сборка Portable EXE...
call npm run dist:win
if errorlevel 1 goto failed

echo.
echo ================================================
echo УСПЕШНО! Сборка завершена.
echo Файл: release-1.10.1\Litora-1.10.1-x64-Portable.exe
echo ================================================
echo.
pause
exit /b 0

:no_node
echo ОШИБКА: Node.js не найден.
echo Установи Node.js 22.12 LTS или новее с сайта https://nodejs.org/
goto failed

:old_node
echo ОШИБКА: Нужен Node.js версии 22.12 или новее.
echo Установленная версия:
node -v
goto failed

:no_npm
echo ОШИБКА: npm не найден. Переустанови Node.js вместе с npm.
goto failed

:failed
echo.
echo ================================================
echo СБОРКА НЕ ЗАВЕРШЕНА. Окно оставлено открытым.
echo Скопируй последние строки ошибки.
echo ================================================
echo.
pause
exit /b 1
