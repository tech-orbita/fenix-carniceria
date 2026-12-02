export function safeReturnPath(value: string | null | undefined) {
  if (!value) return "/";

  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return "/";

  try {
    const url = new URL(path, "https://fenix.local");
    if (url.origin !== "https://fenix.local" || url.pathname === "/login") return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
