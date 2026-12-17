import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { classifyHighLevelContact, reportWholesalePaymentProof, sendHighLevelMessage, syncHighLevelOrderFields, syncRetailPipeline } from "../src/lib/orders/highlevel-pipeline.ts";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
});

function configure() {
  process.env.GHL_PRIVATE_INTEGRATION_TOKEN = "test-token";
  process.env.GHL_LOCATION_ID = "location-test";
  delete process.env.GHL_RETAIL_PIPELINE_ID;
  delete process.env.GHL_RETAIL_STAGE_PAID_ID;
}

test("encuentra la conversación minorista por el teléfono ingresado", async () => {
  configure();
  const { findHighLevelConversationByPhone } = await import("../src/lib/orders/highlevel-pipeline.ts");
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/contacts/lookup?")) return Response.json({ contacts: [{ id: "contact-phone", phone: "+573502582962" }] });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{ id: "conversation-phone", contactId: "contact-phone" }] });
    return Response.json({});
  };

  const result = await findHighLevelConversationByPhone("350 258 2962");

  assert.deepEqual(result, {
    ok: true,
    found: true,
    context: { locationId: "location-test", contactId: "contact-phone", conversationId: "conversation-phone" },
  });
  assert.match(requests[0].url, /phone=%2B573502582962/);
  assert.match(requests[1].url, /contactId=contact-phone/);
});

test("mueve una oportunidad minorista existente a Pago", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: "paid-stage", name: "Pago" }] }] });
    if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [{ id: "opportunity-1" }] });
    return Response.json({ opportunity: { id: "opportunity-1" } });
  };

  const result = await syncRetailPipeline({ locationId: "location-payment", contactId: "contact-1" }, "paid", "Ana · PED-1", 52_000);

  assert.equal(result.ok, true);
  const update = requests.find((request) => request.url.endsWith("/opportunities/opportunity-1"));
  assert.equal(update?.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(update?.init.body)), {
    pipelineId: "retail-pipeline",
    pipelineStageId: "paid-stage",
    name: "Ana · PED-1",
    status: "open",
    monetaryValue: 52_000,
  });
});

test("crea la oportunidad minorista en Realizo Pedido cuando aún no existe", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: "placed-stage", name: "Realizo Pedido" }] }] });
    if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [] });
    return Response.json({ opportunity: { id: "opportunity-2" } }, { status: 201 });
  };

  const result = await syncRetailPipeline({ locationId: "location-order", contactId: "contact-2" }, "order_placed", "Luis · PED-2", 0);

  assert.equal(result.ok, true);
  const create = requests.find((request) => request.url.endsWith("/opportunities/"));
  assert.equal(create?.init.method, "POST");
  assert.deepEqual(JSON.parse(String(create?.init.body)), {
    pipelineId: "retail-pipeline",
    pipelineStageId: "placed-stage",
    name: "Luis · PED-2",
    status: "open",
    monetaryValue: 0,
    locationId: "location-order",
    contactId: "contact-2",
  });
});

test("crea otra oportunidad cuando el contacto hace un pedido nuevo", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: "placed-stage", name: "Realizo Pedido" }] }] });
    if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [{ id: "old-opportunity", name: "Luis · FEN-000001" }] });
    return Response.json({ opportunity: { id: "new-opportunity" } }, { status: 201 });
  };

  const result = await syncRetailPipeline({ locationId: "location-new-order", contactId: "contact-2" }, "order_placed", "Luis · FEN-000002", 0);

  assert.equal(result.ok, true);
  assert.ok(requests.some((request) => request.url.endsWith("/opportunities/") && request.init.method === "POST"));
  assert.ok(!requests.some((request) => request.url.endsWith("/opportunities/old-opportunity")));
});

