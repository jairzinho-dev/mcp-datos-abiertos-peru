// Word 97–2003 (.doc) → Markdown. Isomórfico: usa el lector de contenedores OLE de SheetJS (ya es
// dependencia para los Excel antiguos) y lee el texto según la especificación [MS-DOC]:
//
//  - El texto no está guardado en orden: la «tabla de piezas» (Clx → PlcPcd, en la secuencia
//    0Table o 1Table) dice qué trozos del flujo WordDocument forman el documento y en qué
//    codificación está cada uno (Windows-1252 «comprimido» o UTF-16LE).
//  - Solo se toma el cuerpo (los primeros ccpText caracteres): notas al pie, encabezados y
//    comentarios van después.
//  - Caracteres de control: 0x0D fin de párrafo, 0x07 fin de celda (dos seguidos = fin de fila),
//    0x0B salto de línea, 0x0C salto de página, 0x13…0x14…0x15 campos (se conserva solo el
//    resultado visible, no el código del campo), 0x01/0x08 imágenes y dibujos.

import * as XLSX from 'xlsx';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function flujo(cfb, nombre) {
  const e = XLSX.CFB.find(cfb, nombre);
  if (!e?.content) return null;
  return e.content instanceof Uint8Array ? e.content : new Uint8Array(e.content);
}

/** Texto crudo del cuerpo del documento, con sus caracteres de control de Word. */
export function textoCrudoDoc(bytes) {
  const cfb = XLSX.CFB.read(bytes, { type: 'array' });
  const wd = flujo(cfb, 'WordDocument');
  if (!wd || u16(wd, 0) !== 0xa5ec) throw new Error('No es un documento de Word 97–2003 válido');
  const flags = u16(wd, 0x0a);
  if (flags & 0x0100) throw new Error('El documento de Word está protegido con contraseña');
  const tabla = flujo(cfb, flags & 0x0200 ? '1Table' : '0Table');
  if (!tabla) throw new Error('Al documento de Word le falta su tabla de piezas');

  // FIB: FibBase (32 bytes) → csw + fibRgW → cslw + fibRgLw → cbRgFcLcb + fibRgFcLcb
  let o = 32;
  o += 2 + u16(wd, o) * 2;
  const cslw = u16(wd, o);
  const rgLw = o + 2;
  const ccpText = u32(wd, rgLw + 3 * 4);
  o = rgLw + cslw * 4;
  const rgFcLcb = o + 2;
  const fcClx = u32(wd, rgFcLcb + 33 * 8);
  const lcbClx = u32(wd, rgFcLcb + 33 * 8 + 4);
  if (!lcbClx || fcClx + lcbClx > tabla.length) throw new Error('No se encontró la tabla de piezas del documento');

  // Clx: Prc* (0x01 + tamaño de 2 bytes) y luego Pcdt (0x02 + tamaño de 4 bytes + PlcPcd)
  let p = fcClx;
  while (tabla[p] === 0x01) p += 3 + u16(tabla, p + 1);
  if (tabla[p] !== 0x02) throw new Error('Tabla de piezas con formato desconocido');
  const lcb = u32(tabla, p + 1);
  const plc = p + 5;
  const n = (lcb - 4) / 12;

  const latin = new TextDecoder('windows-1252');
  const utf16 = new TextDecoder('utf-16le');
  let texto = '';
  for (let i = 0; i < n && texto.length < ccpText; i++) {
    const cp0 = u32(tabla, plc + i * 4);
    const cp1 = u32(tabla, plc + (i + 1) * 4);
    const pcd = plc + (n + 1) * 4 + i * 8;
    const fcCompr = u32(tabla, pcd + 2);
    const comprimido = (fcCompr & 0x40000000) !== 0;
    const fc = fcCompr & 0x3fffffff;
    const cuantos = Math.min(cp1, ccpText) - cp0;
    if (cuantos <= 0) continue;
    texto += comprimido
      ? latin.decode(wd.subarray(fc / 2, fc / 2 + cuantos))
      : utf16.decode(wd.subarray(fc, fc + cuantos * 2));
  }
  return texto.slice(0, ccpText);
}

/** Quita los códigos de campo (0x13 código 0x14 resultado 0x15), que pueden anidarse. */
function sinCodigosDeCampo(t) {
  let s = '';
  const pila = []; // por cada campo abierto: ¿ya estamos en su resultado?
  for (const c of t) {
    if (c === '\x13') pila.push(false);
    else if (c === '\x14') pila.length && (pila[pila.length - 1] = true);
    else if (c === '\x15') pila.pop();
    else if (pila.every((enResultado) => enResultado)) s += c;
  }
  return s;
}

const limpiar = (s) => s.replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Convierte la secuencia de celdas de una tabla en filas. Cada celda termina en 0x07 y cada fila
 * agrega otra marca 0x07 vacía; como una celda vacía también se ve así, se busca el número de
 * columnas N con el que cada grupo de N celdas va seguido de una marca de fin de fila vacía.
 * Si ninguno encaja (celdas combinadas), cada marca vacía se toma como fin de fila.
 */
export function filasDeTabla(crudo) {
  const t = crudo.split('\x07');
  t.pop(); // lo que sigue a la última marca
  for (let n = 1; n <= 40 && n < t.length; n++) {
    if (t.length % (n + 1)) continue;
    let ok = true;
    for (let k = n; k < t.length && ok; k += n + 1) ok = t[k].trim() === '';
    if (ok) {
      const filas = [];
      for (let k = 0; k < t.length; k += n + 1) filas.push(t.slice(k, k + n).map(limpiar));
      return filas;
    }
  }
  const filas = [[]];
  for (const c of t) {
    if (c.trim() === '' && filas.at(-1).length) filas.push([]);
    else filas.at(-1).push(limpiar(c));
  }
  return filas.filter((f) => f.length);
}

function tablaMarkdown(filas) {
  const ancho = Math.max(...filas.map((f) => f.length));
  const fila = (f) => '| ' + Array.from({ length: ancho }, (_, i) => (f[i] ?? '').replace(/\|/g, '/')).join(' | ') + ' |';
  return [fila(filas[0]), '|' + ' --- |'.repeat(ancho), ...filas.slice(1).map(fila)].join('\n');
}

/** Convierte un .doc en Markdown: párrafos y tablas. */
export function docAMarkdown(bytes) {
  const crudo = sinCodigosDeCampo(textoCrudoDoc(bytes)).replace(/[\x01\x08]/g, '');
  const bloques = [];
  let tabla = ''; // celdas acumuladas de la tabla en curso
  const cerrarTabla = () => {
    if (tabla) bloques.push('', tablaMarkdown(filasDeTabla(tabla)), '');
    tabla = '';
  };
  for (const parrafo of crudo.split('\r')) {
    if (parrafo.includes('\x07')) tabla += (tabla && !tabla.endsWith('\x07') ? ' ' : '') + parrafo;
    else if (tabla && !tabla.endsWith('\x07')) tabla += ' ' + parrafo; // celda con varios párrafos
    else {
      cerrarTabla();
      bloques.push(parrafo.replace(/\x0b/g, '\n').replace(/\x0c/g, '\n\n').replace(/[\x00-\x09\x0e-\x1f]/g, '').trim());
    }
  }
  cerrarTabla();
  return bloques.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
