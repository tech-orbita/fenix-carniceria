import { wholesaleLocalDay } from "@/lib/orders/wholesale-service-day";
import { requireViewer } from "@/lib/auth/viewer";
import { hasSupabaseEnvironment } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { loadRetailCatalog } from "@/lib/orders/retail-agent";
import { retailCatalogPrice } from "@/lib/orders/retail-normalization";
import { splitWholesaleRouteFilters, wholesaleRouteFilters } from "@/lib/orders/wholesale-routes";
import { resolveSiteUrl } from "@/lib/auth/site-url";

import "../auth.css";
import { OrdersPanel } from "./orders-panel";
import { demoOrders } from "./demo-orders";
import type { FormSubmissionAlert, Order } from "./types";

export const dynamic = "force-dynamic";

function cleanAddress(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim().replace(/,\s*$/, "") : undefined;
}

function externalUrlList(value: unknown) {
  let candidate = value;
  if (typeof candidate === "string" && candidate.trim().startsWith("[")) {
    try { candidate = JSON.parse(candidate); } catch { /* Se conserva como valor singular. */ }
  }
  const values = Array.isArray(candidate) ? candidate : [candidate];
  return [...new Set(values.flatMap((entry) => {
    if (typeof entry === "string" && entry.trim()) return [entry.trim()];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const url = record.url ?? record.fileUrl ?? record.file_url;
    return typeof url === "string" && url.trim() ? [url.trim()] : [];
  }))];
}

function helpCategory(value: unknown): Order["helpCategory"] {
  return value === "payment_proof" || value === "return_adjustment" || value === "delivery_request" || value === "order_assistance" || value === "customer_help"
    ? value
    : undefined;
}

