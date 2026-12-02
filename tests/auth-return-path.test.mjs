import assert from "node:assert/strict";
import test from "node:test";

import { safeReturnPath } from "../src/lib/auth/return-path.ts";

test("conserva la página protegida solicitada después de iniciar sesión", () => {
  assert.equal(safeReturnPath("/clientes-mayoristas"), "/clientes-mayoristas");
  assert.equal(safeReturnPath("/clientes-mayoristas?route=norte"), "/clientes-mayoristas?route=norte");
});

test("rechaza destinos externos o recursivos", () => {
  assert.equal(safeReturnPath("https://example.com"), "/");
  assert.equal(safeReturnPath("//example.com"), "/");
  assert.equal(safeReturnPath("/\\example.com"), "/");
  assert.equal(safeReturnPath("/login?next=/clientes-mayoristas"), "/");
});
