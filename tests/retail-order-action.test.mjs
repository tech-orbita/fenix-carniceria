import { test } from "node:test";
import assert from "node:assert/strict";

import { mergeRetailOrderText, resolveRetailOrderAction } from "../src/lib/orders/retail-order-action.ts";

test("anexa productos sin borrar las líneas anteriores", () => {
  assert.equal(resolveRetailOrderAction({
    requested: "append",
    hasOpenOrder: true,
    currentText: "1 kilo pernil mixto\n1 libra carne para asar",
    incomingText: "1 libra pechuga\n1 libra pulpa de cerdo",
  }), "append");
  assert.equal(
    mergeRetailOrderText("1 kilo pernil mixto\n1 libra carne para asar", "1 libra pechuga\n1 libra pulpa de cerdo"),
    "1 kilo pernil mixto\n1 libra carne para asar\n1 libra pechuga\n1 libra pulpa de cerdo",
  );
});

test("el update anterior es anexo si solo trae productos nuevos", () => {
  assert.equal(resolveRetailOrderAction({
    requested: "update",
    hasOpenOrder: true,
    currentText: "1 kilo pernil mixto\n1 libra carne para asar",
    incomingText: "1 libra pechuga\n1 libra pulpa de cerdo",
  }), "append");
});

test("el update anterior reemplaza si contiene el pedido completo", () => {
  assert.equal(resolveRetailOrderAction({
    requested: "update",
    hasOpenOrder: true,
    currentText: "1 kilo pernil mixto\n1 libra carne para asar",
    incomingText: "1 kilo pernil mixto\n1 libra carne para asar\n1 libra pechuga",
  }), "replace");
});
