"""Construye evidencia comercial revisada; no conecta ni decide precios de Zuma."""

import argparse
from decimal import Decimal
import json
from pathlib import Path
import re


def read(file):
    return json.loads(file.read_text(encoding="utf-8-sig"))


def write(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def money(value):
    if value is None:
        return None
    number = Decimal(str(value).replace(",", ".")) * 100
    if number != number.to_integral_value() or number <= 0:
        raise ValueError("Importe fuente inválido")
    return str(int(number))


def content(value):
    if value is None:
        return None
    match = re.fullmatch(r"(\d+(?:[.,]\d{1,3})?)\s*(ml|L|g|kg)", value)
    if not match or Decimal(match[1].replace(",", ".")) <= 0:
        raise ValueError("Contenido sin unidad explícita compatible: " + str(value))
    return {"value": format(Decimal(match[1].replace(",", ".")).normalize(), "f"), "unit": match[2]}


def build(directory, evidence, output):
    manifest = read(directory / "documents.json")
    documents = {d["brand"]: d for d in manifest["documents"]}
    reviews, observations, amendments = {}, [], []
    for file in sorted([evidence / "visual-review.json", *evidence.glob("review-*.json")]):
        data = read(file)
        if file.name == "visual-review.json":
            if data.get("rightsConfirmedByOwner") is not True:
                raise ValueError("Falta confirmación de derechos")
            for brand, pages in data["reviews"].items():
                reviews.setdefault(brand, {}).update(pages)
        elif "brand" in data:
            reviews.setdefault(data["brand"], {}).update(data["reviews"])
        else:
            continue
        for item in data.get("items", []):
            observations.append({"brand": data.get("brand", item.get("brand")), **item})
        for group in data.get("groups", []):
            common = {k: v for k, v in group.items() if k not in ("codes", "namedCodes")}
            for code, variant in group.get("codes", []):
                observations.append({"brand": data["brand"], **common, "code": code, "variant": variant})
            for entry in group.get("namedCodes", []):
                observations.append({"brand": data["brand"], **common, "code": entry[0], "name": entry[1],
                                     **({"presentation": entry[2]} if len(entry) > 2 else {})})
        amendments.extend(data.get("amendFamilies", []))
    for item in observations:
        for amendment in amendments:
            if item["name"] == amendment["name"]:
                for key, value in amendment.items():
                    if key == "extraSources":
                        item[key] = sorted(set(item.get(key, []) + value))
                    elif key != "name":
                        if item.get(key) is not None and item[key] != value:
                            raise ValueError("Enmienda contradice un dato observado")
                        item[key] = value
    page_ledger = []
    for brand, document in documents.items():
        if set(reviews.get(brand, {})) != {str(p["page"]) for p in document["pages"]}:
            raise ValueError("La revisión visual no cubre todas las páginas de " + brand)
        for page in document["pages"]:
            reason = reviews[brand][str(page["page"])]
            page_ledger.append({"brand": brand, "page": page["page"], "documentSha256": document["sha256"],
                                "originalSha256": page["originalSha256"], "visualReview": True, "notes": reason})
    records = []
    for item in observations:
        brand, page = item["brand"], item["page"]
        if not isinstance(item["code"], str) or not re.fullmatch(r"\d{5,10}", item["code"]):
            raise ValueError("Código sin conservar formato textual")
        document = documents[brand]
        sources = []
        for number in sorted(set([page] + item.get("extraSources", []))):
            original = document["pages"][number - 1]
            if original["page"] != number:
                raise ValueError("Página no coincide")
            sources.append({"document": document["file"], "documentSha256": document["sha256"],
                            "page": number, "originalSha256": original["originalSha256"]})
        kind = item.get("kind", "variant" if item.get("variant") else "individual")
        base_kind = item.get("priceKind", "set" if kind in ("set", "kit") else "individual")
        prices = []
        offers = [{"kind": base_kind, "campaign": item.get("campaign"), "regular": item.get("regular"),
                   "conditions": item.get("conditions")}, *item.get("priceOffers", [])]
        for offer in offers:
            price_kind = offer["kind"]
            basis = offer.get("basis", {"quantity": "unspecified", "from": "from", "set": "bundle_total", "not_shown": "unspecified"}.get(price_kind, "per_item"))
            prices.append({"currency": "BOB", "campaign": "2026-18", "page": page,
                           "documentSha256": document["sha256"], "kind": price_kind, "basis": basis,
                           "regularCents": money(offer.get("regular")), "campaignCents": money(offer.get("campaign")),
                           "minimumQuantity": offer.get("minimumQuantity"), "conditions": offer.get("conditions")})
        specifications = {"kind": kind, "saleUnit": item.get("saleUnit", kind if kind in ("set", "kit") else "unit"),
                          "netContent": content(item.get("net")), "additionalDeclaredContents": [content(v) for v in item.get("additionalContents", [])],
                          "pieces": item.get("pieces"), "dimensions": {"unit": "cm", "asPrinted": item["dimensionsText"]} if item.get("dimensionsText") else None,
                          **{k: item.get(k) for k in ("presentation", "variant", "family", "subcategory", "material")},
                          "components": [{"name": c["name"], "code": c.get("code"), "quantity": c["quantity"], "netContent": content(c.get("net")), "gift": c.get("gift", False)} for c in item.get("components", [])]}
        pending = item.get("pendingReason")
        records.append({"brand": brand, "code": item["code"], "name": item["name"], "category": item["category"],
                        "description": item.get("description", ""), "specifications": specifications, "sources": sources, "prices": prices,
                        "confidence": "medium" if pending else "high",
                        "review": {"state": "pending" if pending else "verified", "method": "visual-original-and-ocr",
                                   "notes": pending or item.get("notes", "Asociación comercial comprobada visualmente en el original raster; precio de Zuma, costo y existencias pendientes.")},
                        "photo": None})
    for brand in documents:
        write(output / f"{brand}-observations.json", [r for r in records if r["brand"] == brand])
    write(output / "page-review.json", page_ledger)
    write(output / "sources.json", {"campaign": "2026-18", "country": "BO", "rightsConfirmedByOwner": True,
                                    "documents": [{k: d[k] for k in ("brand", "file", "sha256")} for d in manifest["documents"]]})
    print(json.dumps({"visualPages": len(page_ledger), "commercialObservations": len(records)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    build(args.directory.resolve(strict=True), args.evidence.resolve(strict=True), args.output.resolve())
