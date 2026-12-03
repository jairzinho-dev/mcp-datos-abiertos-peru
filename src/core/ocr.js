// OCR (reconocimiento óptico de caracteres) para PDF escaneados e imágenes, con Tesseract
// (tesseract.js, WebAssembly). El motor lo crea la plataforma (en Node y en el WebView se cargan
// distinto el worker, el núcleo WASM y el modelo de español), así este módulo sigue siendo isomórfico.
//
// Tesseract devuelve cada palabra con su caja (x0, y0, x1, y1) en píxeles. Las palabras se
// convierten al formato de los fragmentos de texto de pdf.js para reutilizar la misma
// reconstrucción de líneas, títulos y columnas de tablas (" | ") que usan los PDF con texto.

/**
 * Crea un motor de OCR con un grupo de hasta `workers` workers de Tesseract, que reconocen páginas
 * en paralelo (cada worker usa un núcleo: con 4, ocho páginas tardan 2.7 veces menos que con 1).
 * Los workers se crean según la demanda y se cierran solos tras un rato sin uso, para no dejar
 * memoria ocupada (~100 MB cada uno) en el servidor o en el teléfono.
 * @param {() => Promise<{recognize: Function, terminate: Function}>} crearWorker
 * @param {(imagen: any) => any} prepararImagen  adapta un lienzo o bytes al formato que acepta
 *   Tesseract. Se llama apenas se dibuja la página, para liberar el lienzo antes de que haya un worker libre.
 */
export function crearMotorOcr(crearWorker, prepararImagen, { workers = 1, inactivoMs = 60_000 } = {}) {
  const maximo = Math.max(1, workers);
  let creados = []; // promesas de workers
  let libres = [];
  const esperando = []; // resolvers de quien espera un worker libre
  let reloj = null;

  function programarCierre() {
    clearTimeout(reloj);
    reloj = setTimeout(async () => {
      const todos = creados;
      creados = [];
      libres = [];
      for (const r of await Promise.allSettled(todos)) if (r.status === 'fulfilled') r.value.terminate().catch(() => {});
    }, inactivoMs);
    reloj.unref?.(); // en Node, no mantener vivo el proceso por este reloj
  }

  async function tomar() {
    clearTimeout(reloj);
    for (;;) {
      if (libres.length) return libres.pop();
      if (creados.length < maximo) {
        const p = crearWorker();
        creados.push(p);
        try {
          return await p;
        } catch (e) {
          creados = creados.filter((x) => x !== p);
          esperando.shift()?.(null); // que otro lo intente, en vez de quedarse esperando para siempre
          throw e;
        }
      }
      const w = await new Promise((r) => esperando.push(r));
      if (w) return w;
    }
  }

  function soltar(w) {
    const siguiente = esperando.shift();
    if (siguiente) return siguiente(w);
    libres.push(w);
    if (libres.length === creados.length) programarCierre();
  }

  return {
    workers: maximo,
    preparar: (imagen) => prepararImagen(imagen),
    /** @param preparada  resultado de `preparar` */
    async reconocer(preparada) {
      const w = await tomar();
      try {
        const { data } = await w.recognize(preparada, {}, { blocks: true, text: false });
        return palabrasDeBloques(data.blocks);
      } finally {
        soltar(w);
      }
    },
  };
}

/** Suma de confianzas ponderada por caracteres, para combinar páginas: {suma, n}. */
export function sumaDeConfianza(palabras) {
  let suma = 0;
  let n = 0;
  for (const w of palabras) {
    suma += (w.confianza ?? 0) * w.s.length;
    n += w.s.length;
  }
  return { suma, n };
}

const CONFIANZA_MINIMA = 30;
const media = (ws) => ws.reduce((s, w) => s + (w.confidence ?? 100), 0) / ws.length;

/**
 * Quita de un renglón los restos de sellos, visados y manchas del margen. Medido en escaneos del
 * portal, ese ruido llega como fragmentos cortos (1–3 palabras) separados del texto por un hueco
 * grande y con confianza media menor a 60, mientras que el texto real del mismo renglón va en
 * segmentos largos con confianza de 83 a 96. Reglas:
 *  - en un renglón con texto claro (≥ 4 palabras, confianza ≥ 80), se quitan los fragmentos de
 *    ≤ 3 palabras con confianza < 60;
 *  - un renglón que es solo eso (≤ 3 palabras, confianza < 50) se quita entero.
 */
export function sinRuidoDeMargen(palabras, alto) {
  const ws = palabras.filter((w) => (w.text || '').trim());
  if (!ws.length) return ws;
  const segmentos = [[]];
  ws.forEach((w, i) => {
    if (i && w.bbox.x0 - ws[i - 1].bbox.x1 > alto * 1.8) segmentos.push([]);
    segmentos.at(-1).push(w);
  });
  if (segmentos.length === 1) return ws.length <= 3 && media(ws) < 50 ? [] : ws;
  const hayTextoClaro = segmentos.some((s) => s.length >= 4 && media(s) >= 80);
  return segmentos.filter((s) => !(s.length <= 3 && media(s) < (hayTextoClaro ? 60 : 50))).flat();
}

/**
 * Aplana bloques → párrafos → líneas → palabras. Cada palabra toma la altura de letra de su línea
 * (rowHeight: la caja de la línea puede incluir un sello o una firma del margen y medir el triple)
 * y la altura de la línea base en su posición: en un escaneo un poco torcido la línea base está
 * inclinada, y usar una sola altura por línea mezclaría palabras de renglones vecinos.
 */
export function palabrasDeBloques(bloques = []) {
  const palabras = [];
  for (const b of bloques || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const alto = Math.max(1, l.rowAttributes?.rowHeight || l.bbox.y1 - l.bbox.y0);
        const bl = l.baseline;
        const conBase = bl && bl.x1 > bl.x0;
        for (const w of sinRuidoDeMargen(l.words || [], alto)) {
          const s = (w.text || '').trim();
          // Por debajo de 30 casi todo es ruido: sellos, firmas y manchas del escaneo. Palabras reales
          // poco nítidas suelen quedar entre 35 y 60, así que el umbral es conservador.
          if (!s || (w.confidence ?? 100) < CONFIANZA_MINIMA) continue;
          const xc = (w.bbox.x0 + w.bbox.x1) / 2;
          const base = conBase ? bl.y0 + ((bl.y1 - bl.y0) * (xc - bl.x0)) / (bl.x1 - bl.x0) : l.bbox.y1;
          palabras.push({ s, x0: w.bbox.x0, x1: w.bbox.x1, base, alto, confianza: w.confidence });
        }
      }
    }
  }
  return palabras;
}

/**
 * Convierte las palabras reconocidas al formato de `getTextContent()` de pdf.js
 * (y crece hacia arriba, como en PDF), para pasarlas por `paginaAMarkdown`.
 */
export function palabrasAItems(palabras, altoImagen) {
  return palabras.map((w) => ({
    str: w.s,
    transform: [1, 0, 0, w.alto, w.x0, altoImagen - w.base],
    width: w.x1 - w.x0,
    height: w.alto,
  }));
}

/** Confianza media de Tesseract (0–100), ponderada por la cantidad de caracteres de cada palabra. */
export function confianzaMedia(palabrasOSuma) {
  const { suma, n } = Array.isArray(palabrasOSuma) ? sumaDeConfianza(palabrasOSuma) : palabrasOSuma;
  return n ? Math.round(suma / n) : null;
}
