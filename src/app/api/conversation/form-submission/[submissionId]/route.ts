import { NextResponse } from "next/server";

import { requireViewer } from "@/lib/auth/viewer";
import { highLevelConversationUrl } from "@/lib/orders/highlevel-conversation-url";
import { findHighLevelConversationByPhone } from "@/lib/orders/highlevel-pipeline";
import { createClient } from "@/lib/supabase/server";

export async function GET(_request: Request, context: { params: Promise<{ submissionId: string }> }) {
  const viewer = await requireViewer();
  if (viewer.customerType === "retail") {
    return NextResponse.json({ error: "No tienes acceso a las alertas mayoristas." }, { status: 403 });
  }

  const { submissionId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) {
    return NextResponse.json({ error: "Alerta inválida." }, { status: 400 });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("form_submissions")
    .select("payload")
    .eq("id", submissionId)
    .maybeSingle();
  if (error || !data) {
    return NextResponse.json({ error: "No se encontró la alerta o no tienes acceso." }, { status: 404 });
  }

  const payload = data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)
    ? data.payload as Record<string, unknown>
    : {};
  const phone = typeof payload.phone === "string" ? payload.phone.trim() : "";
  if (!phone) return NextResponse.json({ error: "La alerta no tiene teléfono." }, { status: 404 });

  const found = await findHighLevelConversationByPhone(phone);
  if (!found.ok) return NextResponse.json({ error: found.message }, { status: 502 });
  if (!found.found || !found.context.locationId || !found.context.conversationId) {
    return NextResponse.json({ error: "No se encontró una conversación para este cliente." }, { status: 404 });
  }

  return NextResponse.redirect(highLevelConversationUrl(found.context.locationId, found.context.conversationId));
}