test("actualiza la oportunidad que corresponde al número de pedido", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: "paid-stage", name: "Pago" }] }] });
    if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [
      { id: "old-opportunity", name: "Luis · FEN-000001" },
      { id: "current-opportunity", name: "Luis · FEN-000002" },
    ] });
    return Response.json({ opportunity: { id: "current-opportunity" } });
  };

  const result = await syncRetailPipeline({ locationId: "location-current-order", contactId: "contact-2" }, "paid", "Luis · FEN-000002", 10);

  assert.equal(result.ok, true);
  assert.ok(requests.some((request) => request.url.endsWith("/opportunities/current-opportunity") && request.init.method === "PUT"));
  assert.ok(!requests.some((request) => request.url.endsWith("/opportunities/old-opportunity")));
});

test("reconoce todas las etapas visibles del pipeline Minoristas", async () => {
  configure();
  const stages = [
    ["order_placed", "Realizo Pedido", "placed"],
    ["preparing", "En Preparacion", "preparing"],
    ["dispatched", "Despachados", "dispatched"],
    ["help", "Requiere ayuda", "help"],
    ["payment_pending", "Pendiente por Pago", "pending"],
    ["paid", "Pago", "paid"],
  ];

  for (const [stage, name, stageId] of stages) {
    let updatedBody;
    globalThis.fetch = async (input, init = {}) => {
      if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: stageId, name }] }] });
      if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [{ id: "opportunity-1" }] });
      updatedBody = JSON.parse(String(init.body));
      return Response.json({ opportunity: { id: "opportunity-1" } });
    };
    const result = await syncRetailPipeline({ locationId: `location-${stage}`, contactId: "contact" }, stage, "Cliente · PED", 10);
    assert.equal(result.ok, true);
    assert.equal(updatedBody.pipelineStageId, stageId);
  }
});

test("permite enviar por WhatsApp cuando se solicita explícitamente", async () => {
  configure();
  let request;
  globalThis.fetch = async (input, init = {}) => {
    request = { url: String(input), init };
    return Response.json({ messageId: "message-1" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-message", contactId: "contact-1" },
    "Resumen del pedido",
    { channel: "WhatsApp" },
  );

  assert.equal(result.ok, true);
  assert.equal(request.url, "https://services.leadconnectorhq.com/conversations/messages");
  assert.equal(request.init.method, "POST");
  assert.deepEqual(JSON.parse(String(request.init.body)), {
    type: "WhatsApp",
    contactId: "contact-1",
    message: "Resumen del pedido",
    status: "pending",
  });
});

test("usa SMS por defecto para los mensajes automáticos de Fénix", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [] });
    return Response.json({ messageId: "message-default-sms" });
  };

  const result = await sendHighLevelMessage({ locationId: "location-message", contactId: "contact-1" }, "Resumen del pedido");

  assert.equal(result.ok, true);
  assert.equal(result.channel, "SMS");
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "SMS",
    contactId: "contact-1",
    message: "Resumen del pedido",
    status: "pending",
  });
});

test("envía por el proveedor personalizado cuando el número está conectado por QR", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-qr",
      lastMessageType: "TYPE_CUSTOM_PROVIDER_SMS",
      lastChannelAccount: [{ value: "provider-qr" }],
    }] });
    return Response.json({ messageId: "message-qr" });
  };

  const result = await sendHighLevelMessage({ locationId: "location-qr", contactId: "contact-qr", conversationId: "conversation-qr" }, "Pedido listo");

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "Custom",
    contactId: "contact-qr",
    message: "Pedido listo",
    status: "pending",
    conversationProviderId: "provider-qr",
  });
});

test("recupera del historial el proveedor SMS personalizado antes de enviar", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-qr-history",
      lastMessageType: "TYPE_CUSTOM_PROVIDER_SMS",
    }] });
    if (String(input).includes("/conversations/conversation-qr-history/messages?")) return Response.json({ messages: { messages: [{
      messageType: "TYPE_CUSTOM_PROVIDER_SMS",
      conversationProviderId: "provider-from-history",
    }] } });
    return Response.json({ messageId: "message-qr-history" });
  };

  const result = await sendHighLevelMessage({ locationId: "location-qr", contactId: "contact-qr", conversationId: "conversation-qr-history" }, "Pedido despachado");

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "Custom",
    contactId: "contact-qr",
    message: "Pedido despachado",
    status: "pending",
    conversationProviderId: "provider-from-history",
  });
});

