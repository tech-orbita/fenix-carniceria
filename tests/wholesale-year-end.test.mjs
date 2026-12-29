import test from "node:test";
import assert from "node:assert/strict";
import { isWholesaleOperatingDay, wholesaleServiceDay, wholesaleWindow } from "../src/lib/orders/wholesale-service-day.ts";
import { wholesaleOrderConfirmationMessage } from "../src/lib/orders/wholesale-messages.ts";

test("el aviso mayorista comienza el 28 de diciembre y respeta el corte de Bogotá el 31", () => {
  assert.equal(wholesaleWindow(new Date("2026-12-28T04:59:59Z")).notice, "");
  const early = "2026-12-31T04:59:59-05:00";
  const late = "2026-12-31T05:00:00-05:00";
  assert.equal(wholesaleServiceDay(early), "2026-12-31");
  assert.equal(wholesaleServiceDay(late), "2027-01-04");
  assert.doesNotMatch(wholesaleWindow(new Date(early)).notice, /pasó el corte/);
  const { notice, closed } = wholesaleWindow(new Date(late));
  assert.equal(closed, false);
  const message = wholesaleOrderConfirmationMessage({ customer: "Tienda", orderNumber: "FEN-123" }, notice);
  assert.match(message, /FEN-123/);
  assert.match(message, /31 de diciembre.*4 de enero/);
  assert.match(message, /Del 1 al 3 de enero no estaremos disponibles/);
  assert.doesNotMatch(message, /vacaciones/i);
  assert.match(message, /despacharán a partir del 4 de enero/);
});

test("no permite recibir ni asignar entrega del 1 al 3, incluido el sábado", () => {
  assert.equal(wholesaleWindow(new Date("2027-01-01T04:59:59Z")).closed, false);
  for (const day of ["2027-01-01", "2027-01-02", "2027-01-03"]) {
    assert.equal(isWholesaleOperatingDay(day), false);
    assert.equal(wholesaleServiceDay("2026-12-30T12:00:00Z", day), "2027-01-04");
    for (const time of ["00:00:00", "23:59:59"]) {
      const result = wholesaleWindow(new Date(day + "T" + time + "-05:00"));
      assert.equal(result.closed, true);
      assert.match(result.notice, /no estamos disponibles.*4 de enero/);
      assert.doesNotMatch(result.notice, /vacaciones/i);
    }
  }
});

test("reabre el 4 de enero a medianoche sin repetir las vacaciones el año siguiente", () => {
  const open = { closed: false, notice: "" };
  assert.deepEqual(wholesaleWindow(new Date("2027-01-04T05:00:00Z")), open);
  assert.deepEqual(wholesaleWindow(new Date("2028-01-02T12:00:00Z")), open);
  assert.equal(wholesaleServiceDay("2027-01-04T04:59:00-05:00"), "2027-01-04");
  assert.equal(wholesaleServiceDay("2027-01-04T05:00:00-05:00"), "2027-01-05");
});
