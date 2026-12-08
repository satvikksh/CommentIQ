import type { Metadata } from "next";
import { redirect } from "next/navigation";
import AuthForm from "@/components/auth/AuthForm";
import { getServerUser } from "@/lib/auth/server";
import { safeCallback } from "@/lib/auth/validation";

export const metadata: Metadata = { title: "Create account" };
export default async function Register({ searchParams }: { searchParams: Promise<{ callbackUrl?: string }> }) {
  const { callbackUrl } = await searchParams;
  const callback = safeCallback(typeof callbackUrl === "string" ? callbackUrl : null);
  if (await getServerUser()) redirect(callback);
  return <AuthForm mode="register" callback={callback} />;
}
