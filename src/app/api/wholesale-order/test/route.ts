import { NextResponse } from "next/server";

export const runtime = "nodejs";

const retiredMessage = "El formulario de prueba fue retirado. Usa /pedido-mayorista para registrar pedidos reales.";

export function OPTIONS() {
  return NextResponse.json({ error: retiredMessage }, { status: 410 });
}

export function POST() {
  return NextResponse.json({ error: retiredMessage }, { status: 410 });
}
