// PDF → Markdown con pdf.js (Mozilla). pdf.js lo carga la plataforma (en Node y en el WebView se
// configura distinto), así este módulo sigue siendo isomórfico.
// Reconstruye las líneas a partir de las posiciones del texto: agrupa por altura, ordena por x,
// marca como título las líneas con letra más grande, separa párrafos por el espacio vertical y
// convierte los huecos horizontales grandes en " | " para que las tablas sigan siendo legibles.
// Las páginas escaneadas (sin texto) se dibujan como imagen y se leen con OCR (ver ocr.js).

import { confianzaMedia, palabrasAItems, sumaDeConfianza } from './ocr.js';

function mediana(xs) {
  if (!xs.length) return 0;
  const a = [...xs].sort((p, q) => p - q);
  return a[Math.floor(a.length / 2)];
}

export function paginaAMarkdown(items) {
  const elems = items
    .filter((it) => it.str !== undefined && (it.str.trim() || it.width > 0))
    .map((it) => {
      const [, , c, d, x, y] = it.transform;
      const alto = Math.abs(it.height) || Math.hypot(c, d) || 10;
      return { s: it.str, x, y, ancho: it.width || 0, alto };
    })
    .filter((e) => e.s.trim());
  if (!elems.length) return { texto: '', caracteres: 0 };

  // Agrupar en líneas por coordenada y (tolerancia: media altura de letra)
  elems.sort((a, b) => b.y - a.y || a.x - b.x);
  const lineas = [];
  for (const e of elems) {
    const l = lineas[lineas.length - 1];
    if (l && Math.abs(l.y - e.y) <= Math.max(l.alto, e.alto) * 0.5) {
      l.items.push(e);
      l.alto = Math.max(l.alto, e.alto);
    } else lineas.push({ y: e.y, alto: e.alto, items: [e] });
  }
  const cuerpo = mediana(lineas.map((l) => l.alto));

  let salida = '';
  let anterior = null;
  let caracteres = 0;
  for (const l of lineas) {
    l.items.sort((a, b) => a.x - b.x);
    let txt = '';
    let fin = null;
    for (const it of l.items) {
      if (fin !== null) {
        const hueco = it.x - fin;
        if (hueco > it.alto * 1.8) txt += ' | ';
        else if (hueco > it.alto * 0.12 && !txt.endsWith(' ') && !it.s.startsWith(' ')) txt += ' ';
      }
      txt += it.s;
      fin = it.x + it.ancho;
    }
    txt = txt.replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    caracteres += txt.length;
    const esTitulo = l.alto >= cuerpo * 1.25 && txt.length < 120 && !txt.includes(' | ');
    if (anterior) {
      const salto = anterior.y - l.y;
      salida += esTitulo || salto > Math.max(anterior.alto, l.alto) * 1.7 ? '\n\n' : '\n';
    }
    salida += esTitulo ? `${l.alto >= cuerpo * 1.6 ? '#' : '##'} ${txt}` : txt;
    anterior = l;
  }
  return { texto: salida, caracteres };
}

/**
 * Dibuja la página como imagen (~anchoPx de ancho) y lanza su OCR sin esperarlo: devuelve la
 * promesa del resultado. El dibujo es rápido (~0.4 s) y va en el hilo principal; el OCR (~3 s) corre
 * en un worker, así varias páginas se reconocen a la vez. El lienzo se libera apenas se prepara la imagen.
 */
async function lanzarOcr(doc, pagina, ocr, anchoPx) {
  const escala = Math.min(4, Math.max(1, anchoPx / pagina.getViewport({ scale: 1 }).width));
  const viewport = pagina.getViewport({ scale: escala });
  const lienzo = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  let imagen;
  const alto = lienzo.canvas.height;
  try {
    await pagina.render({ canvas: lienzo.canvas, canvasContext: lienzo.context, viewport, background: 'white' }).promise;
    imagen = await ocr.preparar(lienzo.canvas);
  } finally {
    doc.canvasFactory.destroy?.(lienzo);
  }
  return ocr.reconocer(imagen).then((palabras) => ({ ...paginaAMarkdown(palabrasAItems(palabras, alto)), conf: sumaDeConfianza(palabras) }));
}

/**
 * @param {object} pdfjs  módulo pdfjs-dist
 * @param {Uint8Array} bytes
 * @param {{desde?:number, maxCaracteres?:number, maxPaginas?:number,
 *   ocr?:{preparar:Function, reconocer:Function}|null, modoOcr?:'auto'|'si'|'no', maxPaginasOcr?:number, anchoOcr?:number,
 *   cache?:{leer:(n:number)=>Promise<any>, guardar:(n:number, v:any)=>Promise<void>}|null}} o
 *   modoOcr "auto" aplica OCR solo a las páginas sin texto seleccionable; "si", a todas las que se leen.
 *   cache guarda el OCR de cada página: releer una página ya reconocida es inmediato.
 */
