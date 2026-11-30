import { normalizeProductName, toKilograms } from "./product-parser.ts";

export type RetailCatalogProduct = {
  id: string;
  name: string;
  catalogKey: string;
  pricePerKg?: number;
  pricePerUnit?: number;
  saleUnit?: "kg" | "und";
};

export type RetailInputItem = {
  product_name?: string;
  name?: string;
  quantity?: number;
  unit?: string;
  quantityKind?: "amount" | "quantity";
  preparation?: string;
  notes?: string;
  rawText?: string;
};

export type NormalizedRetailItem = {
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit: "kg" | "und";
  actual_quantity: number | null;
  preparation: string | null;
  notes: string | null;
  unit_price: number;
};

// En los chats de Fénix los clientes también abrevian "libras" como "L"
// (por ejemplo, "6L pechuga"). En pedidos de carne esa abreviatura se trata
// como libra; dejarla como una cantidad sin unidad la convertía en kilos.
const unitPattern = "(?:kg|kgs|kilo|kilos|kilogramo|kilogramos|lb|lbs|lib|libra|libras|l)";

export function normalizeRetailCustomerName(value: unknown) {
  const name = String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const normalized = normalizeProductName(name);
  if (!/[a-záéíóúñ]{2}/i.test(name)) return "";
  if (/^(?:any|cliente|cliente whatsapp|sin nombre|desconocido|unknown|n a|na|ninguno)$/.test(normalized)) return "";
  return name;
}

const retailAliases: Record<string, string> = {
  "asado tira": "asado de tira",
  bitifafra: "butifarra",
  bitifarra: "butifarra",
  capo: "capon",
  "chorizo cerdo": "chorizo de cerdo",
  "carne para desmechar": "carne blanda",
  "carne molida especial": "molida super especial",
  "costilla cerdo": "costilla de cerdo",
  "costilla especial res": "costilla especial de res",
  "costilla res": "costilla de res",
  "filete pechuga": "filete de pechuga",
  "hueso cerdo": "hueso de cerdo",
  "hueso paleta": "hueso paletero",
  "hueso pechuga": "hueso de pechuga",
  "hueso pollo": "hueso de pollo",
  "lomo ahumada": "lomo ahumado",
  "lomo cerdo": "lomo de cerdo",
  "molida especial": "molida super especial",
  muslo: "muslo colombina",
  "muslo colombia": "muslo colombina",
  "muslos colombia": "muslo colombina",
  "pata pollo": "pata de pollo",
  "pata res": "pata de res",
  "pechuga relajada": "filete relajado",
  "pechuga completa": "pechuga congelada",
  pechuga: "pechuga congelada",
  "pezuña cerdo": "pezuña de cerdo",
  "piel cerdo": "piel de cerdo",
  "pierna pernil": "pernil mixto contramuslo",
  "pierna y pernil": "pernil mixto contramuslo",
  "pierna perniles": "pernil mixto contramuslo",
  pollo: "pollo entero",
  "pulpa cerdo": "pulpa de cerdo",
  sobrebarriga: "sobre barriga delgada",
  "sobre barriga": "sobre barriga delgada",
  churrasco: "lomo ancho",
};

function singularToken(token: string) {
  if (token.length > 5 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function comparable(value: string) {
  const normalized = normalizeProductName(value);
  const singular = normalized
    .split(" ")
    .filter(Boolean)
    .map(singularToken)
    .join(" ");
  const cleaned = singular
    .split(" ")
    .filter((token) => token && !["porfavor", "porfa", "xfa", "por", "favor"].includes(token))
    .join(" ");
  return (retailAliases[normalized] ?? retailAliases[singular] ?? retailAliases[cleaned] ?? cleaned)
    .split(" ")
    // La lista de Fénix conserva el nombre histórico "Atravessado", mientras
    // los clientes escriben normalmente "atravesado". Es el mismo corte y la
    // corrección se limita a la comparación; el pedido original no se altera.
    .map((token) => token === "atravesado" ? "atravessado" : token)
    .filter((token) => token && !["de", "del", "la", "el", "para", "carne"].includes(token))
    .join(" ");
}

function title(value: string) {
  return value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) => index === 0
      ? `${word[0]?.toLocaleUpperCase("es") ?? ""}${word.slice(1).toLocaleLowerCase("es")}`
      : word.toLocaleLowerCase("es"))
    .join(" ");
}

