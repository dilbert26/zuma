"""Inventario de evidencia OCR sin aprobar ni asociar automáticamente artículos."""

import argparse
import csv
import hashlib
import html
import json
import re
from pathlib import Path

from PIL import Image, ImageDraw


def prepare(directory, output):
    manifest = json.loads((directory / "documents.json").read_text(encoding="utf-8-sig"))
    output.mkdir(parents=True, exist_ok=True)
    (output / "sheets").mkdir(exist_ok=True)
    (output / "photos").mkdir(exist_ok=True)
    pages, observations = [], []
    for document in manifest["documents"]:
        brand = document["brand"]
        for page in document["pages"]:
            ocr_file = directory / Path(page["image"]).with_suffix(".ocr.json")
            ocr = json.loads(ocr_file.read_text(encoding="utf-8-sig"))
            lines = [line["text"] for line in ocr["lines"]]
            text = "\n".join(lines)
            codes = []
            for line_index, line in enumerate(ocr["lines"]):
                for word in line["words"]:
                    # Candidatos, nunca códigos validados: no corregir O por 0.
                    if re.fullmatch(r"\d{5,8}", word["text"]):
                        codes.append(word["text"])
                        observations.append({
                            "brand": brand, "page": page["page"], "codeCandidate": word["text"],
                            "documentSha256": document["sha256"],
                            "context": lines[max(0, line_index-3):line_index+4],
                            "x": word["x"] / ocr["width"], "y": word["y"] / ocr["height"],
                            "state": "unverified", "name": None, "salePriceCents": None,
                            "reason": "Exige asociación visual de código, artículo, medida y oferta",
                        })
            pages.append({
                "brand": brand, "page": page["page"], "documentSha256": document["sha256"],
                "originalSha256": page["originalSha256"], "codesCandidate": codes,
                "reviewState": "pending", "reason": "OCR completo; revisión visual comercial pendiente",
                "ocrText": text,
            })
        for start in range(0, len(document["pages"]), 4):
            sheet = Image.new("RGB", (1730, 2174), "#f0f0f0")
            draw = ImageDraw.Draw(sheet)
            for local, page in enumerate(document["pages"][start:start+4]):
                x, y = (local % 2) * 865, (local // 2) * 1087
                draw.text((x+12, y+6), f"{brand} - PDF page {page['page']}", fill="black")
                with Image.open(directory / page["original"]) as bitmap:
                    sheet.paste(bitmap, (x, y+28))
            sheet.save(output / "sheets" / f"{brand}-{start+1:03}-{min(start+4,len(document['pages'])):03}.jpg", quality=95)
    (output / "source-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    for name, values in (("pages.json", pages), ("ocr-observations.json", observations)):
        (output / name).write_text(json.dumps(values, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    with (output / "page-review.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["marca", "pagina_pdf", "candidatos_codigo", "estado", "motivo"])
        for page in pages:
            writer.writerow([page["brand"], page["page"], " | ".join(page["codesCandidate"]), page["reviewState"], page["reason"]])
    print(json.dumps({"pagesOcr":len(pages), "codeObservationsUnverified":len(observations)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    prepare(args.directory.resolve(strict=True), args.output.resolve())
