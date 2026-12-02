import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/common";
import { useT } from "../i18n";
import { downloadXlsx } from "../xlsx";

/** Columns people can use, with the header text in the template. */
const COLUMNS: { key: string; header: string; also?: string[] }[] = [
  { key: "code", header: "Employee number", also: ["employee no", "emp no", "id", "employee id", "code"] },
  { key: "nameEn", header: "Name in English", also: ["name", "full name", "english name"] },
  { key: "nameBn", header: "Name in Bangla", also: ["bangla name", "নাম"] },
  { key: "deviceUserId", header: "Device ID", also: ["device user id", "user id", "machine id"] },
  { key: "branch", header: "Branch" },
  { key: "department", header: "Department" },
  { key: "designation", header: "Designation", also: ["job title", "title", "position"] },
  { key: "joinedOn", header: "Joined on", also: ["joining date", "date of joining", "doj", "joined"] },
  { key: "phone", header: "Phone", also: ["mobile", "mobile number", "phone number"] },
  { key: "email", header: "Email" },
  { key: "gender", header: "Gender" },
  { key: "dateOfBirth", header: "Date of birth", also: ["dob", "birth date"] },
  { key: "nationalId", header: "National ID", also: ["nid"] },
  { key: "paymentMethod", header: "Paid by", also: ["payment method"] },
  { key: "bankName", header: "Bank" },
  { key: "bankAccountNo", header: "Account number", also: ["bank account", "account no"] },
  { key: "walletProvider", header: "Wallet", also: ["mobile wallet"] },
  { key: "walletNumber", header: "Wallet number", also: ["bkash", "nagad", "bkash number"] },
];