test("minoristas responde por el proveedor del mensaje entrante más reciente", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-retail-origin",
      lastMessageType: "TYPE_CUSTOM_PROVIDER_SMS",
      lastChannelAccount: [{ value: "provider-unrelated" }],
    }] });
    if (String(input).includes("/conversations/conversation-retail-origin/messages?")) return Response.json({ messages: { messages: [
      {
        direction: "outbound",
        dateAdded: "2026-11-18T12:00:00.000Z",
        conversationProviderId: "provider-outbound",
      },
      {
        id: "inbound-retail-newest",
        direction: "inbound",
        dateAdded: "2026-11-18T11:59:00.000Z",
        messageType: "TYPE_CUSTOM_PROVIDER_SMS",
        conversationProviderId: "provider-retail-newest",
      },
      {
        direction: "inbound",
        dateAdded: "2026-11-18T10:00:00.000Z",
        conversationProviderId: "provider-retail-older",
      },
    ] } });
    return Response.json({ messageId: "message-retail-origin" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-retail", contactId: "contact-retail", conversationId: "conversation-retail-origin" },
    "Cuenta minorista",
    { channel: "SMS", replyViaOriginProvider: true },
  );

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "Custom",
    contactId: "contact-retail",
    message: "Cuenta minorista",
    status: "pending",
    conversationProviderId: "provider-retail-newest",
    replyMessageId: "inbound-retail-newest",
  });
});

test("usa SMS predeterminado cuando el mensaje entrante pertenece al proveedor SMS reemplazado", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-default-provider",
      lastMessageType: "TYPE_SMS",
    }] });
    if (String(input).includes("/conversations/conversation-default-provider/messages?")) return Response.json({ messages: { messages: [{
      id: "inbound-default-provider",
      direction: "inbound",
      dateAdded: "2026-11-18T12:00:00.000Z",
      messageType: "TYPE_SMS",
      conversationProviderId: "provider-default-sms",
    }] } });
    return Response.json({ messageId: "message-default-provider" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-default", contactId: "contact-default", conversationId: "conversation-default-provider" },
    "Cuenta minorista",
    { channel: "SMS", replyViaOriginProvider: true },
  );

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "SMS",
    contactId: "contact-default",
    message: "Cuenta minorista",
    status: "pending",
  });
});

test("reintenta como SMS cuando HighLevel rechaza el proveedor Custom del contacto", async () => {
  configure();
  const sentBodies = [];
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-provider-fallback",
      lastMessageType: "TYPE_CUSTOM_PROVIDER_SMS",
    }] });
    if (String(input).includes("/conversations/conversation-provider-fallback/messages?")) return Response.json({ messages: { messages: [{
      id: "inbound-provider-fallback",
      direction: "inbound",
      dateAdded: "2026-11-18T12:00:00.000Z",
      messageType: "TYPE_CUSTOM_PROVIDER_SMS",
      conversationProviderId: "unsupported-provider",
    }] } });
    sentBodies.push(JSON.parse(String(init.body)));
    if (sentBodies.length === 1) return Response.json({ message: "Cannot send message as the contact doesn't support the specified conversation provider." }, { status: 400 });
    return Response.json({ messageId: "message-provider-fallback" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-fallback", contactId: "contact-fallback", conversationId: "conversation-provider-fallback" },
    "Cuenta minorista",
    { channel: "SMS", replyViaOriginProvider: true },
  );

  assert.equal(result.ok, true);
  assert.equal(sentBodies.length, 2);
  assert.equal(sentBodies[0].type, "Custom");
  assert.equal(sentBodies[1].type, "SMS");
  assert.equal("conversationProviderId" in sentBodies[1], false);
});

