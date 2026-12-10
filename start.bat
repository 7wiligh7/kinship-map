@echo off
chcp 65001 >nul
cd /d "%~dp0"

rem 本机优先用 Microsoft Store 版 Python 3.13（PATH 里的 python 是占位符）
set "PY=%LOCALAPPDATA%\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0\python.exe"
if not exist "%PY%" set "PY=python"

echo ============================================
echo  亲属关系地图 - Web 服务
echo  关闭本窗口即停止服务
echo ============================================
echo.

"%PY%" run_backend.py %*
echo.
echo 服务已退出。
pause