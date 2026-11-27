import { notFound } from "next/navigation";
import { shopEnabled } from "../../config/shop";
import { CartPage } from "../../components/shop/cart-page";
export const metadata = { title: "Tu carrito", robots: { index: false, follow: false } };
export default function Page() {
  if (!shopEnabled()) {
    notFound();
  }
  return <CartPage />;
}
