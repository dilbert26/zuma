export function catalogPageInput(params: Record<string, string | string[] | undefined>) {
  const get = (key: string) => (typeof params[key] === "string" ? params[key] : "");
  const bounded = (key: string) => get(key).trim().slice(0, 100);
  const sort = get("orden"),
    page = /^\d{1,5}$/.test(get("pagina")) ? Number(get("pagina")) : 1;
  return {
    search: bounded("q"),
    category: bounded("categoria"),
    brand: bounded("marca"),
    sort: ["relevance", "price_asc", "price_desc", "newest"].includes(sort) ? sort : "relevance",
    page: page > 0 && page <= 10000 ? page : 1,
    offers: get("ofertas") === "1",
    availableOnly: get("disponibles") === "1",
    photoPriority: !get("orden") && !bounded("q"),
    explicitOrder: !!get("orden"),
  };
}

export function catalogPageLink(input: ReturnType<typeof catalogPageInput>, page: number) {
  const query = new URLSearchParams();
  for (const [key, value] of [
    ["q", input.search],
    ["categoria", input.category],
    ["marca", input.brand],
    ["orden", input.explicitOrder ? input.sort : ""],
    ["ofertas", input.offers ? "1" : ""],
    ["disponibles", input.availableOnly ? "1" : ""],
  ]) {
    if (value) {
      query.set(key, value);
    }
  }
  query.set("pagina", String(page));
  return "/catalogo?" + query.toString();
}
