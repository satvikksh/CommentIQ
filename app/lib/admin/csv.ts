export function csvResponse(name: string, rows: unknown[][]) {
  const field = (value: unknown) => {
    const text = value instanceof Date ? value.toISOString() : value == null ? "" :
      typeof value === "object" ? JSON.stringify(value) : String(value);
    const prefix = /^[\s\u0000-\u001f]*[=+@-]/.test(text) && typeof value !== "number" ? "'" : "";
    return '"' + prefix + text.replaceAll('"', '""') + '"';
  };
  return new Response(rows.map((row) => row.map(field).join(",")).join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="' + name + '.csv"', "Cache-Control": "private, no-store" },
  });
}

