import { createHash } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { classifyHighLevelContact, findHighLevelConversationByPhone, reportWholesalePaymentProof, sendHighLevelMessage, syncHighLevelOrderFields, syncWholesalePipeline } from "@/lib/orders/highlevel-pipeline";
import { wholesaleClosedMessage, wholesaleWindow } from "@/lib/orders/wholesale-service-day";
import { wholesaleOrderConfirmationMessage } from "@/lib/orders/wholesale-messages";
import { parseOrderTextDetailed } from "@/lib/orders/product-parser";
import { selectedWholesaleCustomer } from "@/lib/orders/wholesale-customer-lookup";
import { maxWholesalePaymentProofBytes, type WholesalePaymentProof, validateWholesalePaymentProof, validateWholesalePortalOrder } from "@/lib/orders/wholesale-portal";
import { normalizedWholesaleBusiness, normalizedWholesalePhone } from "@/lib/orders/wholesale-routes";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const maxMultipartRequestBytes = maxWholesalePaymentProofBytes + 512 * 1024;

type AdminClient = ReturnType<typeof createAdminClient>;

const transientDatabaseCodes = new Set(["40001", "40P01", "55P03", "57014", "PGRST000", "PGRST001", "PGRST002"]);

function isTransientDatabaseError(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return transientDatabaseCodes.has(error.code ?? "") || /timeout|timed out|connection|temporar|fetch failed/i.test(error.message ?? "");
}

async function persistPortalPaymentProof(
  supabase: AdminClient,
  orderId: number,
  idempotencyKey: string,
  file: File | undefined,
  proof: WholesalePaymentProof | undefined,
) {
  if (!file || !proof) return { saved: false, error: "", storagePath: "" };
  const bytes = await file.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength !== proof.size || bytes.byteLength > maxWholesalePaymentProofBytes) {
    return { saved: false, error: "El comprobante recibido no es válido.", storagePath: "" };
  }
  const storagePath = `wholesale/${orderId}/${idempotencyKey}.${proof.extension}`;
  const { error: uploadError } = await supabase.storage
    .from("order-payment-proofs")
    .upload(storagePath, bytes, { contentType: proof.mimeType, upsert: false });
  if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) {
    return { saved: false, error: "No pudimos guardar el comprobante de pago.", storagePath: "" };
  }
  const { error: attachmentError } = await supabase.from("order_attachments").upsert({
    order_id: orderId,
    kind: "payment_proof",
    storage_path: storagePath,
    mime_type: proof.mimeType,
  }, { onConflict: "storage_path", ignoreDuplicates: true });
  if (attachmentError) {
    await supabase.storage.from("order-payment-proofs").remove([storagePath]);
    return { saved: false, error: "No pudimos vincular el comprobante con el pedido.", storagePath: "" };
  }
  return { saved: true, error: "", storagePath };
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const expectedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  try { return new URL(origin).host === expectedHost; }
  catch { return false; }
}

