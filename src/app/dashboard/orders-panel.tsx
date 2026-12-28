"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { catalogProductFor, isWholesaleCommunicationText, normalizeProductName, UNSPECIFIED_WHOLESALE_UNIT, wholesaleProductCatalog, wholesaleUnitFor } from "@/lib/orders/product-parser";
import type { RetailCatalogProduct } from "@/lib/orders/retail-normalization";
import type { WholesaleProduct } from "@/lib/orders/product-parser";
import { WholesaleNotice } from "../wholesale-availability";
import { wholesaleDeletedDay, wholesaleServiceDay, wholesaleWindow } from "@/lib/orders/wholesale-service-day";
import { changedWholesaleTableRow } from "@/lib/orders/wholesale-table-edit";
import { formatWholesaleDisplayLines } from "@/lib/orders/wholesale-lines";
import { unassignedWholesaleRoute, wholesaleRouteLabel, wholesaleRouteRank, wholesaleRoutes } from "@/lib/orders/wholesale-routes";
import { highLevelConversationUrl as highLevelAppConversationUrl, safeHighLevelConversationUrl } from "@/lib/orders/highlevel-conversation-url";

import { closeFormSubmissionAlert, convertRetailHelpToNewOrder, createManualRetailOrder, createManualWholesaleOrder, deleteRetailOrder, deleteWholesaleOrder, findWholesaleCustomer, resolveOrderHelp, restoreWholesaleOrder, scheduleRetailOrder, scheduleWholesaleOrder, sendRetailPaymentSummary, setWholesaleProductPrepared, updateOrderDetails, updateOrderPaymentStatus, updateOrderStatus, updateWholesalePayment, updateWholesaleRoute, updateWholesaleTable } from "./actions";
import { addDays, bogotaDay, dateTime, dayLabel, Icon, phaseLabels, phaseStatus } from "./panel-shared";
import type { OperationalPhase } from "./panel-shared";
import { RetailPanel } from "./retail-panel";
import type { ManualRetailOrderInput } from "./retail-panel";
import type { EditableOrderDetails } from "./retail-panel";
import type { CustomerType, FormSubmissionAlert, Order } from "./types";
import { useOrdersRealtime } from "./use-orders-realtime";
import { signOut } from "../login/actions";
import type { Viewer } from "@/lib/auth/viewer";

// Sin separador de miles para que el valor se pueda volver a editar y guardar tal cual.
const quantityFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3, useGrouping: false });
const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });

function itemMatchesProduct(item: Order["items"][number], product: WholesaleProduct) {
  const storedCatalog = catalogProductFor(item.productName);
  const productCatalog = catalogProductFor(product.name);
  const itemLabel = storedCatalog?.name === "Comodín" && item.preparation ? item.preparation : item.productName;
  const itemCatalog = storedCatalog?.name === "Comodín" ? catalogProductFor(itemLabel) ?? storedCatalog : storedCatalog;
  return product.name === "Comodín"
    ? itemCatalog?.name === "Comodín" && !item.preparation
    : productCatalog && productCatalog.name !== "Comodín"
      ? itemCatalog?.name === productCatalog.name
      : normalizeProductName(itemLabel) === normalizeProductName(product.name);
}

function productItems(order: Order, product: WholesaleProduct) {
  return order.items.filter((item) => itemMatchesProduct(item, product));
}

function productAmounts(order: Order, product: WholesaleProduct) {
  return productItems(order, product).map((item) => {
    const quantity = item.actualQuantity ?? item.quantity;
    const unit = item.displayUnit ?? item.unit;
    const detail = item.preparation?.trim() ?? "";
    const original = item.notes?.trim();
    const exactLabel = original && (quantity === 0 || ![UNSPECIFIED_WHOLESALE_UNIT, "kg", "lb", "und"].includes(unit) || !/^\d/.test(original))
      ? original
      : undefined;
    return { quantity, unit, detail: detail || undefined, exactLabel };
  });
}

// Cada renglón del formulario permanece separado, aunque repita producto,
// unidad y preparación. La barra solo los acomoda dentro de la misma celda.
function formatAmounts(amounts: ReturnType<typeof productAmounts>) {
  return formatWholesaleDisplayLines(amounts, (quantity) => quantityFormat.format(quantity), UNSPECIFIED_WHOLESALE_UNIT);
}

function productQuantity(order: Order, product: WholesaleProduct) {
  return formatAmounts(productAmounts(order, product));
}

// El número P representa los renglones que escribió el cliente, no las
// columnas únicas de la planilla. Dos presentaciones de pechuga siguen siendo
// dos productos aunque operativamente compartan la misma columna.
function orderProductCount(order: Order) {
  return order.items.filter((item) => {
    const storedCatalog = catalogProductFor(item.productName);
    const label = storedCatalog?.name === "Comodín" && item.preparation ? item.preparation : item.productName;
    return !isWholesaleCommunicationText(label);
  }).length;
}

// El pie de la planilla es un resumen operativo, no una repetición del texto
// libre del formulario. Suma solo cantidades medibles y omite preparaciones,
// nombres, "pedazos", "mucho" y cualquier otra descripción.
function productTotal(orders: Order[], product: WholesaleProduct) {
  const totals = new Map<string, number>();
  orders.forEach((order) => order.items.forEach((item) => {
    const storedCatalog = catalogProductFor(item.productName);
    const productCatalog = catalogProductFor(product.name);
    const itemLabel = storedCatalog?.name === "Comodín" && item.preparation ? item.preparation : item.productName;
    const itemCatalog = storedCatalog?.name === "Comodín" ? catalogProductFor(itemLabel) ?? storedCatalog : storedCatalog;
    const matches = product.name === "Comodín"
      ? itemCatalog?.name === "Comodín" && !item.preparation
      : productCatalog && productCatalog.name !== "Comodín"
        ? itemCatalog?.name === productCatalog.name
        : normalizeProductName(itemLabel) === normalizeProductName(product.name);
    if (!matches) return;
    const quantity = item.actualQuantity ?? item.quantity;
    const unit = item.displayUnit ?? item.unit;
    if (!Number.isFinite(quantity) || quantity <= 0 || ![UNSPECIFIED_WHOLESALE_UNIT, "kg", "lb"].includes(unit)) return;
    totals.set(unit, (totals.get(unit) ?? 0) + quantity);
  }));
  return [...totals.entries()]
    .map(([unit, quantity]) => `${quantityFormat.format(quantity)}${unit === UNSPECIFIED_WHOLESALE_UNIT ? "" : ` ${unit}`}`)
    .join(" / ");
}

// Los pedidos recibidos entre las 5 a. m. del día anterior y las 5 a. m. del día D (hora Bogotá) se despachan el día D.
function serviceDay(order: Order) {
  // Una solicitud de ayuda sin formulario debe ser visible el mismo día en que llegó.
  if (isHelpWithoutOrder(order)) return bogotaDay.format(new Date(order.receivedAt));
  return wholesaleServiceDay(order.receivedAt, order.deliveryDate === "Sin fecha" ? undefined : order.deliveryDate);
}

function serviceDayName(day: string, today: string) {
  if (day === today) return "Hoy";
  if (day === addDays(today, 1)) return "Mañana";
  if (day === addDays(today, -1)) return "Ayer";
  return "";
}

// Búsqueda sin tildes ni mayúsculas; los teléfonos se comparan solo por dígitos.
function searchText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
}

function matchesSearch(order: Order, terms: string[]) {
  if (!terms.length) return true;
  const haystack = searchText([order.orderNumber, order.customer, order.businessName ?? "", order.phone, order.route, order.notes ?? ""].join(" "));
  const phoneDigits = order.phone.replace(/\D/g, "");
  return terms.every((term) => haystack.includes(term) || (/^\d+$/.test(term) && phoneDigits.includes(term)));
}

function isClosed(order: Order) {
  return ["dispatched", "delivered", "cancelled"].includes(order.status);
}

function isHelpWithoutOrder(order: Order) {
  return ["needs_review", "incident"].includes(order.status) && order.items.length === 0;
}

function highLevelConversationUrl(order: Order) {
  const explicitUrl = safeHighLevelConversationUrl(order.highLevel?.conversationUrl);
  if (explicitUrl) return explicitUrl.toString();
  if (order.highLevel?.locationId && order.highLevel.conversationId) {
    return highLevelAppConversationUrl(order.highLevel.locationId, order.highLevel.conversationId).toString();
  }
  return `/api/conversation/${encodeURIComponent(order.id)}`;
}

function hasHighLevelConversation(order: Order) {
  return Boolean(order.highLevel?.conversationUrl || order.highLevel?.conversationId || order.highLevel?.contactId);
}