function numericValue(value: string) {
  const compact = value.replace(/\s/g, "");
  if (/^\d{1,3}(?:\.\d{3})+$/.test(compact)) return Number(compact.replace(/\./g, ""));
  if (/^\d{1,3}(?:,\d{3})+$/.test(compact)) return Number(compact.replace(/,/g, ""));
  return Number(compact.replace(",", "."));
}

export function matchRetailProduct(value: string, catalog: readonly RetailCatalogProduct[]) {
  const wanted = comparable(value);
  if (!wanted) return undefined;

  // "Pulpa de cerdo" y "pata de cerdo" son productos distintos. La
  // similitud de las palabras no puede convertir pulpa en pata, incluso si el
  // nombre corto del catálogo minorista es simplemente "Pulpa".
  const wantedTokens = new Set(wanted.split(" "));
  if (wantedTokens.has("pulpa") && wantedTokens.has("cerdo")) {
    const porkPulp = catalog.find((product) => {
      const candidate = comparable(`${product.name} ${product.catalogKey}`);
      return /\bpulpa\b/.test(candidate) && /\bcerdo\b/.test(candidate) && !/\bpata\b/.test(candidate);
    });
    if (porkPulp) return porkPulp;
  }

  // Regla operativa de Fénix: cuando el cliente pide simplemente "carne
  // molida" se despacha la súper especial. La corriente solo se selecciona
  // cuando el cliente la menciona expresamente. Esta prioridad evita que el
  // orden del catálogo o el emparejamiento aproximado cambien la decisión.
  if (/\bmolida\b/.test(wanted)) {
    const requestedCurrent = /\bcorriente\b/.test(wanted);
    const preferredGroundBeef = catalog.find((product) => {
      const candidate = comparable(`${product.name} ${product.catalogKey}`);
      if (!/\bmolida\b/.test(candidate)) return false;
      return requestedCurrent
        ? /\bcorriente\b/.test(candidate)
        : /\b(?:super\s+)?especial\b/.test(candidate) && !/\bcorriente\b/.test(candidate);
    });
    if (preferredGroundBeef) return preferredGroundBeef;
  }

  const exact = catalog.find((product) => comparable(product.name) === wanted);
  if (exact) return exact;

  const ranked = catalog.map((product) => {
    const candidate = comparable(product.name);
    const candidateTokens = new Set(candidate.split(" "));
    const common = [...wantedTokens].filter((token) => candidateTokens.has(token)).length;
    const coverage = common / Math.max(wantedTokens.size, candidateTokens.size);
    const contained = wanted.includes(candidate) || candidate.includes(wanted);
    const category = normalizeProductName(product.catalogKey.split(":")[0] ?? "");
    const categoryBonus = wantedTokens.has(category) ? 0.2 : 0;
    // Si dos nombres están contenidos (por ejemplo "Chuleta" y "Chuleta
    // ahumada"), gana el más específico y no el primero que devolvió la base.
    return { product, score: (contained ? 1 + common / 100 : coverage) + categoryBonus };
  }).sort((left, right) => right.score - left.score);

  if (!ranked[0] || ranked[0].score < 0.6) return undefined;
  if (ranked[1] && ranked[0].score === ranked[1].score && ranked[0].product.name === ranked[1].product.name) {
    const wantedCategory = [...wantedTokens].find((token) => ["res", "cerdo", "pollo", "pescado"].includes(token));
    if (!wantedCategory) return undefined;
  }
  return ranked[0].product;
}

