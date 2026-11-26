import { photoGallerySchema, type PhotoGallery } from "../schemas/product-photos.ts";

/** Transporte del navegador: 100% de envío no resuelve la operación. Sin claves. */
export function uploadProductPhoto(
  request: XMLHttpRequest,
  endpoint: string,
  file: File,
  progress: (value: number) => void,
): Promise<PhotoGallery> {
  return new Promise((resolve, reject) => {
    const uncertain =
      "No se confirmó la subida. Recarga antes de reintentar; puede existir una operación pendiente";
    const clear = () => {
      request.onload = null;
      request.onerror = null;
      request.ontimeout = null;
      request.onabort = null;
      request.upload.onprogress = null;
    };
    const fail = (message = uncertain) => {
      clear();
      reject(new Error(message));
    };
    request.open("POST", endpoint);
    request.timeout = 60000;
    request.setRequestHeader("Content-Type", file.type);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        progress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    request.onload = () => {
      try {
        if (request.responseText.length > 65536) {
          throw new Error();
        }
        const value = JSON.parse(request.responseText);
        if (request.status !== 201) {
          fail(
            typeof value.error === "string" && value.error.length <= 500 ? value.error : uncertain,
          );
          return;
        }
        const gallery = photoGallerySchema.parse(value);
        if (!gallery.photos.some((photo) => photo.state === "attached")) {
          throw new Error();
        }
        clear();
        resolve(gallery);
      } catch {
        fail();
      }
    };
    request.onerror = request.ontimeout = request.onabort = () => fail();
    try {
      request.send(file);
    } catch {
      fail();
    }
  });
}
