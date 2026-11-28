import "server-only";
import sharp from "sharp";

/** Solo conserva píxeles existentes. El polígono explícitamente revisado elimina
 * fondo exterior al artículo; nunca rellena una oclusión ni reconstruye el envase. */
export async function cropCatalogPhoto(
  original: Buffer,
  crop: readonly [number, number, number, number],
  polygon?: readonly (readonly [number, number])[],
) {
  const [left, top, width, height] = crop;
  if (
    !crop.every(Number.isSafeInteger) ||
    left < 0 ||
    top < 0 ||
    width < 1 ||
    height < 1 ||
    width > 2048 ||
    height > 2048
  ) {
    throw new Error("crop_invalid");
  }
  const image = sharp(original, { limitInputPixels: 20_000_000 }).extract({
    left,
    top,
    width,
    height,
  });
  if (polygon) {
    if (
      polygon.length < 3 ||
      polygon.length > 64 ||
      polygon.some(
        (p) =>
          p.length !== 2 ||
          !p.every(Number.isSafeInteger) ||
          p[0] < 0 ||
          p[0] > width ||
          p[1] < 0 ||
          p[1] > height,
      )
    ) {
      throw new Error("mask_invalid");
    }
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon fill="white" points="${polygon.map((p) => p.join(",")).join(" ")}"/></svg>`,
    );
    // Materializar el recorte antes del composite: la máscara usa sus coordenadas locales.
    return sharp(await image.ensureAlpha().png().toBuffer())
      .composite([{ input: mask, blend: "dest-in" }])
      .png()
      .toBuffer();
  }
  return image.png().toBuffer();
}
