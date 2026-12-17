export type WholesalePortalOrder = {
  idempotencyKey: string;
  customerId?: number;
  businessName: string;
  phone: string;
  orderText: string;
};

export type WholesalePaymentProof = {
  name: string;
  mimeType: string;
  size: number;
  extension: string;
};

export const maxWholesalePaymentProofBytes = 10 * 1024 * 1024;

const proofMimeByExtension: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
};

const proofExtensionByMime: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

export function validateWholesalePortalOrder(value: unknown): WholesalePortalOrder {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("No pudimos leer el pedido.");
  const record = value as Record<string, unknown>;
  const idempotencyKey = cleanText(record.idempotencyKey, 60);
  const customerId = typeof record.customerId === "number" && Number.isSafeInteger(record.customerId) && record.customerId > 0 ? record.customerId : undefined;
  const businessName = cleanText(record.businessName, 160);
  const phone = cleanText(record.phone, 30);
  const orderText = cleanText(record.orderText, 6_000);
  if (!uuidPattern.test(idempotencyKey)) throw new Error("El identificador del envío no es válido.");
  if (!businessName) throw new Error("Escribe el nombre del establecimiento.");
  const phoneDigits = phone.replace(/\D/g, "");
  if (phoneDigits.length < 8 || phoneDigits.length > 15) throw new Error("Escribe un teléfono válido.");
  if (!orderText) throw new Error("Escribe al menos un producto.");
  return { idempotencyKey, customerId, businessName, phone, orderText };
}

export function validateWholesalePaymentProof(value: unknown): WholesalePaymentProof | undefined {
  if (!value || typeof value !== "object") return undefined;
  const file = value as { name?: unknown; type?: unknown; size?: unknown };
  const name = cleanText(file.name, 240);
  const size = typeof file.size === "number" && Number.isSafeInteger(file.size) ? file.size : -1;
  if (!name && size === 0) return undefined;
  if (!name || size <= 0) throw new Error("Selecciona un comprobante válido.");
  if (size > maxWholesalePaymentProofBytes) throw new Error("El comprobante no puede superar 10 MB.");
  const submittedMime = cleanText(file.type, 100).toLowerCase();
  const submittedExtension = name.split(".").pop()?.toLowerCase() ?? "";
  const mimeType = proofExtensionByMime[submittedMime] ? submittedMime : proofMimeByExtension[submittedExtension];
  if (!mimeType) throw new Error("El comprobante debe ser una imagen JPG, PNG, WEBP, HEIC o un PDF.");
  return { name, mimeType, size, extension: proofExtensionByMime[mimeType] };
}


