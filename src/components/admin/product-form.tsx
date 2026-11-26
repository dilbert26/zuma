"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Brand, Category, AdministrativeProductFormData } from "../../types/catalog-admin";
import { adminProductSaveSchema, type AdminProductSave } from "../../schemas/admin-catalog";
import { parseBolivianos, formatBolivianos, parseCents } from "../../services/pricing/money";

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
}: {
  product?: AdministrativeProductFormData;
  brands: Brand[];
  categories: Category[];
}) {
  const router = useRouter();
  const [variants, setVariants] = useState<AdminProductSave["variants"]>(() =>
    product?.variants.length ? product.variants : [emptyVariant()],
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form
      className="admin-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) {
          return;
        }
        const form = new FormData(event.currentTarget);
        const text = (key: string) => String(form.get(key) ?? "");
        let input: AdminProductSave;
        try {
          input = adminProductSaveSchema.parse({
            ...(product ? { id: product.id } : {}),
            product: {
              name: text("name"),
              slug: text("slug"),
              description: text("description"),
              categoryId: text("categoryId"),
              brandId: text("brandId") || null,
              status: text("status"),
              isFeatured: form.has("isFeatured"),
              primaryImage: text("imageUrl")
                ? { url: text("imageUrl"), alt: text("imageAlt") }
                : null,
            },
            variants: variants.map((variant, index) => ({
              ...(variant.id ? { id: variant.id } : {}),
              sku: text(`v${index}.sku`),
              label: text(`v${index}.label`),
              acquisitionCostCents: parseBolivianos(text(`v${index}.cost`)).toString(),
              regularPriceCents: parseBolivianos(text(`v${index}.price`)).toString(),
              availabilityMode: text(`v${index}.availability`),
              isActive: form.has(`v${index}.active`),
            })),
          });
        } catch {
          setMessage(
            "Revisa nombres, enlaces, imagen y códigos únicos. Los importes usan punto decimal, hasta dos decimales y sin separadores de miles. Para publicar se requiere una variante activa y una fotografía HTTPS",
          );
          return;
        }
        setPending(true);
        setMessage("");
        try {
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
          router.push(`/admin/productos/${result.id}?guardado=1`);
          router.refresh();
        } catch {
          setMessage(
            "No se confirmó el guardado. Revisa el listado antes de reintentar para evitar duplicados",
          );
        } finally {
          setPending(false);
        }
      }}
    >
      <section className="admin-card">
        <h2>La esencia del producto</h2>
        <div className="admin-fields">
          <label>
            Nombre
            <input name="name" defaultValue={product?.name} required maxLength={200} />
          </label>
          <label>
            Enlace (minúsculas y guiones)
            <input
              name="slug"
              defaultValue={product?.slug}
              required
              maxLength={100}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              placeholder="perfume-floral"
            />
          </label>
          <label>
            Categoría
            <select name="categoryId" defaultValue={product?.categoryId ?? ""} required>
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
            <select name="brandId" defaultValue={product?.brandId ?? ""}>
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
              defaultValue={product?.description}
              maxLength={4000}
              rows={4}
            />
          </label>
          <label>
            Estado
            <select name="status" defaultValue={product?.status ?? "draft"}>
              <option value="draft">Borrador · no visible</option>
              <option value="published">Publicado · catálogo de desarrollo</option>
              <option value="disabled">Desactivado · no visible</option>
            </select>
          </label>
          <label>
            <span>
              <input name="isFeatured" type="checkbox" defaultChecked={product?.isFeatured} />
              Producto destacado
            </span>
          </label>
        </div>
      </section>
      <section className="admin-card">
        <h2>Fotografía compartida</h2>
        <p className="admin-muted">
          Referencia a una fotografía pública ya alojada. No se suben archivos desde este
          formulario. Usa únicamente imágenes propias o autorizadas, sin personas ni información
          privada. No admite parámetros ni credenciales.
        </p>
        <div className="admin-fields">
          <label>
            URL HTTPS estable
            <input
              name="imageUrl"
              type="url"
              maxLength={2048}
              defaultValue={product?.primaryImage?.url}
              placeholder="https://imagenes.example.com/producto.jpg"
            />
          </label>
          <label>
            Descripción de la fotografía
            <input name="imageAlt" maxLength={200} defaultValue={product?.primaryImage?.alt} />
          </label>
        </div>
      </section>
      <section className="admin-card">
        <h2>Presentaciones y precios</h2>
        <p className="admin-muted">
          Importes en Bs. El costo de adquisición es privado. No hay cantidades de inventario en el
          esquema actual; elegir «Stock» no confirma existencias ni habilita compras.
        </p>
        {variants.map((variant, index) => (
          <fieldset className="admin-variant" key={variant.id ?? `nueva-${index}`}>
            <legend>Presentación {index + 1}</legend>
            <div className="admin-fields">
              <label>
                Código SKU
                <input name={`v${index}.sku`} defaultValue={variant.sku} required maxLength={64} />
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
          disabled={variants.length >= 1000 || pending}
          onClick={() => setVariants([...variants, emptyVariant()])}
        >
          + Añadir presentación
        </button>
      </section>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="admin-actions">
        <button className="admin-button" disabled={pending}>
          {pending ? "Guardando de forma segura…" : "Guardar producto y presentaciones"}
        </button>
        <span className="admin-muted">
          Para guardar precios o publicar, la sesión debe tener menos de cinco minutos.
        </span>
      </div>
    </form>
  );
}