const dashboardPageSize = 100;
export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ demo?: string; page?: string; routes?: string | string[] }> }) {
  const { demo, page: rawPage, routes: rawRoutes } = await searchParams;
  const requestedRoutes = wholesaleRouteFilters(rawRoutes);
  if (process.env.NODE_ENV !== "production" && demo === "contacto") {
    const demoRows = demoOrders().filter((order) => !requestedRoutes.length || requestedRoutes.includes(order.route));
    return <OrdersPanel initialOrders={demoRows} loadError="Vista previa local: empresa y persona de contacto separadas." serverRouteFilter={requestedRoutes} />;
  }

  if (!hasSupabaseEnvironment()) {
    return <OrdersPanel initialOrders={demoOrders()} loadError="Modo demostración: configura Supabase para usar pedidos reales." />;
  }

  const viewer = await requireViewer();
  // El selector de fechas minorista trabaja sobre el conjunto ya cargado en el
  // navegador. Cargar el historial disponible evita que un día anterior aparezca
  // vacío solo porque sus pedidos quedaron fuera de la primera página de 100.
  const defaultPage = viewer.customerType === "wholesale" ? 1 : 10;
  const page = Math.min(10, Math.max(1, Number.parseInt(rawPage ?? String(defaultPage), 10) || defaultPage));
  const requestedRows = page * dashboardPageSize;
  const supabase = await createClient();
  const canSeeWholesaleWallet = viewer.role === "admin";
  // La ruta vigente pertenece al cliente. Resolver primero sus identificadores
  // evita que la copia histórica del pedido oculte una sede ya clasificada.
  const { assigned: assignedRouteFilters, includeUnassigned } = splitWholesaleRouteFilters(requestedRoutes);
  const assignedCustomers = assignedRouteFilters.length
    ? await supabase
      .from("customers")
      .select("id,routes!inner(name)")
      .eq("customer_type", "wholesale")
      .in("routes.name", assignedRouteFilters)
    : { data: undefined, error: null };
  const unassignedCustomers = includeUnassigned
    ? await supabase
      .from("customers")
      .select("id")
      .eq("customer_type", "wholesale")
      .is("route_id", null)
    : { data: undefined, error: null };
  const routedCustomerIds = [...new Set([
    ...(assignedCustomers.data?.map((customer) => customer.id) ?? []),
    ...(unassignedCustomers.data?.map((customer) => customer.id) ?? []),
  ])];

  // RLS limita las filas al segmento del usuario; el filtro explícito lo deja claro.
  let query = supabase
    .from("orders")
    .select(`
      id,
      order_number,
      customer_type,
      source,
      status,
      fulfillment_type,
      requested_delivery_at,
      delivery_address,
      payment_method,
      payment_status,
      delivery_fee,
      adjustments,
      total,
      notes,
      deleted_at,
      received_at,
      form_name:source_payload->form_data->>form,
      form_tax_id:source_payload->form_data->>tax_id,
      form_billing:source_payload->form_data->>billing,
      form_maps_url:source_payload->form_data->>maps_url,
      form_receiver_phone:source_payload->form_data->>receiver_phone,
      form_payment_proof:source_payload->form_data->>payment_proof,
      form_payment_proofs:source_payload->form_data->payment_proofs,
      form_contact_id:source_payload->form_data->>contact_id,
      form_location_id:source_payload->form_data->>location_id,
      form_conversation_id:source_payload->form_data->>conversation_id,
      form_conversation_url:source_payload->form_data->>conversation_url,
      payload_contact_id:source_payload->>contactId,
      payload_location_id:source_payload->>locationId,
      payload_conversation_id:source_payload->>conversationId,
      payload_conversation_url:source_payload->>conversationUrl,
      help_without_order:source_payload->>helpWithoutOrder,
      help_category:source_payload->>helpCategory,
      help_reason:source_payload->>helpReason,
      help_attachment_url:source_payload->>attachmentUrl,
      help_attachment_urls:source_payload->attachmentUrls,
      test_submission:source_payload->>test_submission,
      test_customer_name:source_payload->test_customer->>name,
      test_business_name:source_payload->test_customer->>business_name,
      test_customer_phone:source_payload->test_customer->>phone,
      manual_created_by:source_payload->manual_entry->>created_by,
      customers (name, business_name, phone, address, routes (name)),
      order_route:routes(name),
      order_items (
        id,
        product_name,
        quantity,
        unit,
        actual_quantity,
        preparation,
        notes,
        unit_price,
        is_prepared
      ),
      order_attachments (id, kind)
    `)
    .order("received_at", { ascending: false })
    // Pide una fila extra para saber si existe otro lote sin ejecutar COUNT(*).
    .range(0, requestedRows);
  if (viewer.customerType) query = query.eq("customer_type", viewer.customerType);
  if (requestedRoutes.length) {
    query = routedCustomerIds.length ? query.in("customer_id", routedCustomerIds) : query.eq("customer_id", -1);
  }
  // Los operadores mayoristas no necesitan descargar ni procesar el catálogo
  // minorista antes de poder abrir su planilla.
  const retailCatalogPromise = viewer.customerType === "wholesale" ? Promise.resolve([]) : loadRetailCatalog();
  const formAlertsPromise = viewer.customerType === "retail"
    ? Promise.resolve({ data: [], error: null })
    : supabase.from("form_submissions")
      .select("id,form_type,status,integration_status,error_message,submitted_at,payload")
      // La bandeja operativa solo muestra formularios que no pudieron crear su
      // resultado. Los fallos de CRM quedan en el historial técnico: un pedido
      // ya creado no debe volver a aparecer como si faltara cargarlo.
      .in("status", ["needs_review", "failed"])
      .order("submitted_at", { ascending: false })
      .limit(50);
  const [{ data: queriedRows, error: ordersError }, retailCatalog, { data: formAlertRows, error: formAlertsError }] = await Promise.all([query, retailCatalogPromise, formAlertsPromise]);
  const hasMoreOrders = (queriedRows?.length ?? 0) > requestedRows;
  const rows = queriedRows?.slice(0, requestedRows);

  const loadOrdersError = ordersError ?? assignedCustomers.error ?? unassignedCustomers.error;
  const orders: Order[] = loadOrdersError
    ? []
    : (rows ?? []).map((row) => {
        const customer = Array.isArray(row.customers) ? row.customers[0] : row.customers;
        const route = Array.isArray(row.order_route) ? row.order_route[0] : row.order_route;
        const customerRouteRelation = customer?.routes;
        const customerRoute = Array.isArray(customerRouteRelation) ? customerRouteRelation[0] : customerRouteRelation;

        const storedItems = (row.order_items ?? []).map((item) => {
          const storedPrice = Number(item.unit_price);
          const catalogPrice = row.customer_type === "retail"
            ? retailCatalogPrice(item.product_name, item.unit, retailCatalog)
            : undefined;
          return {
            id: String(item.id),
            productName: catalogPrice?.product.name ?? item.product_name,
            quantity: Number(item.quantity),
            unit: catalogPrice?.unit ?? item.unit,
            actualQuantity: item.actual_quantity == null ? undefined : Number(item.actual_quantity),
            preparation: item.preparation ?? undefined,
            notes: item.notes ?? undefined,
            // El precio guardado conserva la cotización del pedido; el catálogo
            // vigente completa únicamente líneas que llegaron sin precio.
            unitPrice: storedPrice > 0 ? storedPrice : catalogPrice?.amount ?? 0,
            prepared: item.is_prepared === true,
          };
        });
        const items = storedItems;
        const storedAddress = cleanAddress(row.delivery_address) ?? cleanAddress(customer?.address);
        const canSeeOrderPayments = row.customer_type === "retail" || canSeeWholesaleWallet;
        const siteUrl = resolveSiteUrl({ configured: process.env.NEXT_PUBLIC_SITE_URL, vercelProductionHost: process.env.VERCEL_PROJECT_PRODUCTION_URL });
        const paymentAttachmentUrls = (row.order_attachments ?? [])
          .filter((attachment) => attachment.kind === "payment_proof")
          .map((attachment) => `${siteUrl}/api/order-attachments/${attachment.id}`);
        const formPaymentProofs = [...new Set([
          ...paymentAttachmentUrls,
          ...externalUrlList(row.form_payment_proofs),
          ...externalUrlList(row.form_payment_proof),
        ])];
        const helpAttachmentUrls = [...new Set([
          ...paymentAttachmentUrls,
          ...externalUrlList(row.help_attachment_urls),
          ...externalUrlList(row.help_attachment_url),
        ])];
        const isTest = row.test_submission === "true";
        const safeFormData = row.source === "form" ? {
          form: row.form_name ?? "Pedido mayorista",
          tax_id: row.form_tax_id ?? undefined,
          billing: row.form_billing ?? undefined,
          maps_url: row.form_maps_url ?? undefined,
          receiver_phone: row.form_receiver_phone ?? undefined,
          payment_proof: canSeeOrderPayments ? formPaymentProofs[0] : undefined,
          payment_proofs: canSeeOrderPayments ? formPaymentProofs : undefined,
          contact_id: row.form_contact_id ?? undefined,
          location_id: row.form_location_id ?? undefined,
          conversation_id: row.form_conversation_id ?? undefined,
          conversation_url: row.form_conversation_url ?? undefined,
        } : undefined;
        return {
          id: String(row.id),
          orderNumber: row.order_number,
          customerType: row.customer_type,
          customer: isTest ? row.test_customer_name ?? "Cliente de prueba" : customer?.name ?? "Cliente sin nombre",
          businessName: isTest ? row.test_business_name ?? "Prueba de formulario" : customer?.business_name ?? undefined,
          phone: isTest ? row.test_customer_phone ?? "Sin teléfono" : customer?.phone ?? "Sin teléfono",
          receivedAt: row.received_at,
          deliveryDate: row.customer_type === "wholesale" && row.requested_delivery_at
            ? wholesaleLocalDay(new Date(row.requested_delivery_at))
            : row.requested_delivery_at?.slice(0, 10) ?? "Sin fecha",
          fulfillment: row.fulfillment_type,
          address: storedAddress ?? "Sin dirección",
          // La clasificación pertenece al cliente. Usarla como fuente principal
          // evita que un pedido antiguo o sin ruta desaparezca del filtro recién asignado.
          route: customer ? customerRoute?.name ?? "Sin clasificar" : route?.name ?? "Sin clasificar",
          source: row.source,
          createdBy: row.manual_created_by ?? undefined,
          paymentMethod: canSeeOrderPayments ? row.payment_method ?? undefined : undefined,
          paymentStatus: canSeeOrderPayments ? row.payment_status : "restricted",
          deliveryFee: canSeeOrderPayments ? Number(row.delivery_fee) : 0,
          adjustments: canSeeOrderPayments ? Number(row.adjustments) : 0,
          total: canSeeOrderPayments ? Number(row.total) : 0,
          status: row.status,
          items,
          formData: safeFormData,
          highLevel: {
            contactId: row.form_contact_id ?? row.payload_contact_id ?? undefined,
            locationId: row.form_location_id ?? row.payload_location_id ?? undefined,
            conversationId: row.form_conversation_id ?? row.payload_conversation_id ?? undefined,
            conversationUrl: row.form_conversation_url ?? row.payload_conversation_url ?? undefined,
          },
          helpRequest: row.help_without_order === "true",
          helpCategory: helpCategory(row.help_category),
          helpReason: row.help_reason ?? undefined,
          helpAttachmentUrl: canSeeOrderPayments ? helpAttachmentUrls[0] : undefined,
          helpAttachmentUrls: canSeeOrderPayments ? helpAttachmentUrls : undefined,
          isTest,
          notes: row.notes ?? undefined,
          deletedAt: row.deleted_at ?? undefined,
        };
      });

  const lastShownAlertByKey = new Map<string, number>();
  const formSubmissionAlerts: FormSubmissionAlert[] = (formAlertRows ?? []).flatMap((row) => {
    const payload = row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload as Record<string, unknown> : {};
    if (typeof payload.review_resolution === "string" && payload.review_resolution.trim()) return [];
    const phone = typeof payload.phone === "string" ? payload.phone.replace(/\D/g, "") : "";
    const business = typeof payload.business_name === "string" ? payload.business_name.trim().toLocaleLowerCase("es") : "";
    const submittedAt = new Date(row.submitted_at).getTime();
    const duplicateKey = `${row.form_type}:${phone || business || row.id}:${row.error_message ?? ""}`;
    const newerAlertAt = lastShownAlertByKey.get(duplicateKey);
    if (newerAlertAt && newerAlertAt - submittedAt <= 30 * 60_000) return [];
    lastShownAlertByKey.set(duplicateKey, submittedAt);
    return [{
      id: row.id,
      formType: row.form_type,
      submittedAt: row.submitted_at,
      businessName: typeof payload.business_name === "string" ? payload.business_name : undefined,
      phone: typeof payload.phone === "string" ? payload.phone : undefined,
      errorMessage: row.error_message || "El formulario requiere revisión.",
    }];
  });

  return <OrdersPanel formAlertsError={formAlertsError ? "No se pudieron consultar las alertas de formularios." : undefined} formSubmissionAlerts={formSubmissionAlerts} hasMoreOrders={hasMoreOrders} initialOrders={orders} loadedOrderPages={page} retailCatalog={retailCatalog} serverRouteFilter={requestedRoutes} viewer={viewer} loadError={loadOrdersError ? "No se pudieron cargar los pedidos. Intenta nuevamente." : undefined} />;
}
