export type RetailOrderAction = "new" | "append" | "replace" | "update";

function comparable(value: string) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function lines(value: string) {
  return String(value ?? "").split(/\r?\n|;+/).map((line) => line.trim()).filter(Boolean);
}

export function resolveRetailOrderAction(input: {
  requested?: RetailOrderAction;
  currentText?: string;
  incomingText?: string;
  hasOpenOrder: boolean;
}): Exclude<RetailOrderAction, "update"> {
  if (!input.hasOpenOrder || input.requested === "new") return "new";
  if (input.requested === "append" || input.requested === "replace") return input.requested;

  // Compatibilidad con el flujo anterior: un `update` parcial se trata como
  // anexo para no borrar los artículos que ya estaban guardados.
  const incoming = comparable(input.incomingText ?? "");
  const containsCurrentOrder = lines(input.currentText ?? "")
    .map(comparable)
    .filter(Boolean)
    .every((line) => incoming.includes(line));
  return containsCurrentOrder ? "replace" : "append";
}

export function mergeRetailOrderText(currentText: string, incomingText: string) {
  const seen = new Set<string>();
  return [...lines(currentText), ...lines(incomingText)].filter((line) => {
    const key = comparable(line);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join("\n");
}
