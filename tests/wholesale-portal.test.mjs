import assert from "node:assert/strict";
import test from "node:test";

import { maxWholesalePaymentProofBytes, validateWholesalePaymentProof, validateWholesalePortalOrder } from "../src/lib/orders/wholesale-portal.ts";

test("valida el formulario libre sin observaciones generales", () => {
  const order = validateWholesalePortalOrder({
    idempotencyKey: "3f14aa0b-d122-4ec8-a641-5236c031fec4",
    customerId: 27,
    businessName: "Tienda Colonial",
    phone: "300 123 4567",
    orderText: "3 lb blanda\n4 lb blanda",
  });
  assert.deepEqual(order, {
    idempotencyKey: "3f14aa0b-d122-4ec8-a641-5236c031fec4",
    customerId: 27,
    businessName: "Tienda Colonial",
    phone: "300 123 4567",
    orderText: "3 lb blanda\n4 lb blanda",
  });
});

test("acepta imágenes y PDF como comprobante de hasta 10 MB", () => {
  assert.deepEqual(validateWholesalePaymentProof({ name: "pago.jpeg", type: "image/jpeg", size: 1500 }), {
    name: "pago.jpeg",
    mimeType: "image/jpeg",
    size: 1500,
    extension: "jpg",
  });
  assert.equal(validateWholesalePaymentProof({ name: "", type: "application/octet-stream", size: 0 }), undefined);
  assert.throws(() => validateWholesalePaymentProof({ name: "pago.exe", type: "application/octet-stream", size: 120 }), /JPG/);
  assert.throws(() => validateWholesalePaymentProof({ name: "pago.pdf", type: "application/pdf", size: maxWholesalePaymentProofBytes + 1 }), /10 MB/);
});

test("exige establecimiento, teléfono y pedido", () => {
  assert.throws(() => validateWholesalePortalOrder({
    idempotencyKey: "3f14aa0b-d122-4ec8-a641-5236c031fec4",
    businessName: "",
    phone: "3001234567",
    orderText: "3 molida",
  }), /establecimiento/);
  assert.throws(() => validateWholesalePortalOrder({
    idempotencyKey: "3f14aa0b-d122-4ec8-a641-5236c031fec4",
    businessName: "Tienda Colonial",
    phone: "123",
    orderText: "3 molida",
  }), /teléfono válido/);
});