export function retailCatalogPrice(value: string, unit: string, catalog: readonly RetailCatalogProduct[]) {
  const product = matchRetailProduct(value, catalog);
  if (!product) return undefined;
  const saleUnit = product.saleUnit ?? (unit === "und" && product.pricePerUnit != null ? "und" : "kg");
  const amount = saleUnit === "und" ? product.pricePerUnit : product.pricePerKg;
  if (!Number.isFinite(amount) || Number(amount) <= 0) return undefined;
  return { product, amount: Number(amount), unit: saleUnit };
}

function parsedLine(item: RetailInputItem) {
  const rawText = String(item.rawText ?? item.product_name ?? item.name ?? "").trim();
  const weight = rawText.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*(${unitPattern})\\b\\s*(?:de\\s+)?(.+)$`, "i"));
  if (weight) {
    return {
      rawText,
      productText: weight[3].trim(),
      quantity: numericValue(weight[1]),
      unit: weight[2],
      amount: null,
    };
  }

  // El agente conserva el pedido literalmente, por lo que es común recibir
  // "punta gorda 2 kilos" en vez de "2 kilos de punta gorda".
  const trailingWeight = rawText.match(new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*(${unitPattern})\\b(?:\\s+.*)?$`, "i"));
  if (trailingWeight) {
    return {
      rawText,
      productText: trailingWeight[1].trim(),
      quantity: numericValue(trailingWeight[2]),
      unit: trailingWeight[3],
      amount: null,
    };
  }

  // WhatsApp/autocorrect suele dejar "mil" como "miñ" o "min". Solo se
  // acepta justo después de la cifra para no convertir texto libre en dinero.
  const byAmount = rawText.match(/^(por\s+)?\$?\s*([\d.,]+)\s*(mil|miñ|min|k)?\s*(?:pesos?)?\s*(?:(?:de|en)\s+)?(.+)$/i);
  if (byAmount && (byAmount[3] || numericValue(byAmount[2]) >= 1_000 || /^por\s+\$?/i.test(rawText) || rawText.startsWith("$"))) {
    let amount = numericValue(byAmount[2]);
    if (byAmount[3] && amount < 1_000) amount *= 1_000;
    return { rawText, productText: byAmount[4].trim(), quantity: null, unit: "COP", amount };
  }

  // En el ingreso manual es frecuente escribir el producto primero y dejar el
  // presupuesto entre paréntesis: "Pulpa de cerdo (50.000)".
  const trailingAmount = rawText.match(/^(.+?)\s*\(\s*\$?\s*([\d.,]+)\s*(mil|k)?\s*(?:pesos?)?\s*\)$/i);
  if (trailingAmount) {
    let amount = numericValue(trailingAmount[2]);
    if (trailingAmount[3] && amount < 1_000) amount *= 1_000;
    return { rawText, productText: trailingAmount[1].trim(), quantity: null, unit: "COP", amount };
  }

  // Cantidades por pieza no tienen equivalencia segura a kilos. Se usa 1 kg
  // provisional para aplicar el precio del catálogo y se conserva la línea
  // original en notes para que el operario defina el peso real en el panel.
  const counted = rawText.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*(?:(?:unidades?|unds?|piezas?|alas?|muslos?|colombinas?))?$/i);
  if (counted) {
    return {
      rawText,
      productText: counted[1].trim(),
      quantity: numericValue(counted[2]),
      unit: "und",
      amount: null,
    };
  }

  const plainQuantity = rawText.match(/^(\d+(?:[.,]\d+)?)\s+(?:de\s+)?(.+)$/i);
  if (plainQuantity) {
    const productText = plainQuantity[2].trim();
    const countedProduct = /\b(?:chuletas?|pechugas?|pollos?\s+enteros?|patas?\s+de\s+res|piernas?\s+(?:y\s+)?pernil(?:es)?)\b/i.test(productText);
    return {
      rawText,
      productText,
      quantity: numericValue(plainQuantity[1]),
      unit: countedProduct ? "und" : "kg",
      amount: null,
    };
  }

  const structuredQuantity = Number(item.quantity);
  const isAmount = item.quantityKind === "amount" || normalizeProductName(String(item.unit ?? "")) === "cop";
  if (isAmount && Number.isFinite(structuredQuantity) && structuredQuantity > 0) {
    return { rawText, productText: String(item.product_name ?? item.name ?? rawText).trim(), quantity: null, unit: "COP", amount: structuredQuantity };
  }
  const suppliedUnit = normalizeProductName(String(item.unit ?? "kg"));
  const countedUnit = ["unidad", "unidades", "und", "unds", "pieza", "piezas"].includes(suppliedUnit);
  return {
    rawText,
    productText: String(item.product_name ?? item.name ?? rawText).trim(),
    quantity: Number.isFinite(structuredQuantity) && structuredQuantity > 0 ? structuredQuantity : 1,
    unit: countedUnit ? "und" : String(item.unit ?? "kg").trim() || "kg",
    amount: null,
  };
}

