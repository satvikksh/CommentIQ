import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import { getInitialTheme } from "@/lib/server-theme";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { website } = await getPlatform();
  return {
    title: { default: website.name + " — YouTube Comment Analysis", template: "%s · " + website.name },
    description: website.description,
    icons: {
      icon: [
        { url: "/favicon.ico", type: "image/x-icon", sizes: "16x16 32x32 48x48" },
        { url: "/commentiq-favicon.png", type: "image/png", sizes: "32x32" },
      ],
      apple: { url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" },
    },
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = await getInitialTheme();
  return <html lang="en" data-theme={theme}>
    <body><a className="skip-link" href="#main">Skip to content</a>{children}</body>
  </html>;
}
