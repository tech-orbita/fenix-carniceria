import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { classifyHighLevelContact, syncHighLevelOrderFields, syncRetailPipeline } from "@/lib/orders/highlevel-pipeline";
import type { OrderPipelineStage } from "@/lib/orders/highlevel-pipeline";
import { customerIdentityKey } from "@/lib/orders/wholesale-routes";
import { isDirectRetailOrderPhrase, isStandaloneRetailHelpPayload, normalizeRetailCustomerName, normalizeRetailItems, requiresRetailHelp } from "@/lib/orders/retail-normalization";
import type { RetailCatalogProduct, RetailInputItem } from "@/lib/orders/retail-normalization";
import { mergeRetailOrderText, resolveRetailOrderAction } from "@/lib/orders/retail-order-action";
import type { RetailOrderAction } from "@/lib/orders/retail-order-action";
import { retailOrderDayStart } from "@/lib/orders/retail-order-window";
import { normalizePaymentProofAttachments, persistPaymentProofAttachments } from "@/lib/orders/payment-proofs";

type RetailAgentItem = RetailInputItem;

function pipelineStageForRetailStatus(status: string): OrderPipelineStage {
  if (["preparing", "ready"].includes(status)) return "preparing";
  if (["dispatched", "delivered"].includes(status)) return "dispatched";
  if (["incident", "needs_review"].includes(status)) return "help";
  return "order_placed";
}

type RetailAgentPayload = {
  locationId?: string;
  contactId?: string;
  conversationId?: string;
  contextUntil?: string;
  sourceEventId?: string;
  confidence?: number;
  orderAction?: RetailOrderAction;
  rawOrderText?: string;
  notes?: string;
  customer?: {
    name?: string;
    phone?: string;
    document?: string;
    address?: string;
    neighborhood?: string;
    city?: string;
  };
  delivery?: { type?: "domicilio" | "recogida"; address?: string };
  paymentMethod?: string;
  items?: RetailAgentItem[];
};

type RetailHelpPayload = {
  locationId?: string;
  contactId?: string;
  conversationId?: string;
  contextUntil?: string;
  sourceEventId?: string;
  reason?: string;
  rawOrderText?: string;
  forceRegister?: boolean;
  errorCode?: string;
  attachmentUrl?: string;
  attachmentUrls?: Array<string | { url?: string; messageId?: string; mimeType?: string }>;
  customer?: { name?: string; phone?: string };
};

export function authorizedRetail(request: NextRequest) {
  const configured = process.env.RETAIL_ORDERS_INGEST_SECRET || process.env.ORDERS_INGEST_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const left = Buffer.from(configured);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

function cleanPhone(value?: string) {
  return String(value ?? "").replace(/[^\d+]/g, "").trim();
}

function paymentMethod(value?: string): "cash" | "transfer" | "credit" | "other" | null {
  const normalized = String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!normalized) return null;
  if (/efectivo|contraentrega/.test(normalized)) return "cash";
  if (/transfer|nequi|daviplata|bancolombia/.test(normalized)) return "transfer";
  if (/credito|fiado/.test(normalized)) return "credit";
  return "other";
}

export async function loadRetailCatalog(): Promise<RetailCatalogProduct[]> {
  const supabase = createAdminClient();
  const [{ data: products, error: productError }, { data: prices, error: priceError }] = await Promise.all([
    supabase.from("products").select("id,name,catalog_key").eq("active", true),
    supabase.from("product_prices").select("product_id,amount,unit").eq("segment", "minorista").in("unit", ["kilo", "unidad"]).is("valid_until", null),
  ]);
  if (productError || priceError) {
    console.error("[retail-order] Could not load retail catalog", { productError, priceError });
    return [];
  }
  const amounts = new Map((prices ?? []).map((price) => [`${price.product_id}:${price.unit}`, Number(price.amount)]));
  return (products ?? []).flatMap<RetailCatalogProduct>((product) => {
    const pricePerKg = amounts.get(`${product.id}:kilo`);
    const pricePerUnit = amounts.get(`${product.id}:unidad`);
    if (Number.isFinite(pricePerUnit)) {
      return [{ id: String(product.id), name: String(product.name), catalogKey: String(product.catalog_key), pricePerUnit: pricePerUnit!, saleUnit: "und" as const }];
    }
    return Number.isFinite(pricePerKg)
      ? [{ id: String(product.id), name: String(product.name), catalogKey: String(product.catalog_key), pricePerKg: pricePerKg!, saleUnit: "kg" as const }]
      : [];
  });
}