function safeExternalUrl(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const ConversationLink = memo(function ConversationLink({ order }: { order: Order }) {
  const customer = order.customer;
  if (!hasHighLevelConversation(order)) {
    return <button aria-label={`Conversación no disponible para ${customer}`} className="conversation-link is-disabled" disabled title="Este pedido no tiene una conversación asociada" type="button"><Icon name="chat" /><span className="sr-only">Conversación no disponible</span></button>;
  }
  return <a aria-label={`Abrir conversación con ${customer}`} className="conversation-link" href={highLevelConversationUrl(order)} rel="noreferrer" target="_blank" title={`Abrir conversación con ${customer}`}><Icon name="chat" /><span className="sr-only">Abrir conversación</span></a>;
});

type FormSubmissionDetails = { form: string; orderText: string };

const formSubmissionCache = new Map<string, FormSubmissionDetails | Promise<FormSubmissionDetails>>();

function loadFormSubmission(order: Order) {
  if (order.formData?.order_text) {
    const details = { form: order.formData.form || "Pedido mayorista", orderText: order.formData.order_text };
    formSubmissionCache.set(order.id, details);
    return Promise.resolve(details);
  }
  const cached = formSubmissionCache.get(order.id);
  if (cached) return Promise.resolve(cached);
  const request = fetch(`/api/orders/${encodeURIComponent(order.id)}/form`, { credentials: "same-origin" })
    .then(async (response) => {
      const body = await response.json() as { error?: string; form?: string; orderText?: string };
      if (!response.ok || !body.orderText) throw new Error(body.error || "No se pudo abrir el formulario.");
      const details = { form: body.form || "Pedido mayorista", orderText: body.orderText };
      formSubmissionCache.set(order.id, details);
      return details;
    })
    .catch((error) => {
      formSubmissionCache.delete(order.id);
      throw error;
    });
  formSubmissionCache.set(order.id, request);
  return request;
}

function FormSubmissionDialog({ details, error, loading, order, onClose }: { details?: FormSubmissionDetails; error?: string; loading: boolean; order: Order; onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  return createPortal(<div className="orders-app form-submission-portal"><div className="form-submission-modal" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section aria-describedby="form-submission-description" aria-labelledby="form-submission-title" aria-modal="true" className="form-submission-dialog" ref={dialogRef} role="dialog" tabIndex={-1}>
      <header><div><strong id="form-submission-title">Formulario original · {order.orderNumber}</strong><small>{details?.form || order.formData?.form || "Pedido mayorista"}</small></div><button aria-label="Cerrar formulario original" onClick={onClose} type="button">×</button></header>
      <p id="form-submission-description">Este es el texto exacto enviado por el cliente. Úsalo para verificar cada corte antes de preparar el pedido.</p>
      <pre aria-busy={loading}>{loading ? "Cargando formulario…" : error || details?.orderText || "El formulario no incluyó texto de pedido."}</pre>
      <footer>{hasHighLevelConversation(order) && <a className="outline-action" href={highLevelConversationUrl(order)} rel="noreferrer" target="_blank"><Icon name="chat" /> Abrir conversación</a>}<button className="primary-action" onClick={onClose} type="button">Listo</button></footer>
    </section>
  </div></div>, document.body);
}

const FormSubmissionAction = memo(function FormSubmissionAction({ order }: { order: Order }) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<FormSubmissionDetails | undefined>(() => order.formData?.order_text ? { form: order.formData.form, orderText: order.formData.order_text } : undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  if (order.source !== "form" && !order.formData?.form) return null;
  const preload = () => { void loadFormSubmission(order).catch(() => undefined); };
  const show = () => {
    setOpen(true);
    setError(undefined);
    if (details) return;
    setLoading(true);
    void loadFormSubmission(order)
      .then(setDetails)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "No se pudo abrir el formulario."))
      .finally(() => setLoading(false));
  };
  return <>
    <button aria-label={`Ver formulario original de ${order.orderNumber}`} className="form-source-link row-icon-action tooltip-icon-action" data-tooltip="Formulario original" onClick={show} onFocus={preload} onPointerEnter={preload} type="button"><Icon name="receipt" /><span className="sr-only">Ver formulario original</span></button>
    {open && <FormSubmissionDialog details={details} error={error} loading={loading} onClose={() => setOpen(false)} order={order} />}
  </>;
});

function FilterMenu({ label, options, selected, onChange }: { label: string; options: Array<{ value: string; label: string; count: number }>; selected: string[]; onChange: (values: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const term = search.trim().toLocaleLowerCase("es");
  const shown = options.filter((option) => !term || option.label.toLocaleLowerCase("es").includes(term));
  const toggle = (value: string) => onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  return (
    <div className="filter-menu" ref={ref}>
      <button aria-expanded={open} className={selected.length ? "outline-action is-filtered" : "outline-action"} onClick={() => setOpen((current) => !current)} type="button">
        <Icon name="filter" />{label}{selected.length > 0 && <b>{selected.length}</b>}
      </button>
      {open && (
        <div className="filter-popover" role="dialog" aria-label={`Filtrar por ${label.toLocaleLowerCase("es")}`}>
          {options.length > 6 && <input className="filter-search" onChange={(event) => setSearch(event.target.value)} placeholder="Buscar…" type="search" value={search} />}
          <div className="filter-quick"><button onClick={() => onChange(options.map((option) => option.value))} type="button">Seleccionar todo</button><button onClick={() => onChange([])} type="button">Limpiar</button></div>
          <div className="filter-options">
            {shown.map((option) => <label key={option.value}><input checked={selected.includes(option.value)} onChange={() => toggle(option.value)} type="checkbox" /><span>{option.label}</span><small>{option.count}</small></label>)}
            {!shown.length && <p>Sin opciones</p>}
          </div>
        </div>
      )}
    </div>
  );
}

function productsForOrders(orders: Order[]) {
  const products: WholesaleProduct[] = wholesaleProductCatalog
    .filter((product) => product.name !== "Comodín")
    .map((product) => ({ ...product }));
  const known = new Set(products.map((product) => normalizeProductName(product.name)));
  let needsFallback = false;

  orders.forEach((order) => order.items.forEach((item) => {
    const storedCatalog = catalogProductFor(item.productName);
    const itemLabel = storedCatalog?.name === "Comodín" && item.preparation ? item.preparation.trim() : item.productName.trim();
    if (isWholesaleCommunicationText(itemLabel)) return;
    const catalog = storedCatalog?.name === "Comodín" ? catalogProductFor(itemLabel) ?? storedCatalog : storedCatalog;
    const name = catalog?.name === "Comodín" ? itemLabel : catalog ? undefined : itemLabel;
    if (!name) {
      if (catalog?.name === "Comodín") needsFallback = true;
      return;
    }
    const key = normalizeProductName(name);
    if (!key || known.has(key)) return;
    known.add(key);
    products.push({ category: "Otros productos", name, aliases: [name] });
  }));

  if (needsFallback) products.push({ category: "Otros productos", name: "Comodín", aliases: ["comodín"] });
  return products;
}

type WholesaleExportVariant = "planilla" | "completo";

function wholesaleCustomerName(order: Order) {
  return order.businessName && order.businessName !== order.customer ? order.businessName : order.customer;
}

async function downloadWholesaleOrders(orders: Order[], products: WholesaleProduct[], selectedDay: string, variant: WholesaleExportVariant) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(variant === "planilla" ? "Planilla" : "Pedidos mayoristas");
  const productColumns = products.map((product, index) => ({
    header: product.name === "Blanda"
      ? "Blanda (C=Capón, L=Lomo, T=Tetafula, B=Calavera, R=Relajado)"
      : product.name,
    key: `product${index}`,
    width: product.name === "Blanda" ? 34 : 18,
  }));
  worksheet.columns = variant === "planilla" ? [
    { header: "Cliente", key: "customer", width: 28 },
    { header: "Productos", key: "productCount", width: 11 },
    { header: "Ruta", key: "zone", width: 18 },
    ...productColumns,
  ] : [
    { header: "Pedido", key: "orderNumber", width: 16 },
    { header: "Fecha", key: "receivedAt", width: 22 },
    { header: "Cliente", key: "customer", width: 28 },
    { header: "Productos", key: "productCount", width: 11 },
    { header: "Teléfono", key: "phone", width: 18 },
    { header: "Dirección", key: "address", width: 34 },
    { header: "Ruta", key: "zone", width: 18 },
    { header: "Entrega", key: "fulfillment", width: 18 },
    { header: "Estado", key: "status", width: 20 },
    { header: "Observaciones", key: "notes", width: 42 },
    { header: "NIT o cédula", key: "taxId", width: 20 },
    ...productColumns.map((column, index) => ({ ...column, header: products[index].name === "Blanda" ? column.header : `${column.header} (${wholesaleUnitFor(products[index].name)})` })),
  ];
  orders.forEach((order) => worksheet.addRow({
    orderNumber: order.orderNumber,
    receivedAt: dateTime.format(new Date(order.receivedAt)),
    customer: wholesaleCustomerName(order),
    productCount: products.filter((product) => productAmounts(order, product).length > 0).length,
    phone: order.phone,
    address: order.address,
    zone: order.route,
    fulfillment: order.fulfillment === "delivery" ? "Domicilio" : "Recoge en tienda",
    status: ["needs_review", "incident"].includes(order.status) ? "Requiere ayuda" : isClosed(order) ? "Despachado" : "Pendiente",
    notes: order.notes ?? "",
    taxId: order.formData?.tax_id ?? "",
    ...Object.fromEntries(products.map((product, index) => {
      const amounts = productAmounts(order, product);
      return [`product${index}`, formatAmounts(amounts)];
    })),
  }));
  worksheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  worksheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1769E0" } };
  worksheet.getRow(1).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  worksheet.eachRow((row, rowNumber) => {
    row.alignment = { vertical: "middle", wrapText: true };
    if (rowNumber > 1) row.height = 24;
  });
  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  worksheet.autoFilter = { from: "A1", to: `${worksheet.getColumn(worksheet.columnCount).letter}1` };
  worksheet.pageSetup = { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 } };
  worksheet.pageSetup.printArea = `A1:${worksheet.getColumn(worksheet.columnCount).letter}${Math.max(1, worksheet.rowCount)}`;
  worksheet.headerFooter.oddHeader = `&C&BFénix J.A. · Planilla mayorista · ${selectedDay}`;
  worksheet.headerFooter.oddFooter = "&L&A&RPágina &P de &N";
  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a"); link.href = url; link.download = `${variant === "planilla" ? "planilla" : "pedidos"}-mayoristas-${selectedDay}.xlsx`; link.click(); URL.revokeObjectURL(url);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", "\"": "&quot;" })[character] ?? character);
}

