@echo off
cd /d "%~dp0"
node open-console.mjs
if errorlevel 1 pause
