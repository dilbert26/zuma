import {
  creationPhotoSchema,
  creationRequestSchema,
  creationStatusSchema,
  type CreationPhoto,
  type CreationRequest,
  type CreationStatus,
} from "../schemas/product-creation.ts";

export type PendingCreationPhoto = CreationPhoto & { file: File | null; preview: string | null };
export async function prepareCreationPhoto(
  file: File,
  expected?: CreationPhoto,
  maximumBytes = 5_000_000,
): Promise<PendingCreationPhoto> {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size < 1 ||
    ![4_000_000, 5_000_000].includes(maximumBytes) ||
    file.size > maximumBytes
  ) {
    throw new Error(`Usa JPG, PNG o WebP de hasta ${maximumBytes / 1_000_000} MB`);
  }
  const bytes = await file.arrayBuffer(),
    digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  const metadata = creationPhotoSchema.parse({
    id: expected?.id ?? crypto.randomUUID(),
    sha256,
    bytes: file.size,
    mime: file.type,
    alt: expected?.alt ?? "Fotografía del producto",
  });
  if (
    expected &&
    (expected.sha256 !== sha256 || expected.bytes !== file.size || expected.mime !== file.type)
  ) {
    throw new Error("Selecciona exactamente el archivo original de esta operación");
  }
  return { ...metadata, file, preview: URL.createObjectURL(file) };
}
export function creationManifest(photos: PendingCreationPhoto[]): CreationPhoto[] {
  return photos.map(({ id, sha256, bytes, mime, alt }) =>
    creationPhotoSchema.parse({ id, sha256, bytes, mime, alt }),
  );
}

/** Una intención estable. No reintenta POST automáticamente ni cambia la referencia. */
export async function submitProductCreation(
  value: CreationRequest,
  photos: PendingCreationPhoto[],
  progress: (message: string) => void,
  transport: typeof fetch = fetch,
): Promise<CreationStatus> {
  const request = creationRequestSchema.parse(value),
    base = "/api/admin/product-creations";
  const uncertain =
    "No se confirmó el guardado. Conserva la referencia y continúa la misma operación";
  let productId: string | undefined;
  const post = async (suffix: string, body: string | File, mime: string) => {
    const response = await transport(base + suffix, {
      method: "POST",
      headers: { "Content-Type": mime },
      body,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(120000),
    });
    const text = await response.text();
    if (text.length > 65536) {
      throw new Error(uncertain);
    }
    let result: unknown;
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error(uncertain);
    }
    if (!response.ok) {
      const message =
        result && typeof result === "object" && "error" in result ? result.error : undefined;
      throw new Error(typeof message === "string" && message.length <= 500 ? message : uncertain);
    }
    const status = creationStatusSchema.parse(result);
    if (
      status.operationId !== request.operationId ||
      (productId && productId !== status.productId)
    ) {
      throw new Error(uncertain);
    }
    productId = status.productId;
    return status;
  };
  progress("Registrando la operación…");
  const started = await post("", JSON.stringify(request), "application/json");
  if (started.state === "completed") {
    return started;
  }
  for (const [index, photo] of request.photos.entries()) {
    const selected = photos.find((p) => p.id === photo.id);
    if (selected?.file) {
      progress(`Validando y subiendo fotografía ${index + 1} de ${request.photos.length}…`);
      await post(
        `?action=upload&id=${request.operationId}&photo=${photo.id}`,
        selected.file,
        photo.mime,
      );
    }
  }
  progress("Verificando todas las fotografías y confirmando el producto…");
  const finished = await post(`?action=finish&id=${request.operationId}`, "{}", "application/json");
  if (finished.state !== "completed") {
    throw new Error(uncertain);
  }
  return finished;
}
