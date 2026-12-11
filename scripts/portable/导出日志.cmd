@echo off
setlocal
chcp 65001 >nul
"%~dp0runtime\node.exe" "%~dp0app\bin\feishu-codex-bridge.mjs" logs --export
set "bridge_export_result=%errorlevel%"
pause
exit /b %bridge_export_result%
