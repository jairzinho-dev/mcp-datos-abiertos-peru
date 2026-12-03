// Genera el ícono y la pantalla de inicio de la app Android (android/app/src/main/res).
// Uso: node scripts/generar-iconos.js  — necesita @napi-rs/canvas (dependencia opcional).
//
// Diseño: lupa blanca con un gráfico de barras adentro, sobre el rojo de la app (#b91c1c):
// «buscar en los datos». El ícono adaptativo usa el lienzo de 108 dp con la zona segura de 66 dp.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';

const RES = new URL('../android/app/src/main/res/', import.meta.url);
const ROJO = '#b91c1c';
const FONDO = '#f6f5f3';
const DENSIDADES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

/** Dibuja la lupa con barras centrada en (cx, cy); `r` es el radio del lente. */
function lupa(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.translate(cx - r * 0.18, cy - r * 0.18); // el mango ocupa la esquina inferior derecha
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.2;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(r * 0.78, r * 0.78);
  ctx.lineTo(r * 1.45, r * 1.45);
  ctx.stroke();
  // barras del gráfico, apoyadas en una línea base
  const ancho = r * 0.24;
  const base = r * 0.45;
  [0.45, 0.85, 0.65].forEach((h, i) => {
    const x = (i - 1) * ancho * 1.45 - ancho / 2;
    ctx.beginPath();
    ctx.roundRect(x, base - h * r, ancho, h * r, ancho * 0.25);
    ctx.fill();
  });
  ctx.restore();
}

function png(lado, dibujar) {
  const c = createCanvas(lado, lado);
  dibujar(c.getContext('2d'), lado);
  return c.toBuffer('image/png');
}

function guardar(carpeta, nombre, datos) {
  const dir = new URL(`${carpeta}/`, RES);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL(nombre, dir), datos);
}

for (const [d, f] of Object.entries(DENSIDADES)) {
  // Primer plano del ícono adaptativo: 108 dp, contenido dentro del círculo seguro de 66 dp
  const fg = Math.round(108 * f);
  guardar(`mipmap-${d}`, 'ic_launcher_foreground.png', png(fg, (ctx, l) => lupa(ctx, l / 2, l / 2, l * 0.2, '#ffffff')));
  // Íconos clásicos (Android < 8): cuadrado redondeado y círculo, 48 dp
  const leg = Math.round(48 * f);
  guardar(`mipmap-${d}`, 'ic_launcher.png', png(leg, (ctx, l) => {
    ctx.fillStyle = ROJO;
    ctx.beginPath();
    ctx.roundRect(l * 0.04, l * 0.04, l * 0.92, l * 0.92, l * 0.2);
    ctx.fill();
    lupa(ctx, l / 2, l / 2, l * 0.24, '#ffffff');
  }));
  guardar(`mipmap-${d}`, 'ic_launcher_round.png', png(leg, (ctx, l) => {
    ctx.fillStyle = ROJO;
    ctx.beginPath();
    ctx.arc(l / 2, l / 2, l * 0.46, 0, Math.PI * 2);
    ctx.fill();
    lupa(ctx, l / 2, l / 2, l * 0.22, '#ffffff');
  }));
}

// Pantalla de inicio (Android < 12; desde Android 12 el sistema muestra el ícono adaptativo)
const SPLASH = {
  drawable: [480, 320],
  ...Object.fromEntries(Object.entries(DENSIDADES).flatMap(([d, f]) => [
    [`drawable-port-${d}`, [Math.round(320 * f), Math.round(480 * f)]],
    [`drawable-land-${d}`, [Math.round(480 * f), Math.round(320 * f)]],
  ])),
};
for (const [carpeta, [w, h]] of Object.entries(SPLASH)) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = FONDO;
  ctx.fillRect(0, 0, w, h);
  lupa(ctx, w / 2, h / 2, Math.min(w, h) * 0.12, ROJO);
  guardar(carpeta, 'splash.png', c.toBuffer('image/png'));
}

writeFileSync(
  new URL('values/ic_launcher_background.xml', RES),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${ROJO.toUpperCase()}</color>\n</resources>\n`,
);
console.log('Íconos y pantallas de inicio generados en android/app/src/main/res');
