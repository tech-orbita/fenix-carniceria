"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { retailBillMessage, retailItemHasPendingPrice, retailItemHasPendingWeight, retailItemQuantity, retailLineSubtotal, retailOrderHasPendingValues, retailOrderSubtotal } from "@/lib/orders/retail-bill";
import { formatRetailNumberInput, parseRetailNumberInput } from "@/lib/orders/retail-edit";
import { retailDeliveryDay } from "@/lib/orders/retail-order-window";
import { retailCatalogPrice } from "@/lib/orders/retail-normalization";
import type { RetailCatalogProduct } from "@/lib/orders/retail-normalization";

import { addDays, bogotaDay, dateTime, dayLabel, Icon, isPaid, money, phaseForStatus, phaseLabels, phaseOrder } from "./panel-shared";
import type { OperationalPhase } from "./panel-shared";
import type { Order } from "./types";

export type EditableOrderDetails = Pick<Order, "customer" | "phone" | "address"> & {
  notes: string;
  paymentMethod: "" | "cash" | "transfer" | "credit" | "other";
  deliveryFee: number;
  items: Array<{
    id: string;
    productName: string;
    quantity: number;
    unit: string;
    unitPrice: number;
    preparation: string;
  }>;
};

type PaymentFilter = "all" | "paid" | "pending";
type RangePreset = "today" | "tomorrow" | "yesterday" | "week" | "month" | "custom";
type RetailView = OperationalPhase | "all";
type DateRange = { from: string; to: string };
export type ManualRetailOrderInput = {
  customerName: string;
  phone: string;
  address: string;
  fulfillment: "delivery" | "pickup";
  paymentMethod: "" | "cash" | "transfer" | "credit" | "other";
  orderText: string;
  notes: string;
};
type ManualRetailOrderResult = { ok: boolean; message: string; orderId?: string; createdOrder?: Order };

const LOGO_SRC = "/logo-fenix.png";
const quantityFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 });
const rangeLabels: Record<RangePreset, string> = { yesterday: "Ayer", today: "Hoy", tomorrow: "Mañana", week: "Últimos 7 días", month: "Este mes", custom: "Elegir fechas" };
const phaseHints: Record<OperationalPhase, string> = {
  new: "Recién ingresados",
  preparing: "En alistamiento",
  dispatched: "Ya salieron",
  help: "Necesitan atención",
};
const paymentFilterLabels: Record<PaymentFilter, string> = { all: "Todos", paid: "Pagados", pending: "Por cobrar" };
const paymentMethodLabels: Record<string, string> = { cash: "Efectivo", transfer: "Transferencia", credit: "Crédito", other: "Otro" };

function receivedDay(order: Order) {
  return retailDeliveryDay(order.receivedAt, order.deliveryDate);
}

