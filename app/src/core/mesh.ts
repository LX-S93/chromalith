/** Höhenkarte -> geschlossenes (wasserdichtes) Dreiecksnetz und binäre STL. */
import type { HeightMap } from "./heightmap";

export interface Mesh {
  vertices: Float32Array; // 3 pro Vertex
  faces: Uint32Array; // 3 pro Dreieck, gegen den Uhrzeigersinn von außen
  topIndex: Int32Array; // je Vertex: Index im Höhenraster (-1 = Boden/Wand)
}

/** Wachsende Dreiecksliste in einem typisierten Feld: Eine gewöhnliche Liste bräuchte bei großen Modellen ein
 *  Vielfaches an Speicher. */
class FaceList {
  private buf: Uint32Array;
  private n = 0;
  constructor(triangles: number) { this.buf = new Uint32Array(Math.max(64, triangles * 3)); }
  add(a: number, b: number, c: number) {
    if (this.n + 3 > this.buf.length) { const g = new Uint32Array(Math.ceil(this.buf.length * 1.5)); g.set(this.buf); this.buf = g; }
    this.buf[this.n++] = a; this.buf[this.n++] = b; this.buf[this.n++] = c;
  }
  done() { return this.buf.slice(0, this.n); }
}

/** Ebene Unterseite (z = 0) aus wenigen großen Dreiecken statt zwei je Rasterzelle. `flat` = 1 für jede Zelle
 *  ((w-1) × (h-1)), deren Unterseite eben auf dem Druckbett liegt.
 *
 *  Die Fläche wird in Rechtecke zerlegt. Damit das Netz geschlossen bleibt, müssen benachbarte Teile genau
 *  dieselben Punkte auf ihrer gemeinsamen Kante haben: Jede Ecke eines Rechtecks und jeder Punkt am Rand der Fläche
 *  (dort schließen die Wände und die schrägen Übergänge an) wird deshalb vorgemerkt, und jedes Rechteck nimmt alle
 *  vorgemerkten Punkte auf seinem Umfang mit. `add` bekommt Rasterpunkte, von unten gesehen gegen den Uhrzeigersinn. */
function flatBottom(flat: Uint8Array, w: number, h: number, add: (a: number, b: number, c: number) => void): void {
  const W = w - 1, H = h - 1, mark = new Uint8Array(w * h), used = new Uint8Array(W * H);
  const isFlat = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < W && cy < H && flat[cy * W + cx] === 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = +isFlat(x - 1, y - 1) + +isFlat(x, y - 1) + +isFlat(x - 1, y) + +isFlat(x, y);
      if (k > 0 && k < 4) mark[y * w + x] = 1;
    }
  const rects: number[] = []; // x0, y0, x1, y1 als Rasterpunkte
  for (let cy = 0; cy < H; cy++)
    for (let cx = 0; cx < W; cx++) {
      const free = (x: number, y: number) => flat[y * W + x] === 1 && !used[y * W + x];
      if (!free(cx, cy)) continue;
      let x1 = cx + 1, y1 = cy + 1;
      while (x1 < W && free(x1, cy)) x1++;
      for (; y1 < H; y1++) { let x = cx; while (x < x1 && free(x, y1)) x++; if (x < x1) break; }
      for (let y = cy; y < y1; y++) used.fill(1, y * W + cx, y * W + x1);
      rects.push(cx, cy, x1, y1);
      mark[cy * w + cx] = mark[cy * w + x1] = mark[y1 * w + cx] = mark[y1 * w + x1] = 1;
    }
  /** vorgemerkte Punkte auf der Strecke von p nach q (beide eingeschlossen) */
  const along = (p: number, q: number, step: number) => { const out: number[] = []; for (let i = p; ; i += step) { if (mark[i]) out.push(i); if (i === q) return out; } };
  for (let r = 0; r < rects.length; r += 4) {
    const [x0, y0, x1, y1] = [rects[r], rects[r + 1], rects[r + 2], rects[r + 3]];
    // Bildzeile y1 liegt vorn (kleines y im Modell), y0 hinten
    const front = along(y1 * w + x0, y1 * w + x1, 1), back = along(y0 * w + x0, y0 * w + x1, 1);
    const left = along(y1 * w + x0, y0 * w + x0, -w), right = along(y1 * w + x1, y0 * w + x1, -w);
    if (x1 - x0 > 1 && y1 - y0 > 1) {
      // Fächer um einen Rasterpunkt im Inneren
      const hub = ((y0 + y1) >> 1) * w + ((x0 + x1) >> 1);
      const ring = [...front, ...right.slice(1), ...back.reverse().slice(1), ...left.reverse().slice(1, -1)];
      for (let i = 0; i < ring.length; i++) add(hub, ring[(i + 1) % ring.length], ring[i]);
    } else {
      // Streifen von einer Zelle Breite: beide Längsseiten im Reißverschluss verbinden
      const [p, q, pos] = y1 - y0 === 1 ? [front, back, (i: number) => i % w] : [right, left, (i: number) => -Math.floor(i / w)];
      for (let i = 0, j = 0; i < p.length - 1 || j < q.length - 1;) {
        if (j === q.length - 1 || (i < p.length - 1 && pos(p[i + 1]) <= pos(q[j + 1]))) { add(p[i], q[j], p[i + 1]); i++; }
        else { add(p[i], q[j], q[j + 1]); j++; }
      }
    }
  }
}

