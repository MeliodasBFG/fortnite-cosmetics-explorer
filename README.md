# Fortnite Cosmetics Explorer

Aplicación de escritorio para Windows 10/11 (Tauri v2 + Rust + React/Three.js + CUE4Parse) que explora, previsualiza en 3D y reproduce el audio original de **todos los cosméticos instalados localmente en Fortnite** en modo estrictamente de solo lectura.

## Características principales

- **Pipeline desatendido de Fortnite**: detecta automáticamente la build instalada y cualquier actualización futura, obtiene y valida con CUE4Parse las claves AES (`mainKey` + `dynamicKeys`) y el archivo `.usmap`, y enumera el inventario real directamente desde los archivos del juego.
- **Modelos 3D originales (prioridad dura)**: extrae y cachea localmente las mallas glTF/GLB (LOD0 + texturas PBR + variantes de estilo), nunca sustituye un cosmético del juego por modelos inventados.
- **Constructor de Taquilla Completa 3D (Estudio)**: combina Skin + Mochila/Mascota + Pico (con animación y sonido de golpe) + Zapatillas + Ala delta + Baile con objetos 3D, VFX y audio RADA original.
- **Visor 3D profesional**: pantalla completa, botón para ocultar plataforma, modo **Ocultar HUD** limpio con tecla configurable en Ajustes (`Esc` por defecto), captura PNG/PNG transparente y grabación WebM/MP4 a 60 FPS con audio original.
- **Música de Sala en segundo plano** y **previsualización de Envoltorios (Wraps) en 3D** sobre armas y vehículos reales.
- **Comparador visual de parches** y **auto-actualización integrada desde GitHub**.

---

## Cómo subir este proyecto a GitHub

1. Crea un repositorio nuevo (público) en GitHub, por ejemplo: `https://github.com/TU-USUARIO/fortnite-cosmetics-explorer`.
2. Desde esta carpeta, conecta tu repositorio y haz `push`:

```powershell
git remote add origin https://github.com/TU-USUARIO/fortnite-cosmetics-explorer.git
git branch -M main
git push -u origin main
```

3. En la pestaña **Actions** de tu repositorio verás ejecutarse automáticamente el workflow **Build & Auto-Release Portable EXE**. En unos minutos publicará en **Releases (`latest`)**:
   - `FortniteCosmeticsExplorer.exe` (ejecutable portátil único con tu repositorio de GitHub ya configurado dentro)
   - `latest.json` (manifiesto con commit, mensaje de cambio y hash SHA-256)

---

## Cómo funcionan las actualizaciones automáticas para tu amigo

- **Envíale a tu amigo el `FortniteCosmeticsExplorer.exe`** descargado de la Release de GitHub (o si le envías el compilado localmente antes de subir a GitHub, solo tiene que pegar `TU-USUARIO/fortnite-cosmetics-explorer` una vez en **Configuración → Actualizaciones automáticas de la aplicación (GitHub)**).
- A partir de ahí, **cada vez que subas cualquier cambio (`git push`) a `main` en GitHub**:
  1. GitHub Actions compila y verifica automáticamente el nuevo ejecutable portátil y actualiza la Release `latest`.
  2. La aplicación de tu amigo comprueba GitHub al abrirse y cada 30 minutos (o manualmente desde Configuración).
  3. Aparece una barra superior con el cambio publicado y el botón **«Actualizar ahora»**.
  4. Al pulsar **«Actualizar ahora»**, la app descarga el nuevo `.exe` desde GitHub, verifica la firma PE y el hash **SHA-256**, reemplaza el ejecutable de forma atómica con copia de respaldo y se reinicia sola en la nueva versión.

---

## Desarrollo local y compilación portátil

Requisitos: Node.js 22+, Rust stable, `.NET 10 SDK`.

```powershell
# 1. Instalar dependencias y preparar CUE4Parse
npm install
npm run setup:cue4parse

# 2. Ejecutar en modo desarrollo
npm run tauri dev

# 3. Ejecutar tests (Frontend + Rust + Pipeline)
npm test
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Compilar el ejecutable portátil único en dist-portable\FortniteCosmeticsExplorer.exe
.\scripts\build-portable.ps1 -GithubRepo "TU-USUARIO/fortnite-cosmetics-explorer"
```
