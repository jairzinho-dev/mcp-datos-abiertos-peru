# mcp-datos-abiertos-peru

Servidor [Model Context Protocol (MCP)](https://modelcontextprotocol.io) **y app Android** que dan a un modelo de lenguaje acceso directo a la **Plataforma Nacional de Datos Abiertos del Perú** ([datosabiertos.gob.pe](https://www.datosabiertos.gob.pe)): buscar datasets, inspeccionarlos, calcular cifras sobre sus tablas (CSV, Excel XLSX/XLS y tablas dentro de ZIP) y leer sus documentos (PDF, Word DOCX y DOC, HTML) como Markdown, citando siempre la fuente.

- **Servidor MCP** (`src/server.js`): se conecta a Claude Desktop, VS Code o cualquier host MCP por stdio.
- **App Android** (`app/`): chat que lleva dentro el mismo servidor MCP y funciona con la API key de **cualquier LLM** (Gemini, Groq, OpenRouter, OpenAI, Claude, DeepSeek u otro compatible con OpenAI), con rotación automática entre keys y proveedores. Se instala en un teléfono o en emuladores como BlueStacks.

**Descargar el APK:** [última versión](https://github.com/jairzinho-dev/mcp-datos-abiertos-peru/releases/latest/download/datos-abiertos-peru.apk) · [todas las versiones](https://github.com/jairzinho-dev/mcp-datos-abiertos-peru/releases). Es un APK de release firmado, compilado por GitHub Actions.

Proyecto final del curso *Inteligencia Artificial Aplicada* (Universidad de Lima, 2026-2). Asociado al **ODS 16, meta 16.10**: garantizar el acceso público a la información.

> **Estado:** prueba de punta a punta superada contra el portal real (nov-2026): `node scripts/probar.js`.

## Qué expone

| Primitiva MCP | Nombre | Descripción |
|---|---|---|
| tool | `buscar_datasets` | Búsqueda por texto libre (BM25 sobre título, entidad, etiquetas y descripción), con filtros por entidad, formato y fecha |
| tool | `ver_dataset` | Metadatos y recursos (archivos) de un dataset, consultados en vivo |
| tool | `listar_entidades` | Entidades publicadoras y su número de datasets |
| tool | `previsualizar_recurso` | Columnas, tipos inferidos y primeras filas de una tabla: CSV, Excel (XLSX y XLS antiguo, elige hoja y detecta la fila de encabezados) o CSV/Excel dentro de un ZIP |
| tool | `consultar_recurso` | Filtros + agregaciones (contar, suma, promedio, min, max) sobre la tabla completa (CSV en streaming; ZIP descomprimido en streaming) |
| tool | `leer_documento` | PDF, Word (DOCX y DOC 97–2003), HTML, texto u hoja pequeña → Markdown (también dentro de un ZIP), con metadatos y paginación. PDF escaneados e imágenes (PNG, JPEG, WebP) con OCR |
| tool | `explorar_zip` | Contenido de un ZIP: archivos, tipos, tamaños y vista rápida de cada tabla |
| tool | `actualizar_catalogo` | Fuerza la recarga del índice local |
| resource | `pnda://catalogo/resumen` | Totales del catálogo |
| resource | `pnda://dataset/{nombre}` | Metadatos de un dataset |
| prompt | `analizar_datos_publicos` | Plantilla para responder una pregunta con datos y cita de fuente |

## Arquitectura

```
Host (Claude Desktop / VS Code) ──JSON-RPC 2.0 por stdio──▶ src/server.js ─┐
                                                                           ├─▶ src/core/servidor.js (tools, resources, prompts)
App Android: chat + agente ──JSON-RPC 2.0 en memoria─────▶ servidor MCP ───┘        │
      │                                                                    src/core/indice.js  BM25F sobre el catálogo
      └─▶ API del LLM elegido (key del usuario)                            src/core/ckan.js    API CKAN del portal
                                                                           src/core/csv.js     lectura y agregación de CSV
```

El núcleo (`src/core/`) es isomórfico: no usa APIs de Node. La red, el almacenamiento y los registros los aporta una *plataforma*: `src/plataforma-node.js` (fetch en streaming, caché en disco) o `app/src/plataforma-movil.js` (CapacitorHttp nativo, sin CORS; IndexedDB).

- **Búsqueda local:** el endpoint `package_search` del portal no funciona (Drupal interpreta `q` como ruta), así que se descarga el catálogo con `current_package_list_with_resources` y se indexa localmente.
- **Streaming:** los CSV se procesan fila a fila (hay archivos de más de 1 GB) y tienen un tope configurable (`max_mb`, 300 MB por defecto). Si el tope se alcanza, la respuesta lo indica (`lectura_completa: false`).
- **Detección automática** de codificación (UTF-8 / Windows-1252) y separador (`,` `;` `|` tab).
- **El tipo real se detecta por la firma del archivo** (`PK`, `%PDF`, OLE), no por el formato declarado: en el portal hay `.xls` que en realidad son XLSX, ZIP etiquetados como CSV, etc.
- **Formatos:** XLSX/XLS/ODS con [SheetJS](https://sheetjs.com) 0.20.3 (de su CDN oficial: la versión de npm tiene vulnerabilidades conocidas), ZIP con [fflate](https://github.com/101arrowz/fflate) y PDF con [pdf.js](https://mozilla.github.io/pdf.js/) (Mozilla). El PDF se reconstruye a Markdown por posiciones: títulos por tamaño de letra y columnas de tablas separadas con `|`. Los PDF escaneados y las imágenes se leen con OCR: [Tesseract](https://github.com/naptha/tesseract.js) en WebAssembly con el modelo de español, empaquetado (sin CDN). Cada página escaneada se dibuja con pdf.js (con sus decodificadores JBIG2 y JPEG 2000, los formatos habituales de los escáneres) y las palabras reconocidas pasan por la misma reconstrucción de líneas y tablas que el texto de un PDF digital, usando la línea base de cada renglón para tolerar páginas algo torcidas, y descartando los fragmentos de sellos y visados del margen (cortos y de baja confianza). Las páginas se reconocen en paralelo con varios workers (4 en la PC, 2 en el teléfono), por tandas que se ajustan a `max_caracteres`, y cada página reconocida se guarda en caché: releerla o seguir con `siguiente_pagina` es inmediato. El resultado indica qué páginas salieron de OCR y su confianza media.
- **ZIP:** se lista sin descomprimir; los CSV de adentro se descomprimen en flujo, y cada entrada tiene un tope de tamaño (contra "bombas zip"). Los archivos nunca se escriben a disco.
- **Seguridad:** solo se leen recursos del catálogo o de dominios `.gob.pe` (evita SSRF). Las respuestas se recortan a 60 000 caracteres.
- **Trazabilidad:** cada llamada a una tool se registra en `logs/llamadas.jsonl` (fecha, argumentos, tiempo, éxito).

## App Android

| Archivo | Qué hace |
|---|---|
| `app/src/main.js` | Interfaz (chat y ajustes); conecta cliente y servidor MCP con `InMemoryTransport` |
| `app/src/agente.js` | Ciclo ReAct: el LLM pide herramientas MCP hasta poder responder. Proveedores, rotación de keys y traducción del historial a los formatos OpenAI y Anthropic |
| `app/src/plataforma-movil.js` | Red nativa (CapacitorHttp), IndexedDB, lectura de CSV con `Range` hasta 40 MB |
| `app/src/claves.js` | API keys cifradas con AES-256-GCM; la clave vive en Android Keystore y no sale del teléfono |
| `android/` | Proyecto Android (Capacitor 8), versionado en el repo: ícono, permisos, firma y el plugin nativo `AlmacenSeguroPlugin.java` |

**Rotación de proveedores:** en Ajustes se puede poner una o varias keys por proveedor. Si una key falla (cuota, 429, key inválida, caída) se prueba la siguiente; si se acaban, el siguiente proveedor. Las keys que fallan quedan en espera 1 min (10 min si son inválidas). El historial se guarda en un formato neutro, así que el cambio de proveedor ocurre a mitad de la conversación sin perderla.

**Instalar en el teléfono o en BlueStacks:** descarga `datos-abiertos-peru.apk` y ábrelo (en BlueStacks, arrástralo a la ventana). Abre la app, ve a Ajustes, pega una API key (Gemini y Groq tienen nivel gratuito) y pregunta. Las actualizaciones se instalan encima sin perder conversaciones ni keys. *Si tenías el APK de depuración de la versión 0.2, desinstálalo una vez: está firmado con otra clave y Android no deja instalar encima.*

**Seguridad de las keys:** se guardan cifradas (Android Keystore). La app no permite copias de seguridad en la nube ni pasar los datos a otro equipo, y solo usa HTTPS. Las keys de la versión 0.2 (en texto plano) se cifran solas al abrir la nueva versión.

**Compilar localmente** (requiere JDK 21 y Android SDK): `npm run app:android && cd android && ./gradlew assembleDebug`. Para regenerar el ícono: `npm run app:iconos`.

### Publicar una versión

1. **Una sola vez, crear la clave de firma** en tu computadora (guárdala con su contraseña en un lugar seguro: si se pierde, las nuevas versiones no se podrán instalar encima de las anteriores):
   ```
   keytool -genkeypair -v -keystore datos-abiertos-peru.keystore -alias datos-abiertos -keyalg RSA -keysize 4096 -validity 10000
   ```
2. **Una sola vez, cargarla como secretos del repositorio** (nunca se sube el archivo):
   ```
   gh secret set ANDROID_KEYSTORE_BASE64 < <(base64 -w0 datos-abiertos-peru.keystore)
   gh secret set ANDROID_KEYSTORE_PASSWORD
   gh secret set ANDROID_KEY_ALIAS --body datos-abiertos
   gh secret set ANDROID_KEY_PASSWORD
   ```
3. **Cada versión:** sube `version` en `package.json` (p. ej. 0.3.0 → 0.3.1), fusiona en `main` y crea la etiqueta: `git tag v0.3.1 && git push origin v0.3.1`. GitHub Actions compila, firma, verifica la firma y publica la release. El `versionCode` de Android se calcula de la versión (0.3.1 → 301).

**Probar el agente sin el teléfono** (mismo código del APK):

```bash
LLM_PROVEEDOR=gemini LLM_API_KEY=tu_key node scripts/chat.js "¿Cuántos fallecidos por COVID registró Tacna, por sexo?"
```

## Evaluación del buscador

`node scripts/evaluar-busqueda.js 300` mide, con consultas reproducibles de "dataset conocido", el acierto@k y el MRR de BM25F frente a BM25 de un solo campo y a una coincidencia simple de palabras. Resultados en `docs/resultados-busqueda.json`.

## Instalación

Requiere Node.js 20 o superior.

```bash
git clone https://github.com/jairzinho-dev/mcp-datos-abiertos-peru.git
cd mcp-datos-abiertos-peru
npm install
```

### Probar sin un host MCP

```bash
node scripts/probar.js "fallecidos covid"
```

Lanza el servidor por stdio y ejecuta el flujo buscar → ver → previsualizar → consultar.
`node scripts/probar-formatos.js` prueba PDF, DOCX, XLSX, XLS y ZIP reales del portal.

`node scripts/probar-ocr.js` prueba el OCR sin red: genera un PDF escaneado (solo una imagen) con un párrafo y una tabla y comprueba que se recuperan el texto y las cifras. `node scripts/probar-ocr.js archivo.pdf` lee un PDF propio con OCR.

### Inspector oficial de MCP

```bash
npm run inspector
```

### Conectarlo a Claude Desktop

En `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "datos-abiertos-peru": {
      "command": "node",
      "args": ["C:/ruta/a/mcp-datos-abiertos-peru/src/server.js"]
    }
  }
}
```

## Configuración (variables de entorno)

| Variable | Por defecto | Uso |
|---|---|---|
| `PNDA_URL` | `https://www.datosabiertos.gob.pe` | URL base del portal |
| `PNDA_USER_AGENT` | `mcp-datos-abiertos-peru/0.1 (...)` | Identificador del cliente |
| `PNDA_TTL_HORAS` | `24` | Vigencia del caché del catálogo. Vencido, se sigue usando mientras se descarga el nuevo en segundo plano |
| `PNDA_MAX_MB` | `300` | Tope de lectura por CSV |
| `PNDA_MAX_MB_COMPLETO` | `200` | Tope para archivos que se leen completos (XLSX, ZIP, PDF) |
| `PNDA_TIMEOUT_MS` | `60000` | Timeout de las llamadas a la API |
| `PNDA_CACHE_DIR` / `PNDA_LOG_DIR` | `.cache/` / `logs/` | Directorios de caché y logs |
| `PNDA_OCR` | (activado) | `no` desactiva el OCR |
| `PNDA_OCR_WORKERS` | mitad de los núcleos, máx. 4 | Páginas que se reconocen a la vez (en la app, 2) |
| `PNDA_MAX_PAGINAS_OCR` | 2 × workers | Páginas escaneadas nuevas que se reconocen por llamada (en la app, 4) |

## Limitaciones

- El portal tiene un WAF que rechaza (HTTP 418) a clientes sin identificación; acepta el User-Agent honesto del proyecto.
- En la app, cada CSV se lee hasta 40 MB (memoria del teléfono). Si el archivo es más grande, la respuesta lo marca como parcial.
- XLSX, ZIP y PDF se cargan completos en memoria: tope de 200 MB en la computadora y 20 MB en el teléfono.
- El OCR tarda unos 3 s por página y worker (con 4 workers, ~8 s por llamada en una PC; más en el teléfono), por eso se aplica a pocas páginas por llamada; puede confundir cifras, sellos y firmas, y no lee imágenes TIFF ni escritura a mano.
- La calidad depende de los metadatos publicados. Se mitiga así: las descripciones se guardan sin HTML, los datasets publicados dos veces por la misma entidad se agrupan en un solo resultado (campo `duplicados`) y un enlace roto devuelve un error que pide usar otro recurso. Los formatos mal etiquetados se corrigen leyendo la firma del archivo. Lo que no se puede corregir: datos desactualizados en origen.
- De los `.doc` se lee el cuerpo del documento (párrafos y tablas); no los encabezados, notas al pie ni archivos protegidos con contraseña.

## Uso de IA

De acuerdo con los lineamientos del curso, el **código** de este repositorio (servidor y app) se desarrolló con asistencia de IA generativa (Claude, de Anthropic, mediante Claude Code). El diseño, la validación y la redacción del informe son responsabilidad del grupo.

## Licencia

MIT