export async function pdfAMarkdown(
  pdfjs,
  bytes,
  { desde = 1, maxCaracteres = 10_000, maxPaginas = 40, ocr = null, modoOcr = 'auto', maxPaginasOcr = 5, anchoOcr = 2400, opcionesPdfjs = {}, cache = null } = {},
) {
  const tarea = pdfjs.getDocument({
    ...opcionesPdfjs, // rutas de los decodificadores WASM (JBIG2, JPEG 2000) y de las fuentes estándar
    data: new Uint8Array(bytes), // pdf.js se queda con el buffer: se le pasa una copia
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await tarea.promise;
  try {
    const total = doc.numPages;
    let metadatos = {};
    try {
      const { info } = await doc.getMetadata();
      metadatos = {
        titulo: info?.Title || undefined,
        autor: info?.Author || undefined,
        asunto: info?.Subject || undefined,
        creado: info?.CreationDate || undefined,
        modificado: info?.ModDate || undefined,
        programa: info?.Producer || info?.Creator || undefined,
      };
    } catch {}
    const inicio = Math.min(Math.max(1, desde), total);
    let markdown = '';
    let hasta = inicio - 1;
    let conTexto = 0;
    let ocrPendiente = false;
    const paginasOcr = [];
    const confOcr = { suma: 0, n: 0 };

    // Fase 1: texto de cada página; las que necesitan OCR salen de la caché o se lanzan en paralelo.
    // El OCR se lanza por tandas del tamaño del grupo de workers: tras cada tanda se suman sus
    // caracteres y, si ya alcanzan para max_caracteres, no se reconocen páginas que no se mostrarían.
    const paginas = [];
    let lanzadas = 0;
    let conocidos = 0; // caracteres ya seguros: pasado el máximo no tiene sentido seguir
    let tanda = [];
    let tamTanda = 0;
    const promedio = { caracteres: 0, paginas: 0 }; // de las páginas ya reconocidas, para estimar cuántas caben
    const cerrarTanda = async () => {
      for (const r of await Promise.all(tanda)) {
        conocidos += r.caracteres;
        promedio.caracteres += r.caracteres;
        promedio.paginas++;
      }
      tanda = [];
    };
    for (let n = inicio; n <= total && n < inicio + maxPaginas && conocidos <= maxCaracteres; n++) {
      const pagina = await doc.getPage(n);
      const { items } = await pagina.getTextContent();
      const p = { n, ...paginaAMarkdown(items) };
      p.usarOcr = Boolean(ocr) && (modoOcr === 'si' || (modoOcr === 'auto' && p.caracteres <= 20));
      if (p.usarOcr) {
        p.ocr = await cache?.leer(n).catch(() => null);
        if (p.ocr) conocidos += p.ocr.caracteres;
        else {
          if (!tanda.length) {
            // Al empezar una tanda: tantas páginas como workers, o las que quepan según el promedio
            const caben = promedio.paginas ? Math.floor((maxCaracteres - conocidos) / (promedio.caracteres / promedio.paginas || 1)) : Infinity;
            tamTanda = Math.min(ocr?.workers || 1, caben);
            if (tamTanda <= 0) {
              pagina.cleanup();
              break; // ninguna página más entraría completa: siguiente_pagina apunta a esta
            }
          }
          if (lanzadas >= maxPaginasOcr) {
            // El OCR tarda segundos por página: el resto queda para la siguiente llamada (siguiente_pagina).
            pagina.cleanup();
            ocrPendiente = true;
            break;
          }
          lanzadas++;
          p.ocr = lanzarOcr(doc, pagina, ocr, anchoOcr).then((r) => {
            cache?.guardar(n, r).catch(() => {});
            return r;
          });
          p.ocr.catch(() => {}); // se espera en la fase 2; evita un aviso de promesa no atendida
          tanda.push(p.ocr);
        }
      } else conocidos += p.caracteres;
      pagina.cleanup();
      paginas.push(p);
      if (tanda.length && tanda.length >= tamTanda) await cerrarTanda();
    }
    if (tanda.length) await cerrarTanda();

    // Fase 2: armar el Markdown en orden, esperando el OCR de cada página.
    for (const p of paginas) {
      let { texto, caracteres } = p;
      let deOcr = null;
      if (p.usarOcr) {
        const r = await p.ocr;
        if (r.caracteres > caracteres) {
          ({ texto, caracteres } = r);
          deOcr = r;
        }
      }
      const vacia = p.usarOcr ? '_(página sin texto, ni siquiera con OCR)_' : '_(página sin texto: posible imagen escaneada)_';
      const bloque = `\n\n<!-- página ${p.n} de ${total}${deOcr ? ' (OCR)' : ''} -->\n\n${texto || vacia}`;
      if (markdown && markdown.length + bloque.length > maxCaracteres) break; // lo ya reconocido queda en la caché
      markdown += bloque;
      hasta = p.n;
      if (caracteres > 20) conTexto++;
      if (deOcr) {
        paginasOcr.push(p.n);
        confOcr.suma += deOcr.conf.suma;
        confOcr.n += deOcr.conf.n;
      }
    }
    if (markdown.length > maxCaracteres) markdown = markdown.slice(0, maxCaracteres) + '\n…[texto recortado]';
    const leidas = hasta - inicio + 1;
    return {
      tipo: 'pdf',
      paginas_totales: total,
      desde_pagina: inicio,
      hasta_pagina: hasta,
      siguiente_pagina: hasta < total ? hasta + 1 : null,
      sin_texto: leidas > 0 && conTexto === 0,
      ocr: paginasOcr.length
        ? {
            paginas: paginasOcr,
            confianza_media: confianzaMedia(confOcr),
            nota: 'Texto reconocido por OCR a partir de una imagen: puede tener errores, sobre todo en cifras y tablas.',
          }
        : undefined,
      ocr_pendiente: ocrPendiente || undefined,
      metadatos,
      markdown: markdown.trim(),
    };
  } finally {
    await tarea.destroy();
  }
}
