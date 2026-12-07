import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

export type PaymentProofAttachment = {
  url: string;
  messageId?: string;
  mimeType?: string;
};

const maxProofs = 10;
const maxProofBytes = 10 * 1024 * 1024;
const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"]);

function safeRemoteUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || host === "localhost" || host.endsWith(".local")) return undefined;
    if (/^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function normalizePaymentProofAttachments(value: unknown, legacyUrl?: unknown): PaymentProofAttachment[] {
  const candidates = Array.isArray(value) ? value : [];
  const normalized = [...candidates, legacyUrl].flatMap<PaymentProofAttachment>((entry) => {
    if (typeof entry === "string") {
      const url = safeRemoteUrl(entry);
      return url ? [{ url }] : [];
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const url = safeRemoteUrl(record.url ?? record.fileUrl ?? record.file_url);
    if (!url) return [];
    const messageId = typeof record.messageId === "string" && record.messageId.trim() ? record.messageId.trim().slice(0, 200) : undefined;
    const mimeType = typeof record.mimeType === "string" && record.mimeType.trim() ? record.mimeType.trim().toLowerCase().slice(0, 100) : undefined;
    return [{ url, messageId, mimeType }];
  });
  const unique = new Map<string, PaymentProofAttachment>();
  for (const attachment of normalized) if (!unique.has(attachment.url)) unique.set(attachment.url, attachment);
  return [...unique.values()].slice(0, maxProofs);
}

function extensionForMime(mimeType: string) {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/heic") return "heic";
  if (mimeType === "image/heif") return "heif";
  return "jpg";
}

export async function persistPaymentProofAttachments(
  supabase: SupabaseClient,
  orderId: number,
  attachments: PaymentProofAttachment[],
) {
  const saved: Array<{ storage_path: string; mime_type: string }> = [];
  const failed: Array<{ url: string; reason: string }> = [];

  for (const attachment of attachments) {
    try {
      const response = await fetch(attachment.url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
      const finalUrl = safeRemoteUrl(response.url);
      if (!response.ok || !finalUrl) throw new Error(`download_${response.status || "failed"}`);
      const contentType = String(response.headers.get("content-type") || attachment.mimeType || "").split(";")[0].trim().toLowerCase();
      if (!allowedMimeTypes.has(contentType)) throw new Error("unsupported_file_type");
      const contentLength = Number(response.headers.get("content-length") || 0);
      if (contentLength > maxProofBytes) throw new Error("file_too_large");
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > maxProofBytes) throw new Error("file_too_large");
      const fingerprint = createHash("sha256").update(`${attachment.messageId || ""}|${attachment.url}`).digest("hex");
      const storagePath = `retail/${orderId}/${fingerprint}.${extensionForMime(contentType)}`;
      const { error: uploadError } = await supabase.storage
        .from("order-payment-proofs")
        .upload(storagePath, bytes, { contentType, upsert: false });
      if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) throw uploadError;
      saved.push({ storage_path: storagePath, mime_type: contentType });
    } catch (error) {
      failed.push({ url: attachment.url, reason: error instanceof Error ? error.message : "upload_failed" });
    }
  }

  if (saved.length) {
    const { error } = await supabase.from("order_attachments").upsert(
      saved.map((attachment) => ({ order_id: orderId, kind: "payment_proof", ...attachment })),
      { onConflict: "storage_path", ignoreDuplicates: true },
    );
    if (error) return { saved: 0, failed: [...failed, ...attachments.map((attachment) => ({ url: attachment.url, reason: "database_insert_failed" }))] };
  }
  return { saved: saved.length, failed };
}
