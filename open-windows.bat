@echo off
rem Opens the journal in its own app window (no tabs, no address bar).
set "URL=https://natalivm.github.io/voice-trade-journal/"
where chrome >nul 2>nul && (start "" chrome --app="%URL%" --window-size=1280,860 & exit /b)
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app="%URL%" --window-size=1280,860 & exit /b)
start "" msedge --app="%URL%" --window-size=1280,860
