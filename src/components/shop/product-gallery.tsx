"use client";
import { useState } from "react";
import Image from "next/image";
export function ProductGallery({ images }: { images: { url: string; alt: string }[] }) {
  const [selected, setSelected] = useState(0),
    current = images[selected] ?? images[0];
  if (!current) {
    return null;
  }
  const move = (step: number) =>
    setSelected((index) => (index + step + images.length) % images.length);
  return (
    <section aria-label="Fotografías del producto" className="shop-product-gallery">
      <Image
        className="shop-main-photo"
        src={current.url}
        alt={current.alt}
        width={900}
        height={1000}
        unoptimized
        preload={selected === 0}
      />
      {images.length > 1 && (
        <>
          <div className="shop-gallery-controls">
            <button type="button" onClick={() => move(-1)} aria-label="Fotografía anterior">
              ←
            </button>
            <span aria-live="polite">
              Fotografía {selected + 1} de {images.length}
            </span>
            <button type="button" onClick={() => move(1)} aria-label="Fotografía siguiente">
              →
            </button>
          </div>
          <div className="shop-gallery-choices" aria-label="Elegir fotografía">
            {images.map((image, index) => (
              <button
                type="button"
                key={image.url}
                aria-pressed={selected === index}
                aria-label={`Ver fotografía ${index + 1}: ${image.alt}`}
                onClick={() => setSelected(index)}
              >
                {index + 1}
              </button>
            ))}
          </div>
        </>
      )}
      <a href={current.url} className="shop-text-button" target="_blank" rel="noopener noreferrer">
        Abrir fotografía completa ↗
      </a>
    </section>
  );
}
