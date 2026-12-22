/** Fehler aus 0.31.0: große Exporte, beschädigte Projekte, fremder Code im Druck-Assistenten; ebene Unterseite. */
import { describe, expect, it } from "vitest";
import {
  buildHeightmap, estimateTriangles, heightmapToMesh, makeFilament, makeZip, meshVolume, normalizeSettings, parseProject, pixelSizeFor, readZip,
  serializeProject, TRIANGLES_MAX, write3mf, type HeightMap, type HeightSettings, type Mesh, type Raster,
} from "../src/core";
import { assistantHtml } from "../src/ui/assistant";

/** Bild mit Verläufen in beide Richtungen */
function waves(w: number, h: number): Raster {
  const data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = 0.5 + 0.5 * Math.sin(x / 5) * Math.cos(y / 7);
    data.set([v, v, v, 1], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
}
const S = (o: Partial<HeightSettings>) => normalizeSettings({ width_mm: 40, pixel_size_mm: 0.4, ...o });
const relief = (o: Partial<HeightSettings>) => buildHeightmap(waves(90, 60), S(o), { mode: "bright_high" });

/** Jede gerichtete Kante genau einmal und mit ihrer Gegenkante: geschlossen und einheitlich ausgerichtet */
function closed(m: Mesh): boolean {
  const n = m.vertices.length / 3, e = new Map<number, number>();
  for (let i = 0; i < m.faces.length; i += 3) for (let k = 0; k < 3; k++) {
    const key = m.faces[i + k] * n + m.faces[i + ((k + 1) % 3)];
    e.set(key, (e.get(key) ?? 0) + 1);
  }
  for (const [key, c] of e) if (c !== 1 || e.get((key % n) * n + Math.floor(key / n)) !== 1) return false;
  return true;
}
/** Dreiecke auf dem Druckbett: Anzahl, Fläche in der Draufsicht und kleinste Einzelfläche (nach unten zeigend = positiv) */
function bed(m: Mesh) {
  let count = 0, area = 0, least = Infinity;
  const V = m.vertices;
  for (let i = 0; i < m.faces.length; i += 3) {
    const [a, b, c] = [m.faces[i], m.faces[i + 1], m.faces[i + 2]];
    if (m.topIndex[a] >= 0 || m.topIndex[b] >= 0 || m.topIndex[c] >= 0 || V[a * 3 + 2] || V[b * 3 + 2] || V[c * 3 + 2]) continue;
    const f = -((V[b * 3] - V[a * 3]) * (V[c * 3 + 1] - V[a * 3 + 1]) - (V[c * 3] - V[a * 3]) * (V[b * 3 + 1] - V[a * 3 + 1])) / 2;
    count++; area += f; least = Math.min(least, f);
  }
  return { count, area, least };
}
const cellCount = (hm: HeightMap) => {
  let n = 0;
  for (let y = 0; y < hm.height - 1; y++) for (let x = 0; x < hm.width - 1; x++) {
    const i = y * hm.width + x;
    if (!hm.mask || (hm.mask[i] && hm.mask[i + 1] && hm.mask[i + hm.width] && hm.mask[i + hm.width + 1])) n++;
  }
  return n;
};

describe("Ebene Unterseite", () => {
  const shapes: [string, Partial<HeightSettings>][] = [["Rechteck", {}], ["Kreis", { shape: "circle" }], ["Kreis mit Loch und Rand", { shape: "circle", hole_mm: 8, rim_mm: 2 }],
    ["runde Ecken", { shape: "square", corner_mm: 8 }], ["Rahmen", { border_mm: 3 }]];
  for (const [name, o] of shapes) it(`${name}: geschlossen, lückenlos, viel weniger Dreiecke`, () => {
    const hm = relief(o), m = heightmapToMesh(hm), b = bed(m), cells = cellCount(hm);
    expect(closed(m)).toBe(true);
    expect(b.least).toBeGreaterThan(0);
    expect(b.area).toBeCloseTo(cells * hm.pixel_size_mm ** 2, 2);
    expect(b.count).toBeLessThan(cells * 2 * 0.25);
  });
  it("mit Aussparungen für Füße: nur der ebene Teil wird zusammengefasst, das Volumen stimmt", () => {
    const o = { shape: "circle", feet: 4, feet_mm: 6, feet_depth_mm: 0.6, min_height_mm: 1.6, max_height_mm: 3.2 } as const;
    const hm = relief(o), m = heightmapToMesh(hm);
    expect(hm.feet!.depth).toBeGreaterThan(0);
    expect(closed(m)).toBe(true);
    // Volumen Zelle für Zelle: jede Zelle besteht aus denselben zwei Dreiecken wie im Netz
    let v = 0;
    const w = hm.width, t = (i: number) => hm.heights[i] - hm.bottom![i];
    for (let y = 0; y < hm.height - 1; y++) for (let x = 0; x < w - 1; x++) {
      const d = y * w + x, c = d + 1, a = d + w, b = a + 1;
      if (![a, b, c, d].every((i) => hm.mask![i])) continue;
      v += ((t(a) + t(b) + t(c)) / 6 + (t(a) + t(c) + t(d)) / 6) * hm.pixel_size_mm ** 2;
    }
    expect(meshVolume(m) / v).toBeCloseTo(1, 4);
  });
  it("beliebige Umrisse bleiben geschlossen", () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 60; run++) {
      const w = 4 + Math.floor(rnd() * 12), h = 4 + Math.floor(rnd() * 12), W = w - 1;
      // zufällige Zellen; über Eck berührende sind ausgeschlossen (die ergeben schon im Raster keine saubere Kante)
      const cell = Uint8Array.from({ length: W * (h - 1) }, () => (rnd() < 0.7 ? 1 : 0));
      for (let again = true; again;) {
        again = false;
        for (let y = 0; y < h - 2; y++) for (let x = 0; x < W - 1; x++) {
          const i = y * W + x, [a, b, c, d] = [cell[i], cell[i + 1], cell[i + W], cell[i + W + 1]];
          if ((a && d && !b && !c) || (b && c && !a && !d)) { cell[i] = cell[i + 1] = cell[i + W] = cell[i + W + 1] = 1; again = true; }
        }
      }
      // Umriss als Unterseite: ausgenommene Zellen liegen in der Luft, nur der Rest ist eben
      const bottom = new Float32Array(w * h).fill(0.4);
      for (let y = 0; y < h - 1; y++) for (let x = 0; x < W; x++) if (cell[y * W + x]) { const i = y * w + x; bottom[i] = bottom[i + 1] = bottom[i + w] = bottom[i + w + 1] = 0; }
      const hm: HeightMap = { width: w, height: h, heights: new Float32Array(w * h).fill(1), pixel_size_mm: 1, base_layer_mm: 0.2, layer_height_mm: 0.2, rgb: new Float32Array(w * h * 3), border_px: 0, mask: null, bottom };
      const m = heightmapToMesh(hm);
      expect(closed(m)).toBe(true);
      expect(bed(m).least).toBeGreaterThan(0);
    }
  });
});

