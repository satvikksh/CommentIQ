import type { Metadata } from "next";
import { getInitialTheme } from "@/lib/server-theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "CommentIQ — YouTube Comment Analysis", template: "%s · CommentIQ" },
  description: "Explore what viewers are asking, praising, and requesting in YouTube comments.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = await getInitialTheme();
  return <html lang="en" data-theme={theme}>
    <body><a className="skip-link" href="#main">Skip to content</a>{children}</body>
  </html>;
}
