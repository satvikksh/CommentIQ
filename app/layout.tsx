import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import { getInitialTheme } from "@/lib/server-theme";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { website } = await getPlatform();
  return {
    title: { default: website.name + " — YouTube Comment Analysis", template: "%s · " + website.name },
    description: website.description,
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = await getInitialTheme();
  return <html lang="en" data-theme={theme}>
    <body><a className="skip-link" href="#main">Skip to content</a>{children}</body>
  </html>;
}
