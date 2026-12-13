@echo off
cd /d "%~dp0"
echo Starting DevBaton at http://127.0.0.1:47653/
call npm run desktop
if errorlevel 1 (pause & exit /b 1)
call npm run open -- -full
