"use client";

import { Laptop, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";

export const themes = ["system", "light", "dark"] as const;
export type Theme = typeof themes[number];

function subscribe(change: () => void) {
  window.addEventListener("commentiq-theme", change);
  return () => window.removeEventListener("commentiq-theme", change);
}

export function getTheme(): Theme {
  const theme = document.documentElement.dataset.theme;
  return theme === "light" || theme === "dark" ? theme : "system";
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.cookie = "commentiq_theme=" + theme + "; Path=/; Max-Age=31536000; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
  window.dispatchEvent(new Event("commentiq-theme"));
}

export default function ThemeControl({ initial = "system" }: { initial?: Theme }) {
  const theme = useSyncExternalStore(subscribe, getTheme, () => initial);
  const Icon = theme === "system" ? Laptop : theme === "light" ? Sun : Moon;
  return <label className="theme-control" title="Theme">
    <Icon size={16} aria-hidden="true" />
    <select aria-label="Color theme" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
      <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
    </select>
  </label>;
}
