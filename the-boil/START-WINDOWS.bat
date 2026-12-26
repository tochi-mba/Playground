@echo off
title THE BOIL - LAN Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed on this PC yet!
  echo Download the LTS version from https://nodejs.org/ and run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies (first time only)...
  call npm install
  if errorlevel 1 (
    echo.
    echo npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

if not exist "dist" (
  echo Building game client (first time only)...
  call npm run build
  if errorlevel 1 (
    echo.
    echo npm run build failed.
    pause
    exit /b 1
  )
)

echo.
echo Starting THE BOIL LAN server...
call npm start
if errorlevel 1 (
  echo.
  echo Server exited with an error.
  pause
)
