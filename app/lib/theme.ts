export function normalizeTheme(theme?: string | null): "light" | "dark" | "system" {
  return theme === "light" || theme === "dark" ? theme : "system";
}
