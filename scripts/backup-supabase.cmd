@echo off
REM Rey Credit -- download a full copy of the Supabase database to this computer (Windows).
REM Needs Node.js (already installed for this project). Uses the official Supabase CLI through npx.
REM
REM 1. In Supabase: Project -> Connect -> "Session pooler" -> copy the connection string (URI).
REM 2. In this window, set it for THIS window only (it is not saved anywhere):
REM        set SUPABASE_DB_URL=postgresql://postgres.xxxx:YOUR-DB-PASSWORD@aws-0-....pooler.supabase.com:5432/postgres
REM 3. Run:  scripts\backup-supabase.cmd
REM The copy goes to %USERPROFILE%\ReyCreditBackups\<date-time>\ . It contains borrowers' personal data:
REM keep it encrypted / off-line, never in Git, never in chat or email.

if "%SUPABASE_DB_URL%"=="" (
  echo SUPABASE_DB_URL is not set. See the instructions at the top of this file.
  exit /b 1
)
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HHmm"') do set STAMP=%%i
set OUT=%USERPROFILE%\ReyCreditBackups\%STAMP%
mkdir "%OUT%" || exit /b 1
echo Saving to %OUT%
call npx --yes supabase@latest db dump --db-url "%SUPABASE_DB_URL%" -f "%OUT%\roles.sql" --role-only || goto :fail
call npx --yes supabase@latest db dump --db-url "%SUPABASE_DB_URL%" -f "%OUT%\schema.sql" || goto :fail
call npx --yes supabase@latest db dump --db-url "%SUPABASE_DB_URL%" -f "%OUT%\data.sql" --use-copy --data-only || goto :fail
echo.
echo Done. Files: roles.sql, schema.sql, data.sql in %OUT%
echo Next: run backup-check.sql in the Supabase SQL Editor and save its result next to the files.
exit /b 0
:fail
echo Backup FAILED. Nothing was changed in the database.
exit /b 1
