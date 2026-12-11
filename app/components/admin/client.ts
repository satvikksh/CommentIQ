export async function adminFetch<T>(path: string, method = "GET", value?: unknown): Promise<T> {
  const response = await fetch("/api/admin/" + path, {
    method, cache: "no-store", ...(value === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "login") window.location.assign("/adminlogin");
    throw new Error(result.error || "The request could not be completed.");
  }
  return result.data as T;
}

export const displayDate = (value: unknown) => typeof value === "string" ? new Date(value).toLocaleString("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
}) : "—";

