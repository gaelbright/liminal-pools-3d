# LIMINAL POOLS 3D

Juego 3D de exploración **no lineal** ambientado en las *Poolrooms*, pensado para **móvil** (también funciona en escritorio). Usa un motor **WebGL2** propio escrito en JavaScript puro: no tiene dependencias ni assets externos y no hace falta compilar nada.

## Cómo jugar

- **Opción rápida:** abre `standalone.html` en cualquier navegador compatible con WebGL2. Es un solo archivo con todo incluido.
- **Versión modular / PWA:** sirve la carpeta con un servidor estático y abre `index.html`:

  ```bash
  python3 -m http.server 8080
  # luego abre http://localhost:8080
  ```

- **GitHub Pages:** activa Pages en *Settings → Pages* con la rama `main` y la carpeta raíz (`/`), y el juego queda publicado en `https://<usuario>.github.io/<repo>/`.

### APK de Android (GitHub Actions)

1. Abre la pestaña **Actions** del repositorio y elige **Generar APK**.
2. Pulsa **Run workflow** → **Run workflow**. También se ejecuta solo en cada push a `main`.
3. Cuando el run termine (✅, unos 3–5 minutos), entra en él y descarga **LiminalPools3D-APK** en la sección *Artifacts*.
4. Descomprime el `.zip`, copia el `.apk` al teléfono, ábrelo y acepta *Instalar apps de origen desconocido*.

La app usa [Capacitor](https://capacitorjs.com/) para empaquetar el juego, así que funciona sin conexión. Abre en pantalla completa inmersiva y mantiene la pantalla encendida. Para compilarla en tu equipo (necesitas JDK 21 y Android SDK): `npm ci && npm run apk`.

### Controles

| Acción | Móvil | Teclado / Ratón |
|---|---|---|
| Moverse / nadar | Pulgar izquierdo (joystick) | `WASD` / flechas, `Shift` para correr |
| Mirar | Deslizar con el pulgar derecho | Ratón (clic para bloquear el puntero) |
| Interactuar | Tocar el aviso o la pantalla | `E` / `Enter` |
| Pulso de Eco | Botón **Eco** | `Q` |
| Linterna | Botón **Luz** | `F` |
| Agacharse | Botón **Bajar** | `C` |
| Plano Hidráulico | Icono de mapa | `M` / `Tab` |

## Contenido

- **6 zonas interconectadas**, que puedes recorrer en cualquier orden: El Atrio Solar, La Galería de Columnas, Baños Termales de Ámbar, La Rotonda del Óculo, La Cisterna Esmeralda y El Acueducto Suspendido.
- **2 circuitos hidráulicos** (4 válvulas) que suben o bajan el agua en tiempo real: al inundar, flotas hasta santuarios elevados; al drenar, aparecen túneles y una cámara secreta.
- **5 resonadores**, **6 anomalías**, una compuerta de atajo y **3 finales**: Ascenso Solar, Umbral del Sumidero y Sueño Lúcido (secreto).

## Gráficos y audio

- Azulejos cerámicos PBR con biselado, juntas y franja húmeda, más iluminación global y oclusión ambiental precalculadas.
- Agua con reflejos planares, refracción, absorción Beer-Lambert, cáusticas cromáticas y ondas al caminar.
- Rayos de luz volumétricos, bloom y mapeo tonal ACES. Tres niveles de calidad: Fluido, Alto y Ultra.
- Audio procedural con Web Audio API: reverberación de piscina, pasos según la profundidad del agua, gotas y sonar espacial.

## Estructura

```
index.html            Punto de entrada (PWA)
manifest.json, sw.js  Instalación y caché offline
css/styles.css        Interfaz móvil
js/math.js            Matrices y utilidades
js/shaders.js         Shaders GLSL ES 3.00
js/world.js           Generador del mundo + iluminación precalculada
js/renderer.js        Renderizador WebGL2 de 4 pasadas
js/audio.js           Motor de audio procedural
js/ui.js              Controles táctiles, HUD y mapa
js/main.js            Lógica de juego y físicas
build-standalone.mjs  Genera standalone.html (node build-standalone.mjs)
standalone.html       Versión de un solo archivo
```
