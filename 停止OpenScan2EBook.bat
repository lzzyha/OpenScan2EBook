@echo off
chcp 65001 >nul
title 停止 OpenScan2EBook

set FOUND=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8443" ^| findstr "LISTENING"') do (
  echo 停止进程 %%p
  taskkill /PID %%p /F >nul
  set FOUND=1
)

if defined FOUND (
  echo 已停止。
) else (
  echo 8443 端口上没有服务在跑。
)
timeout /t 3 >nul