async function findCustomerId(phone: string, contactId = "") {
  if (!phone && !contactId) return null;
  const supabase = createAdminClient();
  if (phone) {
    const { data } = await supabase
      .from("customers")
      .select("id")
      .eq("customer_type", "retail")
      .eq("identity_key", customerIdentityKey("retail", { name: "Cliente WhatsApp", phone }))
      .maybeSingle();
    if (data?.id) return data.id;
  }
  if (!contactId) return null;
  const { data } = await supabase
    .from("customers")
    .select("id")
    .eq("customer_type", "retail")
    .eq("ghl_contact_id", contactId)
    .limit(1)
    .maybeSingle();
  return data?.id ?? null;
}

async function findLatestOrder(customerId: number, from?: string, openOnly = false) {
  const supabase = createAdminClient();
  let query = supabase
    .from("orders")
    .select("id,order_number,status,source_payload,received_at")
    .eq("customer_type", "retail")
    .eq("customer_id", customerId)
    .order("received_at", { ascending: false })
    .limit(openOnly ? 20 : 1);
  if (from) query = query.gte("received_at", from);
  if (openOnly) query = query.in("status", ["received", "preparing", "ready", "incident", "needs_review"]);
  const { data } = await query;
  return (data ?? []).find((order) => !openOnly || !isStandaloneRetailHelpPayload(order.source_payload)) ?? null;
}

async function findLatestOrderByContactId(contactId: string, from?: string, openOnly = false) {
  if (!contactId) return null;
  const supabase = createAdminClient();
  let query = supabase
    .from("orders")
    .select("id,order_number,status,source_payload,received_at")
    .eq("customer_type", "retail")
    .eq("source_payload->>contactId", contactId)
    .order("received_at", { ascending: false })
    .limit(openOnly ? 20 : 1);
  if (from) query = query.gte("received_at", from);
  if (openOnly) query = query.in("status", ["received", "preparing", "ready", "incident", "needs_review"]);
  const { data } = await query;
  return (data ?? []).find((order) => !openOnly || !isStandaloneRetailHelpPayload(order.source_payload)) ?? null;
}

function findCurrentOrder(customerId: number) {
  return findLatestOrder(customerId, retailOrderDayStart(), true);
}

export async function retailOrderContext(value: unknown) {
  const body = value && typeof value === "object" ? value as RetailAgentPayload : {};
  const phone = cleanPhone(body.customer?.phone);
  const contactId = String(body.contactId ?? "").trim();
  const customerId = await findCustomerId(phone, contactId);
  const cutoff = retailOrderDayStart();
  const [currentByCustomer, latestByCustomer] = customerId
    ? await Promise.all([findLatestOrder(customerId, cutoff, true), findLatestOrder(customerId)])
    : [null, null];
  const [currentOrder, latestOrder] = await Promise.all([
    currentByCustomer ?? findLatestOrderByContactId(contactId, cutoff, true),
    latestByCustomer ?? findLatestOrderByContactId(contactId),
  ]);
  const currentSource = (currentOrder?.source_payload ?? {}) as Record<string, unknown>;
  const latestSource = (latestOrder?.source_payload ?? {}) as Record<string, unknown>;
  return NextResponse.json({
    openOrder: currentOrder ? {
      id: currentOrder.id,
      number: currentOrder.order_number,
      status: currentOrder.status,
      inPreparation: currentOrder.status === "preparing",
      text: typeof currentSource.rawOrderText === "string" ? currentSource.rawOrderText : "",
    } : null,
    // Aunque el pedido anterior esté cerrado o sea de otra ventana, n8n debe
    // empezar después del último mensaje ya procesado para no copiarlo al nuevo.
    since: typeof currentSource.contextUntil === "string"
      ? currentSource.contextUntil
      : typeof latestSource.contextUntil === "string" ? latestSource.contextUntil : null,
    cutoff,
  });
}

