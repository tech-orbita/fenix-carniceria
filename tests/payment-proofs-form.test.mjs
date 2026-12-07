import assert from "node:assert/strict";
import test from "node:test";

import { mapHighLevelForm } from "../src/lib/orders/highlevel.ts";

test("conserva todos los comprobantes de pago enviados por HighLevel", () => {
  const order = mapHighLevelForm({
    full_name: "Cliente prueba",
    phone: "+573001234567",
    "Coloca tu Pedido": "5 kilos de costilla",
    customData: [
      {
        fieldKey: "Aqui puedes subir tu comprobante de Pago",
        value: [
          "https://files.example/comprobante-1.jpg",
          { url: "https://files.example/comprobante-2.pdf" },
          "https://files.example/comprobante-1.jpg",
        ],
      },
    ],
  }, "mayorista-cliente");
  assert.equal(order.form_data.payment_proof, "https://files.example/comprobante-1.jpg");
  assert.deepEqual(order.form_data.payment_proofs, [
    "https://files.example/comprobante-1.jpg",
    "https://files.example/comprobante-2.pdf",
  ]);
});
