import type { Metadata } from "next";
import AuthForm from "@/components/auth/AuthForm";
import { recoveryConfigured } from "@/lib/auth/auth";

export const metadata: Metadata = { title: "Forgot password" };
export default function ForgotPassword() {
  return <AuthForm mode="forgot" recoveryAvailable={recoveryConfigured} />;
}
