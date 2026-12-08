import { getServerUser } from "@/lib/auth/server";
import { getInitialTheme } from "@/lib/server-theme";
import Workspace from "./Workspace";

export default async function Workbench({ children }: { children: React.ReactNode }) {
  const [user, theme] = await Promise.all([getServerUser(), getInitialTheme()]);
  return <Workspace user={user ? { name: user.name, email: user.email, image: user.image } : null} theme={theme}>{children}</Workspace>;
}
