// Plataforma Node para el núcleo isomórfico (src/core): red con fetch nativo (streaming),
// caché del catálogo en disco y registro de llamadas en logs/llamadas.jsonl.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { crearMotorOcr } from './core/ocr.js';

const AQUI = dirname(fileURLToPath(import.meta.url));
const requerir = createRequire(import.meta.url);

/** Rutas de los decodificadores de pdf.js: sin ellas, las imágenes JBIG2 (las de casi todos los
 *  escaneos de oficina) y JPEG 2000 se dibujan en blanco y el OCR no encuentra texto. */
function opcionesPdfjsNode() {
  const base = dirname(requerir.resolve('pdfjs-dist/package.json'));
  // pdf.js exige que la ruta termine en '/' (también en Windows)
  const carpeta = (c) => join(base, c).split(sep).join('/') + '/';
  return { wasmUrl: carpeta('wasm'), standardFontDataUrl: carpeta('standard_fonts'), cMapUrl: carpeta('cmaps'), cMapPacked: true };
}

/** Motor de OCR con el modelo de español empaquetado en npm (@tesseract.js-data/spa): sin CDN. */
function crearOcrNode(workers) {
  return crearMotorOcr(
    async () => {
      const { createWorker, OEM } = await import('tesseract.js');
      const langPath = join(dirname(requerir.resolve('@tesseract.js-data/spa/package.json')), '4.0.0_best_int');
      return createWorker('spa', OEM.LSTM_ONLY, { langPath, gzip: true, cacheMethod: 'none' });
    },
    // pdf.js en Node dibuja en un lienzo de @napi-rs/canvas; Tesseract recibe PNG
    (imagen) => (imagen?.toBuffer ? imagen.toBuffer('image/png') : Buffer.from(imagen)),
    { workers },
  );
}

export function crearPlataformaNode(env = process.env) {
  // Workers de OCR en paralelo (uno por núcleo, hasta 4: más allá la mejora es poca y cada uno ocupa ~100 MB)
  const workersOcr = Number(env.PNDA_OCR_WORKERS) || Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)));
  const dirCache = env.PNDA_CACHE_DIR || join(AQUI, '..', '.cache');
  const dirLogs = env.PNDA_LOG_DIR || join(AQUI, '..', 'logs');
  const log = (...a) => console.error(...a);

  return {
    base: env.PNDA_URL || undefined,
    userAgent: env.PNDA_USER_AGENT || undefined,
    ttlHoras: Number(env.PNDA_TTL_HORAS || 24),
    maxMbDefecto: Number(env.PNDA_MAX_MB || 300),
    maxMbCompleto: Number(env.PNDA_MAX_MB_COMPLETO || 200), // XLSX, ZIP y PDF se leen completos en memoria
    cargarPdfjs: () => import('pdfjs-dist/legacy/build/pdf.mjs'),
    opcionesPdfjs: opcionesPdfjsNode(),
    // OCR para PDF escaneados e imágenes. PNDA_OCR=no lo desactiva.
    ocr: env.PNDA_OCR === 'no' ? null : crearOcrNode(workersOcr),
    // Páginas a reconocer por llamada: dos tandas de workers (~3 s por página y worker)
    maxPaginasOcr: Number(env.PNDA_MAX_PAGINAS_OCR) || 2 * workersOcr,
    log,

    async pedirJson(url, { headers, timeoutMs }) {
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(Number(env.PNDA_TIMEOUT_MS || timeoutMs)),
        redirect: 'manual',
      });
      return { status: res.status, tipo: res.headers.get('content-type') || '', json: () => res.json() };
    },

    async abrirBytes(url, { headers }) {
      const control = new AbortController();
      const reloj = setTimeout(() => control.abort(), 10 * 60_000);
      const res = await fetch(url, { headers, signal: control.signal });
      const lector = res.body?.getReader();
      return {
        status: res.status,
        tipo: res.headers.get('content-type') || '',
        tamanoTotal: Number(res.headers.get('content-length')) || null,
        trozos: {
          async *[Symbol.asyncIterator]() {
            if (!lector) return;
            for (;;) {
              const { value, done } = await lector.read();
              if (done) return;
              yield value;
            }
          },
        },
        cerrar() {
          clearTimeout(reloj);
          lector?.cancel().catch(() => {});
          control.abort();
        },
      };
    },

    almacen: {
      async leer(clave) {
        const f = join(dirCache, `${clave}.json`);
        return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
      },
      async guardar(clave, valor) {
        mkdirSync(dirCache, { recursive: true });
        writeFileSync(join(dirCache, `${clave}.json`), JSON.stringify(valor));
      },
    },

    registrar(tool, args, ms, ok, error) {
      try {
        mkdirSync(dirLogs, { recursive: true });
        appendFileSync(
          join(dirLogs, 'llamadas.jsonl'),
          JSON.stringify({ fecha: new Date().toISOString(), tool, args, ms, ok, error }) + '\n',
        );
      } catch {}
    },
  };
}
