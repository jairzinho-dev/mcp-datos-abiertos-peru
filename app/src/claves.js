// API keys del usuario. En el teléfono se guardan cifradas con una clave de Android Keystore
// (plugin nativo AlmacenSeguro, ver android/.../AlmacenSeguroPlugin.java); el resto de la
// configuración (modelo, proveedor activo) sigue en localStorage porque no es secreto.
// En el navegador (vite dev) no hay Keystore: las keys quedan en localStorage, solo para desarrollo.

import { Capacitor, registerPlugin } from '@capacitor/core';

const nativo = Capacitor.isNativePlatform() ? registerPlugin('AlmacenSeguro') : null;
const clave = (id) => `keys-${id}`;
const ultimo = new Map(); // id → JSON guardado, para no reescribir lo que no cambió

export const keysCifradas = Boolean(nativo);

/**
 * Completa config.proveedores[id].keys desde el almacén cifrado. Si la configuración traía keys en
 * texto plano (versiones ≤ 0.2 las guardaban en localStorage), las pasa al almacén cifrado.
 * Devuelve true si hubo migración (hay que reescribir localStorage sin las keys).
 */
export async function cargarKeys(config) {
  if (!nativo) return false;
  let migradas = false;
  for (const [id, p] of Object.entries(config.proveedores)) {
    if (p.keys?.length) {
      await guardarKeysDe(id, p.keys);
      migradas = true;
    } else {
      const { valor } = await nativo.leer({ clave: clave(id) });
      p.keys = valor ? JSON.parse(valor) : [];
      ultimo.set(id, valor || '[]');
    }
  }
  return migradas;
}

async function guardarKeysDe(id, keys) {
  const json = JSON.stringify(keys);
  if (ultimo.get(id) === json) return;
  if (keys.length) await nativo.guardar({ clave: clave(id), valor: json });
  else await nativo.borrar({ clave: clave(id) });
  ultimo.set(id, json);
}

/** Guarda las keys cifradas y devuelve la configuración sin keys, lista para localStorage. */
export async function guardarKeys(config) {
  if (!nativo) return config;
  for (const [id, p] of Object.entries(config.proveedores)) await guardarKeysDe(id, p.keys || []);
  return {
    ...config,
    proveedores: Object.fromEntries(Object.entries(config.proveedores).map(([id, p]) => [id, { ...p, keys: [] }])),
  };
}
