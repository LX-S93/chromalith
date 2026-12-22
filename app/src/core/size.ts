/** Größe des exportierten Netzes schätzen: Rasterweite und Breite zusammen können Modelle ergeben, die weder der
 *  Export noch der Slicer bewältigt. Die Oberfläche warnt damit schon beim Einstellen. */
import { shapeAspect, type HeightSettings } from "./heightmap";

/** Ab so vielen Dreiecken wird gewarnt (STL etwa 300 MB) */
export const TRIANGLES_WARN = 6e6;
/** Mehr Dreiecke werden nicht exportiert (STL etwa 1 GB) */
export const TRIANGLES_MAX = 20e6;

/** Dreiecke des Modells in voller Auflösung (geschätzt) für ein Bild der Größe imgW × imgH. Beim Farbrelief zählt die
 *  Oberseite, die ebene Unterseite besteht aus wenigen großen Dreiecken; bei der Lithophanie sind beide Seiten gerastert.
 *  Das Lentikularbild hat ein eigenes Raster: 0. */
export function estimateTriangles(imgW: number, imgH: number, s: HeightSettings): number {
  if (s.lenti) return 0;
  const W = s.width_mm, cell = s.pixel_size_mm ** 2;
  if (s.litho) {
    const aspect = imgH / imgW, around = Math.PI * W;
    if (s.litho_form === "cylinder") {
      const img = s.litho_repeat ? 360 / Math.max(1, Math.round(360 / Math.min(360, Math.max(20, s.litho_img_deg)))) : s.litho_img_deg;
      return (4 * around * (s.litho_height_mm > 0 ? s.litho_height_mm : around * (img / 360) * aspect)) / cell;
    }
    if (s.litho_form === "sphere") return (4 * around * (around / 2)) / cell;
    return (4 * W * W * aspect) / cell;
  }
  const b = s.breakout === "off" ? 2 * Math.max(0, s.border_mm) : 0;
  const area = (W + b) * (W / shapeAspect(imgW, imgH, s) + b);
  return (2 * area * (s.shape === "circle" && !b && s.breakout === "off" ? Math.PI / 4 : 1)) / cell;
}

/** Kleinste Rasterweite (in Schritten von 0,05 mm), mit der das Modell höchstens `limit` Dreiecke hat. */
export function pixelSizeFor(imgW: number, imgH: number, s: HeightSettings, limit: number): number {
  const need = s.pixel_size_mm * Math.sqrt(estimateTriangles(imgW, imgH, s) / limit);
  return Math.round(Math.ceil(need / 0.05 - 1e-6) * 5) / 100;
}