function isRetailAdministrativeLine(value: string) {
  const normalized = normalizeProductName(value)
    .replace(/^[-*•]+\s*/, "")
    .trim();
  if (!normalized) return true;

  // Estos renglones completan el cliente o la entrega; nunca son productos.
  // Es común que el extractor los conserve junto a una lista escrita en un
  // solo mensaje (nombre, dirección, barrio y forma de pago).
  if (/^(?:a nombre (?:de|del)|nombre(?: del cliente)?|direccion|domicilio|barrio|urbanizacion|ciudadela|metodo de pago|forma de pago|medio de pago|telefono|celular|documento|cedula|nit)\b/.test(normalized)) return true;
  if (/^(?:pago(?: por)? )?(?:transferencia|efectivo|nequi|daviplata|bancolombia|contraentrega)$/.test(normalized)) return true;

  // Indicaciones generales sin producto ni cantidad deben permanecer en el
  // texto original del pedido, pero no convertirse en artículos de 1 kg.
  if (/^(?:por favor|favor|porfa|xfa)\b/.test(normalized)
    && !/\b\d+(?:[.,]\d+)?\s*(?:kg|kilo|lb|libra|unidad|und|mil|k|pesos?)\b/.test(normalized)) return true;
  return /^(?:carnes|productos|pedido)\s*:?$/.test(normalized);
}

export function normalizeRetailItems(
  supplied: readonly RetailInputItem[],
  rawOrderText: string,
  catalog: readonly RetailCatalogProduct[],
) {
  // El extractor puede convertir una lista con saltos de línea en una sola
  // frase separada por comas. Una coma decimal (1,5 kg) no divide productos;
  // una coma seguida por la cantidad del siguiente renglón sí lo hace.
  const fallback: RetailInputItem[] = rawOrderText
    .split(/\r?\n|;+|(?<!\d),(?=\s*(?:[-*•]\s*)?\$?\s*\d)/)
    // La numeración de lista exige un espacio después del punto o paréntesis.
    // Sin esa condición, "1.5 libras" perdía "1." y terminaba como "5 libras".
    .map((line) => line.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, "").trim())
    .filter(Boolean)
    .map((rawText) => ({ rawText }));
  // rawOrderText es la fuente fiel: evita corrupciones del paso estructurado
  // (por ejemplo, interpretar "1 kilo" como "1k" y dejar "ilo de...").
  // Los datos administrativos se conservan en source_payload, pero no llegan
  // a order_items ni aparecen como productos pendientes de precio.
  const cleanFallback = fallback.filter((item) => !isRetailAdministrativeLine(String(item.rawText ?? "")));
  const cleanSupplied = supplied.filter((item) => !isRetailAdministrativeLine(String(item.rawText ?? item.product_name ?? item.name ?? "")));
  const input = rawOrderText.trim() ? cleanFallback : cleanSupplied;

  return input.slice(0, 100).map((item): NormalizedRetailItem | null => {
    const parsed = parsedLine(item);
    if (!parsed.productText) return null;
    const product = matchRetailProduct(parsed.productText, catalog);
    const pricedByUnit = product?.saleUnit === "und";
    const unitPrice = pricedByUnit ? product.pricePerUnit ?? 0 : product?.pricePerKg ?? 0;
    const counted = parsed.unit === "und" || pricedByUnit;
    const parsedUnit = /^l$/i.test(parsed.unit) ? "lb" : parsed.unit;
    const normalizedQuantity = parsed.amount != null
      ? (unitPrice > 0 ? parsed.amount / unitPrice : 1)
      : counted ? Number(parsed.quantity) : toKilograms(Number(parsed.quantity), parsedUnit).quantity;
    if (!Number.isFinite(normalizedQuantity) || normalizedQuantity <= 0) return null;

    const canonicalName = product?.name ?? title(parsed.productText);
    const sourceNote = parsed.rawText && comparable(parsed.rawText) !== comparable(canonicalName)
      ? parsed.rawText.slice(0, 500)
      : "";
    return {
      product_id: product?.id ?? null,
      product_name: canonicalName.slice(0, 180),
      quantity: Math.round(normalizedQuantity * 1_000) / 1_000,
      unit: counted ? "und" : "kg",
      // Para pesos explícitos, la cantidad normalizada es también el peso real
      // inicial. Las piezas cobradas por kilo siguen pendientes hasta pesarlas.
      actual_quantity: pricedByUnit || !counted ? Math.round(normalizedQuantity * 1_000) / 1_000 : null,
      preparation: String(item.preparation ?? "").trim().slice(0, 250) || null,
      notes: String(item.notes ?? sourceNote).trim().slice(0, 500) || null,
      unit_price: unitPrice,
    };
  }).filter((item): item is NormalizedRetailItem => Boolean(item));
}

