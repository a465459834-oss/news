@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 神州智讯 · 全国情报雷达...
start "" "http://127.0.0.1:3456"
node server.js
pause
