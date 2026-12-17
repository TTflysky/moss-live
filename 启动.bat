@echo off
chcp 65001 >nul
title moss-live 实时语音
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 node，先装 Node.js 22 或更新版本：https://nodejs.org/
  pause
  exit /b 1
)

if not exist "server\certs\cert.pem" (
  echo 第一次运行：正在生成本机 HTTPS 证书……
  python tools\make-cert.py
  if errorlevel 1 (
    echo 证书生成失败。手机端需要它才能用麦克风，请先装 Python 3 + cryptography。
    pause
    exit /b 1
  )
)

echo 启动中，窗口不要关。手机连同一个 WiFi 后，用下面打印的 https 地址打开。
echo.
node server\server.mjs
pause