function presetRange(preset: RangePreset, today: string, custom: DateRange): DateRange {
  if (preset === "today") return { from: today, to: today };
  if (preset === "tomorrow") return { from: addDays(today, 1), to: addDays(today, 1) };
  if (preset === "yesterday") return { from: addDays(today, -1), to: addDays(today, -1) };
  if (preset === "week") return { from: addDays(today, -6), to: today };
  if (preset === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
}

function formatDay(day: string) {
  return dayLabel.format(new Date(`${day}T12:00:00Z`));
}

function rangeTitle(range: DateRange) {
  return range.from === range.to ? formatDay(range.from) : `${formatDay(range.from)} – ${formatDay(range.to)}`;
}

function paymentMethodLabel(order: Order) {
  return order.paymentMethod ? paymentMethodLabels[order.paymentMethod] ?? order.paymentMethod : "Por definir";
}

function orderNoteSections(value: string) {
  const parts = value.split(/\s*·\s*/).map((part) => part.trim()).filter(Boolean);
  const pendingData = parts
    .filter((part) => /^Datos pendientes:/i.test(part))
    .map((part) => part.replace(/^Datos pendientes:\s*/i, ""))
    .filter(Boolean)
    .join(", ");
  const customerNotes = parts.filter((part) => !/^Datos pendientes:/i.test(part)).join(" · ");
  return { customerNotes, pendingData };
}

function orderSourceLabel(order: Order) {
  if (order.source === "agent") return "Agente IA";
  if (order.source === "manual") return order.createdBy ? `Manual · ${order.createdBy}` : "Manual";
  return "Formulario";
}

function itemQuantity(item: Order["items"][number]) {
  return retailItemQuantity(item);
}

function pendingWeight(item: Order["items"][number]) {
  return retailItemHasPendingWeight(item);
}

function itemUnit(item: Order["items"][number]) {
  return item.unit === "und" ? "und" : "kg";
}

function itemsSubtotal(order: Order) {
  return retailOrderSubtotal(order.items);
}

function hasPendingValues(order: Order) {
  return retailOrderHasPendingValues(order.items);
}

function retailTotal(order: Order) {
  return itemsSubtotal(order) + order.deliveryFee + order.adjustments;
}

function isQuote(order: Order) {
  return Boolean(order.formData) && order.items.length === 0;
}

function isHelpRequest(order: Order) {
  // Una solicitud inicial puede convertirse después en un pedido real. En ese
  // caso la marca histórica de ayuda no debe ocultar editar, imprimir, cobrar
  // ni las etapas operativas del pedido.
  return order.items.length === 0 && (order.helpRequest === true || ["incident", "needs_review"].includes(order.status));
}

function helpNoteSections(value: string) {
  const cleaned = value.replace(/^El cliente solicita atención humana:\s*/i, "").trim();
  const parts = cleaned.split(/\s*(CLIENTE:|FÉNIX J\.A\.:)\s*/i);
  const messages: Array<{ speaker: "Cliente" | "Fénix J.A."; text: string }> = [];
  for (let index = 1; index < parts.length; index += 2) {
    const speaker = /^cliente/i.test(parts[index]) ? "Cliente" : "Fénix J.A.";
    const text = (parts[index + 1] ?? "").trim();
    if (!text || /^(?:Employee action log created|Opportunity (?:updated|status changed))$/i.test(text)) continue;
    messages.push({ speaker, text });
  }
  const customerMessages = messages.filter((message) => message.speaker === "Cliente");
  const relevantCustomer = customerMessages.filter((message) => !/^(?:>IMAGE<|\[IMAGEN ADJUNTA\]|Sticker|Hola)$/i.test(message.text));
  const order = relevantCustomer.find((message) => /\b\d+(?:[.,]\d+)?\s*(?:kg|kgs|kilo|kilos|lb|lbs|libra|libras)\b/i.test(message.text));
  const contact = relevantCustomer.find((message) => /\b\d{7,}\b/.test(message.text.replace(/\s/g, "")) && /(?:car|calle|cra|carrera|cll|direcci[oó]n|barrio)/i.test(message.text));
  const latest = relevantCustomer.at(-1)?.text || cleaned || "El cliente requiere atención humana.";
  return { latest, order: order?.text, contact: contact?.text, messages: messages.slice(-6) };
}

function HelpNotes({ notes }: { notes: string }) {
  const summary = helpNoteSections(notes);
  return <section className="rt-help-summary">
    <div><strong>Motivo de la ayuda</strong><p>{summary.latest}</p></div>
    {summary.order && summary.order !== summary.latest ? <div><strong>Pedido mencionado</strong><p>{summary.order}</p></div> : null}
    {summary.contact && summary.contact !== summary.latest ? <div><strong>Datos compartidos</strong><p>{summary.contact}</p></div> : null}
    {summary.messages.length ? <details><summary>Ver conversación reciente</summary><ol>{summary.messages.map((message, index) => <li key={`${message.speaker}-${index}`}><b>{message.speaker}</b><span>{message.text}</span></li>)}</ol></details> : null}
    <details><summary>Ver texto original completo</summary><p className="rt-help-raw">{notes}</p></details>
  </section>;
}

function initials(name: string) {
  return name.split(/\s+/).filter((part) => /^\p{L}/u.test(part)).map((part) => part[0]).slice(0, 2).join("").toLocaleUpperCase("es");
}

async function downloadRetailOrders(orders: Order[], range: DateRange) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Pedidos minoristas");
  const currency = '"$"#,##0';
  worksheet.columns = [
    { header: "Pedido", key: "orderNumber", width: 14 },
    { header: "Fecha", key: "receivedAt", width: 20 },
    { header: "Cliente", key: "customer", width: 26 },
    { header: "Teléfono", key: "phone", width: 16 },
    { header: "Dirección", key: "address", width: 36 },
    { header: "Entrega", key: "fulfillment", width: 14 },
    { header: "Estado", key: "phase", width: 16 },
    { header: "Pago", key: "payment", width: 16 },
    { header: "Método de pago", key: "method", width: 16 },
    { header: "Productos", key: "products", width: 52 },
    { header: "Validación", key: "validation", width: 20 },
    { header: "Subtotal", key: "subtotal", width: 14, style: { numFmt: currency } },
    { header: "Domicilio", key: "deliveryFee", width: 12, style: { numFmt: currency } },
    { header: "Total", key: "total", width: 14, style: { numFmt: currency } },
  ];
  orders.forEach((order) => worksheet.addRow({
    orderNumber: order.orderNumber,
    receivedAt: dateTime.format(new Date(order.receivedAt)),
    customer: order.businessName ?? order.customer,
    phone: order.phone,
    address: order.address,
    fulfillment: order.fulfillment === "delivery" ? "Domicilio" : "Recoge",
    phase: phaseLabels[phaseForStatus(order.status)],
    payment: isPaid(order) ? "Pagado" : "Pendiente",
    method: paymentMethodLabel(order),
    products: order.items.map((item) => `${item.productName} ${quantityFormat.format(itemQuantity(item))} ${itemUnit(item)}`).join("; "),
    validation: hasPendingValues(order) ? "Precio o peso pendiente" : "Listo para cobrar",
    subtotal: itemsSubtotal(order),
    deliveryFee: order.deliveryFee,
    total: hasPendingValues(order) ? "" : retailTotal(order),
  }));
  const totalRow = worksheet.addRow({
    orderNumber: "TOTAL",
    customer: `${orders.length} ${orders.length === 1 ? "pedido" : "pedidos"}`,
    subtotal: orders.reduce((sum, order) => sum + itemsSubtotal(order), 0),
    deliveryFee: orders.reduce((sum, order) => sum + order.deliveryFee, 0),
    total: orders.reduce((sum, order) => sum + (hasPendingValues(order) ? 0 : retailTotal(order)), 0),
  });
  totalRow.font = { bold: true };
  worksheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  worksheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1769E0" } };
  worksheet.getRow(1).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  worksheet.autoFilter = { from: "A1", to: `${worksheet.getColumn(worksheet.columnCount).letter}1` };
  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = range.from === range.to ? `pedidos-minoristas-${range.from}.xlsx` : `pedidos-minoristas-${range.from}-a-${range.to}.xlsx`;
  link.click();
  URL.revokeObjectURL(url);
}

// El logo solo se muestra cuando el archivo existe, para no imprimir una imagen rota.
function useLogoAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const image = new Image();
    image.onload = () => setAvailable(true);
    image.src = LOGO_SRC;
  }, []);
  return available;
}

function OrderCard({ order, selected, onSelect }: { order: Order; selected: boolean; onSelect: () => void }) {
  const paid = isPaid(order);
  const helpRequest = isHelpRequest(order);
  return (
    <button aria-pressed={selected} className={selected ? "rt-card is-selected" : "rt-card"} onClick={onSelect} type="button">
      <span className="rt-card-top"><strong>{order.businessName ?? order.customer}</strong><b>{helpRequest ? "Atención humana" : isQuote(order) ? "Por cotizar" : hasPendingValues(order) ? "Valor pendiente" : money.format(retailTotal(order))}</b></span>
      <span className="rt-card-meta"><span>{helpRequest ? "Solicitud" : order.orderNumber} · {dateTime.format(new Date(order.receivedAt))}</span>{!helpRequest && <span className={paid ? "rt-pill is-paid" : "rt-pill is-pending"}>{paid ? "Pagado" : "Por cobrar"}</span>}</span>
      <span className="rt-card-meta"><span>Origen: {orderSourceLabel(order)}</span></span>
      <span className="rt-card-address"><Icon name="address" /><span>{order.address}</span></span>
      <span className="rt-card-foot"><span>{helpRequest ? "Revisar comprobante o mensaje" : isQuote(order) ? "Pedido por cotizar" : `${order.items.length} ${order.items.length === 1 ? "producto" : "productos"}`}</span><span>{helpRequest ? "Requiere ayuda" : order.fulfillment === "delivery" ? order.route : "Recoge en tienda"}</span></span>
    </button>
  );
}

