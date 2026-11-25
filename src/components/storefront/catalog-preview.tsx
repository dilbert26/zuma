"use client";
import { useState } from "react";
import { demoProducts, demoCategories } from "../../config/demo-catalog.ts";
import { ProductCard } from "./product-card";
import { Icon } from "./icon";
export function CatalogPreview() {
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase("es");
  const products = demoProducts.filter(
    (product) =>
      (category === "all" || category === product.category) &&
      `${product.name} ${product.categoryLabel}`.toLocaleLowerCase("es").includes(query),
  );
  return (
    <>
      <div className="catalog-tools">
        <div className="category-filters" role="group" aria-label="Filtrar colección de muestra">
          {demoCategories.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={category === item.id}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="catalog-search">
          <Icon name="search" size={19} />
          <span className="sr-only">Buscar en la colección de muestra</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Encuentra tu inspiración"
          />
        </label>
      </div>
      <p className="catalog-count" aria-live="polite">
        {products.length} {products.length === 1 ? "concepto de muestra" : "conceptos de muestra"}
      </p>
      <div className="product-grid">
        {products.map((product) => (
          <ProductCard key={product.slug} product={product} />
        ))}
      </div>
      {products.length === 0 && (
        <div className="empty-state">
          <h2>Probemos con otra inspiración.</h2>
          <p>No hay muestras con esa búsqueda.</p>
          <button
            className="text-link"
            type="button"
            onClick={() => {
              setSearch("");
              setCategory("all");
            }}
          >
            Ver toda la colección <Icon name="arrow" size={18} />
          </button>
        </div>
      )}
    </>
  );
}
