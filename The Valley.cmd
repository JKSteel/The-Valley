@echo off
rem Double-click to start The Valley. This window closes itself a few seconds
rem after the last valley tab is closed; it stays open if the server fails.
title The Valley
cd /d "%~dp0"
node serve.js --open --exit-when-closed
if errorlevel 1 pause