const DATE_KEYS = new Set(["joinedOn", "dateOfBirth"]);
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** 2024-03-01, 01/03/2024, 1-3-2024 or 1-Mar-2024 → 2024-03-01. Day first, as in Bangladesh. */
export function normalizeDate(v: string): string {
  const t = v.trim();
  if (!t) return "";
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  m = /^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-,]+(\d{4})$/.exec(t);
  if (m && MONTHS.includes(m[2]!.toLowerCase())) return `${m[3]}-${String(MONTHS.indexOf(m[2]!.toLowerCase()) + 1).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  return t;
}

/** Rows from text pasted out of Excel (tabs) or a CSV file (commas, quotes). */
export function parseTable(text: string): string[][] {
  const clean = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const firstLine = clean.split("\n")[0] ?? "";
  const sep = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function columnFor(header: string): string | null {
  const h = header.trim().toLowerCase();
  for (const c of COLUMNS) if (c.key.toLowerCase() === h || c.header.toLowerCase() === h || c.also?.includes(h)) return c.key;
  return null;
}

interface Result {
  created: number;
  updated: number;
  newBranches: string[];
  newDepartments: string[];
  newDesignations: string[];
  problems: { row: number; message: string }[];
  saved: boolean;
}

export function EmployeeImport() {
  const t = useT();
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const table = parseTable(text);
  const headers = table[0] ?? [];
  const mapping = headers.map(columnFor);
  const unknown = headers.filter((_, i) => !mapping[i] && headers[i]!.trim());
  const rows = table.slice(1).map((r) => {
    const o: Record<string, string> = {};
    mapping.forEach((key, i) => {
      if (!key) return;
      let v = (r[i] ?? "").trim();
      if (DATE_KEYS.has(key)) v = normalizeDate(v);
      if (key === "gender") v = v.toLowerCase().startsWith("f") ? "female" : v.toLowerCase().startsWith("m") ? "male" : v ? "other" : "";
      if (key === "paymentMethod") v = /bank/i.test(v) ? "bank" : /bkash|nagad|rocket|mobile|wallet/i.test(v) ? "mobile" : v ? "cash" : "";
      if (v) o[key] = v;
    });
    return o;
  });

  async function send(dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<Result>("/api/employees/bulk", { method: "POST", body: { rows, dryRun } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) {
      setError(t("Open the Excel file, select the rows (with the header row) and paste them below. Or save it as CSV and upload that."));
      return;
    }
    setText(await file.text());
    setResult(null);
  }

  return (
    <>
      <p className="small" style={{ marginBottom: "0.75rem" }}>
        <Link to="/employees">{t("Employees")}</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{t("Import employees")}</h1>
          <p>{t("Add many people at once, or update them. Rows are matched by employee number: a new number adds a person, an existing one updates them.")}</p>
        </div>
        <button onClick={() => downloadXlsx("employee-import-template.xlsx", [COLUMNS.map((c) => c.header), ["EMP-0101", "Rahim Uddin", "রহিম উদ্দিন", "101", "Head office", "Accounts", "Accountant", "01/03/2024", "01711000000", "", "Male"]], "Employees")}>
          {t("Download the template")}
        </button>
      </div>

      <div className="surface">
        <div className="field">
          <label htmlFor="imp-text">{t("Paste rows from Excel, with the header row")}</label>
          <textarea
            id="imp-text"
            rows={10}
            spellCheck={false}
            className="mono"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setResult(null);
            }}
            placeholder={"Employee number\tName in English\tDepartment\nEMP-0101\tRahim Uddin\tAccounts"}
          />
          <span className="hint">
            {t("Only the employee number and the English name are needed for new people. Dates can be 01/03/2024 (day first) or 2024-03-01. Branches, departments and designations that do not exist yet are created.")}
          </span>
        </div>
        <p style={{ marginTop: "0.75rem" }}>
          <label className="button">
            {t("Or upload a CSV file")}
            <input type="file" accept=".csv,.txt,.tsv,.xlsx,.xls" className="visually-hidden" onChange={(e) => void readFile(e.target.files?.[0])} />
          </label>
        </p>
        {table.length > 0 && (
          <p className="small" style={{ marginTop: "0.75rem" }}>
            {t(rows.length === 1 ? "{n} row. Columns used: {columns}." : "{n} rows. Columns used: {columns}.", {
              n: rows.length,
              columns: mapping.filter(Boolean).length ? COLUMNS.filter((c) => mapping.includes(c.key)).map((c) => c.header).join(", ") : t("none"),
            })}
            {unknown.length > 0 && <span className="warn-text"> {t("Not recognised, so left out: {columns}.", { columns: unknown.join(", ") })}</span>}
          </p>
        )}
        <div className="form-actions">
          <button className="primary" disabled={busy || !rows.length} onClick={() => void send(true)}>
            {t("Check")}
          </button>
          {result && !result.saved && result.problems.length === 0 && (
            <button className="primary" disabled={busy} onClick={() => void send(false)}>
              {t("Import {n} employees", { n: result.created + result.updated })}
            </button>
          )}
        </div>
        <ErrorNotice message={error} />
      </div>

      {result && (
        <section className="section">
          {result.saved ? (
            <p className="notice good" role="status">
              {t("Done: {created} added, {updated} updated.", { created: result.created, updated: result.updated })} <Link to="/employees">{t("See employees")}</Link>
            </p>
          ) : result.problems.length ? (
            <div className="notice error">
              <strong>
                {result.problems.length === 1
                  ? t("{n} row needs fixing. Nothing was saved.", { n: result.problems.length })
                  : t("{n} rows need fixing. Nothing was saved.", { n: result.problems.length })}
              </strong>
              <ul className="plain-list">
                {result.problems.slice(0, 50).map((p) => (
                  <li key={p.row}>
                    {t("Row {row}: {message}", { row: p.row, message: p.message })}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="notice waiting">
              <strong>{t("Ready:")}</strong> {t("{created} new, {updated} to update.", { created: result.created, updated: result.updated })}
              {result.newBranches.length > 0 && <div>{t("New branches: {list}", { list: result.newBranches.join(", ") })}</div>}
              {result.newDepartments.length > 0 && <div>{t("New departments: {list}", { list: result.newDepartments.join(", ") })}</div>}
              {result.newDesignations.length > 0 && <div>{t("New designations: {list}", { list: result.newDesignations.join(", ") })}</div>}
            </div>
          )}
        </section>
      )}
    </>
  );
}
