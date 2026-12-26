@echo off
rem Shows the pairing QR for the Even app (starts the bridge first if needed). Safe to double-click.
cd /d "%~dp0..\.."
call npm run qr
echo.
pause