test("minoristas no usa SMS si no encuentra el proveedor de origen", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-retail-without-origin",
      lastMessageType: "TYPE_SMS",
    }] });
    if (String(input).includes("/conversations/conversation-retail-without-origin/messages?")) return Response.json({ messages: { messages: [] } });
    return Response.json({ messageId: "unexpected-message" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-retail", contactId: "contact-retail", conversationId: "conversation-retail-without-origin" },
    "Cuenta minorista",
    { channel: "SMS", replyViaOriginProvider: true },
  );

  assert.equal(result.ok, false);
  assert.match(result.message, /no tiene un mensaje entrante/i);
  assert.equal(requests.some((request) => request.url.endsWith("/conversations/messages")), false);
});

test("envía como SMS cuando la conversación usa el canal SMS estándar", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-sms",
      lastMessageType: "TYPE_SMS",
    }] });
    if (String(input).includes("/conversations/conversation-sms/messages?")) return Response.json({ messages: { messages: [] } });
    return Response.json({ messageId: "message-sms" });
  };

  const result = await sendHighLevelMessage({ locationId: "location-sms", contactId: "contact-sms", conversationId: "conversation-sms" }, "Pedido despachado");

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "SMS",
    contactId: "contact-sms",
    message: "Pedido despachado",
    status: "pending",
  });
});

test("fuerza SMS para el aviso de despacho aunque el último mensaje sea WhatsApp", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/conversations/search?")) return Response.json({ conversations: [{
      id: "conversation-dispatch",
      lastMessageType: "TYPE_WHATSAPP",
    }] });
    if (String(input).includes("/conversations/conversation-dispatch/messages?")) return Response.json({ messages: { messages: [] } });
    return Response.json({ messageId: "message-dispatch" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-dispatch", contactId: "contact-dispatch", conversationId: "conversation-dispatch" },
    "Pedido despachado",
    { channel: "SMS" },
  );

  assert.equal(result.ok, true);
  assert.equal(result.channel, "SMS");
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "SMS",
    contactId: "contact-dispatch",
    message: "Pedido despachado",
    status: "pending",
  });
});

test("resuelve el contacto real desde la conversación antes de enviar", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).endsWith("/conversations/conversation-real")) {
      return Response.json({ contactId: "contact-real", locationId: "location-real" });
    }
    if (String(input).includes("/conversations/search?")) {
      return Response.json({ conversations: [{ id: "conversation-real", lastMessageType: "TYPE_CUSTOM_PROVIDER_SMS" }] });
    }
    if (String(input).includes("/conversations/conversation-real/messages?")) {
      return Response.json({ messages: { messages: [{
        id: "inbound-real",
        direction: "inbound",
        dateAdded: "2026-11-18T14:00:00.000Z",
        conversationProviderId: "provider-real",
      }] } });
    }
    return Response.json({ messageId: "sent-real" });
  };

  const result = await sendHighLevelMessage(
    { locationId: "location-real", contactId: "conversation-real", conversationId: "conversation-real" },
    "Cuenta corregida",
    { channel: "SMS", replyViaOriginProvider: true },
  );

  assert.equal(result.ok, true);
  const sent = requests.find((request) => request.url.endsWith("/conversations/messages"));
  assert.deepEqual(JSON.parse(String(sent.init.body)), {
    type: "Custom",
    contactId: "contact-real",
    message: "Cuenta corregida",
    status: "pending",
    conversationProviderId: "provider-real",
    replyMessageId: "inbound-real",
  });
});

test("usa upsert si la subcuenta no permite oportunidades duplicadas", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/opportunities/pipelines?")) return Response.json({ pipelines: [{ id: "retail-pipeline", name: "Minoristas", stages: [{ id: "placed-stage", name: "Realizo Pedido" }] }] });
    if (String(input).includes("/opportunities/search?")) return Response.json({ opportunities: [] });
    if (String(input).endsWith("/opportunities/")) return Response.json({ message: "duplicate opportunities disabled" }, { status: 400 });
    return Response.json({ opportunity: { id: "upserted-opportunity" } });
  };

  const result = await syncRetailPipeline({ locationId: "location-upsert", contactId: "contact-upsert" }, "order_placed", "Ana · FEN-7", 10_000);

  assert.equal(result.ok, true);
  assert.ok(requests.some((request) => request.url.endsWith("/opportunities/upsert") && request.init.method === "POST"));
});

