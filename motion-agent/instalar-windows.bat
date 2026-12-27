@echo off
echo ============================================
echo  Instalando motion-agent como servicio
echo ============================================

:: Verificar que node este disponible
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo ERROR: Node.js no encontrado. Instalar desde https://nodejs.org
    pause
    exit /b 1
)

:: Verificar que ffmpeg este disponible
ffmpeg -version >nul 2>&1
if %errorlevel% neq 0 (
    echo ERROR: ffmpeg no encontrado en PATH.
    echo Descargar de https://ffmpeg.org/download.html
    echo Extraer y agregar la carpeta bin al PATH del sistema.
    pause
    exit /b 1
)

:: Instalar PM2 globalmente si no esta
pm2 --version >nul 2>&1
if %errorlevel% neq 0 (
    echo Instalando PM2...
    npm install -g pm2
    npm install -g pm2-windows-startup
)

:: Registrar el agente en PM2
pm2 start index.js --name motion-agent
pm2 save

:: Configurar inicio automatico con Windows
pm2-startup install

echo.
echo ============================================
echo  motion-agent instalado correctamente
echo  Se iniciara automaticamente con Windows.
echo.
echo  Comandos utiles:
echo    pm2 logs motion-agent    -- ver logs
echo    pm2 restart motion-agent -- reiniciar
echo    pm2 stop motion-agent    -- detener
echo ============================================
pause
