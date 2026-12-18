import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const customerLookupRoute = readFileSync(
  new URL("../src/app/api/wholesale-order/customer/route.ts", import.meta.url),
  "utf8",
);
const orderRoute = readFileSync(
  new URL("../src/app/api/wholesale-order/route.ts", import.meta.url),
  "utf8",
);

test("el portal admite clientes mayoristas activos importados antes del registro nuevo", () => {
  for (const source of [customerLookupRoute, orderRoute]) {
    assert.match(source, /\.eq\("customer_type", "wholesale"\)/);
    assert.match(source, /\.eq\("is_active", true\)/);
    assert.doesNotMatch(source, /\.not\("wholesale_registered_at", "is", null\)/);
  }
});

test("un establecimiento puede reutilizar el contacto de otro negocio con el mismo teléfono", () => {
  assert.match(orderRoute, /customer\.ghl_contact_id\s*\?\?/);
  assert.match(orderRoute, /candidate\.id !== customer\.id && candidate\.ghl_contact_id/);
  assert.match(orderRoute, /const context = \{ contactId: highLevelContactId \?\? undefined \}/);
});