function ThermalTicket({ order, logo }: { order: Order; logo: boolean }) {
  const noteSections = orderNoteSections(order.notes ?? "");
  return (
    <article aria-label={`Comanda ${order.orderNumber}`} className="thermal-ticket">
      {/* eslint-disable-next-line @next/next/no-img-element -- la comanda impresa necesita una imagen simple, sin optimización */}
      <div className="ticket-brand">{logo ? <img alt="Fénix J.A." className="ticket-logo" src={LOGO_SRC} /> : <strong>FÉNIX J.A.</strong>}<span>COMANDA DE PEDIDO</span></div>
      <div className="ticket-rule" />
      <dl className="ticket-meta">
        <div><dt>Pedido</dt><dd>{order.orderNumber}</dd></div><div><dt>Fecha</dt><dd>{dateTime.format(new Date(order.receivedAt))}</dd></div>
        <div><dt>Cliente</dt><dd>{order.businessName ?? order.customer}</dd></div><div><dt>Tel.</dt><dd>{order.phone}</dd></div>
        <div><dt>Entrega</dt><dd>{order.fulfillment === "delivery" ? "Domicilio" : "Recoge"}</dd></div><div><dt>Dirección</dt><dd>{order.address}</dd></div>
      </dl>
      <div className="ticket-rule" />
      {order.items.map((item) => <div className="ticket-line" key={item.id}><strong>{item.notes || item.productName}</strong>{item.notes && <small><b>Producto:</b> {item.productName}</small>}{retailItemHasPendingPrice(item) ? <><span>{quantityFormat.format(itemQuantity(item))} {itemUnit(item)}</span><b>Precio pendiente</b></> : pendingWeight(item) ? <><span>{quantityFormat.format(item.quantity)} und · peso pendiente</span><b>Por pesar</b></> : <><span><b>Peso/cálculo:</b> {quantityFormat.format(itemQuantity(item))} {itemUnit(item)} × {money.format(item.unitPrice)}/{itemUnit(item)}</span><b>{money.format(retailLineSubtotal(item) ?? 0)}</b></>}{item.preparation && <small><b>Preparación:</b> {item.preparation}</small>}</div>)}
      <div className="ticket-rule" />
      <div className="ticket-subtotal"><span>Domicilio</span><span>{money.format(order.deliveryFee)}</span></div>
      {order.adjustments !== 0 && <div className="ticket-subtotal"><span>Ajustes</span><span>{money.format(order.adjustments)}</span></div>}
      <div className="ticket-total"><span>TOTAL</span><strong>{isQuote(order) || hasPendingValues(order) ? "Pendiente" : money.format(retailTotal(order))}</strong></div>
      <p className="ticket-payment">Pago: {paymentMethodLabel(order)} · {isPaid(order) ? "PAGADO" : "PENDIENTE"}</p>
      {order.formData && <p className="ticket-notes" style={{ whiteSpace: "pre-wrap" }}><b>Pedido por cotizar:</b> {order.formData.order_text}</p>}
      {noteSections.customerNotes && <p className="ticket-notes"><b>Observaciones del cliente:</b> {noteSections.customerNotes}</p>}
      {noteSections.pendingData && <p className="ticket-notes"><b>Dato del domicilio pendiente:</b> {noteSections.pendingData}</p>}
      <p className="ticket-footer">Comprobante de pedido · No es factura electrónica</p>
    </article>
  );
}