export async function upsertRetailOrder(value: unknown) {
  if (!value || typeof value !== "object") {
    return NextResponse.json({ error: "Invalid order payload" }, { status: 422 });
  }
  const body = value as RetailAgentPayload;
  const phone = cleanPhone(body.customer?.phone);
  const contactId = String(body.contactId ?? "").trim();
  const incomingOrderText = String(body.rawOrderText ?? "").trim();
  if ((!phone && !contactId) || !incomingOrderText) {
    return NextResponse.json({ error: "Phone or contactId, order text and at least one item are required" }, { status: 422 });
  }

  const supabase = createAdminClient();
  const existingCustomerId = await findCustomerId(phone, contactId);
  const { data: existingCustomer } = existingCustomerId
    ? await supabase.from("customers").select("name,phone,tax_id,address,neighborhood,city,route_id,identity_key").eq("id", existingCustomerId).single()
    : { data: null };
  const name = normalizeRetailCustomerName(body.customer?.name)
    || normalizeRetailCustomerName(existingCustomer?.name)
    || "Cliente WhatsApp";
  const effectivePhone = phone || existingCustomer?.phone || "";
  const identityKey = existingCustomer?.identity_key
    || (effectivePhone ? customerIdentityKey("retail", { name, phone: effectivePhone }) : `ghl-contact:${contactId}`);
  const address = String(body.delivery?.address ?? body.customer?.address ?? existingCustomer?.address ?? "").trim();
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .upsert({
      customer_type: "retail",
      identity_key: identityKey,
      name,
      phone: effectivePhone || null,
      ghl_contact_id: contactId || null,
      tax_id: String(body.customer?.document ?? existingCustomer?.tax_id ?? "").trim() || null,
      address: address || null,
      neighborhood: String(body.customer?.neighborhood ?? existingCustomer?.neighborhood ?? "").trim() || null,
      city: String(body.customer?.city ?? existingCustomer?.city ?? "Barranquilla").trim(),
      route_id: existingCustomer?.route_id ?? null,
    }, { onConflict: "customer_type,identity_key" })
    .select("id")
    .single();
  if (customerError || !customer) return NextResponse.json({ error: "Could not save customer" }, { status: 500 });

  const candidateOrder = body.orderAction === "new" ? null : await findCurrentOrder(customer.id);
  const candidatePayload = candidateOrder?.source_payload && typeof candidateOrder.source_payload === "object"
    ? candidateOrder.source_payload as Record<string, unknown>
    : {};
  const effectiveAction = resolveRetailOrderAction({
    requested: body.orderAction,
    hasOpenOrder: Boolean(candidateOrder),
    currentText: String(candidatePayload.rawOrderText ?? ""),
    incomingText: incomingOrderText,
  });
  const openOrder = effectiveAction === "new" ? null : candidateOrder;
  const previousPayload = openOrder?.source_payload && typeof openOrder.source_payload === "object"
    ? openOrder.source_payload as Record<string, unknown>
    : {};
  const effectiveOrderText = effectiveAction === "append"
    ? mergeRetailOrderText(String(previousPayload.rawOrderText ?? ""), incomingOrderText)
    : incomingOrderText;
  const items = normalizeRetailItems(
    Array.isArray(body.items) ? body.items : [],
    effectiveOrderText,
    await loadRetailCatalog(),
  );
  if (!items.length) {
    return NextResponse.json({ error: "Order text does not contain any usable item" }, { status: 422 });
  }
  const sourcePayload = {
    ...previousPayload,
    source: "agent",
    locationId: body.locationId ?? null,
    contactId: body.contactId ?? null,
    conversationId: body.conversationId ?? null,
    contextUntil: body.contextUntil ?? null,
    rawOrderText: effectiveOrderText,
    sourceEventId: body.sourceEventId ?? null,
    orderAction: effectiveAction,
    orderWindowStart: retailOrderDayStart(),
  };
  // Las piezas conservan la cantidad solicitada, pero no se cobran como si
  // fueran kilos. El subtotal queda pendiente hasta registrar el peso real.
  const subtotal = items.reduce((total, item) => {
    const billableQuantity = item.actual_quantity ?? (item.unit === "kg" ? item.quantity : 0);
    return total + Math.round(billableQuantity * item.unit_price);
  }, 0);

  if (openOrder) {
    const nextStatus = ["incident", "needs_review"].includes(openOrder.status) ? "received" : openOrder.status;
    const { error: updateError } = await supabase.from("orders").update({
      source_payload: sourcePayload,
      extraction_confidence: body.confidence ?? null,
      fulfillment_type: body.delivery?.type === "recogida" ? "pickup" : "delivery",
      delivery_address: address || null,
      payment_method: paymentMethod(body.paymentMethod),
      notes: String(body.notes ?? "").trim() || null,
      subtotal,
      status: nextStatus,
    }).eq("id", openOrder.id);
    if (updateError) return NextResponse.json({ error: "Could not update order" }, { status: 500 });

    const { error: deleteError } = await supabase.from("order_items").delete().eq("order_id", openOrder.id);
    if (deleteError) return NextResponse.json({ error: "Could not replace order items" }, { status: 500 });
    const { error: itemsError } = await supabase.from("order_items").insert(items.map((item, sort_order) => ({ ...item, order_id: openOrder.id, sort_order })));
    if (itemsError) return NextResponse.json({ error: "Could not save order items" }, { status: 500 });
    const highLevelContext = { contactId: body.contactId, locationId: body.locationId, conversationId: body.conversationId };
    const [pipeline, orderFields, tag] = await Promise.all([
      syncRetailPipeline(highLevelContext, pipelineStageForRetailStatus(nextStatus), `${name} · ${openOrder.order_number}`, subtotal),
      syncHighLevelOrderFields(highLevelContext, { orderNumber: openOrder.order_number, total: subtotal }),
      classifyHighLevelContact(highLevelContext, "retail"),
    ]);
    return NextResponse.json({
      id: openOrder.id,
      order_number: openOrder.order_number,
      status: nextStatus,
      adjusted: true,
      pipeline_synced: pipeline.ok,
      pipeline_message: pipeline.ok ? undefined : pipeline.message,
      order_field_synced: orderFields.ok,
      order_field_message: orderFields.ok ? undefined : orderFields.message,
      tag_synced: tag.ok,
      tag_message: tag.ok ? undefined : tag.message,
    });
  }

  const sourceReference = body.sourceEventId ? `ghl:retail:${body.sourceEventId}` : null;
  const { data: order, error: orderError } = await supabase.from("orders").insert({
    customer_type: "retail",
    customer_id: customer.id,
    route_id: existingCustomer?.route_id ?? null,
    source: "agent",
    source_reference: sourceReference,
    source_payload: sourcePayload,
    extraction_confidence: body.confidence ?? null,
    status: "received",
    fulfillment_type: body.delivery?.type === "recogida" ? "pickup" : "delivery",
    delivery_address: address || null,
    payment_method: paymentMethod(body.paymentMethod),
    subtotal,
    notes: String(body.notes ?? "").trim() || null,
  }).select("id,order_number,status").single();
  if (orderError || !order) {
    if (orderError?.code === "23505" && sourceReference) {
      const { data: existingOrder } = await supabase
        .from("orders")
        .select("id,order_number,status")
        .eq("source", "agent")
        .eq("source_reference", sourceReference)
        .maybeSingle();
      if (existingOrder) {
        return NextResponse.json({ ...existingOrder, adjusted: false, duplicate: true });
      }
    }
    return NextResponse.json({ error: "Could not save order" }, { status: 500 });
  }
  const { error: itemsError } = await supabase.from("order_items").insert(items.map((item, sort_order) => ({ ...item, order_id: order.id, sort_order })));
  if (itemsError) {
    console.error("[retail-order] Could not save order items", {
      code: itemsError.code,
      message: itemsError.message,
      details: itemsError.details,
      hint: itemsError.hint,
      orderId: order.id,
    });
    await supabase.from("orders").delete().eq("id", order.id);
    return NextResponse.json({ error: "Could not save order items" }, { status: 500 });
  }
  const highLevelContext = { contactId: body.contactId, locationId: body.locationId, conversationId: body.conversationId };
  const [pipeline, orderFields, tag] = await Promise.all([
    syncRetailPipeline(
      highLevelContext,
      "order_placed",
      `${name} · ${order.order_number}`,
      subtotal,
    ),
    syncHighLevelOrderFields(highLevelContext, { orderNumber: order.order_number, total: subtotal }),
    classifyHighLevelContact(highLevelContext, "retail"),
  ]);
  return NextResponse.json({
    ...order,
    adjusted: false,
    duplicate: false,
    pipeline_synced: pipeline.ok,
    pipeline_message: pipeline.ok ? undefined : pipeline.message,
    order_field_synced: orderFields.ok,
    order_field_message: orderFields.ok ? undefined : orderFields.message,
    tag_synced: tag.ok,
    tag_message: tag.ok ? undefined : tag.message,
  }, { status: 201 });
}

