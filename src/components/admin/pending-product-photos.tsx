"use client";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { prepareCreationPhoto, type PendingCreationPhoto } from "../../lib/product-creation-client";

export function PendingProductPhotos({
  photos,
  onChange,
  locked,
  busy,
  onPreparingChange,
  maximumBytes = 5_000_000,
}: {
  photos: PendingCreationPhoto[];
  onChange(value: PendingCreationPhoto[]): void;
  locked: boolean;
  busy: boolean;
  onPreparingChange(value: boolean): void;
  maximumBytes?: number;
}) {
  const [message, setMessage] = useState("");
  const [preparing, setPreparing] = useState(false),
    urls = useRef(new Set<string>()),
    mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const owned = urls.current;
    return () => {
      mounted.current = false;
      for (const url of owned) {
        URL.revokeObjectURL(url);
      }
      owned.clear();
    };
  }, []);
  const release = (photo: PendingCreationPhoto) => {
    if (photo.preview) {
      URL.revokeObjectURL(photo.preview);
      urls.current.delete(photo.preview);
    }
  };
  const move = (index: number, target: number) => {
    const next = [...photos];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChange(next);
  };
  return (
    <div className="admin-photos">
      <h3>Fotografías antes de guardar</h3>
      <p>
        Hasta ocho JPG, PNG o WebP de {maximumBytes / 1_000_000} MB. La primera será la principal.
        Seleccionar archivos no los sube al servidor.
      </p>
      {locked && (
        <p className="admin-notice">
          La operación conserva sus datos y orden originales. Si interrumpiste el envío, vuelve a
          seleccionar los mismos archivos que falten y continúa.
        </p>
      )}
      <label className="admin-photo-picker">
        {locked ? "Volver a seleccionar archivos originales" : "Seleccionar fotografías"}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          disabled={busy || preparing || (!locked && photos.length >= 8)}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void (async () => {
              setPreparing(true);
              onPreparingChange(true);
              setMessage("");
              const next = [...photos],
                created: PendingCreationPhoto[] = [];
              try {
                if (!locked && next.length + files.length > 8) {
                  throw new Error("El producto admite hasta ocho fotografías");
                }
                for (const file of files) {
                  if (locked) {
                    const candidate = await prepareCreationPhoto(file, undefined, maximumBytes);
                    created.push(candidate);
                    const index = next.findIndex(
                      (p) =>
                        p.sha256 === candidate.sha256 &&
                        p.bytes === candidate.bytes &&
                        p.mime === candidate.mime &&
                        !p.file,
                    );
                    if (index < 0) {
                      throw new Error(
                        "El archivo no corresponde a una fotografía pendiente de esta operación",
                      );
                    }
                    release(next[index]);
                    next[index] = { ...next[index], file, preview: candidate.preview };
                  } else {
                    const candidate = await prepareCreationPhoto(file, undefined, maximumBytes);
                    created.push(candidate);
                    next.push(candidate);
                  }
                }
                for (const photo of created) {
                  if (photo.preview) {
                    urls.current.add(photo.preview);
                  }
                }
                if (mounted.current) {
                  onChange(next);
                } else {
                  for (const photo of created) {
                    release(photo);
                  }
                }
              } catch (error) {
                for (const photo of created) {
                  release(photo);
                }
                if (mounted.current) {
                  setMessage(
                    error instanceof Error
                      ? error.message
                      : "No se pudieron preparar las fotografías",
                  );
                }
              } finally {
                if (mounted.current) {
                  setPreparing(false);
                  onPreparingChange(false);
                }
              }
            })();
          }}
        />
      </label>
      <div className="admin-photo-grid">
        {photos.map((photo, index) => (
          <article className="admin-photo" key={photo.id}>
            {photo.preview ? (
              <Image src={photo.preview} alt={photo.alt} width={180} height={180} unoptimized />
            ) : (
              <p>Archivo original pendiente de seleccionar o verificar en Storage.</p>
            )}
            <label>
              {index === 0 ? "Principal · " : ""}Descripción
              <input
                value={photo.alt}
                maxLength={200}
                disabled={locked || busy || preparing}
                onChange={(e) =>
                  onChange(
                    photos.map((p) => (p.id === photo.id ? { ...p, alt: e.target.value } : p)),
                  )
                }
              />
            </label>
            <button
              type="button"
              disabled={locked || busy || preparing || index === 0}
              onClick={() => move(index, 0)}
            >
              Hacer principal
            </button>
            <button
              type="button"
              disabled={locked || busy || preparing || index === 0}
              onClick={() => move(index, index - 1)}
            >
              Mover antes
            </button>
            <button
              type="button"
              disabled={locked || busy || preparing || index === photos.length - 1}
              onClick={() => move(index, index + 1)}
            >
              Mover después
            </button>
            <button
              type="button"
              disabled={locked || busy || preparing}
              onClick={() => {
                release(photo);
                onChange(photos.filter((p) => p.id !== photo.id));
              }}
            >
              Quitar de la selección
            </button>
          </article>
        ))}
      </div>
      <p role="status" aria-live="polite">
        {message || (preparing ? "Preparando archivos y vistas previas…" : "")}
      </p>
    </div>
  );
}
