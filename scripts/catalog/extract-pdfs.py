"""Extracción local reproducible: no conecta ni interpreta comercialmente el OCR."""

import argparse
import hashlib
import json
from pathlib import Path

import pymupdf
from PIL import Image
import io

EXPECTED = {
    "esika": "92e670824d224daa4a8e2e609a7c4cab59e18e73aafdf41c0c895bb7bc96dfdd",
    "cyzone": "7f042045f728f9889b61b7346676c1c16992da50be12a95646b0be7c150dc6a5",
    "lbel": "b6383c2b7e0d600c4fc6cf1fbca104cbe2408b00f2084ae000f5214bccd58a78",
}


def checked_write(file, data):
    if file.exists():
        if file.is_symlink() or not file.is_file() or file.read_bytes() != data:
            raise ValueError("La salida previa cambió; no se sobrescribe")
    else:
        with file.open("xb") as stream:
            stream.write(data)


def extract(source, destination):
    destination.mkdir(parents=True, exist_ok=True)
    documents = []
    for brand in ("esika", "cyzone", "lbel"):
        file = source / f"{brand}_202618.pdf"
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        if digest != EXPECTED[brand]:
            raise ValueError("El PDF no coincide con la fuente revisada")
        pages = []
        folder = destination / brand
        folder.mkdir(exist_ok=True)
        with pymupdf.open(file) as document:
            for index, page in enumerate(document):
                number = index + 1
                image = folder / f"page-{number:03}.png"
                embedded = page.get_images()
                if len(embedded) != 1:
                    raise ValueError("La extracción original requiere revisar páginas compuestas")
                asset = document.extract_image(embedded[0][0])
                original = folder / f"page-{number:03}.{asset['ext']}"
                checked_write(original, asset["image"])
                with Image.open(io.BytesIO(asset["image"])) as bitmap:
                    buffer = io.BytesIO()
                    bitmap.convert("RGB").resize((bitmap.width * 2, bitmap.height * 2), Image.Resampling.LANCZOS).save(buffer, format="PNG")
                    checked_write(image, buffer.getvalue())
                placement = page.get_image_rects(embedded[0][0])[0]
                pages.append({
                    "page": number,
                    "image": image.relative_to(destination).as_posix(),
                    "imageSha256": hashlib.sha256(image.read_bytes()).hexdigest(),
                    "original": original.relative_to(destination).as_posix(),
                    "originalSha256": hashlib.sha256(asset["image"]).hexdigest(),
                    "originalWidth": asset["width"],
                    "originalHeight": asset["height"],
                    "pdfViewportClipsRaster": not page.rect.contains(placement),
                    "textCharacters": len(page.get_text().strip()),
                    "embeddedImages": len(page.get_images()),
                    "reviewState": "pending",
                    "reason": "OCR no equivale a verificación visual comercial",
                })
        documents.append({"brand": brand, "file": file.name, "sha256": digest, "pages": pages})
        print(json.dumps({"brand": brand, "renderedPages": len(pages)}), flush=True)
    checked_write(destination / "documents.json", (json.dumps({"campaign": "2026-18", "country": "BO", "documents": documents}, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    extract(args.source.resolve(strict=True), args.destination.resolve())
