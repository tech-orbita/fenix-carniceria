"use server";

import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { safeReturnPath } from "@/lib/auth/return-path";

export type SignInState = { message?: string; email?: string };

export async function signIn(_state: SignInState, formData: FormData): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const returnPath = safeReturnPath(String(formData.get("next") ?? ""));
  if (!email || !password) return { message: "Escribe tu correo y contraseña.", email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { message: "Correo o contraseña incorrectos.", email };

  redirect(returnPath);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
