"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Brand, Category, AdministrativeProductFormData } from "../../types/catalog-admin";
import { adminProductSaveSchema, type AdminProductSave } from "../../schemas/admin-catalog";
import { parseBolivianos, formatBolivianos, parseCents } from "../../services/pricing/money";
import { ProductPhotosEditor } from "./product-photos";
import type { ImageReference } from "../../schemas/product-photos";
import { PendingProductPhotos } from "./pending-product-photos";
import {
  creationManifest,
  submitProductCreation,
  type PendingCreationPhoto,
} from "../../lib/product-creation-client";
import { creationRequestSchema, type CreationRequest } from "../../schemas/product-creation";
import { isProvisionalSku, PROVISIONAL_LABEL } from "../../config/provisional-catalog";

const emptyVariant = () => ({
  id: undefined,
  sku: "",
  label: "",
  acquisitionCostCents: "0",
  regularPriceCents: "0",
  availabilityMode: "on_request" as const,
  isActive: true,
});
export function ProductForm({
  product,
  brands,
  categories,
  photosEnabled = false,
  creationEnabled = false,
  resume,
  maximumPhotoBytes = 5_000_000,
}: {
  product?: AdministrativeProductFormData;
  brands: Brand[];
  categories: Category[];
  photosEnabled?: boolean;
  creationEnabled?: boolean;
  resume?: CreationRequest;
  maximumPhotoBytes?: number;
}) {
  const router = useRouter();
  const initial =
    product ??
    (resume ? { ...resume.product, primaryImage: null, variants: resume.variants } : undefined);
  const isCreation = creationEnabled && !product;
  const [variants, setVariants] = useState<AdminProductSave["variants"]>(() =>
    initial?.variants.length ? initial.variants : [emptyVariant()],
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [image, setImage] = useState<ImageReference | null>(product?.primaryImage ?? null);
  const [photos, setPhotos] = useState<PendingCreationPhoto[]>(
    () => resume?.photos.map((p) => ({ ...p, file: null, preview: null })) ?? [],
  );
  const [creationLocked, setCreationLocked] = useState(Boolean(resume));
  const [operationId, setOperationId] = useState<string | null>(resume?.operationId ?? null);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false),
    savingRef = useRef(false);
  const requestRef = useRef<CreationRequest | null>(resume ?? null),
    operationRef = useRef<string | null>(resume?.operationId ?? null);
  return (
    <>
      {variants.some((v) => isProvisionalSku(v.sku)) && (
        <p className="admin-notice">
          {PROVISIONAL_LABEL}. Precios, costos y existencias simulados. El SKU de prueba no puede
          convertirse en comercial desde este formulario.
        </p>
      )}
      <form
        method="post"
        className="admin-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (savingRef.current || preparingRef.current) {
            return;
          }
          savingRef.current = true;
          setPending(true);
          setMessage("");
          try {
            const readInput = () => {
              const form = new FormData(event.currentTarget);
              const text = (key: string) => String(form.get(key) ?? "");
              return {
                ...(product ? { id: product.id } : {}),
                product: {
                  name: text("name"),
                  slug: text("slug"),
                  description: text("description"),
                  categoryId: text("categoryId"),
                  brandId: text("brandId") || null,
                  status: text("status"),
                  isFeatured: form.has("isFeatured"),
                  ...(!isCreation ? { primaryImage: image } : {}),
                },
                variants: variants.map((variant, index) => ({
                  ...(variant.id ? { id: variant.id } : {}),
                  sku: text("v" + index + ".sku"),
                  label: text("v" + index + ".label"),
                  acquisitionCostCents: parseBolivianos(text("v" + index + ".cost")).toString(),
                  regularPriceCents: parseBolivianos(text("v" + index + ".price")).toString(),
                  availabilityMode: text("v" + index + ".availability"),
                  isActive: form.has("v" + index + ".active"),
                })),
              };
            };
            let id: string;
            if (isCreation) {
              if (!requestRef.current) {
                const raw = readInput();
                operationRef.current ??= crypto.randomUUID();
                requestRef.current = creationRequestSchema.parse({
                  operationId: operationRef.current,
                  product: raw.product,
                  variants: raw.variants,
                  photos: creationManifest(photos),
                });
              }
              const request = requestRef.current;
              setCreationLocked(true);
              setOperationId(request.operationId);
              try {
                sessionStorage.setItem("zuma.creation.pending", request.operationId);
              } catch {
                /* Referencia también visible en pantalla y panel. */
              }
              const result = await submitProductCreation(request, photos, setMessage);
              id = result.productId;
              try {
                if (sessionStorage.getItem("zuma.creation.pending") === request.operationId) {
                  sessionStorage.removeItem("zuma.creation.pending");
                }
              } catch {}
            } else {
              const input = adminProductSaveSchema.parse(readInput());
              const response = await fetch("/api/admin/catalog", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
              });
              const result = await response.json();
              if (!response.ok || result.success !== true) {
                setMessage(result.error ?? "No se confirmó el guardado");
                return;
              }
              id = result.id;
            }
            router.push("/admin/productos/" + id + "?guardado=1");
            router.refresh();
          } catch (error) {
            setMessage(
              isCreation && requestRef.current
                ? error instanceof Error && error.message.length <= 500
                  ? error.message
                  : "Creación pendiente. Continúa con la misma referencia"
                : "Revisa los datos, precios y fotografías. Publicar requiere una variante activa y una fotografía",
            );
          } finally {
            savingRef.current = false;
            setPending(false);
          }
        }}
      >
        <section className="admin-card">
          <h2>La esencia del producto</h2>
          <fieldset className="admin-fields admin-form-lock" disabled={pending || creationLocked}>
            <label>
              Nombre
              <input name="name" defaultValue={initial?.name} required maxLength={200} />
            </label>
            <label>
              Enlace (minúsculas y guiones)
              <input
                name="slug"
                defaultValue={initial?.slug}
                required
                maxLength={100}
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                placeholder="perfume-floral"
              />
            </label>
            <label>
              Categoría
              <select name="categoryId" defaultValue={initial?.categoryId ?? ""} required>
                <option value="" disabled>
                  Selecciona una categoría
                </option>
                {categories.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {!item.isActive ? " (inactiva)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Marca
              <select name="brandId" defaultValue={initial?.brandId ?? ""}>
                <option value="">Sin marca</option>
                {brands.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {!item.isActive ? " (inactiva)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-wide">
              Descripción
              <textarea
                name="description"
                defaultValue={initial?.description}
                maxLength={4000}
                rows={4}
              />
            </label>
            <label>
              Estado
              <select name="status" defaultValue={initial?.status ?? "draft"}>
                <option value="draft">Borrador · no visible</option>
                <option value="published">Publicado · catálogo de desarrollo</option>
                <option value="disabled">Desactivado · no visible</option>
              </select>
            </label>
            <label>
              <span>
                <input name="isFeatured" type="checkbox" defaultChecked={initial?.isFeatured} />
                Producto destacado
              </span>
            </label>
          </fieldset>
        </section>
        <section className="admin-card">
          <h2>Fotografías del producto</h2>
          {isCreation ? (
            <PendingProductPhotos
              maximumBytes={maximumPhotoBytes}
              photos={photos}
              onChange={setPhotos}
              locked={creationLocked}
              busy={pending}
              onPreparingChange={(value) => {
                preparingRef.current = value;
                setPreparing(value);
              }}
            />
          ) : (
            <ProductPhotosEditor
              maximumBytes={maximumPhotoBytes}
              productId={product?.id}
              enabled={photosEnabled}
              initialImage={product?.primaryImage ?? null}
              onChange={(primary) => setImage(primary)}
            />
          )}
        </section>
        <section className="admin-card">
          <h2>Presentaciones y precios</h2>
          <p className="admin-muted">
            Importes en Bs, con punto decimal. El costo de adquisición es privado. Gestiona
            cantidades físicas, reservas y movimientos en Inventario; elegir «Stock» no crea
            existencias.
          </p>
          {variants.map((variant, index) => (
            <fieldset
              className="admin-variant"
              disabled={pending || creationLocked}
              key={variant.id ?? `nueva-${index}`}
            >
              <legend>Presentación {index + 1}</legend>
              <div className="admin-fields">
                <label>
                  Código SKU
                  <input
                    name={`v${index}.sku`}
                    defaultValue={variant.sku}
                    readOnly={Boolean(variant.id && isProvisionalSku(variant.sku))}
                    required
                    maxLength={64}
                  />
                </label>
                <label>
                  Presentación
                  <input
                    name={`v${index}.label`}
                    defaultValue={variant.label}
                    required
                    maxLength={120}
                    placeholder="50 ml"
                  />
                </label>
                <label>
                  Costo privado (Bs)
                  <input
                    name={`v${index}.cost`}
                    defaultValue={formatBolivianos(parseCents(variant.acquisitionCostCents))}
                    inputMode="decimal"
                    required
                  />
                </label>
                <label>
                  Precio de venta (Bs)
                  <input
                    name={`v${index}.price`}
                    defaultValue={formatBolivianos(parseCents(variant.regularPriceCents))}
                    inputMode="decimal"
                    required
                  />
                </label>
                <label>
                  Modalidad
                  <select name={`v${index}.availability`} defaultValue={variant.availabilityMode}>
                    <option value="on_request">Por encargo</option>
                    <option value="stock">Stock · cantidad no disponible todavía</option>
                  </select>
                </label>
                <label>
                  <span>
                    <input
                      type="checkbox"
                      name={`v${index}.active`}
                      defaultChecked={variant.isActive}
                    />
                    Presentación activa
                  </span>
                </label>
              </div>
            </fieldset>
          ))}
          <button
            className="admin-link-button"
            type="button"
            disabled={variants.length >= 1000 || pending || creationLocked}
            onClick={() => setVariants([...variants, emptyVariant()])}
          >
            + Añadir presentación
          </button>
        </section>
        {isCreation && creationLocked && operationId && (
          <p className="admin-notice">
            La creación todavía puede estar pendiente.{" "}
            <a href={"/admin/productos/nuevo?operation=" + operationId}>Recuperar esta operación</a>
            . Conserva los archivos originales; resuelve este intento antes de cambiar sus datos.
          </p>
        )}
        <p role="status" aria-live="polite">
          {message}
        </p>
        <div className="admin-actions">
          <button className="admin-button" disabled={pending || preparing}>
            {pending
              ? "Guardando de forma segura…"
              : creationLocked
                ? "Continuar la misma creación"
                : "Guardar producto y presentaciones"}
          </button>
          <span className="admin-muted">
            Para guardar precios o publicar, la sesión debe tener menos de cinco minutos.
          </span>
        </div>
      </form>
    </>
  );
}
