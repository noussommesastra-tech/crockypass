# CrockyPass — cómo seguir trabajando en otra PC

Paquete creado el 2026-12-18 desde la versión 1.0.1.

## Qué trae este paquete
- `src/` — código de la app (Electron: `main/` y `renderer/`)
- `scripts/` — pruebas (`test-crypto.js`, `smoke.js`) y generadores de íconos
- `build/` — ícono de la app, ícono de archivos `.crocky` y `updater.nsh` del instalador
- `docs/` — imágenes y capturas de pantalla
- `package.json` y `package-lock.json` — dependencias exactas
- `31641105_6200_8_05.svg` — arte original del cocodrilo
- `instalador/CrockyPass-Setup-1.0.1.exe` — instalador listo para **usar** la app
  (doble clic e instala; no hace falta Node.js). Sirve para usarla, no para editarla.

## Qué NO trae (se regenera)
- `node_modules/` (~460 MB) → se reinstala con `npm ci`
- `dist/` (~590 MB, instaladores y app desempaquetada) → se genera con `npm run dist`

## Pasos en la PC nueva
1. Instala **Node.js** (en la PC original se usó v26.14.0 / npm 11.21.3; usa esa versión o la LTS más cercana).
2. Descomprime este paquete en una carpeta, por ejemplo `Escritorio\crockypass`.
3. Abre una terminal en esa carpeta y ejecuta:
   ```
   npm ci
   ```
4. Comprueba que todo funciona:
   ```
   npm test
   npm start
   ```
5. Para generar el instalador:
   ```
   npm run dist
   ```
   y para el instalador de actualización (después de `npm run dist`):
   ```
   npm run dist:update
   ```

## Datos de usuario (bóvedas)
Las bóvedas creadas al probar la app NO van en este paquete: viven en
`%APPDATA%\CrockyPass\vaults` de cada PC. No hacen falta para desarrollar.
