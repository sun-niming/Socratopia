@echo off
chcp 65001 >nul
node "%~dp0tools\switch-llm.js" gemini %*
echo.
pause
