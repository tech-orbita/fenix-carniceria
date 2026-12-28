"use client";

import { useWholesaleAvailability, WholesaleNotice, type WholesaleAvailability } from "../wholesale-availability";
import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import { parseOrderTextDetailed } from "@/lib/orders/product-parser";

type Notice = { kind: "idle" | "loading" | "error" | "success"; message?: string };
type BusinessOption = { customerId: number; businessName: string };
const exampleOrder = `3 lb blanda
4 lb blanda
2 lb molida especial`;

export function WholesaleOrderForm({ initial }: { initial: WholesaleAvailability }) {
  const availability = useWholesaleAvailability(initial);
  const [receiptNotice, setReceiptNotice] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [businesses, setBusinesses] = useState<BusinessOption[]>([]);
  const [customerNotice, setCustomerNotice] = useState<Notice>({ kind: "idle" });
  const [phone, setPhone] = useState("");
  const [orderText, setOrderText] = useState("");
  const [paymentProof, setPaymentProof] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<Notice>({ kind: "idle" });
  const [receipt, setReceipt] = useState<string | null>(null);
  const [paymentProofStatus, setPaymentProofStatus] = useState<"none" | "saved" | "failed">("none");
  const [registrationRequired, setRegistrationRequired] = useState(false);
  const parsed = useMemo(() => parseOrderTextDetailed(orderText), [orderText]);

  function changePhone(value: string) {
    setPhone(value);
    setBusinessName("");
    setCustomerId(null);
    setBusinesses([]);
    setRegistrationRequired(false);
    setCustomerNotice({ kind: "idle" });
  }

  async function findBusinesses(): Promise<BusinessOption[] | null> {
    if (phone.replace(/\D/g, "").length < 8) {
      setCustomerNotice({ kind: "error", message: "Escribe un teléfono válido para buscar tu establecimiento." });
      return null;
    }
    setCustomerNotice({ kind: "loading", message: "Buscando establecimientos registrados…" });
    try {
      const response = await fetch("/api/wholesale-order/customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const result = await response.json() as { businesses?: BusinessOption[]; error?: string; registrationRequired?: boolean };
      if (!response.ok) throw new Error(result.error || "No pudimos consultar tus establecimientos.");
      const options = result.businesses ?? [];
      setBusinesses(options);
      setRegistrationRequired(result.registrationRequired === true);
      if (options.length === 1) {
        setCustomerId(options[0].customerId);
        setBusinessName(options[0].businessName);
        setCustomerNotice({ kind: "success", message: `Establecimiento encontrado: ${options[0].businessName}.` });
      } else if (options.length > 1) {
        setCustomerId(null);
        setBusinessName("");
        setCustomerNotice({ kind: "success", message: "Encontramos varios establecimientos. Elige para cuál vas a pedir." });
      } else {
        setCustomerId(null);
        setBusinessName("");
        setCustomerNotice({ kind: "error", message: "No encontramos un cliente mayorista registrado con este teléfono." });
      }
      return options;
    } catch (error) {
      setCustomerNotice({ kind: "error", message: error instanceof Error ? error.message : "No pudimos consultar tus establecimientos." });
      return null;
    }
  }

  function selectBusiness(value: string) {
    const selectedId = Number(value);
    const selected = businesses.find((business) => business.customerId === selectedId);
    setCustomerId(selected?.customerId ?? null);
    setBusinessName(selected?.businessName ?? "");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed.items.length) {
      setNotice({ kind: "error", message: "Escribe al menos un producto para poder revisar el pedido." });
      return;
    }
    if (paymentProof && paymentProof.size > 10 * 1024 * 1024) {
      setNotice({ kind: "error", message: "El comprobante no puede superar 10 MB." });
      return;
    }
    let resolvedCustomerId = customerId;
    let resolvedBusinessName = businessName;
    if (!resolvedCustomerId) {
      const options = await findBusinesses();
      if (!options?.length) return;
      if (options.length > 1) {
        setNotice({ kind: "error", message: "Elige el establecimiento antes de enviar el pedido." });
        return;
      }
      resolvedCustomerId = options[0].customerId;
      resolvedBusinessName = options[0].businessName;
    }
    setRegistrationRequired(false);
    setNotice({ kind: "loading", message: "Guardando tu pedido…" });
    try {
      const formData = new FormData();
      formData.set("idempotencyKey", idempotencyKey);
      formData.set("customerId", String(resolvedCustomerId));
      formData.set("businessName", resolvedBusinessName);
      formData.set("phone", phone);
      formData.set("orderText", orderText);
      if (paymentProof) formData.set("paymentProof", paymentProof);
      const response = await fetch("/api/wholesale-order", {
        method: "POST",
        body: formData,
      });
      const result = await response.json() as { error?: string; notice?: string; orderNumber?: string; registrationRequired?: boolean; paymentProofSaved?: boolean; warning?: string };
      setRegistrationRequired(result.registrationRequired === true);
      if (!response.ok || !result.orderNumber) throw new Error(result.error || "No pudimos guardar el pedido.");
      setReceipt(result.orderNumber);
      setReceiptNotice(result.notice ?? availability.notice);
      setPaymentProofStatus(paymentProof ? result.paymentProofSaved ? "saved" : "failed" : "none");
      setNotice({ kind: result.warning ? "error" : "success", message: result.warning || "Pedido guardado correctamente." });
    } catch (error) {
      setNotice({ kind: "error", message: error instanceof Error ? error.message : "No pudimos guardar el pedido." });
    }
  }

  function reset() {
    setOrderText(""); setPaymentProof(null); setFileInputKey((value) => value + 1); setIdempotencyKey(crypto.randomUUID()); setReceipt(null); setPaymentProofStatus("none"); setRegistrationRequired(false); setNotice({ kind: "idle" });
  }

  if (receipt) return (
    <section className="wholesale-order-card portal-receipt" role="status">
        <span className="portal-receipt-check">✓</span><p>Pedido recibido</p><h2>{receipt}</h2><strong>{businessName}</strong>
      <WholesaleNotice message={receiptNotice} />
      <ul><li>Cada línea de tu pedido se guardó por separado.</li><li>La ruta asignada al establecimiento se aplicó automáticamente.</li></ul>
      {paymentProofStatus === "saved" ? <p className="portal-notice">Comprobante de pago guardado correctamente.</p> : null}
      {paymentProofStatus === "failed" ? <p className="portal-notice is-error">El pedido fue recibido, pero el comprobante quedó pendiente de revisión.</p> : null}
      {!availability.closed && <button className="portal-primary-button" onClick={reset} type="button">Hacer otro pedido</button>}
    </section>
  );

  if (availability.closed) return (
    <section className="wholesale-order-card order-card">
      <header className="portal-single-header"><h2>Volvemos el 4 de enero</h2></header>
      <WholesaleNotice message={availability.notice} />
    </section>
  );

  return (
    <section className="wholesale-order-card order-card">
      <WholesaleNotice message={availability.notice} />
      <header className="portal-single-header"><span>Pedido mayorista</span><h2>Datos y pedido en un solo formulario</h2><p>Escribe tu teléfono y cargaremos tus establecimientos registrados. Si tienes más de uno, podrás elegir para cuál vas a pedir.</p></header>
      <form className="portal-order-form" onSubmit={submit}>
        <div className="portal-customer-fields">
          <label><span>Teléfono / WhatsApp</span><input autoComplete="tel" inputMode="tel" maxLength={30} onBlur={() => { if (phone && customerNotice.kind === "idle") void findBusinesses(); }} onChange={(event) => changePhone(event.target.value)} placeholder="Ej. 300 123 4567" required value={phone} /></label>
          {businesses.length > 1 ? <label><span>Elige el establecimiento</span><select onChange={(event) => selectBusiness(event.target.value)} required value={customerId ?? ""}><option value="">Selecciona un establecimiento</option>{businesses.map((business) => <option key={business.customerId} value={business.customerId}>{business.businessName}</option>)}</select></label>
            : <label><span>Establecimiento</span><input aria-describedby="customer-lookup-status" readOnly value={businessName} placeholder="Se cargará con tu teléfono" /></label>}
        </div>
        {customerNotice.message ? <p className={`portal-customer-notice is-${customerNotice.kind}`} id="customer-lookup-status" role={customerNotice.kind === "error" ? "alert" : "status"}>{customerNotice.message}</p> : null}
        {registrationRequired ? <p className="portal-registration-required"><Link href="/registro-mayorista">Registrarme como cliente mayorista</Link></p> : null}
        <label className="portal-free-order"><span>Escribe tu pedido</span><small>Escribe primero la cantidad y después el producto. Usa una línea nueva para cada producto. Si necesitas el mismo producto con cantidades diferentes, escríbelo nuevamente en otra línea.</small><textarea maxLength={6000} onChange={(event) => setOrderText(event.target.value)} placeholder={exampleOrder} required rows={8} value={orderText} /></label>
        <section className="portal-order-preview" aria-live="polite">
          <header><div><span>Revisión antes de enviar</span><h3>Así recibiremos tu pedido</h3></div><strong>{parsed.items.length} {parsed.items.length === 1 ? "producto" : "productos"}</strong></header>
          {parsed.items.length ? <ol>{parsed.items.map((item, index) => <li key={`${index}-${item.product_name}`}><b>{item.quantity || "Sin cantidad"}{item.quantity ? ` ${item.unit === "cantidad" ? "" : item.unit}` : ""}</b><span>{item.product_name}{item.preparation ? ` · ${item.preparation}` : ""}</span></li>)}</ol> : <p>Tu pedido aparecerá aquí organizado para que puedas revisarlo antes de enviarlo.</p>}
          {parsed.unresolved.length > 0 && <p className="portal-preview-warning">Revisa estas líneas: {parsed.unresolved.join(" · ")}</p>}
        </section>
        <div className="portal-details-grid"><label className="portal-upload portal-wide"><span>Comprobante de pago <small>opcional</small></span><input accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" key={fileInputKey} onChange={(event) => setPaymentProof(event.target.files?.[0] ?? null)} type="file" /><small>Formatos permitidos: JPG, PNG, WEBP, HEIC y PDF. Tamaño máximo: 10 MB.</small></label></div>
        {notice.message && <p className={`portal-notice is-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.message}</p>}
        <div className="portal-submit-row"><p>Antes de enviar, revisa que las cantidades y los productos estén correctos.</p><button className="portal-primary-button" disabled={notice.kind === "loading"} type="submit">{notice.kind === "loading" ? "Revisando…" : "Enviar pedido"}</button></div>
      </form>
    </section>
  );
}

