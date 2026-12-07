import assert from "node:assert/strict";
import test from "node:test";

import { normalizePaymentProofAttachments } from "../src/lib/orders/payment-proofs.ts";

test("normaliza varios comprobantes y elimina duplicados por URL", () => {
  assert.deepEqual(normalizePaymentProofAttachments([
    { url: "https://storage.googleapis.com/proof-1.jpg", messageId: "msg-1" },
    { url: "https://storage.googleapis.com/proof-2.jpg", messageId: "msg-2" },
    "https://storage.googleapis.com/proof-1.jpg",
  ]), [
    { url: "https://storage.googleapis.com/proof-1.jpg", messageId: "msg-1", mimeType: undefined },
    { url: "https://storage.googleapis.com/proof-2.jpg", messageId: "msg-2", mimeType: undefined },
  ]);
});

test("rechaza URLs inseguras y conserva el comprobante singular heredado", () => {
  assert.deepEqual(normalizePaymentProofAttachments([
    "http://storage.googleapis.com/insecure.jpg",
    "https://127.0.0.1/private.jpg",
  ], "https://files.example/legacy.pdf"), [
    { url: "https://files.example/legacy.pdf" },
  ]);
});
