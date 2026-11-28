"use client";
import { useState } from "react";
import type { Brand } from "../../types/catalog-admin";
import { brandInputSchema } from "../../schemas/catalog";
export function TaxonomyForm({ kind, item }: { kind: "brands" | "categories"; item?: Brand }) {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <form
      method="post"
      className="admin-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) {
          return;
        }
        const form = new FormData(event.currentTarget);
        const value = brandInputSchema.safeParse({
          name: form.get("name"),
          slug: form.get("slug"),
          isActive: form.has("active"),
        });
        if (!value.success) {
          setMessage("Revisa el nombre y el enlace en minúsculas con guiones");
          return;
        }
        setPending(true);
        setMessage("");
        try {
          const response = await fetch("/api/admin/catalog?kind=taxonomy", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind, ...(item ? { id: item.id } : {}), value: value.data }),
          });
          const result = await response.json();
          if (!response.ok || result.success !== true) {
            setMessage(result.error ?? "No se confirmó el guardado");
            return;
          }
          window.location.reload();
        } catch {
          setMessage("No se confirmó el guardado. Vuelve a cargar antes de reintentar");
        } finally {
          setPending(false);
        }
      }}
    >
      <label>
        Nombre
        <input name="name" defaultValue={item?.name} maxLength={120} required />
      </label>
      <label>
        Enlace
        <input
          name="slug"
          defaultValue={item?.slug}
          maxLength={100}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          required
        />
      </label>
      <label>
        <span>
          <input type="checkbox" name="active" defaultChecked={item?.isActive ?? true} />
          Activa
        </span>
      </label>
      <p role="status">{message}</p>
      <button className="admin-button" disabled={pending}>
        {pending ? "Guardando…" : item ? "Guardar cambios" : "Crear"}
      </button>
    </form>
  );
}
