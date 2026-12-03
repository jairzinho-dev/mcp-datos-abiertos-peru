// Prueba del OCR sin red: dibuja una página con un título, un párrafo y una tabla, la guarda como
// un PDF que solo contiene una imagen JPEG (como un documento escaneado) y la lee con el mismo
// código que usa leer_documento. Comprueba que el texto y las cifras se recuperan.
//
//   node scripts/probar-ocr.js            → prueba el PDF escaneado y una imagen PNG suelta
//   node scripts/probar-ocr.js archivo.pdf → lee un PDF propio con OCR y muestra el Markdown

import { readFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { crearPlataformaNode } from '../src/plataforma-node.js';
import { pdfAMarkdown } from '../src/core/pdf.js';
import { leerImagen } from '../src/core/documentos.js';

const plataforma = crearPlataformaNode();
const pdfjs = await plataforma.cargarPdfjs();

/** PDF mínimo de una página A4 cuyo único contenido es una imagen JPEG. */
function pdfDeJpeg(jpeg, ancho, alto) {
  const partes = [];
  const offsets = [];
  let largo = 0;
  const agregar = (x) => {
    const b = typeof x === 'string' ? Buffer.from(x, 'latin1') : x;
    partes.push(b);
    largo += b.length;
  };
  const objeto = (n, cuerpo, flujo) => {
    offsets[n] = largo;
    agregar(`${n} 0 obj\n${cuerpo}\n`);
    if (flujo) {
      agregar('stream\n');
      agregar(flujo);
      agregar('\nendstream\n');
    }
    agregar('endobj\n');
  };
  const contenido = Buffer.from(`q 595 0 0 842 0 0 cm /Im0 Do Q`, 'latin1');
  agregar('%PDF-1.4\n');
  objeto(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objeto(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objeto(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
  objeto(4, `<< /Type /XObject /Subtype /Image /Width ${ancho} /Height ${alto} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  objeto(5, `<< /Length ${contenido.length} >>`, contenido);
  const xref = largo;
  agregar(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`);
  agregar(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(partes));
}

/** Página "escaneada": fondo blanco, texto negro, un poco girada como en un escáner real. */
function paginaEscaneada() {
  const ancho = 1654; // A4 a 200 ppp
  const alto = 2339;
  const c = createCanvas(ancho, alto);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, ancho, alto);
  g.translate(ancho / 2, alto / 2);
  g.rotate(0.004);
  g.translate(-ancho / 2, -alto / 2);
  g.fillStyle = '#111';
  g.font = 'bold 64px sans-serif';
  g.fillText('Informe de ejecución presupuestal', 140, 220);
  g.font = '38px sans-serif';
  const parrafo = [
    'La Municipalidad Distrital informa el gasto devengado del año',
    '2023 por función, según el Sistema Integrado de Administración',
    'Financiera. Las cifras están expresadas en soles.',
  ];
  parrafo.forEach((l, i) => g.fillText(l, 140, 340 + i * 56));
  const filas = [
    ['Función', 'Devengado (S/)'],
    ['Salud', '1 254 300'],
    ['Educación', '3 870 125'],
    ['Transporte', '962 480'],
  ];
  filas.forEach(([a, b], i) => {
    g.font = i === 0 ? 'bold 38px sans-serif' : '38px sans-serif';
    g.fillText(a, 140, 620 + i * 70);
    g.fillText(b, 900, 620 + i * 70);
  });
  return c;
}

function comprobar(nombre, texto, esperado) {
  const faltan = esperado.filter((e) => !texto.includes(e));
  console.log(`${faltan.length ? '✗' : '✓'} ${nombre}${faltan.length ? ` — no se encontró: ${faltan.join(', ')}` : ''}`);
  return faltan.length === 0;
}

const archivo = process.argv[2];
if (archivo) {
  const t0 = performance.now();
  const r = await pdfAMarkdown(pdfjs, readFileSync(archivo), { ocr: plataforma.ocr, maxPaginasOcr: plataforma.maxPaginasOcr });
  console.log(r.markdown);
  console.log({ ...r, markdown: undefined, segundos: ((performance.now() - t0) / 1000).toFixed(1) });
  process.exit(0);
}

const lienzo = paginaEscaneada();
const pdf = pdfDeJpeg(lienzo.toBuffer('image/jpeg', 85), lienzo.width, lienzo.height);
const esperado = ['Informe de ejecución presupuestal', 'Salud', '1 254 300', '3 870 125', '962 480', 'soles'];
let ok = true;

let t0 = performance.now();
const sinOcr = await pdfAMarkdown(pdfjs, pdf, { ocr: null });
ok &&= sinOcr.sin_texto === true;
console.log(`${sinOcr.sin_texto ? '✓' : '✗'} Sin OCR, el PDF se detecta como escaneado (sin_texto: ${sinOcr.sin_texto})`);

t0 = performance.now();
const conOcr = await pdfAMarkdown(pdfjs, pdf, { ocr: plataforma.ocr });
const s1 = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`\n--- PDF escaneado con OCR (${s1} s, confianza ${conOcr.ocr?.confianza_media}) ---\n${conOcr.markdown}\n`);
ok = comprobar('PDF escaneado: título, párrafo y cifras de la tabla', conOcr.markdown, esperado) && ok;
ok = comprobar('PDF escaneado: columnas de la tabla separadas con "|"', conOcr.markdown, ['Salud | 1 254 300']) && ok;
ok &&= !conOcr.sin_texto && conOcr.ocr?.paginas?.[0] === 1;

t0 = performance.now();
const img = await leerImagen(plataforma.ocr, new Uint8Array(lienzo.toBuffer('image/png')));
const s2 = ((performance.now() - t0) / 1000).toFixed(1);
console.log(`\n--- Imagen PNG (${s2} s, confianza ${img.ocr.confianza_media}) ---`);
ok = comprobar('Imagen PNG: mismo contenido', img.markdown, esperado) && ok;

console.log(ok ? '\nOCR: todo bien' : '\nOCR: hay fallos');
process.exit(ok ? 0 : 1);
