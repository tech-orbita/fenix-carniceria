import { test } from "node:test";
import assert from "node:assert/strict";

import { matchRetailProduct, normalizeRetailCustomerName, normalizeRetailItems, requiresRetailHelp, retailCatalogPrice } from "../src/lib/orders/retail-normalization.ts";

const catalog = [
  { id: "pulpa", name: "Pulpa", catalogKey: "cerdo:pulpa", pricePerKg: 22_000 },
  { id: "molida", name: "Molida súper especial", catalogKey: "res:molida super especial", pricePerKg: 23_000 },
  { id: "molida-corriente", name: "Molida Corriente", catalogKey: "res:molida corriente", pricePerKg: 20_000 },
  { id: "butifarra", name: "Butifarra", catalogKey: "otros:butifarra", pricePerKg: 9_000 },
  { id: "pechuga", name: "Pechuga congelada", catalogKey: "pollo:pechuga congelada", pricePerKg: 14_000 },
  { id: "pernil", name: "Pernil mixto (contramuslo)", catalogKey: "pollo:pernil mixto (contramuslo)", pricePerKg: 8_000 },
  { id: "hueso-pechuga", name: "Hueso de pechuga", catalogKey: "pollo:hueso de pechuga", pricePerKg: 5_000 },
  { id: "costilla-res", name: "Costilla", catalogKey: "res:costilla", pricePerKg: 20_400 },
  { id: "costilla-cerdo", name: "Costilla", catalogKey: "cerdo:costilla", pricePerKg: 20_000 },
  { id: "pata-cerdo", name: "Pata de cerdo", catalogKey: "cerdo:pata de cerdo", pricePerKg: 12_000 },
  { id: "pata-res", name: "Pata de res", catalogKey: "res:pata de res", pricePerUnit: 9_000, saleUnit: "und" },
];

test("convierte libras a kilos y aplica el precio minorista por kilo", () => {
  const items = normalizeRetailItems([], "2 libras de pulpa\n1 libra de molida especial\n1 butifarra", catalog);
  assert.deepEqual(items.map(({ product_id, product_name, quantity, unit, unit_price }) => ({ product_id, product_name, quantity, unit, unit_price })), [
    { product_id: "pulpa", product_name: "Pulpa", quantity: 1, unit: "kg", unit_price: 22_000 },
    { product_id: "molida", product_name: "Molida súper especial", quantity: 0.5, unit: "kg", unit_price: 23_000 },
    { product_id: "butifarra", product_name: "Butifarra", quantity: 1, unit: "kg", unit_price: 9_000 },
  ]);
});

test("normaliza las líneas operativas que envía n8n", () => {
  const items = normalizeRetailItems([
    { name: "2 libras de pulpa", quantity: 1, rawText: "2 libras de pulpa" },
    { name: "1 libra de molida especial", quantity: 1, rawText: "1 libra de molida especial" },
  ], "", catalog);
  assert.deepEqual(items.map(({ product_name, quantity, unit_price }) => ({ product_name, quantity, unit_price })), [
    { product_name: "Pulpa", quantity: 1, unit_price: 22_000 },
    { product_name: "Molida súper especial", quantity: 0.5, unit_price: 23_000 },
  ]);
});

test("recupera todos los productos cuando el extractor aplana una lista con comas", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "blanda", name: "Carne blanda", catalogKey: "res:carne blanda", pricePerKg: 34_000 },
    { id: "atravessado", name: "Atravessado", catalogKey: "res:atravessado", pricePerKg: 31_400 },
    { id: "chuleta", name: "Chuleta ahumada", catalogKey: "cerdo:chuleta ahumada", pricePerKg: 24_000 },
    { id: "muslo", name: "Muslo Colombina", catalogKey: "pollo:muslo colombina", pricePerKg: 10_000 },
    { id: "chorizo", name: "Chorizo", catalogKey: "otros:chorizo", pricePerKg: 9_000 },
  ];
  const rawOrderText = "8 mil carne molida especial, 10 mil d carne blanda limpia SIN RELAJAR, 10 mil d carne en posta, 10 mil d lomo d cerdo sin gordo, 1 libra d chuleta ahumada, 1 libra d muslo, 1 pechuga (en torreja), 1 libra d chorizo y butifarra";
  const items = normalizeRetailItems([
    { name: rawOrderText, quantity: 8_000, unit: "COP", quantityKind: "amount", rawText: rawOrderText },
  ], rawOrderText, extendedCatalog);

  assert.equal(items.length, 8);
  assert.deepEqual(items.slice(0, 2).map(({ product_name }) => product_name), ["Molida súper especial", "Carne blanda"]);
  assert.equal(items.at(-1).product_name, "Butifarra");
});

