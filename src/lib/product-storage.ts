import "server-only";
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { z } from "zod";
import { readDevelopmentFile } from "./development-files.ts";
import { productStorageConfiguration } from "../config/product-storage.ts";
import {
  PHOTO_BASE,
  PHOTO_BUCKET,
  photoKeySchema,
  MAX_PHOTO_BYTES,
} from "../schemas/product-photos.ts";
import { PhotoError, photoBody } from "../services/administration/photo-content.ts";

const missingObjectSchema = z.object({
  code: z.literal("NoSuchKey"),
  statusCode: z.union([z.literal(404), z.literal("404")]).optional(),
  httpStatusCode: z.union([z.literal(404), z.literal("404")]).optional(),
  error: z.enum(["not_found", "NoSuchKey"]).optional(),
});

export interface ProductStorage {
  upload(key: string, data: Buffer): Promise<void>;
  verify(key: string, sha256: string, bytes: number): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Únicamente la API de Storage, nunca PostgREST, Supabase Auth ni URLs de cliente. */
export function productStorage(
  configuration: ReturnType<typeof productStorageConfiguration>,
  transport: typeof fetch = fetch,
): ProductStorage {
  const responseBytes = async (response: Response, maximum: number) => {
    try {
      return await photoBody(
        new Request("https://storage-response.invalid", {
          method: "POST",
          body: response.body,
          duplex: "half",
        } as RequestInit),
        maximum,
      );
    } catch {
      throw new PhotoError("storage_failed");
    }
  };
  const request = async (key: string, method: string, data?: Buffer) => {
    const object = photoKeySchema.parse(key);
    const suffix =
      method === "DELETE"
        ? `/object/${PHOTO_BUCKET}`
        : `/object/${method === "GET" ? "authenticated/" : ""}${PHOTO_BUCKET}/${object}`;
    try {
      return await transport(PHOTO_BASE + suffix, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
        headers: {
          apikey: configuration.key,
          // Las claves modernas no son JWT: no enviarlas como Bearer.
          "Content-Type": method === "DELETE" ? "application/json" : "image/webp",
          "x-upsert": "false",
          "cache-control": method === "POST" ? "max-age=3600" : "no-cache",
        },
        body:
          method === "DELETE"
            ? JSON.stringify({ prefixes: [object] })
            : data
              ? new Uint8Array(data)
              : undefined,
      });
    } catch {
      throw new PhotoError("storage_failed");
    }
  };
  return {
    async upload(key, data) {
      const response = await request(key, "POST", data);
      if (!response.ok) {
        await response.body?.cancel();
        throw new PhotoError("storage_failed");
      }
      const bytes = await responseBytes(response, 8192);
      try {
        if (JSON.parse(bytes.toString("utf8")).Key !== `${PHOTO_BUCKET}/${key}`) {
          throw new Error();
        }
      } catch {
        throw new PhotoError("storage_failed");
      }
    },
    async verify(key, sha256, bytes) {
      const response = await request(key, "GET");
      if (!response.ok) {
        await response.body?.cancel();
        throw new PhotoError("storage_failed");
      }
      const data = await responseBytes(response, MAX_PHOTO_BYTES);
      if (data.length !== bytes || createHash("sha256").update(data).digest("hex") !== sha256) {
        throw new PhotoError("storage_failed");
      }
    },
    async remove(key) {
      const response = await request(key, "DELETE");
      if (!response.ok) {
        await response.body?.cancel();
        throw new PhotoError("storage_failed");
      }
      await response.body?.cancel();
      const check = await request(key, "GET");
      if (
        ![400, 404].includes(check.status) ||
        check.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
      ) {
        await check.body?.cancel();
        throw new PhotoError("storage_failed");
      }
      const bytes = await responseBytes(check, 8192);
      try {
        const report = missingObjectSchema.parse(JSON.parse(bytes.toString("utf8")));
        // Storage REST puede envolver el 404 semántico en HTTP 400. Ese caso
        // exige ambos campos; un 400 genérico o un error contradictorio bloquea.
        if (check.status === 400 && report.statusCode === undefined) {
          throw new Error();
        }
      } catch {
        throw new PhotoError("storage_failed");
      }
    },
  };
}

export async function loadProductStorage(directory: string): Promise<ProductStorage> {
  try {
    const values = parseEnv(await readDevelopmentFile(directory, ".env.zuma-storage.local", 16384));
    return productStorage(productStorageConfiguration(values));
  } catch {
    throw new PhotoError("unavailable");
  }
}
