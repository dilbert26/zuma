import "server-only";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { MAX_PHOTO_BYTES, PHOTO_MIME_TYPES } from "../../schemas/product-photos.ts";

export class PhotoError extends Error {
  readonly code: "invalid_image" | "too_large" | "unavailable" | "storage_failed" | "busy";
  constructor(code: PhotoError["code"]) {
    super("No se pudo completar la operación de fotografías");
    this.code = code;
  }
}

/** Límite durante la lectura, incluido cierre incompleto, cancelación y cliente lento. */
export async function photoBody(request: Request, maximum = MAX_PHOTO_BYTES): Promise<Buffer> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    throw new PhotoError("too_large");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new PhotoError("invalid_image");
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    signal.throwIfAborted();
    while (true) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) {
        break;
      }
      size += part.value.byteLength;
      if (size > maximum) {
        throw new PhotoError("too_large");
      }
      chunks.push(part.value);
    }
    if (!size || (declared !== null && Number(declared) !== size)) {
      throw new PhotoError("invalid_image");
    }
    return Buffer.concat(chunks);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof PhotoError ? error : new PhotoError("invalid_image");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

let decoding = 0;
/** Se decodifica el contenido completo. Sin SVG, animación, metadatos ni nombre del usuario. */
export async function normalizePhoto(bytes: Buffer, mime: string) {
  if (!bytes.length) {
    throw new PhotoError("invalid_image");
  }
  if (bytes.length > MAX_PHOTO_BYTES) {
    throw new PhotoError("too_large");
  }
  if (!PHOTO_MIME_TYPES.some((type) => type === mime)) {
    throw new PhotoError("invalid_image");
  }
  if (decoding >= 2) {
    throw new PhotoError("busy");
  }
  decoding++;
  try {
    const image = sharp(bytes, { failOn: "warning", limitInputPixels: 20_000_000 }).timeout({
      seconds: 10,
    });
    const metadata = await image.metadata();
    const formats: Record<string, string> = {
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
    };
    if (!metadata.format || formats[metadata.format] !== mime || (metadata.pages ?? 1) !== 1) {
      throw new PhotoError("invalid_image");
    }
    const output = await image
      .rotate()
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    if (output.data.length > MAX_PHOTO_BYTES) {
      throw new PhotoError("too_large");
    }
    return {
      data: output.data,
      bytes: output.data.length,
      width: output.info.width,
      height: output.info.height,
      sha256: createHash("sha256").update(output.data).digest("hex"),
    };
  } catch (error) {
    throw error instanceof PhotoError ? error : new PhotoError("invalid_image");
  } finally {
    decoding--;
  }
}