function printWholesaleOrders(orders: Order[], products: WholesaleProduct[], selectedDay: string) {
  const printWindow = window.open("", "_blank", "width=1200,height=800");
  if (!printWindow) return false;
  printWindow.opener = null;
  const routes = [...new Set(orders.map((order) => wholesaleRouteLabel(order.route)))].join(" · ") || "Sin pedidos";
  const day = dayLabel.format(new Date(`${selectedDay}T12:00:00Z`));
  const headerCells = ["Cliente", "Productos", "Ruta", ...products.map((product) => product.name === "Blanda" ? "Blanda C/L/T/B/R" : product.name)];
  const rows = orders.map((order) => [
    wholesaleCustomerName(order),
    String(products.filter((product) => productAmounts(order, product).length > 0).length),
    wholesaleRouteLabel(order.route),
    ...products.map((product) => productQuantity(order, product)),
  ]);
  const totals = products.map((product) => productTotal(orders, product));
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Planilla mayorista ${escapeHtml(selectedDay)}</title><style>
    @page { size: A4 landscape; margin: 8mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #111827; font-family: Arial, sans-serif; font-size: 9px; }
    header { display: flex; align-items: end; justify-content: space-between; gap: 16px; margin-bottom: 7px; }
    h1 { margin: 0; font-size: 16px; }
    header p { margin: 2px 0 0; color: #475569; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #94a3b8; padding: 3px 4px; overflow-wrap: anywhere; text-align: center; vertical-align: middle; }
    thead th { background: #dbeafe; font-size: 8px; }
    th:first-child, td:first-child { width: 19%; text-align: left; font-weight: 700; }
    th:nth-child(2), td:nth-child(2) { width: 7%; }
    th:nth-child(3), td:nth-child(3) { width: 10%; text-align: left; }
    tfoot th, tfoot td { background: #eef2ff; font-weight: 700; }
    tr { break-inside: avoid; }
  </style></head><body><header><div><h1>Planilla de pedidos mayoristas</h1><p>${escapeHtml(day)} · ${escapeHtml(routes)}</p></div><strong>${orders.length} pedidos</strong></header><table><thead><tr>${headerCells.map((cell) => `<th>${escapeHtml(cell)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody>${orders.length ? `<tfoot><tr><th>Total</th><td>${orders.reduce((sum, order) => sum + products.filter((product) => productAmounts(order, product).length > 0).length, 0)}</td><td>${orders.length} pedidos</td>${totals.map((total) => `<td>${escapeHtml(total || "—")}</td>`).join("")}</tr></tfoot>` : ""}</table><script>window.addEventListener('load',()=>{window.focus();window.print();});<\/script></body></html>`;
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
  return true;
}

const emptyManualOrder = {
  businessName: "",
  customerName: "",
  phone: "",
  address: "",
  routeName: "",
  orderText: "",
  notes: "",
};

function ManualWholesaleOrderForm({ orders, onClose }: { orders: Order[]; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState(emptyManualOrder);
  const [saving, setSaving] = useState(false);
  const [lookingUpCustomer, setLookingUpCustomer] = useState(false);
  const [customerMatch, setCustomerMatch] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const businesses = [...new Set(orders.map((order) => order.businessName ?? order.customer).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const update = (field: keyof typeof emptyManualOrder, value: string) => setDraft((current) => ({ ...current, [field]: value }));
  const updateBusinessName = (value: string) => {
    setCustomerMatch(undefined);
    setLookingUpCustomer(value.trim().length >= 2);
    update("businessName", value);
  };
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, saving]);
  useEffect(() => {
    const businessName = draft.businessName.trim();
    if (businessName.length < 2) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await findWholesaleCustomer(businessName);
      if (cancelled) return;
      setLookingUpCustomer(false);
      if (!result.ok || !result.found) return;
      setDraft((current) => current.businessName.trim().toLocaleLowerCase("es") === businessName.toLocaleLowerCase("es")
        ? { ...current, ...result.customer }
        : current);
      setCustomerMatch(`Datos cargados de ${result.customer.businessName}.`);
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draft.businessName]);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setNotice(undefined);
    const result = await createManualWholesaleOrder(draft);
    setSaving(false);
    setNotice(result.message);
    if (result.ok) {
      setDraft(emptyManualOrder);
      router.refresh();
      window.setTimeout(onClose, 700);
    }
  };
  return <div className="manual-order-modal" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <form aria-labelledby="manual-order-title" aria-modal="true" className="manual-order-form" onSubmit={(event) => void submit(event)} role="dialog">
      <div className="manual-order-heading"><div><strong id="manual-order-title">Nuevo pedido mayorista</strong><small>Regístralo directamente sin usar el formulario de Orbita.</small></div><button aria-label="Cerrar nuevo pedido" disabled={saving} onClick={onClose} type="button">×</button></div>
      <div className="manual-order-grid">
        <label>Establecimiento<input autoComplete="off" autoFocus list="wholesale-businesses" onChange={(event) => updateBusinessName(event.target.value)} placeholder="Nombre del negocio" required value={draft.businessName} /><small aria-live="polite">{lookingUpCustomer ? "Buscando cliente…" : customerMatch}</small></label>
        <datalist id="wholesale-businesses">{businesses.map((business) => <option key={business} value={business} />)}</datalist>
        <label>Persona que solicita<input onChange={(event) => update("customerName", event.target.value)} placeholder="Opcional" value={draft.customerName} /></label>
        <label>Teléfono<input onChange={(event) => update("phone", event.target.value)} placeholder="Opcional" type="tel" value={draft.phone} /></label>
        <label>Zona o ruta<select onChange={(event) => update("routeName", event.target.value)} required value={draft.routeName}><option disabled value="">Selecciona una ruta</option>{wholesaleRoutes.map((route) => <option key={route} value={route}>{wholesaleRouteLabel(route)}</option>)}</select></label>
        <label className="manual-order-wide">Dirección<input onChange={(event) => update("address", event.target.value)} placeholder="Opcional" value={draft.address} /></label>
        <label className="manual-order-wide">Pedido<textarea onChange={(event) => update("orderText", event.target.value)} placeholder="Ejemplo: 5 costilla, 2 blanda capón. Escribe kg o lb solo si aplica." required rows={3} value={draft.orderText} /></label>
        <label className="manual-order-wide">Observaciones<textarea onChange={(event) => update("notes", event.target.value)} placeholder="Opcional" rows={2} value={draft.notes} /></label>
      </div>
      <div className="manual-order-actions">{notice && <span role="status">{notice}</span>}<button className="outline-action" disabled={saving} onClick={onClose} type="button">Cancelar</button><button className="primary-action" disabled={saving} type="submit">{saving ? "Creando…" : "Crear pedido"}</button></div>
    </form>
  </div>;
}

function WholesaleWallet({ orders }: { orders: Order[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [dayOffset, setDayOffset] = useState(0);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(orders.map((order) => [order.id, String(order.total || "")])));
  const [pendingId, setPendingId] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [savedId, setSavedId] = useState<string>();
  const terms = searchText(query).split(/\s+/).filter(Boolean);
  const today = bogotaDay.format(new Date());
  const selectedDay = addDays(today, dayOffset);
  const shown = orders.filter((order) => order.status !== "cancelled" && !isHelpWithoutOrder(order) && serviceDay(order) === selectedDay && matchesSearch(order, terms));
  const countForDay = (offset: number) => orders.filter((order) => order.status !== "cancelled" && !isHelpWithoutOrder(order) && serviceDay(order) === addDays(today, offset)).length;
  const save = async (order: Order, paymentStatus: "pending" | "paid", sendSummary = false) => {
    const total = Number((values[order.id] ?? "").replace(/\./g, "").replace(",", "."));
    if (!Number.isFinite(total) || total < 0) { setNotice("Escribe un valor válido para el pedido."); return; }
    setPendingId(order.id);
    setNotice(undefined);
    const result = await updateWholesalePayment(order.id, total, paymentStatus, sendSummary);
    setPendingId(undefined);
    setNotice(result.message);
    if (result.ok) {
      setSavedId(order.id);
      window.setTimeout(() => setSavedId((current) => current === order.id ? undefined : current), 2400);
      router.refresh();
    }
  };
  return <section className="wholesale-wallet">
    <div className="section-toolbar">
      <div className="table-filters"><div aria-label="Día de cartera" className="day-navigator" role="group"><button aria-label="Día anterior" onClick={() => setDayOffset((current) => current - 1)} title={`${countForDay(dayOffset - 1)} pedidos`} type="button">‹</button><span><strong>{serviceDayName(selectedDay, today) || "Cartera"}</strong>{dayLabel.format(new Date(`${selectedDay}T12:00:00Z`))}</span><button aria-label="Día siguiente" onClick={() => setDayOffset((current) => current + 1)} title={`${countForDay(dayOffset + 1)} pedidos`} type="button">›</button>{dayOffset !== 0 && <button className="day-today" onClick={() => setDayOffset(0)} type="button">Hoy</button>}</div><label className="table-search"><Icon name="search" /><span className="sr-only">Buscar en cartera</span><input onChange={(event) => setQuery(event.target.value)} placeholder="Buscar cliente, teléfono o pedido" value={query} /></label></div>
      <p className="wallet-scope">Control por pedido · no reemplaza el libro contable ni Siigo</p>
    </div>
    {notice && <div className="table-edit-notice" role="status">{notice}</div>}
    <div className="matrix-scroll wallet-scroll"><table className="order-matrix wallet-table"><thead><tr><th>Cliente</th><th>Pedido</th><th>Fecha</th><th>Valor</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
      {shown.map((order) => <tr key={order.id}><th scope="row"><div className="wallet-client"><span><span className="client-heading-line"><strong>{order.businessName && order.businessName !== order.customer ? order.businessName : order.customer}</strong>{order.isTest ? <em className="test-order-badge">Prueba</em> : null}</span><small>{order.phone}</small></span><ConversationLink order={order} /></div></th><td>{order.orderNumber}</td><td>{dateTime.format(new Date(order.receivedAt))}</td><td><label className="wallet-value"><span>$</span><input aria-label={`Valor de ${order.orderNumber}`} inputMode="numeric" onChange={(event) => { setSavedId(undefined); setValues((current) => ({ ...current, [order.id]: event.target.value })); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); void save(order, order.paymentStatus === "paid" ? "paid" : "pending"); } }} placeholder="0" value={values[order.id] ?? ""} /></label>{savedId === order.id && <small className="wallet-saved" role="status"><Icon name="check" /> Guardado</small>}</td><td><span className={order.paymentStatus === "paid" ? "wallet-status is-paid" : "wallet-status"}>{order.paymentStatus === "paid" ? "Pago realizado" : "Pendiente por pago"}</span></td><td><div className="wallet-actions"><button aria-label="Marcar pago como pendiente" className="wallet-action-button" disabled={pendingId === order.id} onClick={() => void save(order, "pending")} type="button"><Icon name="clock" /><span>Pendiente</span></button><button aria-label="Marcar como pagado" className="is-paid wallet-action-button" disabled={pendingId === order.id} onClick={() => void save(order, "paid")} type="button"><Icon name="check" /><span>Pagado</span></button><button aria-label="Enviar resumen de pago" className="wallet-action-button send-summary-action" disabled={pendingId === order.id} onClick={() => void save(order, "pending", true)} type="button"><Icon name="receipt" /><span>Enviar resumen</span></button></div></td></tr>)}
      {!shown.length && <tr><td className="matrix-empty" colSpan={6}>No hay pedidos que coincidan con la búsqueda.</td></tr>}
    </tbody><tfoot><tr><th colSpan={3}>Total visible</th><td>{money.format(shown.reduce((sum, order) => sum + order.total, 0))}</td><td colSpan={2}>{shown.length} pedidos</td></tr></tfoot></table></div>
  </section>;
}

type SavedWholesaleRow = {
  orderId: string;
  routeName: string;
  notes?: string;
  items: Order["items"];
};

function WholesaleOrdersTable({ focused, formAlertsError, formSubmissionAlerts, hasMoreOrders, isAdmin, loadedOrderPages, orders: allOrders, pendingId, serverRouteFilter, onResolveHelp, onRowsSaved, onStatusChange, onToggleFocus }: { focused: boolean; formAlertsError?: string; formSubmissionAlerts: FormSubmissionAlert[]; hasMoreOrders: boolean; isAdmin: boolean; loadedOrderPages: number; orders: Order[]; pendingId?: string; serverRouteFilter: string[]; onResolveHelp: (order: Order) => void; onRowsSaved: (rows: SavedWholesaleRow[]) => void; onStatusChange: (order: Order, phase: OperationalPhase) => void; onToggleFocus: () => void }) {
  const router = useRouter();
  const matrixScrollRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"orders" | "wallet">("orders");
  const [dayOffset, setDayOffset] = useState(0);
  const [listMode, setListMode] = useState<"orders" | "help" | "dispatched" | "deleted">("orders");
  // La operación diaria empieza con la vista compacta para dedicar la pantalla
  // de la tablet a los cortes. Ruta, teléfono y comentario siguen disponibles
  // bajo “Mostrar datos” cuando se necesiten.
  const [showInfoColumns, setShowInfoColumns] = useState(false);
  const [zones, setZones] = useState<string[]>(serverRouteFilter);
  const [cuts, setCuts] = useState<string[]>([]);
  const [extraColumns, setExtraColumns] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editNotice, setEditNotice] = useState<string>();
  const [routePendingId, setRoutePendingId] = useState<string>();
  const [routeOverrides, setRouteOverrides] = useState<Record<string, string>>({});
  const [deletingId, setDeletingId] = useState<string>();
  const [preparedPendingKey, setPreparedPendingKey] = useState<string>();
  const [preparedOverrides, setPreparedOverrides] = useState<Record<string, boolean>>({});
  const [hiddenFormAlertIds, setHiddenFormAlertIds] = useState<string[]>([]);
  const [formAlertPendingId, setFormAlertPendingId] = useState<string>();
  const [draftRows, setDraftRows] = useState<Record<string, { routeName: string; notes: string; quantities: Record<string, string> }>>({});
  const searchTerms = useMemo(() => searchText(query).split(/[\s\-()+]+/).filter(Boolean), [query]);
  // "Hoy" se recalcula en cada refresco para que el panel avance solo al cambiar el día.
  const today = bogotaDay.format(new Date());
  const availability = wholesaleWindow();
  // La bandeja de ayuda es exclusiva para solicitudes originadas en el chat y sin
  // pedido. Los pedidos normales nunca se ocultan por su estado operativo.
  const ordersByServiceDay = useMemo(() => {
    const grouped = new Map<string, { help: Order[]; dispatched: Order[]; open: Order[] }>();
    allOrders.forEach((order) => {
      if (order.deletedAt) return;
      const day = serviceDay(order);
      const group = grouped.get(day) ?? { help: [], dispatched: [], open: [] };
      if (isHelpWithoutOrder(order)) group.help.push(order);
      else if (isClosed(order)) group.dispatched.push(order);
      else group.open.push(order);
      grouped.set(day, group);
    });
    return grouped;
  }, [allOrders]);
  const deletedOrdersByDay = useMemo(() => {
    const grouped = new Map<string, Order[]>();
    allOrders.forEach((order) => {
      if (!order.deletedAt) return;
      const day = wholesaleDeletedDay(order.deletedAt);
      grouped.set(day, [...(grouped.get(day) ?? []), order]);
    });
    return grouped;
  }, [allOrders]);
  const selectedDay = addDays(today, dayOffset);
  const selectedDayOrders = ordersByServiceDay.get(selectedDay);
  const chatHelpRequests = selectedDayOrders?.help ?? [];
  const dispatchedOrders = selectedDayOrders?.dispatched ?? [];
  const openOrders = selectedDayOrders?.open ?? [];
  const deletedOrders = deletedOrdersByDay.get(selectedDay) ?? [];
  const baseOrders = listMode === "help" ? chatHelpRequests : listMode === "dispatched" ? dispatchedOrders : listMode === "deleted" ? deletedOrders : openOrders;
  // Refleja la ruta elegida en el acto; el refresco del servidor confirma después
  // el dato persistido sin hacer que el operador espere viendo el valor anterior.
  const orders = useMemo(() => baseOrders.map((order) => routeOverrides[order.id]
    ? { ...order, route: routeOverrides[order.id] }
    : order), [baseOrders, routeOverrides]);
  const visibleFormAlerts = formSubmissionAlerts.filter((alert) => !hiddenFormAlertIds.includes(alert.id));
  const helpCount = chatHelpRequests.length + visibleFormAlerts.length;
  const dispatchedCount = dispatchedOrders.length;
  const deletedCount = deletedOrders.length;
  const orderCount = openOrders.length;
  const recordsByDay = (offset: number) => {
    const day = addDays(today, offset);
    if (listMode === "deleted") return deletedOrdersByDay.get(day)?.length ?? 0;
    const group = ordersByServiceDay.get(day);
    return (group?.open.length ?? 0) + (group?.help.length ?? 0);
  };
  const products = useMemo(() => productsForOrders(orders), [orders]);
  const orderCuts = useMemo(() => new Map(orders.map((order) => [
    order.id,
    new Set(products.filter((product) => productAmounts(order, product).length > 0).map((product) => product.name)),
  ])), [orders, products]);

  // Cada filtro calcula sus opciones con los demás filtros aplicados, como el
  // autofiltro de Excel. Se memoriza para que abrir un menú o un formulario no
  // recorra nuevamente toda la planilla.
  const zoneCounts = useMemo(() => {
    const counts = new Map<string, number>();
    orders.forEach((order) => {
      if (cuts.length && !cuts.some((cut) => orderCuts.get(order.id)?.has(cut))) return;
      if (!matchesSearch(order, searchTerms)) return;
      counts.set(order.route, (counts.get(order.route) ?? 0) + 1);
    });
    return counts;
  }, [cuts, orderCuts, orders, searchTerms]);
  const routeValues = useMemo(() => [...new Set([...wholesaleRoutes, unassignedWholesaleRoute, ...orders.map((order) => order.route)])], [orders]);
  const zoneOptions = useMemo(() => routeValues.map((zone) => ({ value: zone, label: wholesaleRouteLabel(zone), count: zoneCounts.get(zone) ?? 0 })), [routeValues, zoneCounts]);
  const cutCounts = useMemo(() => {
    const counts = new Map<string, number>();
    orders.forEach((order) => {
      if (zones.length && !zones.includes(order.route)) return;
      if (!matchesSearch(order, searchTerms)) return;
      orderCuts.get(order.id)?.forEach((cut) => counts.set(cut, (counts.get(cut) ?? 0) + 1));
    });
    return counts;
  }, [orderCuts, orders, searchTerms, zones]);
  const cutOptions = useMemo(() => products.filter((product) => cutCounts.has(product.name) || cuts.includes(product.name)).map((product) => ({ value: product.name, label: product.name, count: cutCounts.get(product.name) ?? 0 })), [cutCounts, cuts, products]);

  const visibleOrders = useMemo(() => orders.filter((order) => (
    (!zones.length || zones.includes(order.route))
    && (!cuts.length || cuts.some((cut) => orderCuts.get(order.id)?.has(cut)))
    && matchesSearch(order, searchTerms)
  )).sort((left, right) => {
    // El orden de las rutas es estable y no depende del orden en que el usuario
    // marcó las casillas del filtro. Dentro de cada ruta, ordena por negocio.
    const routeComparison = wholesaleRouteRank(left.route) - wholesaleRouteRank(right.route);
    if (routeComparison) return routeComparison;
    return wholesaleCustomerName(left).localeCompare(wholesaleCustomerName(right), "es", { sensitivity: "base" });
  }), [cuts, orderCuts, orders, searchTerms, zones]);
  const visibleProducts = useMemo(() => {
    const normallyVisibleProducts = products.filter((product) => {
      if (cuts.length) return cuts.includes(product.name) || (editing && extraColumns.includes(product.name));
      if (visibleOrders.some((order) => orderCuts.get(order.id)?.has(product.name))) return true;
      return editing && (extraColumns.includes(product.name) || visibleOrders.some((order) => draftRows[order.id]?.quantities[product.name]?.trim()));
    });
    return editing
      ? [...normallyVisibleProducts.filter((product) => !extraColumns.includes(product.name)), ...extraColumns.map((name) => products.find((product) => product.name === name)).filter((product): product is WholesaleProduct => Boolean(product))]
      : normallyVisibleProducts;
  }, [cuts, draftRows, editing, extraColumns, orderCuts, products, visibleOrders]);
  const hiddenProducts = products.filter((product) => !visibleProducts.includes(product));
  const categories = visibleProducts.reduce<Array<{ name: string; count: number }>>((groups, product) => {
    const last = groups.at(-1);
    if (last?.name === product.category) last.count += 1;
    else groups.push({ name: product.category, count: 1 });
    return groups;
  }, []);
  const totals = useMemo(() => visibleProducts.map((product) => productTotal(visibleOrders, product)), [visibleOrders, visibleProducts]);
  const visibleHelpWithoutOrder = visibleOrders.filter(isHelpWithoutOrder).length;
  const visibleOrderCount = visibleOrders.length - visibleHelpWithoutOrder;
  const visibleSummary = [
    visibleOrderCount > 0 ? `${visibleOrderCount} ${visibleOrderCount === 1 ? "pedido" : "pedidos"}` : "",
    visibleHelpWithoutOrder > 0 ? `${visibleHelpWithoutOrder} ${visibleHelpWithoutOrder === 1 ? "solicitud de ayuda" : "solicitudes de ayuda"}` : "",
  ].filter(Boolean).join(" · ");
  const hasFilters = zones.length > 0 || cuts.length > 0 || searchTerms.length > 0;
  const updateDashboardQuery = (nextZones: string[], nextPage = 1) => {
    const params = new URLSearchParams(window.location.search);
    if (nextZones.length) params.set("routes", nextZones.join(","));
    else params.delete("routes");
    if (nextPage > 1) params.set("page", String(nextPage));
    else params.delete("page");
    router.replace(`/dashboard${params.size ? `?${params.toString()}` : ""}`, { scroll: false });
  };
  const changeZones = (values: string[]) => {
    setZones(values);
    updateDashboardQuery(values);
  };
  const clearFilters = () => {
    const mustReloadUnfilteredOrders = zones.length > 0 || serverRouteFilter.length > 0;
    setZones([]);
    setCuts([]);
    setQuery("");
    if (mustReloadUnfilteredOrders) updateDashboardQuery([]);
  };
  const scrollMatrix = (left: number, top: number) => matrixScrollRef.current?.scrollBy({ left, top, behavior: "smooth" });
  const addExtraColumn = (name: string) => {
    if (!name) return;
    setExtraColumns((current) => current.includes(name) ? current : [...current, name]);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => matrixScrollRef.current?.scrollTo({ left: matrixScrollRef.current.scrollWidth, behavior: "smooth" })));
  };
  const saveRoute = async (order: Order, routeName: string) => {
    const previousRoute = order.route;
    setRouteOverrides((current) => ({ ...current, [order.id]: routeName }));
    setRoutePendingId(order.id);
    setEditNotice(undefined);
    const result = await updateWholesaleRoute(order.id, routeName);
    setRoutePendingId(undefined);
    setEditNotice(result.message);
    if (result.ok) router.refresh();
    else setRouteOverrides((current) => ({ ...current, [order.id]: previousRoute }));
  };

  const beginEditing = () => {
    setDraftRows(Object.fromEntries(orders.map((order) => [order.id, {
      routeName: order.route,
      notes: order.notes ?? "",
      quantities: Object.fromEntries(products.map((product) => [product.name, productQuantity(order, product)])),
    }])));
    setExtraColumns([]);
    setEditNotice(undefined);
    setEditing(true);
  };
  const stopEditing = () => { setEditing(false); setExtraColumns([]); };
  const updateDraft = (orderId: string, field: "notes" | string, value: string) => {
    setDraftRows((current) => ({
      ...current,
      [orderId]: field === "notes"
        ? { ...current[orderId], notes: value }
        : { ...current[orderId], quantities: { ...current[orderId]?.quantities, [field]: value } },
    }));
  };
  const saveTable = async () => {
    const changedRows = visibleOrders.flatMap((order) => {
      const original = {
        routeName: order.route,
        notes: order.notes ?? "",
        quantities: Object.fromEntries(visibleProducts.map((product) => [product.name, productQuantity(order, product)])),
      };
      const draft = draftRows[order.id] ?? original;
      const change = changedWholesaleTableRow(order.id, original, draft, visibleProducts.map((product) => product.name));
      return change ? [change] : [];
    });

    if (!changedRows.length) {
      setEditNotice("No hay cambios para guardar.");
      stopEditing();
      return;
    }

    setSaving(true);
    setEditNotice(undefined);
    const result = await updateWholesaleTable(changedRows);
    setSaving(false);
    setEditNotice(result.message);
    if (result.ok && result.updatedRows) {
      onRowsSaved(result.updatedRows);
      stopEditing();
      router.refresh();
    }
  };
  const advanceOrder = async (order: Order) => {
    setSaving(true);
    setEditNotice(undefined);
    const result = await scheduleWholesaleOrder(order.id, today);
    setSaving(false);
    setEditNotice(result.message);
    if (result.ok) router.refresh();
  };
  const removeOrder = async (order: Order) => {
    const customer = wholesaleCustomerName(order);
    if (!window.confirm(`¿Mover el pedido ${order.orderNumber} de ${customer} a Eliminados? Podrás restaurarlo después.`)) return;
    setDeletingId(order.id);
    setEditNotice(undefined);
    const result = await deleteWholesaleOrder(order.id);
    setDeletingId(undefined);
    setEditNotice(result.message);
    if (result.ok) router.refresh();
  };
  const restoreOrder = async (order: Order) => {
    setDeletingId(order.id);
    setEditNotice(undefined);
    const result = await restoreWholesaleOrder(order.id);
    setDeletingId(undefined);
    setEditNotice(result.message);
    if (result.ok) router.refresh();
  };
  const togglePrepared = async (order: Order, product: WholesaleProduct, current: boolean) => {
    const key = `${order.id}:${product.name}`;
    const next = !current;
    setPreparedPendingKey(key);
    setPreparedOverrides((values) => ({ ...values, [key]: next }));
    setEditNotice(undefined);
    const result = await setWholesaleProductPrepared(order.id, product.name, next);
    setPreparedPendingKey(undefined);
    setEditNotice(result.message);
    if (!result.ok) setPreparedOverrides((values) => ({ ...values, [key]: current }));
    else router.refresh();
  };
  const closeFormAlert = async (alert: FormSubmissionAlert, resolution: "resolved" | "dismissed") => {
    setFormAlertPendingId(alert.id);
    setEditNotice(undefined);
    const result = await closeFormSubmissionAlert(alert.id, resolution);
    setFormAlertPendingId(undefined);
    setEditNotice(result.message);
    if (result.ok) {
      setHiddenFormAlertIds((current) => [...current, alert.id]);
      router.refresh();
    }
  };
  if (view === "wallet" && isAdmin) return <><div className="wholesale-tabs"><button onClick={() => setView("orders")} type="button">Pedidos</button><button aria-current="page" type="button">Cartera</button></div><WholesaleWallet orders={allOrders.filter((order) => !order.deletedAt)} /></>;
  return (
    <>
    {isAdmin && !focused && <div className="wholesale-tabs"><button aria-current="page" type="button">Pedidos</button><button onClick={() => setView("wallet")} type="button">Cartera</button></div>}
    <section className="wholesale-workspace">
      <div className="section-toolbar">
        <div className="table-filters">
          <div aria-label="Día de despacho" className="day-navigator" role="group">
            <button aria-label="Día anterior" disabled={editing} onClick={() => setDayOffset((current) => current - 1)} title={`${recordsByDay(dayOffset - 1)} ${listMode === "deleted" ? "eliminados" : "pendientes"}`} type="button">‹</button>
            <span><strong>{serviceDayName(selectedDay, today) || "Despacho"}</strong>{dayLabel.format(new Date(`${selectedDay}T12:00:00Z`))}</span>
            <button aria-label="Día siguiente" disabled={editing} onClick={() => setDayOffset((current) => current + 1)} title={`${recordsByDay(dayOffset + 1)} ${listMode === "deleted" ? "eliminados" : "pendientes"}`} type="button">›</button>
            {dayOffset !== 0 && <button className="day-today" disabled={editing} onClick={() => setDayOffset(0)} type="button">Hoy</button>}
          </div>
          <FilterMenu label="Ruta" onChange={changeZones} options={zoneOptions} selected={zones} />
          <FilterMenu label="Corte" onChange={setCuts} options={cutOptions} selected={cuts} />
          <label className={query ? "table-search is-filtered" : "table-search"}>
            <Icon name="search" />
            <span className="sr-only">Buscar cliente, pedido o teléfono</span>
            <input onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setQuery(""); }} placeholder="Buscar cliente o teléfono" type="text" value={query} />
            {query && <button aria-label="Borrar búsqueda" onClick={() => setQuery("")} type="button">×</button>}
          </label>
          <div aria-label="Tipo de registro" className="request-mode-filters" role="group">
            <button aria-pressed={listMode === "orders"} className={listMode === "orders" ? "orders-filter is-active" : "orders-filter"} onClick={() => setListMode("orders")} type="button">Pedidos ({orderCount})</button>
            <button aria-pressed={listMode === "help"} className={listMode === "help" ? "help-filter is-active" : "help-filter"} onClick={() => { clearFilters(); setListMode("help"); }} type="button">Requiere ayuda ({helpCount})</button>
            <button aria-pressed={listMode === "dispatched"} className={listMode === "dispatched" ? "dispatched-filter is-active" : "dispatched-filter"} onClick={() => { clearFilters(); setListMode("dispatched"); }} type="button">Despachados ({dispatchedCount})</button>
            <button aria-pressed={listMode === "deleted"} className={listMode === "deleted" ? "deleted-filter is-active" : "deleted-filter"} onClick={() => { clearFilters(); setListMode("deleted"); }} type="button">Eliminados ({deletedCount})</button>
          </div>
          {hasFilters && <button className="clear-filters" onClick={clearFilters} type="button">Limpiar filtros</button>}
        </div>
        <div className="toolbar-actions">
          <button aria-label={focused ? "Mostrar menú superior" : "Ocultar menú superior y ampliar tabla"} aria-pressed={focused} className="outline-action icon-only-action focus-table-action" onClick={onToggleFocus} title={focused ? "Mostrar menú" : "Ampliar tabla"} type="button"><span aria-hidden="true">{focused ? "↓" : "↑"}</span></button>
          {!editing && !availability.closed && <button className="primary-action add-order-action" onClick={() => setCreatingOrder((current) => !current)} type="button">{creatingOrder ? "Cerrar pedido" : "+ Agregar pedido"}</button>}
          <button aria-pressed={!showInfoColumns} className="outline-action" onClick={() => setShowInfoColumns((current) => !current)} type="button">{showInfoColumns ? "Ocultar datos" : "Mostrar datos"}</button>
          {editing ? <>
            {hiddenProducts.length > 0 && <label className="zone-filter"><span className="sr-only">Agregar columna de corte</span><select aria-label="Agregar columna de corte" onChange={(event) => addExtraColumn(event.target.value)} value=""><option value="">+ Agregar corte</option>{hiddenProducts.map((product) => <option key={product.name} value={product.name}>{product.name}</option>)}</select></label>}
            <button className="outline-action" disabled={saving} onClick={stopEditing} type="button">Cancelar</button>
            <button className="primary-action" disabled={saving} onClick={() => void saveTable()} type="button">{saving ? "Guardando…" : "Guardar cambios"}</button>
          </> : <button className="outline-action" onClick={beginEditing} type="button"><Icon name="edit" /> Editar</button>}
          <button aria-label="Imprimir planilla" className="outline-action icon-only-action" disabled={!visibleOrders.length} onClick={() => { if (!printWholesaleOrders(visibleOrders, visibleProducts, selectedDay)) setEditNotice("Permite las ventanas emergentes para imprimir la planilla."); }} title="Imprimir planilla" type="button"><Icon name="print" /></button>
          <button aria-label="Descargar planilla en Excel" className="outline-action icon-only-action" disabled={!visibleOrders.length} onClick={() => void downloadWholesaleOrders(visibleOrders, visibleProducts, selectedDay, "planilla")} title="Descargar Excel" type="button"><Icon name="download" /></button>
        </div>
      </div>
      <WholesaleNotice message={availability.notice} />
      {creatingOrder && !availability.closed && <ManualWholesaleOrderForm onClose={() => setCreatingOrder(false)} orders={allOrders} />}
      {editNotice && <div className="table-edit-notice" role="status">{editNotice}</div>}
      {listMode === "help" && (formAlertsError || visibleFormAlerts.length > 0) ? <section aria-label="Formularios que requieren ayuda" className="form-intake-alerts">
        <header><div><span>Formularios del sistema</span><h2>Ingresos que requieren revisión</h2></div><Link href="/formularios">Ver historial completo</Link></header>
        {formAlertsError ? <p className="form-intake-alert-error" role="alert">{formAlertsError}</p> : null}
        <div>{visibleFormAlerts.map((alert) => <article key={alert.id}><strong>{alert.formType === "wholesale_registration" ? "Registro mayorista" : alert.formType === "wholesale_payment" ? "Comprobante de pago" : "Pedido mayorista"}</strong><span>{alert.businessName || "Cliente sin identificar"}{alert.phone ? ` · ${alert.phone}` : ""}</span><small>{dateTime.format(new Date(alert.submittedAt))}</small><p>{alert.errorMessage}</p><div className="form-alert-actions">{alert.phone && <a aria-label={`Abrir conversación de ${alert.businessName || alert.phone}`} className="row-icon-action tooltip-icon-action" data-tooltip="Abrir conversación" href={`/api/conversation/form-submission/${alert.id}`} rel="noreferrer" target="_blank"><Icon name="chat" /></a>}<button aria-label="Marcar como solucionado" className="dispatch-action is-done row-icon-action tooltip-icon-action" data-tooltip="Solucionado" disabled={formAlertPendingId === alert.id} onClick={() => void closeFormAlert(alert, "resolved")} type="button"><Icon name="check" /></button><button aria-label="Retirar de Requiere ayuda" className="delete-order-action row-icon-action tooltip-icon-action" data-tooltip="Eliminar alerta" disabled={formAlertPendingId === alert.id} onClick={() => void closeFormAlert(alert, "dismissed")} type="button"><Icon name="trash" /></button></div></article>)}</div>
      </section> : null}
      <div className="matrix-scroll-shell">
        <p className="matrix-scroll-hint">Desplázate arriba o abajo para recorrer pedidos y hacia los lados para ver todos los cortes.</p>
        <div aria-label="Controles de desplazamiento de la planilla" className="matrix-scroll-controls">
          <button aria-label="Subir en la planilla" onClick={() => scrollMatrix(0, -320)} type="button">↑</button>
          <button aria-label="Bajar en la planilla" onClick={() => scrollMatrix(0, 320)} type="button">↓</button>
          <button aria-label="Mover la planilla a la izquierda" onClick={() => scrollMatrix(-520, 0)} type="button">←</button>
          <button aria-label="Mover la planilla a la derecha" onClick={() => scrollMatrix(520, 0)} type="button">→</button>
        </div>
      <div aria-label="Planilla desplazable de pedidos mayoristas" className="matrix-scroll" ref={matrixScrollRef} tabIndex={0}>
        <table className={`order-matrix wholesale-matrix ${showInfoColumns ? "with-order-info" : "without-order-info"}`}>
          <thead>
            <tr className="category-row"><th colSpan={showInfoColumns ? 4 : 2}>Pedido recibido</th>{categories.map((category, index) => <th colSpan={category.count} key={`${category.name}-${index}`}>{category.name}</th>)}</tr>
            <tr><th>Cliente</th><th className="product-count-column" title="Productos"><span aria-hidden="true">P</span><span className="sr-only">Productos</span></th>{showInfoColumns && <><th>Teléfono</th><th>Ruta</th></>}{visibleProducts.map((product) => <th className={product.name === "Blanda" ? "is-blanda-column" : undefined} key={product.name} title={product.name === "Blanda" ? "C = Capón · L = Lomo · T = Tetafula · B = Calavera · R = Relajado/abierto" : undefined}>{product.name}{product.name === "Blanda" && <small className="unit-label">C/L/T/B/R</small>}</th>)}</tr>
          </thead>
          <tbody>
            {visibleOrders.map((order) => <tr className={isClosed(order) ? "is-dispatched" : undefined} key={order.id}>
              <th scope="row"><div className="matrix-client"><span><span className="client-heading-line" title={order.businessName && order.businessName !== order.customer ? order.businessName : order.customer}><strong>{order.businessName && order.businessName !== order.customer ? order.businessName : order.customer}</strong>{order.isTest ? <em className="test-order-badge">Prueba</em> : null}</span><small className="client-order-number">Pedido {order.orderNumber}</small>{isHelpWithoutOrder(order) && <><small className={`help-request-kind is-${order.helpCategory ?? "customer_help"}`}>Solicitud del cliente · {order.helpCategory === "payment_proof" ? "Comprobante por revisar" : order.helpCategory === "return_adjustment" ? "Devolución o ajuste" : order.helpCategory === "delivery_request" ? "Horario de entrega" : order.helpCategory === "order_assistance" ? "Ayuda con el pedido" : "Atención requerida"}</small><small className="help-request-reason" title={order.helpReason ?? order.notes}>{order.helpReason ?? order.notes}</small></>}</span><div className="matrix-row-actions"><ConversationLink order={order} /><FormSubmissionAction order={order} />{isAdmin && safeExternalUrl(order.formData?.payment_proof) && <a aria-label={`Abrir comprobante de ${order.orderNumber}`} className="payment-proof-link row-icon-action tooltip-icon-action" data-tooltip="Comprobante adjunto" href={safeExternalUrl(order.formData?.payment_proof)} rel="noreferrer" target="_blank"><Icon name="receipt" /><span className="sr-only">Ver comprobante adjunto</span></a>}{isAdmin && safeExternalUrl(order.helpAttachmentUrl) && <a aria-label={`Abrir archivo recibido de ${order.orderNumber}`} className="payment-proof-link row-icon-action tooltip-icon-action" data-tooltip={order.helpCategory === "payment_proof" ? "Revisar comprobante de pago" : "Revisar archivo del cliente"} href={safeExternalUrl(order.helpAttachmentUrl)} rel="noreferrer" target="_blank"><Icon name="receipt" /><span className="sr-only">Revisar archivo recibido</span></a>}{isHelpWithoutOrder(order)
                ? <><button aria-label="Marcar solicitud como solucionada" className="dispatch-action is-done row-icon-action tooltip-icon-action" data-tooltip="Solucionado" disabled={pendingId === order.id || editing} onClick={() => onResolveHelp(order)} type="button"><Icon name="check" /></button><span className="no-order-badge">Sin pedido</span></>
                : isClosed(order)
                  ? <button aria-label="Volver a pedidos pendientes" className="dispatch-action is-done row-icon-action tooltip-icon-action" data-tooltip="Volver a pedidos" disabled={pendingId === order.id || editing || Boolean(order.deletedAt)} onClick={() => onStatusChange(order, "new")} type="button">{pendingId === order.id ? "…" : <Icon name="undo" />}<span className="sr-only">Volver a pedidos pendientes</span></button>
                  : <>
                    <button aria-label="Marcar como despachado" className="dispatch-action row-icon-action tooltip-icon-action" data-tooltip="Despachado" disabled={availability.closed || pendingId === order.id || editing || Boolean(order.deletedAt)} onClick={() => onStatusChange(order, "dispatched")} type="button">{pendingId === order.id ? "…" : <Icon name="truck" />}<span className="sr-only">Marcar como despachado</span></button>
                    {!availability.closed && dayOffset > 0 && <button aria-label="Adelantar pedido a hoy" className="advance-action row-icon-action tooltip-icon-action" data-tooltip="Adelantar a hoy" disabled={saving || editing || Boolean(order.deletedAt)} onClick={() => void advanceOrder(order)} type="button"><Icon name="calendar" /><span className="sr-only">Adelantar pedido a hoy</span></button>}
                  </>}{listMode === "deleted"
                    ? <button aria-label={`Restaurar ${order.orderNumber}`} className="dispatch-action is-done row-icon-action tooltip-icon-action" data-tooltip="Restaurar pedido" disabled={deletingId === order.id || editing} onClick={() => void restoreOrder(order)} type="button">{deletingId === order.id ? "…" : <Icon name="undo" />}<span className="sr-only">Restaurar pedido</span></button>
                    : <button aria-label={`Eliminar ${order.orderNumber}`} className="delete-order-action row-icon-action tooltip-icon-action" data-tooltip="Mover a Eliminados" disabled={deletingId === order.id || editing} onClick={() => void removeOrder(order)} type="button">{deletingId === order.id ? "…" : <Icon name="trash" />}<span className="sr-only">Eliminar pedido</span></button>}</div></div></th>
              <td className="product-count-column"><strong>{orderProductCount(order)}</strong></td>
              {showInfoColumns && <>
                <td>{order.phone}</td>
                <td className={editing ? "matrix-route-cell is-editing" : "matrix-route-cell"}><select aria-label={`Ruta de ${order.businessName ?? order.customer}`} disabled={routePendingId === order.id} onChange={(event) => editing ? setDraftRows((current) => ({ ...current, [order.id]: { ...current[order.id], routeName: event.target.value } })) : void saveRoute(order, event.target.value)} value={editing ? draftRows[order.id]?.routeName ?? order.route : order.route}>{![...wholesaleRoutes, unassignedWholesaleRoute].includes(order.route as (typeof wholesaleRoutes)[number] | typeof unassignedWholesaleRoute) && <option value={order.route}>{order.route}</option>}<option value={unassignedWholesaleRoute}>Sin clasificar</option>{wholesaleRoutes.map((route) => <option key={route} value={route}>{wholesaleRouteLabel(route)}</option>)}</select></td>
              </>}
              {visibleProducts.map((product) => {
                const value = productQuantity(order, product);
                const preparedKey = `${order.id}:${product.name}`;
                const matchingItems = productItems(order, product);
                const storedPrepared = matchingItems.length > 0 && matchingItems.every((item) => item.prepared);
                const prepared = preparedOverrides[preparedKey] ?? storedPrepared;
                const placeholder = product.name === "Blanda" ? "5 C / 2 L / 1 R" : product.name === "Comodín" ? "2 producto" : "Cantidad";
                const title = product.name === "Blanda" ? "Usa C=capón, L=lomo, T=tetafula, B=calavera y R=relajado/abierto. Puedes añadir kg o lb si aplica." : product.name === "Comodín" ? "Escribe cantidad y nombre del producto. Ejemplo: 2 producto especial." : "Escribe el número y añade kg, lb o und solamente cuando corresponda.";
                const cellTitle = value && !editing ? `${title} Doble clic para marcar como ${prepared ? "pendiente" : "listo"}.` : title;
                return <td aria-label={value && !editing ? `${product.name} de ${order.orderNumber}: ${value}. ${prepared ? "Listo" : "Pendiente"}` : undefined} className={`${editing ? "matrix-quantity-cell is-editing" : value ? "matrix-quantity-cell has-value" : "matrix-quantity-cell"}${prepared ? " is-prepared" : ""}${preparedPendingKey === preparedKey ? " is-prepared-pending" : ""}${product.name === "Blanda" ? " is-blanda-column" : ""}`} key={product.name} onDoubleClick={value && !editing ? () => void togglePrepared(order, product, prepared) : undefined} onKeyDown={value && !editing ? (event) => { if (event.key === "Enter") void togglePrepared(order, product, prepared); } : undefined} tabIndex={value && !editing ? 0 : undefined} title={cellTitle}>{editing ? <input aria-label={`${product.name} de ${order.orderNumber}`} onChange={(event) => updateDraft(order.id, product.name, event.target.value)} placeholder={placeholder} title={title} value={draftRows[order.id]?.quantities[product.name] ?? ""} /> : value || ""}</td>;
              })}
            </tr>)}
            {!visibleOrders.length && <tr><td className="matrix-empty" colSpan={visibleProducts.length + (showInfoColumns ? 4 : 2)}>{hasFilters ? "Ningún pedido coincide con los filtros." : listMode === "deleted" ? "No hay pedidos eliminados en este día." : listMode === "dispatched" ? "No hay pedidos despachados para este día." : listMode === "help" ? "No hay solicitudes de ayuda para este día." : "No hay pedidos pendientes para este día."}</td></tr>}
          </tbody>
          {visibleOrders.length > 0 && visibleProducts.length > 0 && <tfoot><tr><th scope="row">{showInfoColumns ? "Total" : `Total · ${visibleSummary}`}</th><td className="product-count-column">{visibleOrders.reduce((sum, order) => sum + orderProductCount(order), 0)}</td>{showInfoColumns && <td colSpan={2}>{visibleSummary}</td>}{totals.map((total, index) => <td key={visibleProducts[index].name}>{total || "—"}</td>)}</tr></tfoot>}
        </table>
      </div>
      </div>
      {hasMoreOrders && <button className="outline-action load-more-orders" onClick={() => updateDashboardQuery(zones, loadedOrderPages + 1)} type="button">Cargar 100 pedidos anteriores</button>}
    </section></>
  );
}

