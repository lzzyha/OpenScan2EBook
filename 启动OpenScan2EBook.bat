@echo off
chcp 65001 >nul
title OpenScan2EBook
cd /d "%~dp0"

echo.
echo   OpenScan2EBook
echo   ----------------------------------------
echo   启动后会打印本机地址和访问口令。
echo   手机和电脑要连同一个 Wi-Fi。
echo   关掉这个窗口就等于停止服务。
echo.

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server\bookserver.py
  goto end
)

where python >nul 2>nul
if %errorlevel%==0 (
  python server\bookserver.py
  goto end
)

echo 没找到 Python。请先安装 Python 3.9 或更高版本，安装时勾选 "Add python.exe to PATH"。
pause

:end
pause