function EditOrderForm({ catalog, order, saving, onCancel, onSave }: { catalog: RetailCatalogProduct[]; order: Order; saving: boolean; onCancel: () => void; onSave: (details: EditableOrderDetails) => Promise<boolean> }) {
  const initialDetails: EditableOrderDetails = {
    customer: order.customer,
    phone: order.phone,
    address: order.address,
    notes: order.notes ?? "",
    paymentMethod: ["cash", "transfer", "credit", "other"].includes(order.paymentMethod ?? "")
      ? order.paymentMethod as EditableOrderDetails["paymentMethod"]
      : "",
    deliveryFee: order.deliveryFee,
    items: order.items.map((item) => {
      const normalized = pendingWeight(item)
        ? { quantity: 0, unit: "kg" }
        : item.unit === "und"
          ? { quantity: itemQuantity(item), unit: "und" }
          : { quantity: itemQuantity(item), unit: "kg" };
      return {
        id: item.id,
        productName: item.productName,
        quantity: normalized.quantity,
        unit: normalized.unit,
        unitPrice: item.unitPrice,
        preparation: item.preparation ?? "",
      };
    }),
  };
  const [details, setDetails] = useState<EditableOrderDetails>(initialDetails);
  const [numberDrafts, setNumberDrafts] = useState<Record<string, { quantity: string; unitPrice: string }>>(() => Object.fromEntries(
    initialDetails.items.map((item) => [item.id, {
      quantity: formatRetailNumberInput(item.quantity),
      unitPrice: formatRetailNumberInput(item.unitPrice),
    }]),
  ));
  const [deliveryFeeDraft, setDeliveryFeeDraft] = useState(formatRetailNumberInput(initialDetails.deliveryFee));
  const updateItem = (index: number, values: Partial<EditableOrderDetails["items"][number]>) => {
    setDetails((current) => ({ ...current, items: current.items.map((item, itemIndex) => itemIndex === index ? { ...item, ...values } : item) }));
  };
  const removeItem = (index: number) => setDetails((current) => ({ ...current, items: current.items.filter((_, itemIndex) => itemIndex !== index) }));
  const addItem = () => setDetails((current) => ({ ...current, items: [...current.items, {
    id: `new-${Date.now()}`,
    productName: "",
    quantity: 0,
    unit: "kg",
    unitPrice: 0,
    preparation: "",
  }] }));
  const updateNumberDraft = (id: string, field: "quantity" | "unitPrice", value: string) => {
    setNumberDrafts((current) => ({
      ...current,
      [id]: { quantity: current[id]?.quantity ?? "", unitPrice: current[id]?.unitPrice ?? "", [field]: value },
    }));
  };
  const applyCatalogPrice = (index: number, id: string, value: string) => {
    const matched = retailCatalogPrice(value, details.items[index]?.unit ?? "kg", catalog);
    if (!matched) return;
    updateItem(index, { productName: matched.product.name, unit: matched.unit, unitPrice: matched.amount });
    updateNumberDraft(id, "unitPrice", formatRetailNumberInput(matched.amount));
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedDetails = {
      ...details,
      deliveryFee: parseRetailNumberInput(deliveryFeeDraft, 0),
      items: details.items.map((item) => ({
        ...item,
        quantity: parseRetailNumberInput(numberDrafts[item.id]?.quantity ?? ""),
        unitPrice: parseRetailNumberInput(numberDrafts[item.id]?.unitPrice ?? "", 0),
      })),
    };
    if (await onSave(parsedDetails)) onCancel();
  };
  return (
    <form className="rt-edit" onSubmit={(event) => void submit(event)}>
      <div className="rt-edit-head"><div><span className="rt-kicker">Editando {order.orderNumber}</span><h2>Información del pedido</h2></div><button aria-label="Cerrar edición" onClick={onCancel} type="button">×</button></div>
      <div className="rt-edit-grid">
        <label>Cliente<input onChange={(event) => setDetails((current) => ({ ...current, customer: event.target.value }))} required value={details.customer} /></label>
        <label>Teléfono<input autoComplete="tel" inputMode="tel" maxLength={24} name="phone" onChange={(event) => setDetails((current) => ({ ...current, phone: event.target.value }))} placeholder="Ej. 300 123 4567" required type="tel" value={details.phone} /></label>
        <label className="rt-wide">Dirección<input onChange={(event) => setDetails((current) => ({ ...current, address: event.target.value }))} required value={details.address} /></label>
        <label>Método de pago<select onChange={(event) => setDetails((current) => ({ ...current, paymentMethod: event.target.value as EditableOrderDetails["paymentMethod"] }))} value={details.paymentMethod}><option value="">Por definir</option><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="credit">Crédito</option><option value="other">Otro</option></select></label>
        <label className="rt-wide">Indicaciones<textarea onChange={(event) => setDetails((current) => ({ ...current, notes: event.target.value }))} rows={3} value={details.notes} /></label>
      </div>
      <fieldset className="rt-edit-items">
        <legend>Productos · ajusta el peso real y conserva el precio por kilo</legend>
        <datalist id="retail-catalog-products">{catalog.map((product) => <option key={product.id} value={product.name} />)}</datalist>
        <div className="rt-edit-row">
          <label>Producto<input readOnly value="Domicilio" /></label>
          <label>Cantidad<input readOnly value="1" /></label>
          <label>Unidad<input readOnly value="und" /></label>
          <label>Valor del domicilio<input inputMode="numeric" onChange={(event) => setDeliveryFeeDraft(event.target.value)} pattern="[0-9]+" placeholder="0" type="text" value={deliveryFeeDraft} /></label>
          <label>Preparación<input readOnly value="No aplica" /></label>
          <div className="rt-edit-line-total"><span>Subtotal</span><strong>{money.format(parseRetailNumberInput(deliveryFeeDraft, 0))}</strong></div>
        </div>
        {details.items.map((item, index) => {
          const quantityValue = numberDrafts[item.id]?.quantity ?? "";
          const priceValue = numberDrafts[item.id]?.unitPrice ?? "";
          const parsedQuantity = parseRetailNumberInput(quantityValue, 0);
          const parsedPrice = parseRetailNumberInput(priceValue, 0);
          return <div className="rt-edit-row" key={item.id}>
          <label>Producto<input list="retail-catalog-products" onBlur={(event) => applyCatalogPrice(index, item.id, event.target.value)} onChange={(event) => updateItem(index, { productName: event.target.value })} required value={item.productName} />{order.items.find((candidate) => candidate.id === item.id)?.notes && <small>Pedido: {order.items.find((candidate) => candidate.id === item.id)?.notes}</small>}</label>
          <label>{item.unit === "und" ? "Cantidad real" : "Peso real"}<input inputMode="decimal" onChange={(event) => updateNumberDraft(item.id, "quantity", event.target.value)} pattern="[0-9]+([.,][0-9]+)?" placeholder="0" required type="text" value={quantityValue} /></label>
          <label>Unidad<select aria-label="Unidad de cobro" onChange={(event) => updateItem(index, { unit: event.target.value })} value={item.unit}><option value="kg">kg</option><option value="und">und</option></select></label>
          <label>Precio por {item.unit === "und" ? "und" : "kg"}<input inputMode="numeric" onChange={(event) => updateNumberDraft(item.id, "unitPrice", event.target.value)} pattern="[0-9]+" placeholder="0" type="text" value={priceValue} />{parsedPrice <= 0 && <small className="rt-pending-copy">Precio pendiente</small>}</label>
          <label>Preparación<input onChange={(event) => updateItem(index, { preparation: event.target.value })} placeholder="Sin indicaciones" value={item.preparation} /></label>
          <div className="rt-edit-line-total"><span>Subtotal</span><strong>{parsedPrice > 0 && parsedQuantity > 0 ? money.format(Math.round(parsedQuantity * parsedPrice)) : "Pendiente"}</strong></div>
          <button aria-label={`Eliminar ${item.productName || "producto"}`} className="rt-remove-item" onClick={() => removeItem(index)} type="button">Eliminar</button>
        </div>; })}
        <button className="rt-button rt-add-item" onClick={addItem} type="button">+ Agregar producto</button>
      </fieldset>
      <div className="rt-edit-actions"><button className="rt-button" onClick={onCancel} type="button">Cancelar</button><button className="rt-button is-primary" disabled={saving} type="submit">{saving ? "Guardando…" : "Guardar cambios"}</button></div>
    </form>
  );
}

