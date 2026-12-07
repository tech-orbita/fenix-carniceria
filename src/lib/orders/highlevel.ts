import { parseOrderTextDetailed } from "./product-parser.ts";

export type WholesaleForm = "mayorista-cliente" | "nuevo-mayorista";

const normalize = (key: string) => key.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function mapHighLevelForm(value: unknown, form: WholesaleForm) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("El webhook debe contener un objeto JSON");
  const payload = value as Record<string, unknown>;
  const fields = new Map<string, unknown>();
  function put(key: string, value: unknown) {
    const normalized = normalize(key);
    if (!fields.has(normalized)) fields.set(normalized, value);
    if (/^contact\./i.test(key)) {
      const withoutContact = normalize(key.replace(/^contact\./i, ""));
      if (!fields.has(withoutContact)) fields.set(withoutContact, value);
    }
  }
  function collect(record: Record<string, unknown>, prefix = "", depth = 0) {
    if (depth > 5) return;
    for (const [key, value] of Object.entries(record)) {
      put(key, value);
      if (prefix) put(`${prefix}.${key}`, value);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const field = value as Record<string, unknown>;
        const name = field.key ?? field.fieldKey ?? field.name ?? field.label;
        if (typeof name === "string" && "value" in field) put(name, field.value);
        collect(field, prefix ? `${prefix}.${key}` : key, depth + 1);
      }
      if (Array.isArray(value)) for (const entry of value) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const field = entry as Record<string, unknown>;
        const name = field.key ?? field.fieldKey ?? field.name ?? field.label;
        if (typeof name === "string") put(name, field.value);
        collect(field, prefix ? `${prefix}.${key}` : key, depth + 1);
      }
    }
  }
  collect(payload);
  const get = (...keys: string[]) => {
    for (const key of keys) {
      const value = fields.get(normalize(key));
      if (typeof value === "string" && value.trim() && !value.includes("{{")) return value.trim();
      if (typeof value === "number") return String(value);
    }
    return undefined;
  };
  const getFileUrls = (...keys: string[]) => {
    const urls: string[] = [];
    const direct = get(...keys);
    if (direct) urls.push(direct);
    for (const key of keys) {
      const value = fields.get(normalize(key));
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === "string" && entry.trim()) urls.push(entry.trim());
          if (entry && typeof entry === "object" && !Array.isArray(entry)) {
            const file = entry as Record<string, unknown>;
            const url = file.url ?? file.fileUrl ?? file.file_url;
            if (typeof url === "string" && url.trim()) urls.push(url.trim());
          }
        }
      }
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const file = value as Record<string, unknown>;
        const url = file.url ?? file.fileUrl ?? file.file_url;
        if (typeof url === "string" && url.trim()) urls.push(url.trim());
      }
    }
    return [...new Set(urls)].slice(0, 10);
  };
  // Los formularios nuevos envían la persona y la empresa por separado. Se
  // conservan los alias anteriores para que los flujos históricos sigan
  // funcionando mientras todos los contactos se actualizan.
  const name = get("full_name", "Nombre Completo", "Nombre", "customer_name", "contact.name", "name") ?? [get("first_name", "contact.first_name"), get("last_name", "contact.last_name")].filter(Boolean).join(" ");
  const businessKeys = [
    "business_name", "Business_name", "Nombre del Negocio", "nombre_del_negocio",
    "Nombre del establecimiento comercial",
    "contact.nombre_del_negocio", "company_name", "contact.company_name", "companyName",
  ];
  const submittedPhone = get("phone", "Teléfono", "contact.phone");
  const submittedName = name || get("contact.name", "name");
  // Nunca descartar un envío completo por un campo vacío. Los formularios de
  // HighLevel pueden enviarse aunque un campo deje de estar marcado como
  // obligatorio; el panel debe recibirlo y permitir que Fénix lo complete.
  const business = get(...businessKeys) || submittedName || submittedPhone || "Mayorista sin identificar";
  const phone = submittedPhone || "Sin teléfono";
  const text = get("order_text", "Coloca tu Pedido", "coloca_tu_pedido", "Pedido", "pedido_mayorista") || "";
  const submission = get("submission_id", "submissionId", "event_id", "eventId", "formSubmissionId");
  const directAddress = typeof payload.address === "string" && payload.address.trim() ? payload.address.trim() : undefined;
  // `location.address` es la sede de Fénix, no la dirección del contacto. Priorizar
  // siempre los campos explícitos del contacto/formulario para no contaminar pedidos.
  const customerAddress = get(
    "customData.address",
    "customData.Dirección",
    "address1",
    "contact.address1",
    "full_address",
    "contact.full_address",
    "Dirección",
    "Ingrese la Dirección de Entrega",
    "Agrega Dirección de Entrega",
  ) ?? directAddress;
  const taxId = get("tax_id", "Nit o Cédula", "Nit", "NIT");
  const missingRegistrationFields = form === "nuevo-mayorista"
    ? [!submittedName && "nombre", !taxId && "NIT", !customerAddress && "dirección"].filter(Boolean) as string[]
    : [];
  const parsedOrder = text.trim()
    ? parseOrderTextDetailed(text)
    : {
        items: [{ product_name: "Comodín", quantity: 0, unit: "cantidad", preparation: "Pedido no especificado" }],
        unresolved: ["Pedido no especificado"],
      };
  const observations = get("observations", "Observaciones Adicionales");
  const missingOrder = text.trim() ? undefined : "El formulario llegó sin texto en Coloca tu Pedido.";
  const incompleteRegistration = missingRegistrationFields.length
    ? `Registro incompleto: falta ${missingRegistrationFields.join(", ")}.`
    : undefined;
  const clarification = parsedOrder.unresolved.length
    ? `Por aclarar en el pedido: ${parsedOrder.unresolved.join(" · ")}`
    : undefined;
  return {
    source: "form" as const,
    source_reference: submission ? `ghl:${form}:${submission}` : undefined,
    customer_type: "wholesale" as const,
    customer: {
      name: form === "nuevo-mayorista" ? submittedName || business : business,
      phone: submittedPhone ? submittedPhone.replace(/[\s()-]/g, "") : phone,
      business_name: business,
      tax_id: taxId, email: get("email", "contact.email"),
      address: customerAddress?.replace(/,\s*$/, ""),
    },
    fulfillment_type: "delivery" as const,
    notes: [observations, missingOrder, incompleteRegistration, clarification].filter(Boolean).join("\n") || undefined,
    items: parsedOrder.items,
    form_data: {
      form, order_text: text, tax_id: taxId,
      payment_proof: getFileUrls("payment_proof", "Aqui puedes subir tu comprobante de Pago")[0],
      payment_proofs: getFileUrls("payment_proof", "Aqui puedes subir tu comprobante de Pago"),
      contact_id: get("contactId", "contact_id", "contact.id"),
      location_id: get("locationId", "location_id", "location.id"),
      conversation_id: get("conversationId", "conversation_id", "conversation.id"),
      conversation_url: get("conversationUrl", "conversation_url"),
      original_payload: payload,
    },
  };
}
