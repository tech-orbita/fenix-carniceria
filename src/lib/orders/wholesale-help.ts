import { timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { findHighLevelHelpContext, syncWholesalePipeline } from "@/lib/orders/highlevel-pipeline";
import { normalizeWholesaleHelpPayload } from "@/lib/orders/wholesale-help-payload";
import { customerIdentityKey, normalizedWholesalePhone } from "@/lib/orders/wholesale-routes";
import { createAdminClient } from "@/lib/supabase/admin";

export function authorizedWholesaleHelp(request: NextRequest) {
  const configured = process.env.WHOLESALE_ORDERS_INGEST_SECRET || process.env.ORDERS_INGEST_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const left = Buffer.from(configured);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

const genericHelpReason = "El cliente mayorista requiere atención humana.";

function helpCategory(reason: string, attachmentType?: string) {
  if (/devolu|calidad|descuent|ajuste|reclam|queja/i.test(reason)) return "return_adjustment";
  if (/horario|\bhora\b|entreg|despach|enviar|env[ií]o/i.test(reason)) return "delivery_request";
  if (/comprobante|soporte|recibo|pago|transfer|transacci[oó]n|saldo/i.test(reason) || attachmentType?.startsWith("image/")) return "payment_proof";
  if (/pedido|formulario|enlace/i.test(reason)) return "order_assistance";
  return "customer_help";
}

export async function flagWholesaleHelpRequest(value: unknown) {
  const normalized = normalizeWholesaleHelpPayload(value);
  if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 422 });
  const body = normalized.data;
  const liveContext = await findHighLevelHelpContext({ contactId: body.contactId, phone: body.customer.phone });
  const customerName = body.customer.name === "Cliente WhatsApp"
    ? liveContext.customerName ?? body.customer.name
    : body.customer.name;
  const reason = body.reason === genericHelpReason ? liveContext.reason ?? body.reason : body.reason;
  const attachmentUrl = body.attachmentUrl ?? liveContext.attachmentUrl;
  const attachmentType = body.attachmentType ?? liveContext.attachmentType;
  const supabase = createAdminClient();
  const sourceReference = body.sourceEventId ? `ghl:wholesale-help:${body.sourceEventId}` : null;
  const identityKey = customerIdentityKey("wholesale", {
    businessName: body.customer.businessName,
    name: customerName,
    phone: body.customer.phone,
  });

  if (sourceReference) {
    const { data: duplicate, error: duplicateError } = await supabase
      .from("orders")
      .select("id,order_number")
      .eq("source", "agent")
      .eq("source_reference", sourceReference)
      .maybeSingle();
    if (duplicateError) return NextResponse.json({ error: "Could not verify duplicate wholesale help request" }, { status: 500 });
    if (duplicate) return NextResponse.json({ ok: true, ...duplicate, adjusted: false, duplicate: true });
  }

  const normalizedPhone = normalizedWholesalePhone(body.customer.phone);
  const resolvedContactId = body.contactId ?? liveContext.contactId;
  const { data: contactCustomer, error: contactLookupError } = resolvedContactId
    ? await supabase.from("customers").select("id,name,business_name,address,neighborhood,city,route_id,ghl_contact_id,identity_key").eq("customer_type", "wholesale").eq("ghl_contact_id", resolvedContactId).maybeSingle()
    : { data: null, error: null };
  if (contactLookupError) return NextResponse.json({ error: "Could not find wholesale CRM contact" }, { status: 500 });
  const { data: aliases, error: aliasError } = normalizedPhone
    ? await supabase.from("wholesale_customer_phone_aliases").select("customer_id").eq("normalized_phone", normalizedPhone)
    : { data: [], error: null };
  if (aliasError) return NextResponse.json({ error: "Could not find wholesale customer phone" }, { status: 500 });
  const aliasCustomerIds = [...new Set((aliases ?? []).map((alias) => alias.customer_id))];
  const { data: phoneCustomers, error: phoneLookupError } = aliasCustomerIds.length
    ? await supabase.from("customers").select("id,name,business_name,address,neighborhood,city,route_id,ghl_contact_id,identity_key").eq("customer_type", "wholesale").in("id", aliasCustomerIds)
    : { data: [], error: null };
  if (phoneLookupError) return NextResponse.json({ error: "Could not find wholesale customer phone" }, { status: 500 });
  const preferredPhoneCustomer = (phoneCustomers ?? []).find((candidate) => candidate.ghl_contact_id === (body.contactId ?? liveContext.contactId))
    ?? (phoneCustomers ?? []).find((candidate) => candidate.name !== "Cliente WhatsApp" && Boolean(candidate.business_name))
    ?? (phoneCustomers ?? [])[0];

  const { data: identityCustomer, error: lookupError } = await supabase
    .from("customers")
    .select("id,name,business_name,address,neighborhood,city,route_id,ghl_contact_id,identity_key")
    .eq("customer_type", "wholesale")
    .eq("identity_key", identityKey)
    .maybeSingle();
  if (lookupError) return NextResponse.json({ error: "Could not find wholesale customer" }, { status: 500 });
  const existingCustomer = contactCustomer ?? preferredPhoneCustomer ?? identityCustomer;

  const customerValues = {
    name: customerName === "Cliente WhatsApp" && existingCustomer ? existingCustomer.name : customerName,
    business_name: body.customer.businessName ?? liveContext.businessName ?? existingCustomer?.business_name ?? null,
    address: body.customer.address ?? existingCustomer?.address ?? null,
    neighborhood: body.customer.neighborhood ?? existingCustomer?.neighborhood ?? null,
    city: body.customer.city ?? existingCustomer?.city ?? "Barranquilla",
    ghl_contact_id: resolvedContactId ?? existingCustomer?.ghl_contact_id ?? null,
  };
  const customerResult = existingCustomer
    ? await supabase.from("customers").update(customerValues).eq("id", existingCustomer.id).select("id,name,business_name,address,route_id").single()
    : await supabase.from("customers").insert({ customer_type: "wholesale", identity_key: identityKey, phone: body.customer.phone, ...customerValues }).select("id,name,business_name,address,route_id").single();
  if (customerResult.error || !customerResult.data) return NextResponse.json({ error: "Could not save wholesale customer" }, { status: 500 });
  const customer = customerResult.data;

  const sourcePayload = {
    source: "agent",
    locationId: body.locationId ?? liveContext.locationId ?? null,
    contactId: body.contactId ?? liveContext.contactId ?? null,
    conversationId: body.conversationId ?? liveContext.conversationId ?? null,
    conversationUrl: body.conversationUrl ?? null,
    sourceEventId: body.sourceEventId ?? null,
    helpReason: reason,
    helpCategory: helpCategory(reason, attachmentType),
    attachmentUrl: attachmentUrl ?? null,
    attachmentType: attachmentType ?? null,
    helpWithoutForm: true,
  };
  // La solicitud de ayuda siempre vive en una fila independiente y sin
  // productos. Así aparece en la bandeja Requiere ayuda aunque el cliente ya
  // tenga un pedido operativo, y ese pedido permanece intacto en Pedidos.
  const result = await supabase.from("orders").insert({
    customer_type: "wholesale",
    customer_id: customer.id,
    route_id: customer.route_id,
    source: "agent",
    source_reference: sourceReference,
    source_payload: sourcePayload,
    status: "incident",
    fulfillment_type: "delivery",
    delivery_address: customer.address,
    notes: reason,
  }).select("id,order_number,total").single();
  if (result.error || !result.data) return NextResponse.json({ error: "Could not register wholesale help request" }, { status: 500 });

  const pipeline = await syncWholesalePipeline(
    {
      contactId: typeof sourcePayload.contactId === "string" ? sourcePayload.contactId : undefined,
      locationId: typeof sourcePayload.locationId === "string" ? sourcePayload.locationId : undefined,
      conversationId: typeof sourcePayload.conversationId === "string" ? sourcePayload.conversationId : undefined,
    },
    "help",
    `${customer.name} · ${result.data.order_number}`,
    Number(result.data.total ?? 0),
  );
  return NextResponse.json({
    ok: true,
    id: result.data.id,
    order_number: result.data.order_number,
    adjusted: false,
    duplicate: false,
    pipeline_synced: pipeline.ok,
    pipeline_message: pipeline.ok ? undefined : pipeline.message,
  }, { status: 201 });
}
