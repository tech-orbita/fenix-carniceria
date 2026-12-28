"use client";

import { useEffect, useState } from "react";
import { wholesaleWindow } from "@/lib/orders/wholesale-service-day";

export type WholesaleAvailability = ReturnType<typeof wholesaleWindow>;

export function useWholesaleAvailability(initial: WholesaleAvailability) {
  const [availability, setAvailability] = useState(initial);
  useEffect(() => {
    function refresh() {
      const next = wholesaleWindow();
      setAvailability(current => current.notice === next.notice ? current : next);
    }
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return availability;
}

export function WholesaleNotice({ message }: { message: string }) {
  if (!message) return null;
  return <aside className="wholesale-calendar" role="status">{message}</aside>;
}
