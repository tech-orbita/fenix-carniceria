import { connection } from "next/server";
import { wholesaleWindow } from "@/lib/orders/wholesale-service-day";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import "./wholesale-order.css";
import { WholesaleOrderForm } from "./wholesale-order-form";

export const metadata: Metadata = {
  title: "Pedido mayorista | Fénix Carnes",
  description: "Realiza tu pedido mayorista directamente con Fénix Carnes.",
};

export default async function WholesaleOrderPage() {
  await connection();
  return (
    <main className="wholesale-order-page">
      <div className="wholesale-order-shell">
        <header className="wholesale-order-brand">
          <Image alt="Fénix Carnes" height={120} priority src="/logo-fenix-bn.svg" width={230} />
          <div><span>Portal mayorista</span><h1>Pedidos mayoristas</h1></div>
        </header>
        <WholesaleOrderForm initial={wholesaleWindow()} />
        <footer>Fénix Carnes · Pedido seguro para clientes mayoristas registrados · <Link href="/registro-mayorista">Registrar un negocio nuevo</Link></footer>
      </div>
    </main>
  );
}