test("no divide una cantidad con coma decimal y descarta nombres de relleno", () => {
  const items = normalizeRetailItems([], "1,5 kg de pulpa, 1 libra de carne molida", catalog);
  assert.equal(items.length, 2);
  assert.equal(items[0].quantity, 1.5);
  assert.equal(normalizeRetailCustomerName("any"), "");
  assert.equal(normalizeRetailCustomerName("🙏🌻✨"), "");
  assert.equal(normalizeRetailCustomerName("Ana Pérez"), "Ana Pérez");
});

test("no confunde decimales con punto con la numeración de una lista", () => {
  const items = normalizeRetailItems([], [
    "1.5 libras de pulpa",
    "0.5 libra de carne molida",
    "1. 2 libras de costilla de res",
  ].join("\n"), catalog);

  assert.deepEqual(items.map(({ product_name, quantity }) => ({ product_name, quantity })), [
    { product_name: "Pulpa", quantity: 0.75 },
    { product_name: "Molida súper especial", quantity: 0.25 },
    { product_name: "Costilla", quantity: 1 },
  ]);
});

test("conserva todas las líneas cuando el cliente pide por valor con punto de miles", () => {
  const items = normalizeRetailItems([], [
    "50.000 pulpa de cerdo",
    "20.000 carne molida corriente",
    "1.5 libras de pechuga",
    "0.5 libra de costilla de cerdo",
  ].join("\n"), catalog);

  assert.equal(items.length, 4);
  assert.deepEqual(items.map(({ product_name, quantity }) => ({ product_name, quantity })), [
    { product_name: "Pulpa", quantity: 2.273 },
    { product_name: "Molida Corriente", quantity: 1 },
    { product_name: "Pechuga congelada", quantity: 0.75 },
    { product_name: "Costilla", quantity: 0.25 },
  ]);
});

test("conserva cantidades por pieza y presupuestos escritos después del producto", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "chuleta-normal", name: "Chuleta", catalogKey: "cerdo:chuleta", pricePerKg: 13_000 },
    { id: "chuleta-ahumada", name: "Chuleta ahumada", catalogKey: "cerdo:chuleta ahumada", pricePerKg: 24_000 },
  ];
  const items = normalizeRetailItems([], [
    "4 chuletas ahumadas medianas",
    "Pulpa de cerdo (50.000)",
  ].join("\n"), extendedCatalog);

  assert.equal(items.length, 2);
  assert.deepEqual(items.map(({ product_name, quantity, unit, actual_quantity, notes }) => ({ product_name, quantity, unit, actual_quantity, notes })), [
    { product_name: "Chuleta ahumada", quantity: 4, unit: "und", actual_quantity: null, notes: "4 chuletas ahumadas medianas" },
    { product_name: "Pulpa", quantity: 2.273, unit: "kg", actual_quantity: 2.273, notes: "Pulpa de cerdo (50.000)" },
  ]);
});

test("no convierte nombre, dirección, barrio, instrucciones ni pago en productos", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "blanda", name: "Carne blanda", catalogKey: "res:carne blanda", pricePerKg: 34_000 },
  ];
  const rawOrderText = [
    "12 libras de pechuga deshuesada relajada",
    "5 libras de carne blanda relajada",
    "Por favor bien relajado",
    "A nombre del crustáceo",
    "Dirección calle 47 #1a2-03",
    "Ciudadela 20 de julio",
    "Método de pago transferencia",
  ].join("\n");
  const items = normalizeRetailItems(rawOrderText.split("\n").map((name) => ({ name, quantity: 1, rawText: name })), rawOrderText, extendedCatalog);

  assert.deepEqual(items.map(({ product_name, quantity }) => ({ product_name, quantity })), [
    { product_name: "Pechuga deshuesada relajada", quantity: 6 },
    { product_name: "Carne blanda", quantity: 2.5 },
  ]);
});