/** Funktioniert für beliebige Umrisse (Maske): Oberseite aus allen gültigen Zellen, Wände an jeder Zellkante ohne
 *  Nachbarn, Unterseite zusammengefasst, wo sie eben ist, und sonst (Aussparungen, schwebende Teile) Zelle für Zelle. */
export function heightmapToMesh(hm: HeightMap): Mesh {
  const { width: w, height: h, heights, pixel_size_mm: ps, mask, bottom } = hm;
  const n = w * h, W = w - 1, H = h - 1;
  const cells = new Uint8Array(W * H), flat = new Uint8Array(W * H);
  let count = 0;
  for (let cy = 0; cy < H; cy++)
    for (let cx = 0; cx < W; cx++) {
      const d = cy * w + cx;
      if (mask && !(mask[d] === 1 && mask[d + 1] === 1 && mask[d + w] === 1 && mask[d + w + 1] === 1)) continue;
      cells[cy * W + cx] = 1; count++;
      if (!bottom || (bottom[d] === 0 && bottom[d + 1] === 0 && bottom[d + w] === 0 && bottom[d + w + 1] === 0)) flat[cy * W + cx] = 1;
    }
  const cellOk = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < W && cy < H && cells[cy * W + cx] === 1;
  const list = new FaceList(count * 2 + 8 * (w + h));
  const used = new Uint8Array(2 * n);
  const tri = (a: number, b: number, c: number) => { list.add(a, b, c); used[a] = used[b] = used[c] = 1; };
  const wall = (p: number, q: number) => { tri(p + n, q + n, q); tri(p + n, q, p); };
  for (let cy = 0; cy < H; cy++)
    for (let cx = 0; cx < W; cx++) {
      if (!cells[cy * W + cx]) continue;
      // Bildzeile 0 = oben (größtes y). a: unten links, b: unten rechts, c: oben rechts, d: oben links
      const a = (cy + 1) * w + cx, b = a + 1, d = cy * w + cx, c = d + 1;
      tri(a, b, c); tri(a, c, d);
      if (!flat[cy * W + cx]) { tri(a + n, c + n, b + n); tri(a + n, d + n, c + n); }
      if (!cellOk(cx, cy + 1)) wall(a, b);
      if (!cellOk(cx + 1, cy)) wall(b, c);
      if (!cellOk(cx, cy - 1)) wall(c, d);
      if (!cellOk(cx - 1, cy)) wall(d, a);
    }
  flatBottom(flat, w, h, (a, b, c) => tri(a + n, b + n, c + n));
  const remap = new Int32Array(2 * n).fill(-1);
  let k = 0;
  for (let i = 0; i < 2 * n; i++) if (used[i]) remap[i] = k++;
  const vertices = new Float32Array(k * 3), topIndex = new Int32Array(k);
  for (let i = 0; i < 2 * n; i++) {
    const r = remap[i];
    if (r < 0) continue;
    const g = i % n, x = g % w, y = Math.floor(g / w);
    vertices[r * 3] = x * ps; vertices[r * 3 + 1] = (h - 1 - y) * ps; vertices[r * 3 + 2] = i < n ? heights[g] : bottom ? bottom[g] : 0;
    topIndex[r] = i < n ? g : -1;
  }
  const faces = list.done();
  for (let i = 0; i < faces.length; i++) faces[i] = remap[faces[i]];
  return { vertices, faces, topIndex };
}

export function meshVolume(m: Mesh): number {
  let v = 0;
  const V = m.vertices;
  for (let i = 0; i < m.faces.length; i += 3) {
    const a = m.faces[i] * 3, b = m.faces[i + 1] * 3, c = m.faces[i + 2] * 3;
    v += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
  }
  return v / 6;
}

export function writeStl(m: Mesh, name = "Chromalith"): Uint8Array {
  const nt = m.faces.length / 3;
  const buf = new ArrayBuffer(84 + nt * 50);
  const dv = new DataView(buf);
  const hdr = new TextEncoder().encode(name.slice(0, 80));
  new Uint8Array(buf, 0, 80).fill(32).set(hdr);
  dv.setUint32(80, nt, true);
  const V = m.vertices;
  let o = 84;
  for (let t = 0; t < nt; t++) {
    const a = m.faces[t * 3] * 3, b = m.faces[t * 3 + 1] * 3, c = m.faces[t * 3 + 2] * 3;
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
    const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const v of [nx, ny, nz, V[a], V[a + 1], V[a + 2], V[b], V[b + 1], V[b + 2], V[c], V[c + 1], V[c + 2]]) { dv.setFloat32(o, v, true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}