describe("Export großer Modelle", () => {
  it("ZIP: stückweise geschriebener Inhalt kommt vollständig an", async () => {
    function* parts() { for (let i = 0; i < 500; i++) yield `Zeile ${i} äöü\n`; }
    const out = await readZip(await makeZip([{ name: "gross.txt", data: { [Symbol.iterator]: parts } }, { name: "klein.txt", data: "x" }, { name: "leer.txt", data: "" }]));
    const dec = new TextDecoder();
    expect(dec.decode(out.get("gross.txt")!)).toBe([...parts()].join(""));
    expect(dec.decode(out.get("klein.txt")!)).toBe("x");
    expect(out.get("leer.txt")!.length).toBe(0);
  });
  it("ZIP: ein Fehler beim Erzeugen kommt an, statt hängen zu bleiben", async () => {
    function* broken() { yield "a"; throw new Error("kaputt"); }
    await expect(makeZip([{ name: "a", data: broken() }])).rejects.toThrow("kaputt");
  });
  it("3MF: das Netz geht in vielen Stücken hinein und kommt vollständig wieder heraus", async () => {
    const hm = buildHeightmap(waves(90, 60), S({ width_mm: 60, pixel_size_mm: 0.2 }), { mode: "bright_high" }), m = heightmapToMesh(hm);
    expect(m.faces.length / 3).toBeGreaterThan(40000); // mehr als zwei Stücke
    const stops = [{ filament: makeFilament({ name: "Weiß", color: "#ffffff", td: 4 }), start_layer: 1 }];
    for (const [target, file] of [["bambu", "3D/Objects/object_1.model"], ["prusa", "3D/3dmodel.model"]] as const) {
      const xml = new TextDecoder().decode((await readZip((await write3mf(m, hm, stops, "x", { target })).data)).get(file)!);
      expect(xml.match(/<vertex /g)!.length).toBe(m.vertices.length / 3);
      const tris = [...xml.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)];
      expect(tris.length).toBe(m.faces.length / 3);
      expect(tris[tris.length - 1].slice(1, 4).map(Number)).toEqual([...m.faces.slice(-3)]);
      expect(xml.endsWith("</model>")).toBe(true);
    }
  });
  it("Schätzung passt zum Netz; der Vorschlag für die Rasterweite hält die Grenze ein", () => {
    for (const o of [{}, { shape: "circle" }, { border_mm: 3 }] as Partial<HeightSettings>[]) {
      const real = heightmapToMesh(relief({ ...o, pixel_size_mm: 0.2 })).faces.length / 3, est = estimateTriangles(90, 60, S({ ...o, pixel_size_mm: 0.2 }));
      expect(est / real).toBeGreaterThan(0.85); expect(est / real).toBeLessThan(1.1);
    }
    const s = S({ width_mm: 400, pixel_size_mm: 0.05 });
    expect(estimateTriangles(100, 100, s)).toBeGreaterThan(TRIANGLES_MAX);
    const ps = pixelSizeFor(100, 100, s, TRIANGLES_MAX);
    expect(ps).toBeCloseTo(0.15, 5);
    expect(estimateTriangles(100, 100, { ...s, pixel_size_mm: ps })).toBeLessThanOrEqual(TRIANGLES_MAX);
  });
});