test("prefiere el texto original cuando el paso estructurado corrompe '1 kilo'", () => {
  const items = normalizeRetailItems([
    { name: "ilo de pulpa", quantity: 1000, unit: "COP", quantityKind: "amount", rawText: "1 kilo de pulpa" },
  ], "1 kilo de pulpa", catalog);

  assert.deepEqual(items.map(({ product_name, quantity, unit_price }) => ({ product_name, quantity, unit_price })), [
    { product_name: "Pulpa", quantity: 1, unit_price: 22_000 },
  ]);
});

test("entiende L como libras en las abreviaturas usadas por clientes", () => {
  const items = normalizeRetailItems([], "6L pechuga\n2L pulpa", catalog);

  assert.deepEqual(items.map(({ product_name, quantity }) => ({ product_name, quantity })), [
    { product_name: "Pechuga congelada", quantity: 3 },
    { product_name: "Pulpa", quantity: 1 },
  ]);
});

test("recupera mil cuando el autocorrector escribe miñ", () => {
  const [item] = normalizeRetailItems([], "20 miñ de pulpa", catalog);

  assert.deepEqual(
    { product_name: item.product_name, quantity: item.quantity, unit_price: item.unit_price },
    { product_name: "Pulpa", quantity: 0.909, unit_price: 22_000 },
  );
});

test("conserva completa la lista que antes perdió el chorizo", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "blanda", name: "Carne blanda", catalogKey: "res:carne blanda", pricePerKg: 34_000 },
    { id: "chuleta", name: "Chuleta", catalogKey: "cerdo:chuleta", pricePerKg: 13_000 },
    { id: "filete", name: "Filete relajado", catalogKey: "pollo:filete relajado", pricePerKg: 22_000 },
    { id: "chorizo", name: "Chorizo", catalogKey: "otros:chorizo", pricePerKg: 9_000 },
  ];
  const items = normalizeRetailItems([], [
    "3 libras de carne BLANDA",
    "1 libra de chuleta de cerdo",
    "3 libras de pechuga relajada",
    "1 kilo de butifarra",
    "1 kilo de chorizo",
  ].join("\n"), extendedCatalog);

  assert.equal(items.length, 5);
  assert.deepEqual(items.map(({ product_name }) => product_name), [
    "Carne blanda", "Chuleta", "Filete relajado", "Butifarra", "Chorizo",
  ]);
});

test("reconoce nombres y errores frecuentes del catálogo minorista actualizado", () => {
  const updatedCatalog = [
    ...catalog,
    { id: "filete", name: "Filete relajado", catalogKey: "pollo:filete relajado", pricePerKg: 22_000 },
    { id: "filete-pechuga", name: "Filete de pechuga", catalogKey: "pollo:filete de pechuga", pricePerKg: 22_000 },
    { id: "hueso-pollo", name: "Hueso de pollo", catalogKey: "pollo:hueso de pollo", pricePerKg: 5_000 },
    { id: "capon", name: "Capón", catalogKey: "res:capon", pricePerKg: 34_000 },
    { id: "costilla-especial", name: "Costilla especial de res", catalogKey: "res:costilla especial", pricePerKg: 26_000 },
  ];

  assert.equal(matchRetailProduct("pechuga relajada", updatedCatalog)?.id, "filete");
  assert.equal(matchRetailProduct("filete pechuga", updatedCatalog)?.id, "filete-pechuga");
  assert.equal(matchRetailProduct("hueso pollo", updatedCatalog)?.id, "hueso-pollo");
  assert.equal(matchRetailProduct("capo", updatedCatalog)?.id, "capon");
  assert.equal(matchRetailProduct("costilla especial res", updatedCatalog)?.id, "costilla-especial");
  assert.equal(matchRetailProduct("bitifafra", updatedCatalog)?.id, "butifarra");
});

test("usa molida súper especial por defecto y corriente solo si el cliente lo especifica", () => {
  const items = normalizeRetailItems([], [
    "2 libras de carne molida",
    "1 libra de carne molida corriente",
    "1 kilo de molida para hamburguesas",
  ].join("\n"), catalog);

  assert.deepEqual(
    items.map(({ product_id, product_name, quantity, unit_price }) => ({ product_id, product_name, quantity, unit_price })),
    [
      { product_id: "molida", product_name: "Molida súper especial", quantity: 1, unit_price: 23_000 },
      { product_id: "molida-corriente", product_name: "Molida Corriente", quantity: 0.5, unit_price: 20_000 },
      { product_id: "molida", product_name: "Molida súper especial", quantity: 1, unit_price: 23_000 },
    ],
  );
});