export function OrdersPanel({ formAlertsError, formSubmissionAlerts = [], hasMoreOrders = false, initialOrders, loadedOrderPages = 1, loadError, retailCatalog = [], serverRouteFilter = [], viewer }: { formAlertsError?: string; formSubmissionAlerts?: FormSubmissionAlert[]; hasMoreOrders?: boolean; initialOrders: Order[]; loadedOrderPages?: number; loadError?: string; retailCatalog?: RetailCatalogProduct[]; serverRouteFilter?: string[]; viewer?: Viewer }) {
  const router = useRouter();
  const [orders, setOrders] = useState(initialOrders);
  // Sincroniza los datos refrescados del servidor sin remontar el panel (conserva día, filtros y edición).
  const [syncedOrders, setSyncedOrders] = useState(initialOrders);
  if (syncedOrders !== initialOrders) {
    setSyncedOrders(initialOrders);
    setOrders(initialOrders);
  }
  // Un operador solo trabaja con su segmento; el administrador puede cambiar entre ambos.
  const assignedType = viewer?.customerType ?? null;
  const [selectedType, setActiveType] = useState<CustomerType>("wholesale");
  const activeType = assignedType ?? selectedType;
  const [pendingId, setPendingId] = useState<string>();
  const [tableFocused, setTableFocused] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(loadError);
  const wholesale = orders.filter((order) => order.customerType === "wholesale");
  // Los mayoristas conservan sus eliminados para la vista de papelera. Minoristas
  // no tiene esa vista, así que no debe reinsertarlos cuando router.refresh()
  // sincroniza de nuevo los pedidos devueltos por el servidor.
  const retail = orders.filter((order) => order.customerType === "retail" && !order.deletedAt);
  const today = bogotaDay.format(new Date());
  const wholesaleTodayCount = wholesale.filter((order) => (
    serviceDay(order) === today && !isHelpWithoutOrder(order) && !isClosed(order)
  )).length;
  const retailTodayCount = retail.filter((order) => (
    serviceDay(order) === today && order.status !== "cancelled" && !isHelpWithoutOrder(order)
  )).length;
  const { soundEnabled, toggleSound } = useOrdersRealtime(assignedType ? [assignedType] : ["wholesale", "retail"]);

  // Los éxitos se ocultan; los errores permanecen hasta la siguiente acción
  // para que el operador pueda leerlos y reportarlos completos.
  useEffect(() => {
    if (!notice) return;
    if (/no se pudo|respondió \d{3}|no tiene|no se encontró|inválid|error/i.test(notice)) return;
    const timeout = window.setTimeout(() => setNotice(undefined), 4_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const moveOrder = async (order: Order, phase: OperationalPhase) => {
    const status = phaseStatus[phase]; setPendingId(order.id); setNotice(undefined);
    setOrders((current) => current.map((item) => item.id === order.id ? { ...item, status } : item));
    const result = await updateOrderStatus(order.id, status); if (!result.ok) {
      setOrders((current) => current.map((item) => item.id === order.id ? { ...item, status: order.status } : item));
      setNotice(result.message); setPendingId(undefined); return;
    }
    setNotice(result.message === "Estado actualizado."
      ? `${order.orderNumber} pasó a “${phaseLabels[phase]}” y se sincronizó con el pipeline.`
      : result.message);
    setPendingId(undefined);
  };

  const saveOrder = async (order: Order, details: EditableOrderDetails) => {
    setPendingId(order.id); setNotice(undefined);
    const result = await updateOrderDetails(order.id, details);
    if (!result.ok || !result.items) { setNotice(result.message); setPendingId(undefined); return false; }
    const savedItems = result.items;
    setOrders((current) => current.map((item) => item.id === order.id ? {
      ...item,
      customer: details.customer,
      phone: details.phone,
      address: details.address,
      notes: details.notes || undefined,
      paymentMethod: details.paymentMethod || undefined,
      deliveryFee: result.deliveryFee,
      items: savedItems,
    } : item));
    setNotice(`Los datos de ${order.orderNumber} fueron actualizados.`); setPendingId(undefined); router.refresh(); return true;
  };

  const changePaymentStatus = async (order: Order, paymentStatus: "paid" | "pending") => {
    setPendingId(order.id); setNotice(undefined);
    const result = await updateOrderPaymentStatus(order.id, paymentStatus);
    if (!result.ok) { setNotice(result.message); setPendingId(undefined); return; }
    setOrders((current) => current.map((item) => item.id === order.id ? { ...item, paymentStatus } : item));
    setNotice(result.message);
    setPendingId(undefined);
  };

  const resolveHelp = async (order: Order) => {
    setPendingId(order.id); setNotice(undefined);
    const result = await resolveOrderHelp(order.id);
    if (!result.ok) { setNotice(result.message); setPendingId(undefined); return; }
    setOrders((current) => current.map((item) => item.id === order.id ? { ...item, status: result.status } : item));
    setNotice(result.message); setPendingId(undefined);
  };

  const convertHelpToNew = async (order: Order) => {
    setPendingId(order.id); setNotice(undefined);
    const result = await convertRetailHelpToNewOrder(order.id);
    if (!result.ok) { setNotice(result.message); setPendingId(undefined); return; }
    setOrders((current) => current.map((item) => item.id === order.id ? {
      ...item,
      status: "received",
      helpRequest: false,
      items: result.items,
    } : item));
    setNotice(result.message); setPendingId(undefined); router.refresh();
  };

  const sendBill = async (order: Order) => {
    setPendingId(order.id); setNotice(undefined);
    const result = await sendRetailPaymentSummary(order.id);
    setNotice(result.message); setPendingId(undefined);
  };

  const advanceRetailOrder = async (order: Order) => {
    setPendingId(order.id); setNotice(undefined);
    const result = await scheduleRetailOrder(order.id, today);
    if (!result.ok) { setNotice(result.message); setPendingId(undefined); return; }
    setOrders((current) => current.map((item) => item.id === order.id ? { ...item, deliveryDate: today } : item));
    setNotice(result.message); setPendingId(undefined); router.refresh();
  };

  const removeRetailOrder = async (order: Order) => {
    if (!window.confirm(`¿Desea eliminar el pedido ${order.orderNumber} de ${order.customer}?`)) return;
    setPendingId(order.id); setNotice(undefined);
    const result = await deleteRetailOrder(order.id);
    if (!result.ok) { setNotice(result.message); setPendingId(undefined); return; }
    setOrders((current) => current.filter((item) => item.id !== order.id));
    setNotice(result.message); setPendingId(undefined); router.refresh();
  };

  const addRetailOrder = async (draft: ManualRetailOrderInput) => {
    setNotice(undefined);
    const result = await createManualRetailOrder(draft);
    setNotice(result.message);
    if (result.ok && result.createdOrder) {
      const createdOrder = result.createdOrder;
      setOrders((current) => current.some((order) => order.id === createdOrder.id)
        ? current
        : [createdOrder, ...current]);
      router.refresh();
    }
    return result;
  };

  return (
    <div className={tableFocused ? "orders-app is-table-focused" : "orders-app"}><main className="dashboard-content">
      {!tableFocused && <div className="dashboard-topbar">
        {!assignedType && <section aria-label="Tipo de cliente" className="segment-switch"><button aria-pressed={activeType === "wholesale"} onClick={() => { setActiveType("wholesale"); setNotice(undefined); }} type="button"><Icon name="truck" /><strong>Mayoristas</strong><b>{wholesaleTodayCount}</b></button><button aria-pressed={activeType === "retail"} onClick={() => { setActiveType("retail"); setNotice(undefined); }} type="button"><Icon name="shop" /><strong>Minoristas</strong><b>{retailTodayCount}</b></button></section>}
        {viewer && <div className="session-bar">
          <div className="session-identity" title={viewer.email}>
            <span className="session-avatar" aria-hidden="true">{viewer.email.slice(0, 1).toLocaleUpperCase("es")}</span>
            <span className="session-copy"><strong>{viewer.email}</strong><small>{viewer.role === "admin" ? "Administrador" : assignedType ? assignedType === "wholesale" ? "Equipo mayoristas" : "Equipo minoristas" : "Equipo mayoristas y minoristas"}</small></span>
          </div>
          <nav aria-label="Opciones de cuenta" className="session-actions">
            <button aria-label={soundEnabled ? "Desactivar sonido de pedidos nuevos" : "Activar sonido de pedidos nuevos"} aria-pressed={soundEnabled} className={soundEnabled ? "sound-toggle is-enabled" : "sound-toggle"} onClick={() => void toggleSound()} title={soundEnabled ? "Sonido activo · clic para desactivar" : "Activar sonido de pedidos nuevos"} type="button"><span aria-hidden="true">{soundEnabled ? "🔔" : "🔕"}</span></button>
            {(viewer.role === "admin" || viewer.customerType === null || viewer.customerType === "wholesale") && <Link href="/clientes-mayoristas">Clientes mayoristas</Link>}
            <Link href="/mi-cuenta" title="Cambiar mi contraseña">Cuenta</Link>
            {viewer.role === "admin" && <Link href="/usuarios">Usuarios</Link>}
            <form action={signOut}><button type="submit">Salir</button></form>
          </nav>
        </div>}
      </div>}
      {notice && <div className="operation-notice" role="status">{notice}</div>}
      {activeType === "wholesale" ? <WholesaleOrdersTable focused={tableFocused} formAlertsError={formAlertsError} formSubmissionAlerts={formSubmissionAlerts} hasMoreOrders={hasMoreOrders} isAdmin={viewer?.role === "admin"} loadedOrderPages={loadedOrderPages} onResolveHelp={(order) => void resolveHelp(order)} onRowsSaved={(savedRows) => setOrders((current) => {
        const updates = new Map(savedRows.map((row) => [row.orderId, row]));
        return current.map((order) => {
          const saved = updates.get(order.id);
          return saved ? { ...order, route: saved.routeName, notes: saved.notes, items: saved.items } : order;
        });
      })} onStatusChange={(order, phase) => void moveOrder(order, phase)} onToggleFocus={() => setTableFocused((current) => !current)} orders={wholesale} pendingId={pendingId} serverRouteFilter={serverRouteFilter} /> : <RetailPanel catalog={retailCatalog} onAdvance={(order) => void advanceRetailOrder(order)} onConvertHelpToNew={(order) => void convertHelpToNew(order)} onCreate={addRetailOrder} onDelete={(order) => void removeRetailOrder(order)} onMove={(order, phase) => void moveOrder(order, phase)} onPaymentChange={(order, status) => void changePaymentStatus(order, status)} onResolveHelp={(order) => void resolveHelp(order)} onSave={saveOrder} onSendBill={(order) => void sendBill(order)} orders={retail} pendingId={pendingId} />}
    </main></div>
  );
}
