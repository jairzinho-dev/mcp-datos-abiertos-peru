import { createReadStream, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vite';

const requerir = createRequire(import.meta.url);
const paquete = (nombre) => dirname(requerir.resolve(`${nombre}/package.json`));

// Archivos que se buscan por URL en tiempo de ejecución y no pueden llevar hash en el nombre: el
// worker y el núcleo WASM de Tesseract (OCR), el modelo de español, y los decodificadores WASM y las
// fuentes estándar de pdf.js (sin el de JBIG2, las páginas escaneadas se dibujan en blanco).
// Van empaquetados en el APK: la app no depende de un CDN para leer documentos escaneados. Del
// núcleo de Tesseract va solo la variante SIMD (3.9 MB): todos los WebView desde Chrome 91 (2021) la soportan.
function archivosVendor() {
  const tesseract = paquete('tesseract.js');
  const core = paquete('tesseract.js-core');
  const pdfjs = paquete('pdfjs-dist');
  const spa = join(paquete('@tesseract.js-data/spa'), '4.0.0_best_int');
  const lista = {
    'vendor/tesseract/worker.min.js': join(tesseract, 'dist', 'worker.min.js'),
    'vendor/tesseract/tesseract-core-simd-lstm.wasm.js': join(core, 'tesseract-core-simd-lstm.wasm.js'),
    'vendor/tessdata/spa.traineddata.gz': join(spa, 'spa.traineddata.gz'),
    'vendor/pdfjs/wasm/jbig2.wasm': join(pdfjs, 'wasm', 'jbig2.wasm'),
    'vendor/pdfjs/wasm/openjpeg.wasm': join(pdfjs, 'wasm', 'openjpeg.wasm'),
    'vendor/pdfjs/wasm/qcms_bg.wasm': join(pdfjs, 'wasm', 'qcms_bg.wasm'),
  };
  for (const f of readdirSync(join(pdfjs, 'standard_fonts'))) {
    if (/\.(pfb|ttf)$/.test(f)) lista[`vendor/pdfjs/standard_fonts/${f}`] = join(pdfjs, 'standard_fonts', f);
  }
  return lista;
}

const TIPOS = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream' };

function copiarVendor() {
  const archivos = archivosVendor();
  return {
    name: 'copiar-vendor',
    // En desarrollo se sirven directo desde node_modules
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const ruta = decodeURIComponent((req.url || '').split('?')[0]).replace(/^\/+/, '');
        const origen = archivos[ruta];
        if (!origen) return next();
        res.setHeader('Content-Type', TIPOS[/\.[a-z]+$/.exec(ruta)?.[0]] || 'application/octet-stream');
        createReadStream(origen).pipe(res);
      });
    },
    generateBundle() {
      for (const [fileName, origen] of Object.entries(archivos)) this.emitFile({ type: 'asset', fileName, source: readFileSync(origen) });
    },
  };
}

// La app vive en app/ y se compila a dist/, que Capacitor copia al proyecto Android.
export default defineConfig({
  root: 'app',
  base: './',
  plugins: [copiarVendor()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        // El worker de pdf.js se publica como .js: el servidor local de Capacitor no reconoce .mjs
        assetFileNames: (a) => (a.names?.[0] || a.name || '').endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