test("aplica la regla de carne molida a los datos estructurados del agente", () => {
  const [item] = normalizeRetailItems([
    { product_name: "carne molida", quantity: 2, unit: "kg" },
  ], "", catalog);

  assert.deepEqual(
    { id: item.product_id, name: item.product_name, quantity: item.quantity, price: item.unit_price },
    { id: "molida", name: "Molida súper especial", quantity: 2, price: 23_000 },
  );
});

test("usa Carne blanda y su precio minorista para carne para desmechar", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "blanda", name: "Carne blanda", catalogKey: "res:carne blanda", pricePerKg: 34_000 },
  ];
  const [item] = normalizeRetailItems([], "10 mil de carne para desmechar", extendedCatalog);

  assert.deepEqual(
    { id: item.product_id, name: item.product_name, price: item.unit_price },
    { id: "blanda", name: "Carne blanda", price: 34_000 },
  );
  assert.deepEqual(retailCatalogPrice("Carne para desmechar", "kg", extendedCatalog), {
    product: extendedCatalog.at(-1),
    amount: 34_000,
    unit: "kg",
  });
});

test("entiende pesos después del producto y conserva cantidades por unidad", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "punta", name: "Punta gorda", catalogKey: "res:punta gorda", pricePerKg: 39_000 },
    { id: "sobrebarriga", name: "Sobre barriga delgada", catalogKey: "res:sobre barriga delgada", pricePerKg: 29_000 },
    { id: "muslo", name: "Muslo Colombina", catalogKey: "pollo:muslo colombina", pricePerKg: 10_000 },
    { id: "ala", name: "Ala especial", catalogKey: "pollo:ala especial", pricePerKg: 11_000 },
  ];
  const items = normalizeRetailItems([], [
    "punta gorda 2 kilos",
    "sobrebarriga 2 libras",
    "4 libras de pulpa",
    "muslo colombia 4",
    "ala especial 5 alas",
  ].join("\n"), extendedCatalog);

  assert.deepEqual(items.map(({ product_name, quantity, unit_price, notes }) => ({ product_name, quantity, unit_price, notes })), [
    { product_name: "Punta gorda", quantity: 2, unit_price: 39_000, notes: "punta gorda 2 kilos" },
    { product_name: "Sobre barriga delgada", quantity: 1, unit_price: 29_000, notes: "sobrebarriga 2 libras" },
    { product_name: "Pulpa", quantity: 2, unit_price: 22_000, notes: "4 libras de pulpa" },
    { product_name: "Muslo Colombina", quantity: 4, unit_price: 10_000, notes: "muslo colombia 4" },
    { product_name: "Ala especial", quantity: 5, unit_price: 11_000, notes: "ala especial 5 alas" },
  ]);
  assert.deepEqual(items.slice(-2).map(({ unit }) => unit), ["und", "und"]);
});

test("usa exclusivamente los nombres minoristas para pechuga y pierna pernil", () => {
  const items = normalizeRetailItems([], "2 pechugas\n4 pierna pernil", catalog);
  assert.deepEqual(items.map(({ product_name, quantity, unit, unit_price }) => ({ product_name, quantity, unit, unit_price })), [
    { product_name: "Pechuga congelada", quantity: 2, unit: "und", unit_price: 14_000 },
    { product_name: "Pernil mixto (contramuslo)", quantity: 4, unit: "und", unit_price: 8_000 },
  ]);
});

test("respeta las unidades explícitas que entrega el agente", () => {
  const [item] = normalizeRetailItems([{ product_name: "pechuga", quantity: 2, unit: "unidades" }], "", catalog);
  assert.deepEqual({ name: item.product_name, quantity: item.quantity, unit: item.unit }, { name: "Pechuga congelada", quantity: 2, unit: "und" });
});

