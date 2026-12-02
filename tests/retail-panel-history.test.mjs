import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = readFileSync(new URL("../src/app/dashboard/retail-panel.tsx", import.meta.url), "utf8");
const ordersPanel = readFileSync(new URL("../src/app/dashboard/orders-panel.tsx", import.meta.url), "utf8");
const page = readFileSync(new URL("../src/app/dashboard/page.tsx", import.meta.url), "utf8");
const actions = readFileSync(new URL("../src/app/dashboard/actions.ts", import.meta.url), "utf8");

test("las fechas minoristas abren todos los movimientos del periodo", () => {
  assert.match(panel, /type RetailView = OperationalPhase \| "all"/);
  assert.match(panel, /setPreset\(option\); setActiveView\("all"\)/);
  assert.match(panel, />Movimientos<small>Todo el periodo<\/small>/);
  assert.match(panel, /activeView === "all" \? operationalOrders/);
});

test("por cobrar muestra pedidos pendientes de cualquier etapa", () => {
  assert.match(panel, /setActiveView\("all"\); setPaymentFilter\("pending"\)/);
  assert.match(panel, /paymentCounts.*viewOrders\.filter\(\(order\) => !isPaid\(order\)\)/s);
});

test("minoristas carga historial suficiente para consultar días anteriores", () => {
  assert.match(page, /viewer\.customerType === "wholesale" \? 1 : 10/);
  assert.match(page, /requestedRows = page \* dashboardPageSize/);
});

test("minoristas no vuelve a mostrar pedidos eliminados al refrescar", () => {
  assert.match(ordersPanel, /const retail = orders\.filter\(\(order\) => order\.customerType === "retail" && !order\.deletedAt\)/);
});

test("minoristas confirma la eliminación sin describirla como definitiva", () => {
  assert.match(ordersPanel, /¿Desea eliminar el pedido \$\{order\.orderNumber\} de \$\{order\.customer\}\?/);
  assert.doesNotMatch(ordersPanel, /¿Eliminar definitivamente el pedido/);
});

test("el alta minorista ofrece un campo telefónico compatible con teclado y autocompletado", () => {
  assert.match(panel, /<label>Teléfono<input autoComplete="tel" inputMode="tel" maxLength=\{24\} name="phone"/);
  assert.match(panel, /placeholder="Ej\. 300 123 4567" required type="tel" value=\{draft\.phone\}/);
  assert.match(actions, /Ingresa un teléfono válido de 7 a 15 dígitos\./);
});

test("el alta minorista no duplica un contacto de Órbita asignado a otro destinatario", () => {
  assert.match(actions, /const canAssignHighLevelContact = !highLevelContactOwner \|\| highLevelContactOwner\.identity_key === identityKey/);
  assert.match(actions, /highLevelContactId && canAssignHighLevelContact \? \{ ghl_contact_id: highLevelContactId \} : \{\}/);
});

test("todos los pedidos minoristas muestran domicilio como producto editable desde cero", () => {
  assert.match(panel, /<label>Producto<input readOnly value="Domicilio"/);
  assert.match(panel, /<label>Valor del domicilio<input inputMode="numeric"/);
  assert.match(panel, /deliveryFee: parseRetailNumberInput\(deliveryFeeDraft, 0\)/);
  assert.match(actions, /delivery_fee: details\.deliveryFee/);
  assert.match(ordersPanel, /deliveryFee: result\.deliveryFee/);
});
