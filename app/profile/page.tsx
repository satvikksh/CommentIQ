import type { Metadata } from "next";
import Workbench from "@/components/layout/Workbench";
import { requireUser } from "@/lib/auth/server";
import ProfileForm from "@/components/dashboard/ProfileForm";

export const metadata: Metadata = { title: "Profile" };
export default async function Profile() {
  const { name, email, image } = await requireUser();
  return <Workbench><div className="narrow stack"><h1>Profile</h1><ProfileForm initial={{ name, email, image: image ?? "" }} /></div></Workbench>;
}