test("cobra la pata de res por unidad sin dejar el peso pendiente", () => {
  const [item] = normalizeRetailItems([{ product_name: "pata de res", quantity: 2, unit: "unidades" }], "", catalog);

  assert.deepEqual(
    { name: item.product_name, quantity: item.quantity, actual: item.actual_quantity, unit: item.unit, price: item.unit_price },
    { name: "Pata de res", quantity: 2, actual: 2, unit: "und", price: 9_000 },
  );
});

test("calcula pesos explícitos aunque el cliente agregue expresiones de cortesía", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "sobrebarriga", name: "Sobre barriga delgada", catalogKey: "res:sobre barriga delgada", pricePerKg: 29_000 },
  ];
  const [item] = normalizeRetailItems([], "2 lb de sobrebarriga porfavor", extendedCatalog);
  assert.deepEqual(
    { name: item.product_name, quantity: item.quantity, unit: item.unit, price: item.unit_price },
    { name: "Sobre barriga delgada", quantity: 1, unit: "kg", price: 29_000 },
  );
});

test("calcula kilos cuando el cliente compra por valor", () => {
  const items = normalizeRetailItems([], [
    "$11.000 de pulpa",
    "por 10.000 carne molida",
    "9 mil en butifarra",
  ].join("\n"), catalog);
  assert.deepEqual(items.map(({ product_name, quantity, unit_price }) => ({ product_name, quantity, unit_price })), [
    { product_name: "Pulpa", quantity: 0.5, unit_price: 22_000 },
    { product_name: "Molida súper especial", quantity: 0.435, unit_price: 23_000 },
    { product_name: "Butifarra", quantity: 1, unit_price: 9_000 },
  ]);
});

test("conserva un producto desconocido en kilos y sin inventar precio", () => {
  const [item] = normalizeRetailItems([], "1 kilo de menudo", catalog);
  assert.equal(item.product_name, "Menudo");
  assert.equal(item.quantity, 1);
  assert.equal(item.unit, "kg");
  assert.equal(item.unit_price, 0);
  assert.equal(item.product_id, null);
});

test("usa la categoría escrita para resolver nombres ambiguos", () => {
  assert.equal(matchRetailProduct("costilla de cerdo", catalog)?.id, "costilla-cerdo");
  assert.equal(matchRetailProduct("costilla de res", catalog)?.id, "costilla-res");
});

test("nunca convierte pulpa de cerdo en pata de cerdo", () => {
  assert.equal(matchRetailProduct("pulpa de cerdo", catalog)?.id, "pulpa");
  assert.equal(matchRetailProduct("pulpa cerdo", catalog)?.id, "pulpa");

  const [item] = normalizeRetailItems([], "2 libras de pulpa de cerdo", catalog);
  assert.deepEqual(
    { id: item.product_id, name: item.product_name, quantity: item.quantity, price: item.unit_price },
    { id: "pulpa", name: "Pulpa", quantity: 1, price: 22_000 },
  );
});

test("clasifica aclaraciones, solicitudes de asesor y comprobantes como ayuda", () => {
  assert.equal(requiresRetailHelp("Quiero hablar con un asesor"), true);
  assert.equal(requiresRetailHelp("El cliente necesita una aclaración del pedido"), true);
  assert.equal(requiresRetailHelp("El cliente envió un comprobante de pago para validar"), true);
  assert.equal(requiresRetailHelp("Adjuntó el soporte de pago por el chat"), true);
  assert.equal(requiresRetailHelp("No se pudo leer el pedido automáticamente"), false);
  assert.equal(requiresRetailHelp("El panel no aceptó el pedido"), false);
  assert.equal(requiresRetailHelp("Necesito carne en trocitos"), false);
});

test("asocia atravesado en posticas con Atravessado y conserva el pedido original", () => {
  const extendedCatalog = [
    ...catalog,
    { id: "atravessado", name: "Atravessado", catalogKey: "res:atravessado", pricePerKg: 31_400 },
  ];
  const [item] = normalizeRetailItems([], "3 libras de atravesado en posticas", extendedCatalog);

  assert.deepEqual(
    { id: item.product_id, name: item.product_name, quantity: item.quantity, actual: item.actual_quantity, price: item.unit_price, notes: item.notes },
    { id: "atravessado", name: "Atravessado", quantity: 1.5, actual: 1.5, price: 31_400, notes: "3 libras de atravesado en posticas" },
  );
});
