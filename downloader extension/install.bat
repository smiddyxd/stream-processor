@echo off
setlocal enabledelayedexpansion

echo ============================================
echo  YouTube Downloader - Setup
echo ============================================
echo.

:: Step 1: Get the extension ID from the user
echo After loading the extension in Chrome, find its ID:
echo   chrome://extensions  (look for the ID under the extension name)
echo.
set /p EXT_ID="Paste your extension ID here: "

if "%EXT_ID%"=="" (
    echo No extension ID provided. Exiting.
    pause
    exit /b 1
)

:: Step 2: Set paths
set "SCRIPT_DIR=%~dp0"
set "HOST_DIR=%SCRIPT_DIR%native-host"
set "BAT_PATH=%HOST_DIR%\host.bat"
set "MANIFEST_PATH=%HOST_DIR%\com.audiodownloader.host.json"

:: Step 3: Write the native messaging manifest with correct paths
:: The bat path needs forward slashes and escaped backslashes for JSON
set "BAT_PATH_JSON=%BAT_PATH:\=\\%"

(
echo {
echo   "name": "com.audiodownloader.host",
echo   "description": "YouTube Downloader native messaging host",
echo   "path": "%BAT_PATH_JSON%",
echo   "type": "stdio",
echo   "allowed_origins": ["chrome-extension://%EXT_ID%/"]
echo }
) > "%MANIFEST_PATH%"

echo.
echo [OK] Native messaging manifest written.

:: Step 4: Register in Windows registry
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.audiodownloader.host" /ve /t REG_SZ /d "%MANIFEST_PATH%" /f >nul 2>&1

echo [OK] Registry key added.

:: Step 5: Verify yt-dlp is installed
where yt-dlp >nul 2>&1
if errorlevel 1 (
    echo.
    echo [WARNING] yt-dlp not found in PATH!
    echo Install it with:  pip install yt-dlp
    echo.
) else (
    echo [OK] yt-dlp found.
)

:: Step 6: Verify python is installed
where python >nul 2>&1
if errorlevel 1 (
    echo [WARNING] Python not found in PATH!
) else (
    echo [OK] Python found.
)

echo.
echo ============================================
echo  Setup complete! Restart Chrome to activate.
echo ============================================
echo.
echo Downloads will be saved to: %USERPROFILE%\Downloads\YouTube
echo.
pause