export function retailHelpOrderText(value: string) {
  const text = String(value ?? "").replace(/\r/g, "").trim();
  if (!text) return "";

  // Las solicitudes de ayuda guardan la transcripción completa. Al convertir
  // una alerta en pedido solo deben recuperarse las líneas de productos que
  // escribió el cliente, nunca las preguntas o respuestas del agente.
  const hasSpeakers = /(?:^|\n)\s*(?:CLIENTE|FÉNIX J\.A\.):/i.test(text);
  const customerText = hasSpeakers
    ? text
      .split(/(?=(?:^|\n)\s*(?:CLIENTE|FÉNIX J\.A\.):)/i)
      .filter((part) => /^\s*CLIENTE:/i.test(part))
      .map((part) => part.replace(/^\s*CLIENTE:\s*/i, ""))
      .join("\n")
    : text;

  return customerText
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]\s*)?/, "").trim())
    .map((line) => line
      .replace(/^(\d+(?:[.,]\d+)?)\s*[-–—]\s*/, "$1 ")
      .replace(/\s*\(?\s*para\s*\(?\s*\d+\s+porciones?\s*\)?\s*\)?\s*$/i, "")
      .trim())
    .filter((line) => /^(?:pedido\s*)?#?\s*\d+(?:[.,]\d+)?\s+(?:[a-záéíóúñ]|(?:kg|kgs|lb|lbs)\b)/i.test(line))
    .join("\n");
}

export function requiresRetailHelp(reason: string) {
  const normalized = normalizeProductName(reason);
  // Es una descripción de producto, no una solicitud de aclaración. Aunque el
  // agente la considere ambigua, debe entrar a Nuevos para que el operario
  // complete el corte y el precio desde Editar.
  if (/\bcarne\s+(?:en\s+)?trocitos\b/.test(normalized)) return false;
  return /\b(?:asesor|asesoria|humano|persona|aclar|aclaracion|duda|confirmar|confirmacion|no entend|ayuda|atencion humana|comprobante(?: de)? pago|soporte de pago|recibo de pago)\b/.test(normalized);
}

export function isDirectRetailOrderPhrase(value: string) {
  return /\bcarne\s+(?:en\s+)?trocitos\b/.test(normalizeProductName(value));
}

export function isStandaloneRetailHelpPayload(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return (value as Record<string, unknown>).helpWithoutOrder === true;
}
