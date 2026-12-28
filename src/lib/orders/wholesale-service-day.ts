const bogotaDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Bogota",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// En la capacitación del 29 de octubre se acordó recibir para el despacho
// del mismo día los pedidos mayoristas enviados hasta las 5:00 a. m. (Bogotá).
const SERVICE_DAY_CUTOFF_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(day: string, amount: number) {
  return new Date(new Date(`${day}T12:00:00Z`).getTime() + amount * DAY_MS).toISOString().slice(0, 10);
}

function nextMonday(day: string) {
  let result = day;
  while (new Date(`${result}T12:00:00Z`).getUTCDay() !== 1) result = addDays(result, 1);
  return result;
}

// Algoritmo gregoriano de Meeus/Jones/Butcher para calcular el domingo de Pascua.
function easterSunday(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function colombianHolidays(year: number) {
  const easter = easterSunday(year);
  const fixed = ["01-01", "05-01", "07-20", "08-07", "12-08", "12-25"].map((date) => `${year}-${date}`);
  const mondayized = ["01-06", "03-19", "06-29", "08-15", "10-12", "11-01", "11-11"]
    .map((date) => nextMonday(`${year}-${date}`));
  const easterBased = [-3, -2, 43, 64, 71].map((days) => addDays(easter, days));
  return new Set([...fixed, ...mondayized, ...easterBased]);
}

const REOPENING = "2027-01-04";
export const wholesaleHolidayNotice = "Mayoristas · Entregamos pedidos hasta el 31 de diciembre y volvemos a entregar el 4 de enero. Del 1 al 3 de enero estamos de vacaciones y no recibimos pedidos.";
export const wholesaleClosedMessage = "Estamos de vacaciones. Del 1 al 3 de enero no recibimos ni entregamos pedidos mayoristas. Vuelve a hacer tu pedido a partir del 4 de enero.";

export function isWholesaleVacation(day: string) {
  return day >= "2027-01-01" && day < REOPENING;
}

export function wholesaleLocalDay(date: Date) {
  return bogotaDay.format(date);
}

export function wholesaleWindow(now = new Date()) {
  const day = wholesaleLocalDay(now);
  if (isWholesaleVacation(day)) return { closed: true, notice: wholesaleClosedMessage };
  if (day < "2026-12-28" || day >= REOPENING) return { closed: false, notice: "" };
  const afterCutoff = wholesaleServiceDay(now.toISOString()) === REOPENING;
  return {
    closed: false,
    notice: wholesaleHolidayNotice + (afterCutoff
      ? " Ya pasó el corte de las 5 a. m. Los pedidos nuevos se despacharán a partir del 4 de enero."
      : ""),
  };
}

export function isWholesaleOperatingDay(day: string) {
  if (isWholesaleVacation(day)) return false;
  const date = new Date(`${day}T12:00:00Z`);
  return date.getUTCDay() !== 0 && !colombianHolidays(date.getUTCFullYear()).has(day);
}

export function wholesaleServiceDay(receivedAt: string, requestedDeliveryDay?: string) {
  if (requestedDeliveryDay) return isWholesaleVacation(requestedDeliveryDay) ? REOPENING : requestedDeliveryDay;
  let day = bogotaDay.format(new Date(new Date(receivedAt).getTime() - SERVICE_DAY_CUTOFF_MS + DAY_MS));
  while (!isWholesaleOperatingDay(day)) day = addDays(day, 1);
  return day;
}

export function wholesaleDeletedDay(deletedAt: string) {
  return bogotaDay.format(new Date(deletedAt));
}
