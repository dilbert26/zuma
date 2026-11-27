import { notFound } from "next/navigation";
import { shopEnabled } from "../../config/shop";
import { Receipt } from "../../components/shop/receipt";
export const metadata = { title: "Tu solicitud", robots: { index: false, follow: false } };
export default function Page() {
  if (!shopEnabled()) {
    notFound();
  }
  return <Receipt />;
}
