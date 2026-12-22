@echo off
chcp 65001 >nul
title Controle Pessoal Financeiro
cd /d "%~dp0"

set "ABRIR_NAVEGADOR=1"

:iniciar
cls
echo ===================================================
echo        Controle Pessoal Financeiro
echo ===================================================
echo.
echo Encerrando instancias antigas (portas 3001 e 8080)...
call :parar_porta 3001
call :parar_porta 8080

echo - Backend SQLite:  http://localhost:3001
echo - Frontend Web:    http://localhost:8080/dashboard
echo.
if "%ABRIR_NAVEGADOR%"=="1" (
    echo Iniciando servidores e preparando para abrir no navegador...
    start /b "" cmd /c "ping 127.0.0.1 -n 6 >nul & start http://localhost:8080/dashboard"
    set "ABRIR_NAVEGADOR=0"
) else (
    echo Reiniciando servidores...
)
echo (Mantenha esta janela aberta enquanto estiver usando o sistema)
echo (Pressione Ctrl+C para parar e escolher Reiniciar ou Sair)
echo ===================================================
echo.

:: Executa os servidores (backend + frontend) diretamente nesta janela principal
call npm run dev

echo.
echo ===================================================
echo Os servidores foram interrompidos.
echo   [R] Reiniciar servidores
echo   [N] Reiniciar e abrir no navegador
echo   [S] Sair
echo ===================================================
choice /C RNS /N /M "Escolha uma opcao (R/N/S): "
if errorlevel 3 goto fim
if errorlevel 2 (
    set "ABRIR_NAVEGADOR=1"
    goto iniciar
)
goto iniciar

:parar_porta
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%~1 " ^| findstr "LISTENING"') do (
    if not "%%a"=="0" (
        taskkill /F /T /PID %%a >nul 2>&1
    )
)
exit /b 0

:fim
call :parar_porta 3001
call :parar_porta 8080
echo Servidores encerrados.
exit /b 0
