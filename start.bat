@echo off
chcp 65001 >nul
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
cd /d "%~dp0"

rem 本机优先用 Microsoft Store 版 Python 3.13（PATH 里的 python 是占位符，直接跑会静默退出）
set "PY=%LOCALAPPDATA%\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" -c "import sys" >nul 2>nul
if errorlevel 1 (
  echo 未找到可用的 Python。请安装 Python 3.10+，或用 Docker 部署。
  pause
  exit /b 1
)

rem 前端是 Vite 构建的；dist 不存在时先构建
if not exist "dist\index.html" (
  echo 前端尚未构建，正在安装依赖并执行 npm run build...
  where npm >nul 2>nul
  if errorlevel 1 (
    echo 未找到 Node.js / npm，请先安装 Node.js 20+，或使用 Docker 部署。
    pause
    exit /b 1
  )
  call npm install || goto :build_error
  call npm run build || goto :build_error
)

echo ============================================
echo  亲属关系地图 - Web 服务
echo  关闭本窗口即停止服务
echo ============================================
echo.

"%PY%" run_backend.py --host 0.0.0.0 --port 8000 %*
echo.
echo 服务已退出。
pause
exit /b 0

:build_error
echo.
echo 前端构建失败，请查看上面的错误信息。
pause
exit /b 1