export async function flagRetailHelpRequest(value: unknown) {
  if (!value || typeof value !== "object") return NextResponse.json({ error: "Invalid help payload" }, { status: 422 });
  const body = value as RetailHelpPayload;
  const phone = cleanPhone(body.customer?.phone);
  const contactId = String(body.contactId ?? "").trim();
  const reason = String(body.reason ?? "El cliente requiere atención humana.").trim().slice(0, 2_000);
  const rawOrderText = String(body.rawOrderText ?? "").trim().slice(0, 10_000);
  const forceRegister = body.forceRegister === true;
  const paymentProofs = normalizePaymentProofAttachments(body.attachmentUrls, body.attachmentUrl);
  if ((!phone && !contactId) || !reason) {
    return NextResponse.json({ error: "Phone or contactId and reason are required" }, { status: 422 });
  }
  if (isDirectRetailOrderPhrase(reason)) {
    return upsertRetailOrder({
      ...body,
      rawOrderText: reason,
      items: [{ rawText: reason }],
      orderAction: "new",
      notes: "Pedido recibido con descripción pendiente de precisar: carne en trocitos.",
    });
  }
  // Las solicitudes explícitas siguen entrando a ayuda. Los fallos técnicos solo
  // omiten este filtro cuando el workflow marca el respaldo como obligatorio.
  if (!forceRegister && !requiresRetailHelp(reason)) {
    return NextResponse.json({ ok: true, ignored: true, reason: "No customer clarification or advisor request was detected." });
  }

  const supabase = createAdminClient();
  const sourceReference = body.sourceEventId ? `ghl:retail-help:${body.sourceEventId}` : null;
  if (sourceReference) {
    const { data: duplicate, error: duplicateError } = await supabase
      .from("orders")
      .select("id,order_number")
      .eq("source", "agent")
      .eq("source_reference", sourceReference)
      .maybeSingle();
    if (duplicateError) return NextResponse.json({ error: "Could not verify duplicate retail help request" }, { status: 500 });
    if (duplicate) {
      const attachments = await persistPaymentProofAttachments(supabase, duplicate.id, paymentProofs);
      return NextResponse.json({ ok: true, ...duplicate, adjusted: false, duplicate: true, attachments_saved: attachments.saved, attachment_errors: attachments.failed.length });
    }
  }

  const requestedName = String(body.customer?.name ?? "Cliente WhatsApp").trim() || "Cliente WhatsApp";
  const existingCustomerId = await findCustomerId(phone, contactId);
  const identityKey = phone
    ? customerIdentityKey("retail", { name: requestedName, phone })
    : `ghl-contact:${contactId}`;
  const customerResult = existingCustomerId
    ? await supabase.from("customers").update({
        ...(phone ? { phone } : {}),
        ...(contactId ? { ghl_contact_id: contactId } : {}),
      }).eq("id", existingCustomerId).select("id,name").single()
    : await supabase.from("customers").upsert({
        customer_type: "retail",
        identity_key: identityKey,
        name: requestedName,
        phone: phone || null,
        ghl_contact_id: contactId || null,
      }, { onConflict: "customer_type,identity_key" }).select("id,name").single();
  const { data: customer, error: customerError } = customerResult;
  if (customerError || !customer) return NextResponse.json({ error: "Could not save customer" }, { status: 500 });

  const sourcePayload = {
    source: "agent",
    locationId: body.locationId ?? null,
    contactId: body.contactId ?? null,
    conversationId: body.conversationId ?? null,
    contextUntil: body.contextUntil ?? null,
    sourceEventId: body.sourceEventId ?? null,
    helpReason: reason,
    attemptedOrderText: rawOrderText || null,
    forcedFallback: forceRegister,
    errorCode: String(body.errorCode ?? "").trim() || null,
    attachmentUrls: paymentProofs.map((attachment) => attachment.url),
    helpWithoutOrder: true,
  };
  // La alerta vive en una fila independiente y sin productos. Un comprobante
  // nunca cambia el estado, las notas ni los metadatos del pedido operativo.
  const result = await supabase.from("orders").insert({
    customer_type: "retail",
    customer_id: customer.id,
    source: "agent",
    source_reference: sourceReference,
    source_payload: sourcePayload,
    status: "incident",
    fulfillment_type: "delivery",
    notes: rawOrderText ? `${reason}\n\nContenido recibido:\n${rawOrderText}`.slice(0, 10_000) : reason,
  }).select("id,order_number").single();
  if (result.error || !result.data) return NextResponse.json({ error: "Could not register help request" }, { status: 500 });

  const attachments = await persistPaymentProofAttachments(supabase, result.data.id, paymentProofs);

  const highLevelContext = { contactId: body.contactId, locationId: body.locationId, conversationId: body.conversationId };
  const [pipeline, tag] = await Promise.all([
    syncRetailPipeline(highLevelContext, "help", `${customer.name} · ${result.data.order_number}`, 0),
    classifyHighLevelContact(highLevelContext, "retail"),
  ]);
  return NextResponse.json({
    ok: true,
    id: result.data.id,
    order_number: result.data.order_number,
    adjusted: false,
    duplicate: false,
    attachments_saved: attachments.saved,
    attachment_errors: attachments.failed.length,
    pipeline_synced: pipeline.ok,
    pipeline_message: pipeline.ok ? undefined : pipeline.message,
    tag_synced: tag.ok,
    tag_message: tag.ok ? undefined : tag.message,
  }, { status: 201 });
}