describe("Beschädigte Projektdateien", () => {
  const good = () => JSON.parse(serializeProject({ name: "t", image: null, imagePng: new Uint8Array([1, 2, 3]), settings: S({}), stops: [{ filament: makeFilament({ name: "Rot", color: "#FF0000", td: 0 }), start_layer: 1 }] }));
  it("gültige Dateien bleiben unverändert, auch mit TD 0 und Großbuchstaben in der Farbe", () => {
    const p = parseProject(JSON.stringify(good()));
    expect(p.stops[0].filament).toMatchObject({ color: "#FF0000", td: 0 });
  });
  it("abgeschnittene Datei, defektes Bild und ungültiges Filament werden abgelehnt", () => {
    const text = JSON.stringify(good());
    expect(() => parseProject(text.slice(0, text.length / 2))).toThrow(/beschädigt/);
    expect(() => parseProject("null")).toThrow(/Projektdatei/);
    expect(() => parseProject(JSON.stringify({ ...good(), image_png: "%%%" }))).toThrow(/Bild/);
    for (const change of [{ color: 'red"><img src=x>' }, { td: "viel" }]) {
      const d = good(); Object.assign(d.plan[0].filament, change);
      expect(() => parseProject(JSON.stringify(d))).toThrow(/Filament/);
    }
  });
  it("Einstellungen mit falscher Art bekommen den Ausgangswert", () => {
    const s = parseProject(JSON.stringify({ ...good(), settings: { width_mm: "breit", pixel_size_mm: null, shape: "circle" } })).settings;
    expect(s).toMatchObject({ width_mm: 100, pixel_size_mm: 0.2, shape: "circle" });
  });
});

it("Druck-Assistent: Texte aus dem Projekt werden nie als HTML eingesetzt", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const html = assistantHtml({ name: evil, base: 0.2, step: 0.08, layers: 20, maxZ: 1.7,
    usage: [1, 8].map((first) => ({ filament: makeFilament({ name: evil, material: evil, color: "#ff0000", td: 1 }), first, last: first + 6 })) });
  expect(html).not.toContain("<img");
  // das Skript der Seite mit einem Ersatz-Dokument ausführen, das jedes innerHTML mitschreibt
  const written: string[] = [], texts: string[] = [];
  const el = (): any => ({ style: {}, children: [], appendChild(c: any) { this.children.push(c); },
    set innerHTML(v: string) { written.push(v); }, set textContent(v: string) { texts.push(v); } });
  const ids = new Map<string, any>();
  const doc = { getElementById: (id: string) => ids.get(id) ?? (ids.set(id, el()), ids.get(id)), createElement: el, addEventListener() {} };
  const blocked = { getItem() { throw new Error("gesperrt"); }, setItem() { throw new Error("gesperrt"); } };
  const sent: any[] = [], win = {};
  new Function("document", "navigator", "localStorage", "window", "parent", /<script>([\s\S]*)<\/script>/.exec(html)![1])(doc, {}, blocked, win, { postMessage: (m: any) => sent.push(m) });
  ids.get("next").onclick();
  expect(sent).toEqual([{ assistant: 1 }]);
  expect(texts).toContain(evil);
  expect(written.join("")).not.toContain("<img");
});
