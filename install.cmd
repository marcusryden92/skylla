@echo off
rem Skylla setup: one or both providers, dependencies, PATH and shortcut.
setlocal
cd /d "%~dp0"
if /i "%~1"=="--help" goto usage
if /i "%~1"=="/?" goto usage
set "provider=%~1"
if not defined provider (
  choice /C COB /M "Install [C]laude Code, [O]penAI Codex, or [B]oth"
  if errorlevel 255 exit /b 1
  if not errorlevel 1 exit /b 1
  if errorlevel 3 (set "provider=both") else if errorlevel 2 (set "provider=openai") else (set "provider=claude")
)
if /i not "%provider%"=="claude" if /i not "%provider%"=="openai" if /i not "%provider%"=="both" (
  echo Unknown provider "%provider%". Use claude, openai, or both.
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo node not found - trying to install via winget...
  where winget >nul 2>nul || (echo ERROR: no winget either. Install node manually from nodejs.org & pause & exit /b 1)
  winget install --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo node installed. Open a NEW terminal and run install.cmd again ^(PATH needs a fresh shell^).
  if "%~1"=="" pause
  exit /b 1
)

node -e "if (+process.versions.node.split('.')[0] < 22) process.exit(1)"
if errorlevel 1 (
  echo Skylla requires Node 22 or later. Update Node, then rerun setup.
  exit /b 1
)

echo installing dependencies...
where pnpm >nul 2>nul && (call pnpm install --frozen-lockfile) || (call npm ci)
if errorlevel 1 (echo ERROR: dependency install failed & exit /b 1)

if /i not "%provider%"=="openai" (
  where claude >nul 2>nul || call npm install -g @anthropic-ai/claude-code
  if errorlevel 1 exit /b 1
  echo Claude Code: open a new terminal and run "claude" to sign in.
)
if /i not "%provider%"=="claude" (
  where codex >nul 2>nul || call npm install -g @openai/codex@0.180.0
  if errorlevel 1 exit /b 1
  echo Codex: open a new terminal and run "codex login" to sign in with ChatGPT.
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 exit /b 1

echo.
echo Use "skylla" in a new terminal or double-click Skylla.lnk.
if "%~1"=="" pause
exit /b 0

:usage
echo Usage: install.cmd [claude ^| openai ^| both]
exit /b 0
