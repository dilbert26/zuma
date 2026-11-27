"use client";
import { useSyncExternalStore } from "react";
import { CART_KEY, changeCart, readCart, writeCart } from "../../lib/cart";
import type { CartLine } from "../../schemas/commerce";
const empty: CartLine[] = [],
  listeners = new Set<() => void>();
let cached: CartLine[] | null = null;
let lastTouchedAt = 0;
function snapshot() {
  if (cached === null) {
    try {
      cached = readCart(localStorage.getItem(CART_KEY));
    } catch {
      cached = [];
    }
  }
  return cached;
}
function emit() {
  for (const listener of listeners) {
    listener();
  }
}
function external(event: StorageEvent) {
  if (event.key === CART_KEY || event.key === null) {
    cached = null;
    emit();
  }
}
function touch() {
  if (Date.now() - lastTouchedAt < 60000) {
    return;
  }
  try {
    const current = readCart(localStorage.getItem(CART_KEY));
    if (current.length) {
      localStorage.setItem(CART_KEY, writeCart(current));
    }
    cached = current;
    lastTouchedAt = Date.now();
    emit();
  } catch {
    /* Conservar la selección en memoria si el navegador impide leer su almacenamiento. */
  }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", external);
    window.addEventListener("focus", touch);
    touch();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener("storage", external);
      window.removeEventListener("focus", touch);
    }
  };
}
export function setCart(lines: CartLine[]) {
  const serialized = writeCart(lines);
  localStorage.setItem(CART_KEY, serialized);
  cached = readCart(serialized);
  lastTouchedAt = Date.now();
  emit();
}
export function updateCart(id: string, quantity: number) {
  setCart(changeCart(snapshot(), id, quantity));
}
export function useCart() {
  return useSyncExternalStore(subscribe, snapshot, () => empty);
}