test("llena Pedido y Valor del pedido en los campos del contacto", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/customFields?")) return Response.json({ customFields: [
      { id: "order-field", name: "Pedido", fieldKey: "contact.pedido" },
      { id: "total-field", name: "Valor del pedido", fieldKey: "contact.valor_del_pedido" },
    ] });
    return Response.json({ contact: { id: "contact-order-fields" } });
  };

  const result = await syncHighLevelOrderFields(
    { locationId: "location-order-fields", contactId: "contact-order-fields" },
    { orderNumber: "FEN-000123", total: 185_000 },
  );

  assert.equal(result.ok, true);
  const update = requests.find((request) => request.url.endsWith("/contacts/contact-order-fields"));
  assert.equal(update?.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(update?.init.body)), {
    customFields: [
      { id: "order-field", field_value: "FEN-000123" },
      { id: "total-field", field_value: 185_000 },
    ],
  });
});

test("reporta el comprobante mayorista al workflow del grupo de pagos", async () => {
  configure();
  process.env.GHL_WHOLESALE_PAYMENT_WORKFLOW_ID = "payment-workflow";
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    if (String(input).includes("/customFields?")) return Response.json({ customFields: [{
      id: "payment-proof-field",
      name: "Aqui puedes subir tu comprobante de Pago",
      fieldKey: "contact.aqui_puedes_subir_tu_comprobante_de_pago",
    }] });
    return Response.json({ succeeded: true });
  };

  const result = await reportWholesalePaymentProof(
    { locationId: "location-payment-proof", contactId: "contact-payment-proof" },
    "https://files.example/comprobante.jpg?token=firma",
  );

  assert.equal(result.ok, true);
  const update = requests.find((request) => request.url.endsWith("/contacts/contact-payment-proof"));
  assert.deepEqual(JSON.parse(String(update.init.body)), {
    customFields: [{ id: "payment-proof-field", field_value: "https://files.example/comprobante.jpg?token=firma" }],
  });
  const enrollment = requests.find((request) => request.url.endsWith("/contacts/contact-payment-proof/workflow/payment-workflow"));
  assert.equal(enrollment.init.method, "POST");
  assert.deepEqual(JSON.parse(String(enrollment.init.body)), {});
});

test("clasifica una conversación minorista y retira la etiqueta mayorista", async () => {
  configure();
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), init });
    return Response.json({ tags: init.method === "POST" ? ["cliente minorista"] : [] }, { status: init.method === "POST" ? 201 : 200 });
  };

  const result = await classifyHighLevelContact({ locationId: "location-tags", contactId: "contact-tags" }, "retail");

  assert.equal(result.ok, true);
  assert.deepEqual(requests.map(({ init }) => [init.method, JSON.parse(String(init.body))]), [
    ["POST", { tags: ["cliente minorista"] }],
    ["DELETE", { tags: ["cliente mayorista"] }],
  ]);
});

test("resuelve la subcuenta desde el contacto cuando el formulario no trae locationId", async () => {
  process.env.GHL_PRIVATE_INTEGRATION_TOKEN = "token-test";
  delete process.env.GHL_LOCATION_ID;
  const calls = [];
  global.fetch = async (input, init) => {
    calls.push({ input: String(input), init });
    if (String(input).endsWith("/contacts/contact-without-location")) return Response.json({ contact: { locationId: "resolved-location" } });
    if (String(input).includes("/locations/resolved-location/customFields?")) return Response.json({ customFields: [{ id: "order-field-resolved", name: "Pedido" }] });
    if (String(input).endsWith("/contacts/contact-without-location") && init?.method === "PUT") return Response.json({});
    return Response.json({});
  };

  const result = await syncHighLevelOrderFields({ contactId: "contact-without-location" }, { orderNumber: "FEN-000082" });

  assert.equal(result.ok, true);
  const update = calls.find((call) => call.init?.method === "PUT");
  assert.deepEqual(JSON.parse(update.init.body), { customFields: [{ id: "order-field-resolved", field_value: "FEN-000082" }] });
});
