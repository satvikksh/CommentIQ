import { getServerUser } from "@/lib/auth/server";
import { getInitialTheme } from "@/lib/server-theme";
import { activeAnnouncements, getPlatform } from "@/services/platform";
import Announcements from "./Announcements";
import Workspace from "./Workspace";
import { getWallet, publicWallet } from "@/services/token-wallet";

export default async function Workbench({ children }: { children: React.ReactNode }) {
  const [user, theme, settings] = await Promise.all([getServerUser(), getInitialTheme(), getPlatform()]);
  const wallet = user ? publicWallet(await getWallet(user.id)) : undefined;
  const announcements = await activeAnnouncements("workspace", user?.id, wallet?.availableBalance);
  return <Workspace user={user ? { name: user.name, email: user.email, image: user.image } : null} wallet={wallet} theme={theme} features={settings.features} name={settings.website.name}><Announcements rows={announcements} />{children}</Workspace>;
}