function safeExternalUrl(value?: string) {
  try { const url = new URL(value ?? ""); return ["http:", "https:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}

function FormDetails({ order }: { order: Order }) {
  const form = order.formData;
  if (!form) return null;
  const maps = safeExternalUrl(form.maps_url);
  const proofs = [...new Set([...(form.payment_proofs ?? []), form.payment_proof]
    .map((value) => safeExternalUrl(value))
    .filter((value): value is string => Boolean(value)))];
  return <div className="rt-note"><strong>Pedido del formulario · {form.form === "nuevo-mayorista" ? "Nuevo mayorista" : "Mayorista cliente"}</strong>
    <p style={{ whiteSpace: "pre-wrap" }}>{form.order_text}</p>
    <p>Pendiente de desglosar y cotizar los productos.</p>
    {form.tax_id && <p><b>NIT o cédula:</b> {form.tax_id}</p>}
    {form.billing && <p><b>Facturación:</b> {form.billing}</p>}
    {form.receiver_phone && <p><b>Teléfono de quien recibe:</b> {form.receiver_phone}</p>}
    {maps && <p><a href={maps} target="_blank" rel="noreferrer">Ver ubicación de Maps</a></p>}
    {proofs.map((proof, index) => <p key={proof}><a href={proof} target="_blank" rel="noreferrer">Comprobante {index + 1}</a> · Pendiente de verificar</p>)}
  </div>;
}

function OrderDetail({ catalog, order, pending, logo, today, onAdvance, onConvertHelpToNew, onDelete, onMove, onPaymentChange, onResolveHelp, onSave, onSendBill }: { catalog: RetailCatalogProduct[]; order: Order; pending: boolean; logo: boolean; today: string; onAdvance: (order: Order) => void; onConvertHelpToNew: (order: Order) => void; onDelete: (order: Order) => void; onMove: (order: Order, phase: OperationalPhase) => void; onPaymentChange: (order: Order, status: "paid" | "pending") => void; onResolveHelp: (order: Order) => void; onSave: (order: Order, details: EditableOrderDetails) => Promise<boolean>; onSendBill: (order: Order) => void }) {
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const phase = phaseForStatus(order.status);
  const helpRequest = isHelpRequest(order);
  const paid = isPaid(order);
  const canBill = order.items.length > 0;
  const pendingValues = hasPendingValues(order);
  const paymentProofs = [...new Set([...(order.helpAttachmentUrls ?? []), order.helpAttachmentUrl]
    .map((value) => safeExternalUrl(value))
    .filter((value): value is string => Boolean(value)))];
  const noteSections = orderNoteSections(order.notes ?? "");
  const scheduledDay = receivedDay(order);
  const copyBill = async () => {
    try {
      await navigator.clipboard.writeText(retailBillMessage(order));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* El navegador puede bloquear el portapapeles; el envío directo por GHL sigue disponible. */ }
  };
  if (editing) return <EditOrderForm catalog={catalog} key={order.id} onCancel={() => setEditing(false)} onSave={(details) => onSave(order, details)} order={order} saving={pending} />;
  return (
    <div className="rt-detail">
      <div className="rt-detail-body">
        <header className="rt-detail-head">
          <div><span className="rt-kicker">{helpRequest ? "Solicitud de ayuda" : "Pedido"}</span><h2>{helpRequest ? "Atención humana" : order.orderNumber}</h2><p>Recibido {dateTime.format(new Date(order.receivedAt))} · Origen: {orderSourceLabel(order)}</p></div>
          <span className={`rt-badge phase-${phase}`}>{phaseLabels[phase]}</span>
        </header>
        <section className="rt-customer">
          <div className="rt-avatar">{initials(order.customer)}</div>
          <div className="rt-customer-info">
            <strong>{order.businessName ?? order.customer}</strong>
            <span>{order.phone}</span>
            <span className="rt-address"><Icon name="address" />{order.address}</span>
          </div>
          <span className="rt-chip">{order.fulfillment === "delivery" ? <Icon name="truck" /> : <Icon name="shop" />}{order.fulfillment === "delivery" ? order.route : "Recoge"}</span>
        </section>
        {helpRequest ? <div className="rt-control-panel">
          <div className="rt-control-row">
            <div className="rt-control-section"><span className="rt-control-label">Comunicación</span><div className="rt-control-actions"><a className="rt-button is-chat" href={`/api/conversation/${encodeURIComponent(order.id)}`} rel="noreferrer" target="_blank"><Icon name="chat" /> Abrir conversación</a></div></div>
            <div className="rt-control-actions"><button className="rt-button is-primary" disabled={pending} onClick={() => onConvertHelpToNew(order)} type="button"><Icon name="undo" /> {pending ? "Guardando…" : "Pasar a Nuevos"}</button><button className="rt-button is-paid" disabled={pending} onClick={() => onResolveHelp(order)} type="button"><Icon name="check" /> {pending ? "Guardando…" : "Solucionado"}</button></div>
          </div>
        </div> : <div className="rt-control-panel">
          <div className="rt-control-row">
            <div className="rt-control-section">
              <span className="rt-control-label">Comunicación</span>
              <div className="rt-control-actions">
                <a className="rt-button is-chat" href={`/api/conversation/${encodeURIComponent(order.id)}`} rel="noreferrer" target="_blank"><Icon name="chat" /> Abrir conversación</a>
                {canBill && <button className="rt-button is-bill" disabled={pending} onClick={() => onSendBill(order)} title="Envía el resumen directamente por la conversación de Orbita" type="button"><Icon name="receipt" /> {pending ? "Enviando…" : "Enviar cobro"}</button>}
              </div>
            </div>
            <div className="rt-control-section is-order">
              <span className="rt-control-label">Pedido</span>
              <div className="rt-control-actions">
                {canBill && <button className="rt-button is-quiet" onClick={() => void copyBill()} title="Copia el resumen para pegarlo en otra conversación" type="button"><Icon name={copied ? "check" : "copy"} /> {copied ? "Copiado" : "Copiar"}</button>}
                <button className="rt-button is-quiet" onClick={() => setEditing(true)} type="button"><Icon name="edit" /> Editar</button>
                <button className="rt-button is-quiet" onClick={() => window.print()} title="Imprimir comanda" type="button"><Icon name="print" /> Imprimir</button>
                <button className="rt-button is-delete" disabled={pending} onClick={() => onDelete(order)} type="button"><Icon name="trash" /> {pending ? "Eliminando…" : "Eliminar"}</button>
              </div>
            </div>
            <button className={paid ? "rt-button rt-payment-action is-paid" : "rt-button rt-payment-action is-pay"} disabled={pending} onClick={() => onPaymentChange(order, paid ? "pending" : "paid")} type="button">{pending ? "Guardando…" : paid ? "Marcar pendiente" : "Marcar como pagado"}</button>
          </div>
          <div className="rt-stage-row">
            <span className="rt-control-label">Etapa del pedido</span>
            <div aria-label="Cambiar etapa" className="rt-stage-actions" role="group">
              {phaseOrder.map((option) => <button aria-pressed={phase === option} className={phase === option ? "rt-button is-current" : "rt-button"} disabled={pending || phase === option} key={option} onClick={() => onMove(order, option)} type="button">{phaseLabels[option]}</button>)}
              {phase !== "help" && <button className="rt-button is-help" disabled={pending} onClick={() => onMove(order, "help")} type="button"><Icon name="help" /> Requiere ayuda</button>}
              {phase === "help" && <button className="rt-button is-paid" disabled={pending} onClick={() => onResolveHelp(order)} type="button"><Icon name="check" /> {pending ? "Guardando…" : "Solucionado"}</button>}
            </div>
          </div>
        </div>}
        {paymentProofs.length > 0 && <div className="rt-note"><strong>Comprobantes recibidos</strong>{paymentProofs.map((proof, index) => <p key={proof}><a href={proof} target="_blank" rel="noreferrer">Abrir comprobante {index + 1}</a></p>)}</div>}
        {scheduledDay > today && <div className="rt-alert rt-delivery-alert" role="status"><Icon name="calendar" /><span>Entrega programada para <b>{scheduledDay === addDays(today, 1) ? "mañana" : formatDay(scheduledDay)}</b>.</span><button disabled={pending} onClick={() => onAdvance(order)} type="button">{pending ? "Guardando…" : "Adelantar a hoy"}</button></div>}
        {!helpRequest && pendingValues && <div className="rt-price-warning" role="status"><strong>Pedido pendiente de completar</strong><span>Hay pesos o precios pendientes. Puedes continuar con cualquier acción y completar estos datos cuando corresponda.</span></div>}
        {!helpRequest && noteSections.pendingData && <div className="rt-alert rt-data-alert" role="status"><Icon name="help" /><span><b>Datos del domicilio pendientes:</b> {noteSections.pendingData}. Este aviso no es una observación del cliente.</span></div>}
        <FormDetails order={order} />
        {order.items.length > 0 && <table className="rt-lines">
          <thead><tr><th scope="col">Producto</th><th scope="col">Peso real</th><th scope="col">Precio/kg</th><th scope="col">Subtotal</th></tr></thead>
          <tbody>{order.items.map((item) => <tr key={item.id}>
            <th scope="row">{item.productName}{item.notes && <small>Pedido: {item.notes}</small>}{item.preparation && <small>Preparación: {item.preparation}</small>}</th>
            <td>{pendingWeight(item) ? <>{quantityFormat.format(item.quantity)} und<small>Peso pendiente</small></> : <>{quantityFormat.format(itemQuantity(item))} {itemUnit(item)}</>}</td>
            <td>{retailItemHasPendingPrice(item) ? <strong className="rt-pending-copy">Precio pendiente</strong> : <>{money.format(item.unitPrice)}<small>por {itemUnit(item)}</small></>}</td>
            <td>{retailItemHasPendingPrice(item) ? "Pendiente" : pendingWeight(item) ? "Por pesar" : money.format(retailLineSubtotal(item) ?? 0)}</td>
          </tr>)}<tr>
            <th scope="row">Domicilio</th>
            <td>1 und</td>
            <td>{money.format(order.deliveryFee)}<small>por und</small></td>
            <td>{money.format(order.deliveryFee)}</td>
          </tr></tbody>
        </table>}
        {noteSections.customerNotes && (helpRequest || (phase === "help" && noteSections.customerNotes.length > 240) ? <HelpNotes notes={noteSections.customerNotes} /> : <div className="rt-note"><strong>Observaciones del cliente</strong><p>{noteSections.customerNotes}</p></div>)}
        {!helpRequest && <section className="rt-totals">
          <div className="rt-payment">
            <span>Pago · {paymentMethodLabel(order)}</span>
            <strong className={paid ? "rt-pill is-paid" : "rt-pill is-pending"}>{paid ? "Pagado" : "Pendiente por pago"}</strong>
          </div>
          <dl>
            {order.items.length > 0 && <div><dt>Subtotal</dt><dd>{money.format(itemsSubtotal(order))}</dd></div>}
            <div><dt>Domicilio</dt><dd>{money.format(order.deliveryFee)}</dd></div>
            {order.adjustments !== 0 && <div><dt>Ajustes</dt><dd>{money.format(order.adjustments)}</dd></div>}
            <div className="rt-grand-total"><dt>Total</dt><dd>{isQuote(order) || pendingValues ? "Pendiente" : money.format(retailTotal(order))}</dd></div>
          </dl>
        </section>}
      </div>
      <ThermalTicket logo={logo} order={order} />
    </div>
  );
}

const emptyManualOrder: ManualRetailOrderInput = { customerName: "", phone: "", address: "", fulfillment: "delivery", paymentMethod: "", orderText: "", notes: "" };

function ManualRetailOrderModal({ onClose, onCreate }: { onClose: () => void; onCreate: (input: ManualRetailOrderInput) => Promise<ManualRetailOrderResult> }) {
  const [draft, setDraft] = useState<ManualRetailOrderInput>(emptyManualOrder);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice("");
    setSaving(true);
    const result = await onCreate(draft);
    setSaving(false);
    setNotice(result.message);
    if (result.ok) onClose();
  };
  const update = <Key extends keyof ManualRetailOrderInput>(key: Key, value: ManualRetailOrderInput[Key]) => setDraft((current) => ({ ...current, [key]: value }));

  return <div aria-labelledby="manual-retail-title" aria-modal="true" className="manual-order-modal" role="dialog">
    <form className="manual-order-form" onSubmit={(event) => void submit(event)}>
      <div className="manual-order-heading"><div><strong id="manual-retail-title">Agregar pedido minorista</strong><small>El sistema reconocerá productos, cantidades y precios con las mismas reglas del agente.</small></div><button aria-label="Cerrar" disabled={saving} onClick={onClose} type="button">×</button></div>
      <div className="manual-order-grid">
        <label>Cliente<input autoFocus maxLength={160} onChange={(event) => update("customerName", event.target.value)} required value={draft.customerName} /></label>
        <label>Teléfono<input autoComplete="tel" inputMode="tel" maxLength={24} name="phone" onChange={(event) => update("phone", event.target.value)} placeholder="Ej. 300 123 4567" required type="tel" value={draft.phone} /></label>
        <label>Entrega<select onChange={(event) => update("fulfillment", event.target.value as ManualRetailOrderInput["fulfillment"])} value={draft.fulfillment}><option value="delivery">Domicilio</option><option value="pickup">Recoge en el punto</option></select></label>
        <label>Método de pago<select onChange={(event) => update("paymentMethod", event.target.value as ManualRetailOrderInput["paymentMethod"])} value={draft.paymentMethod}><option value="">Por definir</option><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="credit">Crédito</option><option value="other">Otro</option></select></label>
        {draft.fulfillment === "delivery" ? <label className="manual-order-wide">Dirección<input maxLength={500} onChange={(event) => update("address", event.target.value)} required value={draft.address} /></label> : null}
        <label className="manual-order-wide">Pedido<textarea maxLength={5_000} onChange={(event) => update("orderText", event.target.value)} placeholder={"Un producto por línea. Ejemplo:\n5 kilos de punta gorda relajada\n5 kilos de carabela relajada"} required rows={7} value={draft.orderText} /></label>
        <label className="manual-order-wide">Indicaciones adicionales<textarea maxLength={2_000} onChange={(event) => update("notes", event.target.value)} placeholder="Preparación, referencia de entrega u otra observación" rows={3} value={draft.notes} /></label>
      </div>
      <div className="manual-order-actions"><span role="status">{notice || "Si algún producto no coincide con el catálogo, quedará con precio pendiente para editarlo sin perder el pedido."}</span><button className="rt-button is-quiet" disabled={saving} onClick={onClose} type="button">Cancelar</button><button className="rt-button is-paid" disabled={saving} type="submit">{saving ? "Creando…" : "Crear pedido"}</button></div>
    </form>
  </div>;
}

export function RetailPanel({ catalog, orders, pendingId, onAdvance, onConvertHelpToNew, onCreate, onDelete, onMove, onPaymentChange, onResolveHelp, onSave, onSendBill }: { catalog: RetailCatalogProduct[]; orders: Order[]; pendingId?: string; onAdvance: (order: Order) => void; onConvertHelpToNew: (order: Order) => void; onCreate: (input: ManualRetailOrderInput) => Promise<ManualRetailOrderResult>; onDelete: (order: Order) => void; onMove: (order: Order, phase: OperationalPhase) => void; onPaymentChange: (order: Order, status: "paid" | "pending") => void; onResolveHelp: (order: Order) => void; onSave: (order: Order, details: EditableOrderDetails) => Promise<boolean>; onSendBill: (order: Order) => void }) {
  // "Hoy" se recalcula en cada refresco para que el periodo avance solo al cambiar el día.
  const today = bogotaDay.format(new Date());
  const [preset, setPreset] = useState<RangePreset>("today");
  const [custom, setCustom] = useState<DateRange>({ from: today, to: today });
  const [activeView, setActiveView] = useState<RetailView>("new");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [addingOrder, setAddingOrder] = useState(false);
  const logo = useLogoAvailable();
  const range = presetRange(preset, today, custom);
  const normalized = query.trim().toLocaleLowerCase("es");
  const tomorrow = addDays(today, 1);
  const tomorrowOrders = orders.filter((order) => receivedDay(order) === tomorrow && order.status !== "cancelled" && !isHelpRequest(order));

  const rangeOrders = useMemo(() => orders.filter((order) => {
    if (order.status === "cancelled" && isHelpRequest(order)) return false;
    const day = receivedDay(order);
    return day >= range.from && day <= range.to;
  }), [orders, range.from, range.to]);
  const searchedOrders = useMemo(() => rangeOrders.filter((order) => !normalized || `${order.orderNumber} ${order.customer} ${order.businessName ?? ""} ${order.phone} ${order.address}`.toLocaleLowerCase("es").includes(normalized)), [normalized, rangeOrders]);
  // Los contadores representan el periodo completo. Una búsqueda puede filtrar
  // la lista visible, pero no debe hacer parecer que desaparecieron pedidos de
  // las demás etapas.
  const phaseCounts = rangeOrders.reduce<Record<OperationalPhase, number>>((totals, order) => { totals[phaseForStatus(order.status)] += 1; return totals; }, { new: 0, preparing: 0, dispatched: 0, help: 0 });
  const operationalCount = rangeOrders.filter((order) => order.status !== "cancelled" && !isHelpRequest(order)).length;
  const operationalOrders = searchedOrders.filter((order) => order.status !== "cancelled" && !isHelpRequest(order));
  const viewOrders = activeView === "all" ? operationalOrders : searchedOrders.filter((order) => phaseForStatus(order.status) === activeView);
  const paymentCounts: Record<PaymentFilter, number> = { all: viewOrders.length, paid: viewOrders.filter(isPaid).length, pending: viewOrders.filter((order) => !isPaid(order)).length };
  const visibleOrders = activeView === "help" ? viewOrders : viewOrders.filter((order) => paymentFilter === "all" || (paymentFilter === "paid" ? isPaid(order) : !isPaid(order)));
  const selected = visibleOrders.find((order) => order.id === selectedId) ?? visibleOrders[0];

  // Resumen del periodo: los cancelados no suman ventas.
  const billable = rangeOrders.filter((order) => order.status !== "cancelled" && !isHelpRequest(order));
  const valuedOrders = billable.filter((order) => !hasPendingValues(order));
  const sales = valuedOrders.reduce((sum, order) => sum + retailTotal(order), 0);
  const paidOrders = valuedOrders.filter(isPaid);
  const collected = paidOrders.reduce((sum, order) => sum + retailTotal(order), 0);
  const deliveries = billable.filter((order) => order.fulfillment === "delivery").length;
  const pendingValueOrders = billable.length - valuedOrders.length;

  // Pedidos sin despachar de días anteriores al periodo, para que no se queden olvidados.
  const staleOpen = orders.filter((order) => phaseForStatus(order.status) !== "dispatched" && order.status !== "cancelled" && !isHelpRequest(order) && receivedDay(order) < range.from);
  const showStale = () => {
    const oldest = staleOpen.reduce((min, order) => receivedDay(order) < min ? receivedDay(order) : min, range.from);
    setCustom({ from: oldest, to: range.to });
    setPreset("custom");
    setActiveView("all");
  };

  return (
    <section className="rt-panel">
      <div className="rt-toolbar">
        <div aria-label="Periodo" className="rt-range" role="group">
          <Icon name="calendar" />
          {(Object.keys(rangeLabels) as RangePreset[]).map((option) => <button aria-pressed={preset === option} key={option} onClick={() => { if (option === "custom") setCustom(range); setPreset(option); setActiveView("all"); }} type="button">{rangeLabels[option]}{option === "tomorrow" ? ` (${tomorrowOrders.length})` : ""}</button>)}
        </div>
        {preset === "custom" && <div className="rt-dates">
          <label>Desde<input onChange={(event) => event.target.value && setCustom((current) => ({ ...current, from: event.target.value }))} type="date" value={custom.from} /></label>
          <label>Hasta<input onChange={(event) => event.target.value && setCustom((current) => ({ ...current, to: event.target.value }))} type="date" value={custom.to} /></label>
        </div>}
        <label className="rt-search"><Icon name="search" /><span className="sr-only">Buscar pedido</span><input onChange={(event) => setQuery(event.target.value)} placeholder="Buscar cliente, pedido, teléfono o dirección" type="search" value={query} />{query ? <button aria-label="Limpiar búsqueda" onClick={() => setQuery("")} title="Mostrar todos los pedidos" type="button">×</button> : null}</label>
        <button aria-label="Descargar pedidos en Excel" className="rt-button rt-export" disabled={!billable.length} onClick={() => void downloadRetailOrders(billable, range)} title="Descargar Excel del periodo" type="button"><Icon name="download" /><span>Descargar Excel</span></button>
      </div>

      <div aria-label={`Resumen · ${rangeTitle(range)}`} className="rt-summary" role="group">
        <div className="rt-stat rt-stat-period"><span>Periodo</span><strong>{preset === "custom" ? "Personalizado" : rangeLabels[preset]}</strong><small>{rangeTitle(range)}</small></div>
        <div className="rt-stat"><span>Pedidos</span><strong>{billable.length}</strong><small>{deliveries} {deliveries === 1 ? "domicilio" : "domicilios"}</small></div>
        <div className="rt-stat"><span>Ventas</span><strong>{money.format(sales)}</strong><small>{pendingValueOrders ? `${pendingValueOrders} con valor pendiente` : "Total del periodo"}</small></div>
        <div className="rt-stat is-paid"><span>Cobrado</span><strong>{money.format(collected)}</strong><small>{paidOrders.length} {paidOrders.length === 1 ? "pedido pagado" : "pedidos pagados"}</small></div>
        <button className="rt-stat is-pending rt-stat-action" onClick={() => { setActiveView("all"); setPaymentFilter("pending"); }} type="button"><span>Por cobrar</span><strong>{money.format(sales - collected)}</strong><small>{valuedOrders.length - paidOrders.length} {valuedOrders.length - paidOrders.length === 1 ? "pedido pendiente" : "pedidos pendientes"}</small></button>
      </div>

      {staleOpen.length > 0 && <div className="rt-alert" role="status"><Icon name="help" /><span>Hay <b>{staleOpen.length}</b> {staleOpen.length === 1 ? "pedido sin despachar" : "pedidos sin despachar"} de días anteriores a este periodo.</span><button onClick={showStale} type="button">Verlos</button></div>}
      {preset === "today" && tomorrowOrders.length > 0 && <div className="rt-alert rt-delivery-alert" role="status"><Icon name="calendar" /><span>Hay <b>{tomorrowOrders.length}</b> {tomorrowOrders.length === 1 ? "pedido programado" : "pedidos programados"} para mañana.</span><button onClick={() => { setPreset("tomorrow"); setActiveView("all"); }} type="button">Ver mañana</button></div>}

      <nav aria-label="Estado de los pedidos" className="rt-phases">
        <button aria-pressed={activeView === "all"} className="phase-all" onClick={() => { setQuery(""); setActiveView("all"); }} type="button"><span>Movimientos<small>Todo el periodo</small></span><strong>{operationalCount}</strong></button>
        {(Object.keys(phaseLabels) as OperationalPhase[]).map((phase) => <button aria-pressed={activeView === phase} className={`phase-${phase}`} key={phase} onClick={() => { setQuery(""); setActiveView(phase); }} type="button">
          <span>{phase === "help" && <Icon name="help" />}{phaseLabels[phase]}<small>{phaseHints[phase]}</small></span>
          <strong>{phaseCounts[phase]}</strong>
        </button>)}
      </nav>

      <div className="rt-workspace">
        <aside className="rt-list">
          <div className="rt-list-head">
            <div className="rt-list-title"><div><h2>{activeView === "all" ? "Movimientos" : phaseLabels[activeView]}</h2><p>{visibleOrders.length} {activeView === "help" ? visibleOrders.length === 1 ? "solicitud" : "solicitudes" : visibleOrders.length === 1 ? "pedido" : "pedidos"}</p></div><div className="rt-list-actions"><button className="rt-button is-paid" onClick={() => setAddingOrder(true)} type="button"><span aria-hidden="true">＋</span> Agregar pedido</button>{activeView === "new" && selected ? <button className="rt-button is-delete" disabled={pendingId === selected.id} onClick={() => onDelete(selected)} type="button"><Icon name="trash" /> Eliminar</button> : null}</div></div>
            {activeView !== "help" && <div aria-label="Filtrar por estado de pago" className="rt-segment" role="group">{(["all", "paid", "pending"] as PaymentFilter[]).map((filter) => <button aria-pressed={paymentFilter === filter} key={filter} onClick={() => setPaymentFilter(filter)} type="button">{paymentFilterLabels[filter]}<b>{paymentCounts[filter]}</b></button>)}</div>}
          </div>
          <div className="rt-cards">
            {visibleOrders.map((order) => <OrderCard key={order.id} onSelect={() => setSelectedId(order.id)} order={order} selected={selected?.id === order.id} />)}
            {!visibleOrders.length && <div className="rt-empty"><strong>No hay pedidos aquí</strong><span>{normalized ? "Ningún pedido coincide con la búsqueda." : `No hay pedidos en “${activeView === "all" ? "Movimientos" : phaseLabels[activeView]}” para ${preset === "custom" ? "estas fechas" : rangeLabels[preset].toLocaleLowerCase("es")}.`}</span></div>}
          </div>
        </aside>
        <div className="rt-detail-panel">{selected
          ? <OrderDetail catalog={catalog} key={selected.id} logo={logo} onAdvance={onAdvance} onConvertHelpToNew={onConvertHelpToNew} onDelete={onDelete} onMove={onMove} onPaymentChange={onPaymentChange} onResolveHelp={onResolveHelp} onSave={onSave} onSendBill={onSendBill} order={selected} pending={pendingId === selected.id} today={today} />
          : <div className="rt-empty is-detail"><strong>Selecciona un pedido</strong><span>Cambia el periodo, la fase o el filtro de pago para ver otros pedidos.</span></div>}</div>
      </div>
      {addingOrder ? <ManualRetailOrderModal onClose={() => setAddingOrder(false)} onCreate={onCreate} /> : null}
    </section>
  );
}