function requestFingerprint(request: Request, identity: string) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return createHash("sha256").update(`${ip}:${identity}`).digest("hex");
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Origen no permitido." }, { status: 403 });
  const { closed, notice } = wholesaleWindow();
  if (closed) return NextResponse.json({ error: notice }, { status: 409 });
  if (Number(request.headers.get("content-length") ?? 0) > maxMultipartRequestBytes) {
    return NextResponse.json({ error: "El formulario es demasiado grande." }, { status: 413 });
  }

  let raw: unknown;
  let paymentProofFile: File | undefined;
  try {
    if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      const form = await request.formData();
      const customerId = form.get("customerId");
      raw = {
        idempotencyKey: form.get("idempotencyKey"),
        customerId: typeof customerId === "string" && /^\d+$/.test(customerId) ? Number(customerId) : undefined,
        businessName: form.get("businessName"),
        phone: form.get("phone"),
        orderText: form.get("orderText"),
      };
      const proof = form.get("paymentProof");
      paymentProofFile = proof instanceof File ? proof : undefined;
    } else {
      raw = await request.json();
    }
  }
  catch { return NextResponse.json({ error: "No pudimos leer el formulario." }, { status: 400 }); }

  let orderInput;
  let paymentProof: WholesalePaymentProof | undefined;
  try {
    orderInput = validateWholesalePortalOrder(raw);
    paymentProof = validateWholesalePaymentProof(paymentProofFile);
  }
  catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Pedido inválido." }, { status: 422 });
  }

  const parsed = parseOrderTextDetailed(orderInput.orderText);
  if (!parsed.items.length || parsed.items.length > 50) {
    return NextResponse.json({ error: "No pudimos reconocer productos. Escribe un producto y su cantidad en cada renglón." }, { status: 422 });
  }

  const normalizedPhone = normalizedWholesalePhone(orderInput.phone);
  const normalizedBusiness = normalizedWholesaleBusiness(orderInput.businessName);
  const fingerprint = requestFingerprint(request, `${normalizedBusiness}:${normalizedPhone}`);
  const supabase = createAdminClient();
  const cutoff = new Date(Date.now() - 15 * 60_000).toISOString();
  const { count: recentAttempts, error: attemptLookupError } = await supabase
    .from("wholesale_portal_access_attempts")
    .select("id", { count: "exact", head: true })
    .eq("client_fingerprint", fingerprint)
    .gte("attempted_at", cutoff);
  if (attemptLookupError) return NextResponse.json({ error: "No pudimos validar el envío. Intenta nuevamente." }, { status: 500 });
  if ((recentAttempts ?? 0) >= 12) {
    return NextResponse.json({ error: "Demasiados intentos. Espera 15 minutos antes de volver a intentar." }, { status: 429 });
  }
  await supabase.from("wholesale_portal_access_attempts").insert({ client_fingerprint: fingerprint, succeeded: false });

  const submissionPayload = {
    business_name: orderInput.businessName,
    phone: orderInput.phone,
    order_text: orderInput.orderText,
    payment_proof: paymentProof ? { name: paymentProof.name, mime_type: paymentProof.mimeType, size: paymentProof.size } : null,
    parsed_items: parsed.items,
    unresolved: parsed.unresolved,
  };
  const { data: submission, error: submissionError } = await supabase.from("form_submissions").insert({
    form_type: "wholesale_order",
    source: "system",
    idempotency_key: orderInput.idempotencyKey,
    status: "processing",
    integration_status: "pending",
    client_fingerprint: fingerprint,
    payload: submissionPayload,
  }).select("id").single();
  if (submissionError?.code === "23505") {
    const { data: existing } = await supabase.from("form_submissions")
      .select("status,order_id")
      .eq("form_type", "wholesale_order")
      .eq("idempotency_key", orderInput.idempotencyKey)
      .maybeSingle();
    if (existing?.order_id) {
      const { data: existingOrder } = await supabase.from("orders").select("id,order_number,status").eq("id", existing.order_id).maybeSingle();
      if (existingOrder) {
        const proofResult = await persistPortalPaymentProof(supabase, existingOrder.id, orderInput.idempotencyKey, paymentProofFile, paymentProof);
        if (proofResult.error) {
          await Promise.all([
            supabase.from("orders").update({ status: "needs_review" }).eq("id", existingOrder.id),
            supabase.from("form_submissions").update({ status: "needs_review", error_message: proofResult.error }).eq("idempotency_key", orderInput.idempotencyKey),
          ]);
        }
        return NextResponse.json({
          ok: true,
          duplicate: true,
          orderNumber: existingOrder.order_number,
          status: existingOrder.status,
          paymentProofSaved: proofResult.saved,
          warning: proofResult.error || undefined,
        });
      }
    }
    return NextResponse.json({ error: "Este envío todavía se está procesando. Espera unos segundos antes de intentar nuevamente." }, { status: 409 });
  }
  if (submissionError || !submission) return NextResponse.json({ error: "No pudimos registrar la recepción del formulario." }, { status: 500 });

  const { data: aliases, error: aliasError } = await supabase.from("wholesale_customer_phone_aliases")
    .select("customer_id,phone")
    .eq("normalized_phone", normalizedPhone);
  const candidateIds = [...new Set((aliases ?? []).map((alias) => alias.customer_id))];
  const { data: candidates, error: customerError } = candidateIds.length
    ? await supabase.from("customers")
    .select("id,name,business_name,phone,tax_id,address,route_id,ghl_contact_id")
    .eq("customer_type", "wholesale")
    .eq("is_active", true)
    .in("id", candidateIds)
    : { data: [], error: null };
  if (aliasError || customerError) {
    await supabase.from("form_submissions").update({ status: "failed", error_message: "No se pudo consultar el registro de clientes.", completed_at: new Date().toISOString() }).eq("id", submission.id);
    return NextResponse.json({ error: "No pudimos verificar tu registro. Intenta nuevamente." }, { status: 500 });
  }
  const portalCandidates = (candidates ?? []).filter((candidate) => (
    normalizedWholesaleBusiness(candidate.business_name || candidate.name) !== "cliente whatsapp"
  ));
  const customer = selectedWholesaleCustomer(portalCandidates.map((candidate) => ({
    ...candidate,
    phone_aliases: (aliases ?? []).filter((alias) => alias.customer_id === candidate.id).map((alias) => alias.phone),
  })), {
    phone: orderInput.phone,
    customerId: orderInput.customerId,
    businessName: orderInput.businessName,
  });
  if (!customer) {
    await supabase.from("form_submissions").update({
      status: "needs_review",
      integration_status: "not_required",
      error_message: "Cliente mayorista no registrado o establecimiento no seleccionado.",
      completed_at: new Date().toISOString(),
      // El cliente recibe la instrucción de registrarse. Se conserva en el
      // historial, pero no se envía a la bandeja operativa como pedido fallido.
      payload: {
        ...submissionPayload,
        review_resolution: "registration_required",
        review_resolved_at: new Date().toISOString(),
      },
    }).eq("id", submission.id);
    return NextResponse.json({
      error: "No pudimos confirmar el establecimiento para ese teléfono. Comprueba el número o regístrate antes de enviar el pedido.",
      registrationRequired: true,
      registrationUrl: "/registro-mayorista",
    }, { status: 404 });
  }

  // HighLevel conserva un único contacto cuando una persona administra varios
  // establecimientos con el mismo teléfono. La base local mantiene cada sede
  // por separado y reutiliza el contacto ya asociado para sus integraciones.
  let highLevelContactId = customer.ghl_contact_id
    ?? portalCandidates.find((candidate) => candidate.id !== customer.id && candidate.ghl_contact_id)?.ghl_contact_id
    ?? null;
  if (!highLevelContactId) {
    const lookup = await findHighLevelConversationByPhone(orderInput.phone);
    if (lookup.ok && lookup.context?.contactId) {
      highLevelContactId = lookup.context.contactId;
    }
  }

  const needsReview = parsed.unresolved.length > 0 || parsed.items.some((item) => item.quantity <= 0);
  const sourcePayload = {
    source: "system-form",
    form_data: {
      form: "pedido-mayorista-sistema",
      order_text: orderInput.orderText,
      tax_id: customer.tax_id,
      contact_id: highLevelContactId,
      original_payload: {
        submission_id: submission.id,
        business_name: orderInput.businessName,
        phone: orderInput.phone,
        payment_proof: paymentProof ? { name: paymentProof.name, mime_type: paymentProof.mimeType, size: paymentProof.size } : null,
        unresolved: parsed.unresolved,
      },
    },
  };
  const sourceReference = `system:wholesale-order:${orderInput.idempotencyKey}`;
  const createOrderArguments = {
    p_submission_id: submission.id,
    p_customer_id: customer.id,
    p_source_reference: sourceReference,
    p_source_payload: sourcePayload,
    p_status: needsReview ? "needs_review" : "received",
    p_notes: null,
    p_items: parsed.items,
  };
  let { data: createdRows, error: orderError } = await supabase.rpc("create_wholesale_form_order", createOrderArguments);
  let created = Array.isArray(createdRows) ? createdRows[0] : createdRows;

  // Si la respuesta se perdió después del commit, recuperar el pedido por su
  // referencia única evita informar un fallo y evita crear un duplicado.
  if (!created && orderError) {
    const { data: committedOrder } = await supabase
      .from("orders")
      .select("id,order_number,status")
      .eq("source", "form")
      .eq("source_reference", sourceReference)
      .maybeSingle();
    if (committedOrder) {
      created = { order_id: committedOrder.id, order_number: committedOrder.order_number, order_status: committedOrder.status };
      orderError = null;
    }
  }

  // Una serialización, bloqueo o desconexión temporal puede resolverse en un
  // segundo intento. La referencia única hace que este reintento sea seguro.
  if (!created && isTransientDatabaseError(orderError)) {
    const retried = await supabase.rpc("create_wholesale_form_order", createOrderArguments);
    createdRows = retried.data;
    orderError = retried.error;
    created = Array.isArray(createdRows) ? createdRows[0] : createdRows;
    if (!created) {
      const { data: committedOrder } = await supabase
        .from("orders")
        .select("id,order_number,status")
        .eq("source", "form")
        .eq("source_reference", sourceReference)
        .maybeSingle();
      if (committedOrder) {
        created = { order_id: committedOrder.id, order_number: committedOrder.order_number, order_status: committedOrder.status };
        orderError = null;
      }
    }
  }
  if (orderError || !created) {
    if (orderError?.code === "PW001") {
      await supabase.from("form_submissions").update({
        status: "failed", integration_status: "not_required", error_message: wholesaleClosedMessage,
        completed_at: new Date().toISOString(),
        payload: { ...submissionPayload, review_resolution: "vacation" },
      }).eq("id", submission.id);
      return NextResponse.json({ error: wholesaleClosedMessage }, { status: 409 });
    }
    const diagnostic = orderError?.message?.trim();
    await supabase.from("form_submissions").update({
      status: "failed",
      error_message: diagnostic ? `No se pudo crear el pedido: ${diagnostic}`.slice(0, 1_000) : "No se pudo crear el pedido.",
      completed_at: new Date().toISOString(),
    }).eq("id", submission.id);
    console.error("[wholesale-order-form] Could not create order", { code: orderError?.code, message: orderError?.message, submissionId: submission.id });
    return NextResponse.json({ error: "Recibimos el formulario, pero no pudimos crear el pedido. El equipo podrá revisarlo; no lo envíes repetidamente." }, { status: 500 });
  }

  const proofResult = await persistPortalPaymentProof(
    supabase,
    Number(created.order_id),
    orderInput.idempotencyKey,
    paymentProofFile,
    paymentProof,
  );
  if (proofResult.error) {
    await Promise.all([
      supabase.from("orders").update({ status: "needs_review" }).eq("id", created.order_id),
      supabase.from("form_submissions").update({ status: "needs_review", error_message: proofResult.error }).eq("id", submission.id),
    ]);
  }

  let paymentProofUrl = "";
  let paymentProofIntegrationError = "";
  if (proofResult.storagePath) {
    const { data: signedProof, error: signedProofError } = await supabase.storage
      .from("order-payment-proofs")
      .createSignedUrl(proofResult.storagePath, 60 * 60);
    paymentProofUrl = signedProof?.signedUrl ?? "";
    if (signedProofError || !paymentProofUrl) {
      paymentProofIntegrationError = "No pudimos preparar el comprobante para enviarlo al grupo de pagos.";
    }
  }

  await supabase.from("wholesale_portal_access_attempts").update({ succeeded: true }).eq("client_fingerprint", fingerprint).eq("succeeded", false);
  const context = { contactId: highLevelContactId ?? undefined };
  const [pipeline, fields, classification, confirmation, paymentProofReport] = await Promise.all([
    syncWholesalePipeline(context, "order_placed", `${customer.name} · ${created.order_number}`, 0),
    syncHighLevelOrderFields(context, { orderNumber: created.order_number, total: 0 }),
    classifyHighLevelContact(context, "wholesale"),
    sendHighLevelMessage(context, wholesaleOrderConfirmationMessage({ customer: customer.name, orderNumber: created.order_number }, notice)),
    paymentProofUrl
      ? reportWholesalePaymentProof(context, paymentProofUrl)
      : Promise.resolve({ ok: !paymentProofIntegrationError, skipped: !paymentProofIntegrationError, message: paymentProofIntegrationError }),
  ]);
  const integrations = [pipeline, fields, classification, confirmation, paymentProofReport];
  const integrationOk = integrations.every((result) => result.ok || ("skipped" in result && result.skipped));
  const integrationErrors = integrations
    .filter((result) => !result.ok && !("skipped" in result && result.skipped))
    .map((result) => "message" in result ? result.message : "Integración pendiente")
    .filter(Boolean);
  const integrationErrorText = integrationErrors.join(" · ").slice(0, 1_000);
  const combinedErrors = [proofResult.error, integrationErrorText]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 1_000);
  await Promise.all([
    supabase.from("form_submissions").update({
      integration_status: integrationOk ? "sent" : "failed",
      error_message: combinedErrors || null,
    }).eq("id", submission.id),
    supabase.from("integration_outbox").update({
      status: integrationOk ? "sent" : "failed",
      attempts: 1,
      sent_at: integrationOk ? new Date().toISOString() : null,
      last_error: integrationErrorText || null,
      next_attempt_at: integrationOk ? new Date().toISOString() : new Date(Date.now() + 5 * 60_000).toISOString(),
    }).eq("event_type", "wholesale.order.created").eq("aggregate_id", String(created.order_id)),
  ]);

  return NextResponse.json({
    ok: true,
    notice,
    orderNumber: created.order_number,
    status: proofResult.error ? "needs_review" : created.order_status,
    needsReview: needsReview || Boolean(proofResult.error),
    integrationsPending: !integrationOk,
    paymentProofSaved: proofResult.saved,
    warning: proofResult.error || undefined,
  }, { status: 201 });
}
