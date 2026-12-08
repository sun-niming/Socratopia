@echo off
chcp 65001 >nul
node "%~dp0tools\switch-llm.js" deepseek %*
echo.
pause
