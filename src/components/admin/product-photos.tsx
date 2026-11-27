"use client";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { uploadProductPhoto } from "../../lib/product-photo-upload";
import {
  MAX_PHOTO_BYTES,
  MAX_PRODUCT_PHOTOS,
  PHOTO_MIME_TYPES,
  type PhotoGallery,
  type ImageReference,
} from "../../schemas/product-photos";

export function ProductPhotosEditor({
  productId,
  enabled,
  initialImage = null,
  onChange,
  maximumBytes = MAX_PHOTO_BYTES,
}: {
  productId?: string;
  enabled: boolean;
  initialImage?: ImageReference | null;
  onChange(image: ImageReference | null, managed: boolean): void;
  maximumBytes?: number;
}) {
  const [gallery, setGallery] = useState<PhotoGallery | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [alt, setAlt] = useState("");
  const xhr = useRef<XMLHttpRequest | null>(null);
  const callback = useRef(onChange);
  useEffect(() => {
    callback.current = onChange;
  }, [onChange]);
  const base = `/api/admin/products/${productId}/photos`;
  const acceptGallery = (value: PhotoGallery) => {
    setGallery(value);
    callback.current(
      value.primaryImage,
      value.photos.some((item) => item.state === "attached"),
    );
  };
  useEffect(() => {
    if (!enabled || !productId) {
      return;
    }
    const controller = new AbortController();
    void fetch(base, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const value = await response.json();
        if (!response.ok) {
          throw new Error(value.error ?? "Galería no disponible");
        }
        setGallery(value);
        callback.current(
          value.primaryImage,
          value.photos.some((item: PhotoGallery["photos"][number]) => item.state === "attached"),
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(
            "Galería no disponible. Storage puede estar pendiente de activar; recarga la página para comprobarlo",
          );
        }
      });
    return () => {
      controller.abort();
      xhr.current?.abort();
    };
  }, [base, enabled, productId]);
  useEffect(
    () => () => {
      if (preview) {
        URL.revokeObjectURL(preview);
      }
    },
    [preview],
  );
  const refresh = async () => {
    const response = await fetch(base, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error ?? "No se pudo recargar la galería");
    }
    acceptGallery(result);
  };
  const action = async (method: string, query = "", body: unknown = {}) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(base + query, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const value = await response.json();
      if (!response.ok) {
        throw new Error(value.error ?? "No se confirmó el cambio");
      }
      acceptGallery(value);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "No se confirmó el cambio. Recarga la galería",
      );
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length || busy) {
      return;
    }
    if (
      !alt.trim() ||
      alt.trim().length > 200 ||
      files.length + (gallery?.photos.length ?? 0) > MAX_PRODUCT_PHOTOS
    ) {
      setError(
        "Escribe una descripción y elige hasta ocho fotografías en total, incluidas las pendientes",
      );
      return;
    }
    const selected = Array.from(files);
    if (
      selected.some(
        (file) => file.size > maximumBytes || !PHOTO_MIME_TYPES.some((type) => type === file.type),
      )
    ) {
      setError(`Usa JPG, PNG o WebP de hasta ${maximumBytes / 1_000_000} MB por imagen`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      for (const file of selected) {
        setPreview(URL.createObjectURL(file));
        setProgress(0);
        const request = new XMLHttpRequest();
        xhr.current = request;
        const value = await uploadProductPhoto(
          request,
          `${base}?alt=${encodeURIComponent(alt.trim())}`,
          file,
          setProgress,
        );
        acceptGallery(value);
      }
      setPreview(null);
      setProgress(null);
    } catch (cause) {
      setProgress(null);
      setError(cause instanceof Error ? cause.message : "No se confirmó la subida");
    } finally {
      setBusy(false);
      xhr.current = null;
    }
  };
  const attached = gallery?.photos.filter((item) => item.state === "attached") ?? [];
  const currentPrimary = gallery ? gallery.primaryImage : initialImage;
  const existingImage =
    currentPrimary && !attached.some((item) => item.url === currentPrimary.url)
      ? currentPrimary
      : null;
  const reorder = (index: number, target: number) => {
    const ids = attached.map((item) => item.id);
    const [id] = ids.splice(index, 1);
    ids.splice(target, 0, id);
    void action("PATCH", "", { ids });
  };
  return (
    <div className="admin-photos">
      <h3>Fotografías desde tu computadora</h3>
      <p className="admin-muted">
        Hasta ocho imágenes JPG, PNG o WebP de {maximumBytes / 1_000_000} MB. La primera es la
        principal. Se optimizan y retiran metadatos. Las operaciones se guardan inmediatamente, por
        separado del formulario.
      </p>
      {existingImage && (
        <figure className="admin-photo">
          <Image
            src={existingImage.url}
            alt={existingImage.alt}
            width={180}
            height={180}
            unoptimized
            referrerPolicy="no-referrer"
          />
          <figcaption>
            Fotografía principal existente. Se conserva al guardar los datos del producto. Para
            reemplazarla, sube una nueva desde esta galería. Su archivo de origen no se borra.
          </figcaption>
        </figure>
      )}
      {!productId ? (
        <p className="admin-notice">
          Guarda primero el producto como borrador para añadir fotografías.
        </p>
      ) : !enabled ? (
        <p className="admin-notice">
          Galería preparada localmente. Falta autorizar la migración y activar Storage de
          desarrollo.
        </p>
      ) : (
        <>
          <label>
            Descripción de las imágenes
            <input
              value={alt}
              onChange={(event) => setAlt(event.target.value)}
              maxLength={200}
              disabled={busy}
            />
          </label>
          <label className="admin-photo-picker">
            Seleccionar fotografías
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={busy || !gallery}
              onChange={(event) => {
                void upload(event.target.files);
                event.target.value = "";
              }}
            />
          </label>
          {preview && (
            <Image
              src={preview}
              alt="Vista previa local de la fotografía seleccionada"
              width={180}
              height={180}
              unoptimized
            />
          )}
          {progress !== null && (
            <div role="status">
              <progress max={100} value={progress} />{" "}
              {progress < 100
                ? `Enviando al servidor: ${progress}%`
                : "Validando y almacenando… aún no confirmado"}
            </div>
          )}
          {busy && (
            <button
              type="button"
              className="admin-link-button"
              onClick={() => xhr.current?.abort()}
            >
              Cancelar envío
            </button>
          )}
          <div className="admin-photo-grid">
            {attached.map((item, index) => (
              <article className="admin-photo" key={item.id}>
                <Image
                  src={item.url}
                  alt={item.alt}
                  width={180}
                  height={180}
                  unoptimized
                  referrerPolicy="no-referrer"
                />
                <p>
                  {index === 0 ? "Principal · " : ""}
                  {item.alt}
                </p>
                <button
                  type="button"
                  disabled={busy || index === 0}
                  onClick={() => reorder(index, 0)}
                >
                  Hacer principal
                </button>
                <button
                  type="button"
                  aria-label="Mover fotografía antes"
                  disabled={busy || index === 0}
                  onClick={() => reorder(index, index - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label="Mover fotografía después"
                  disabled={busy || index === attached.length - 1}
                  onClick={() => reorder(index, index + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "¿Eliminar esta fotografía? Para reemplazarla, sube primero la nueva. No se puede retirar la última de un producto publicado.",
                      )
                    ) {
                      void action("DELETE", `?id=${item.id}`);
                    }
                  }}
                >
                  Eliminar
                </button>
              </article>
            ))}
          </div>
          {gallery?.photos
            .filter((item) => item.state !== "attached")
            .map((item) => (
              <div className="admin-notice" key={item.id}>
                <p>
                  {item.alt} ·{" "}
                  {item.state === "pending"
                    ? "Subida pendiente de verificar"
                    : "Eliminación pendiente"}
                </p>
                {item.state === "pending" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void action("POST", `?action=recover&id=${item.id}`)}
                  >
                    Verificar y recuperar
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "¿Limpiar este archivo pendiente? No se recuperará su contenido.",
                      )
                    ) {
                      void action("DELETE", `?id=${item.id}`);
                    }
                  }}
                >
                  Limpiar pendiente
                </button>
              </div>
            ))}
          <button
            type="button"
            disabled={busy}
            className="admin-link-button"
            onClick={() => {
              void refresh().catch(() =>
                setError(
                  "No se pudo recargar. Comprueba Storage e inicia sesión de nuevo si es necesario",
                ),
              );
            }}
          >
            Recargar galería
          </button>
          <p className="admin-muted">
            Sube una nueva imagen antes de retirar la anterior. La primera subida sustituye la
            referencia externa como fotografía principal; no borra el archivo externo. Una subida
            interrumpida puede requerir recuperación o limpieza.
          </p>
        </>
      )}
      <p role="status" aria-live="polite">
        {error}
      </p>
    </div>
  );
}
