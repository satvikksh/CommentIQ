"use client";

import { useEffect, useState } from "react";
import { adminFetch } from "./client";

export function useAdminData<T>(path: string) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  const key = path + "|" + version;
  useEffect(() => {
    let current = true;
    adminFetch<T>(path).then((data) => { if (current) setResult({ key, data }); },
      (error: Error) => { if (current) setResult({ key, error: error.message }); });
    return () => { current = false; };
  }, [key, path]);
  return { data: result?.key === key ? result.data : undefined, error: result?.key === key ? result.error : undefined,
    reload: () => setVersion((value) => value + 1) };
}

export function Loading() {
  return <div className="admin-skeleton" role="status" aria-label="Loading"><span /><span /><span /></div>;
}

export function Result({ message, error }: { message?: string; error?: string }) {
  return error ? <p className="notice danger" role="alert">{error}</p> : message ? <p className="notice" role="status">{message}</p> : null;
}

export function PageButtons({ page, total, limit, change }: { page: number; total: number; limit: number; change: (page: number) => void }) {
  return <div className="flex items-center gap-3">
    <button className="button" type="button" disabled={page <= 1} onClick={() => change(page - 1)}>Previous</button>
    <span className="meta-line">{total.toLocaleString("en-IN")} records · Page {page}</span>
    <button className="button" type="button" disabled={page * limit >= total} onClick={() => change(page + 1)}>Next</button>
  </div>;
}

export function Table({ columns, rows, empty = "No records match these filters." }: { columns: string[]; rows: { key: string; cells: React.ReactNode[] }[]; empty?: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return <div className="admin-table" tabIndex={0} role="region" aria-label={columns.join(", ")}>
    <table><thead><tr>{columns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(({ key, cells }) => <tr key={key}>{cells.map((cell, index) => <td key={columns[index]}>{cell}</td>)}</tr>)}</tbody></table></div>;
}

export function Confirmation({ password = false, reason = true }: { password?: boolean; reason?: boolean }) {
  return <div className="admin-form-grid">
    {reason && <label className="field">Audit reason<input name="reason" required minLength={8} maxLength={500} /></label>}
    {password && <label className="field">Administrator password<input name="password" type="password" maxLength={72} required autoComplete="current-password" /></label>}
    <label className="admin-check">Confirm this action<input type="checkbox" role="switch" name="confirm" required /></label>
  </div>;
}

