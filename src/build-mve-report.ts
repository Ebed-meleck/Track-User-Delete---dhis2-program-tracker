import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import HTMLtoDOCX from "html-to-docx";
import { displayNameOf, getJson, loadDotEnv, requiredEnv, uidOf, type D2Program } from "./dhis2.ts";

type CsvRow = Record<string, string>;

type AttributeValue = {
  attribute?: string;
  value?: string;
};

type Enrollment = {
  enrollment?: string;
  trackedEntity?: string;
  attributes?: AttributeValue[];
};

type EnrollmentsResponse = {
  enrollments?: Enrollment[];
};

type Options = {
  programUid: string;
  sourceCsv: string;
  enrichedCsv: string;
  reportDoc: string;
  reportDocx: string;
  reportMd: string;
  reportDate: string;
  epiAttribute: string;
  alertAttribute: string;
  nameAttribute: string;
};

const STAGE_NAMES: Record<string, string> = {
  njs9IDEFVtC: "Notification de l'alerte",
  fqrtWpCo7za: "Investigation de la fievre Hemorragique Virale",
  GO2aLxqhDIS: "Prelevements Biologiques pour le Laboratoire",
  r7nrCHTBI5P: "Resultat Laboratoire",
  kOyiPgabAuY: "Statut final du patient",
  rMvKKqab4bW: "Prise en charge",
  RMwCRkCgqlv: "Prevention et Controle des Infections",
  U7LGPqXkVg6: "Localisation du cas confirme",
};

const MONTHS_FR = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
];

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function reportDate(date = new Date(), timeZone = "Africa/Kinshasa"): string {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone,
    day: "2-digit",
    month: "numeric",
    year: "numeric",
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "0");
  const year = parts.find((part) => part.type === "year")?.value ?? "";

  return `${day} ${MONTHS_FR[month - 1] ?? ""} ${year}`.trim();
}

function parseOptions(): Options {
  return {
    programUid: argValue("--program") || process.env.EBOLA_PROGRAM_UID || requiredEnv("EBOLA_PROGRAM_UID"),
    sourceCsv: argValue("--source") || "reports/mve-deleted-tracker-objects.csv",
    enrichedCsv: argValue("--enriched") || "reports/mve-deleted-tracker-objects-enriched.csv",
    reportDoc: argValue("--doc") || "reports/rapport-investigation-mve.doc",
    reportDocx: argValue("--docx") || "reports/rapport-investigation-mve.docx",
    reportMd: argValue("--md") || "reports/rapport-investigation-mve.md",
    reportDate: argValue("--report-date") || reportDate(new Date(), process.env.REPORT_TIME_ZONE || "Africa/Kinshasa"),
    epiAttribute: argValue("--epi-attribute") || process.env.MVE_EPI_ATTRIBUTE_UID || "tBvV2SfZxOf",
    alertAttribute: argValue("--alert-attribute") || process.env.MVE_ALERT_ATTRIBUTE_UID || "otfO0yxrBj5",
    nameAttribute: argValue("--name-attribute") || process.env.MVE_NAME_ATTRIBUTE_UID || "GK0zoBqrpAx",
  };
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === "," && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  values.push(current);
  return values;
}

function readCsv(path: string): CsvRow[] {
  const content = readFileSync(path, "utf8").trim();
  if (!content) return [];

  const [headerLine, ...lines] = content.split(/\r?\n/);
  const headers = parseCsvLine(headerLine);
  return lines.map((line) => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function csvEscape(value: string): string {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function writeCsv(path: string, rows: CsvRow[]): void {
  const headers = [
    "deletedByUsername",
    "deletedBy",
    "objectType",
    "uid",
    "numeroEpi",
    "numeroAlerte",
    "nomCas",
    "trackedEntity",
    "enrollment",
    "programStage",
    "programStageName",
    "orgUnit",
    "status",
    "occurredAt",
    "updatedAt",
  ];

  const lines = [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header] ?? "")).join(",")),
  ];

  const directory = dirname(path);
  if (directory && directory !== ".") mkdirSync(directory, { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function attributeValue(enrollment: Enrollment | undefined, uid: string): string {
  return enrollment?.attributes?.find((attribute) => attribute.attribute === uid)?.value ?? "";
}

async function fetchEnrollmentsByUid(enrollmentUids: string[], options: Options): Promise<Map<string, Enrollment>> {
  const lookup = new Map<string, Enrollment>();
  const batches = chunk([...new Set(enrollmentUids.filter(Boolean))], 100);

  for (const [index, batch] of batches.entries()) {
    const response = await getJson<EnrollmentsResponse>("/api/tracker/enrollments", {
      program: options.programUid,
      enrollments: batch.join(","),
      includeDeleted: "true",
      orgUnitMode: "ALL",
      paging: "false",
      fields: "enrollment,trackedEntity,attributes[attribute,value]",
    });

    for (const enrollment of response.enrollments ?? []) {
      if (enrollment.enrollment) lookup.set(enrollment.enrollment, enrollment);
    }

    console.log(`Enrollments enrichis: batch ${index + 1}/${batches.length}, ${response.enrollments?.length ?? 0} lignes`);
  }

  return lookup;
}

function enrichRows(rows: CsvRow[], enrollments: Map<string, Enrollment>, options: Options): CsvRow[] {
  return rows.map((row) => {
    const enrollment = enrollments.get(row.enrollment);
    return {
      ...row,
      numeroEpi: attributeValue(enrollment, options.epiAttribute),
      numeroAlerte: attributeValue(enrollment, options.alertAttribute),
      nomCas: attributeValue(enrollment, options.nameAttribute),
      programStageName: STAGE_NAMES[row.programStage] ?? row.programStage,
    };
  });
}

function countBy<T extends string>(rows: CsvRow[], key: (row: CsvRow) => T): Map<T, number> {
  const counts = new Map<T, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
}

function userSummary(rows: CsvRow[]): Array<{ user: string; total: number; enrollments: number; events: number; first: string; last: string }> {
  const summary = new Map<string, { total: number; enrollments: number; events: number; first: string; last: string }>();

  for (const row of rows) {
    const user = row.deletedByUsername || row.deletedBy || "(inconnu)";
    const current = summary.get(user) ?? { total: 0, enrollments: 0, events: 0, first: "", last: "" };
    current.total += 1;
    if (row.objectType === "enrollment") current.enrollments += 1;
    if (row.objectType === "event") current.events += 1;
    if (row.updatedAt) {
      if (!current.first || row.updatedAt < current.first) current.first = row.updatedAt;
      if (!current.last || row.updatedAt > current.last) current.last = row.updatedAt;
    }
    summary.set(user, current);
  }

  return [...summary.entries()]
    .map(([user, value]) => ({ user, ...value }))
    .sort((left, right) => right.total - left.total || left.user.localeCompare(right.user));
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tableRows(rows: string[][]): string {
  return rows.map((row) => `<tr>${row.map((cell) => `<td>${htmlEscape(cell)}</td>`).join("")}</tr>`).join("\n");
}

function generateDoc(program: D2Program, rows: CsvRow[], options: Options): string {
  const byType = countBy(rows, (row) => row.objectType);
  const byStage = [...countBy(rows.filter((row) => row.objectType === "event"), (row) => row.programStage).entries()]
    .sort((left, right) => right[1] - left[1]);
  const users = userSummary(rows);
  const detail = rows.slice().sort((left, right) => {
    const userCompare = (left.deletedByUsername || "").localeCompare(right.deletedByUsername || "");
    if (userCompare !== 0) return userCompare;
    return (right.updatedAt || "").localeCompare(left.updatedAt || "");
  });

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Rapport d'investigation - Suppressions Tracker MVE</title>
  <style>
    body { font-family: Arial, sans-serif; font-size: 10.5pt; color: #1f2933; line-height: 1.35; }
    h1 { font-size: 20pt; color: #0b3b75; }
    h2 { font-size: 14pt; color: #0b3b75; margin-top: 22px; border-bottom: 1px solid #c9d6e2; padding-bottom: 4px; }
    table { border-collapse: collapse; width: 100%; margin: 10px 0 16px 0; }
    th, td { border: 1px solid #a8b6c7; padding: 5px 6px; vertical-align: top; }
    th { background: #e8f0fa; color: #102a43; font-weight: bold; }
    .meta { color: #52606d; font-size: 10pt; }
    .box { border: 1px solid #c9d6e2; background: #f8fafc; padding: 10px 12px; margin: 12px 0; }
    code { font-family: Consolas, monospace; background: #eef2f7; padding: 1px 3px; }
  </style>
</head>
<body>
  <h1>Rapport d'investigation - Suppressions Tracker MVE</h1>
  <p class="meta">Programme: <code>${htmlEscape(displayNameOf(program))}</code><br>
  Program UID: <code>${htmlEscape(uidOf(program) || options.programUid)}</code><br>
  Date du rapport: ${htmlEscape(options.reportDate)}<br>
  CSV enrichi: <code>${htmlEscape(options.enrichedCsv)}</code></p>

  <h2>1. Conclusion executive</h2>
  <div class="box">
    <p>Le rapport liste maintenant, pour chaque utilisateur, les objets supprimes avec leur UID et le numero epi MVE associe.</p>
    <p>Total detecte: <strong>${rows.length}</strong> suppressions, dont <strong>${byType.get("enrollment") ?? 0}</strong> enrollments et <strong>${byType.get("event") ?? 0}</strong> events.</p>
  </div>

  <h2>2. Synthese par type d'objet</h2>
  <table>
    <tr><th>Type objet</th><th>Nombre</th></tr>
    ${tableRows([
      ["Enrollment", String(byType.get("enrollment") ?? 0)],
      ["Event", String(byType.get("event") ?? 0)],
      ["Total", String(rows.length)],
    ])}
  </table>

  <h2>3. Events supprimes par stage</h2>
  <table>
    <tr><th>Stage</th><th>UID stage</th><th>Events supprimes</th></tr>
    ${tableRows(byStage.map(([stage, count]) => [STAGE_NAMES[stage] ?? stage, stage, String(count)]))}
  </table>

  <h2>4. Synthese par utilisateur</h2>
  <table>
    <tr><th>Utilisateur</th><th>Total</th><th>Enrollments</th><th>Events</th><th>Premiere suppression</th><th>Derniere suppression</th></tr>
    ${tableRows(users.map((user) => [user.user, String(user.total), String(user.enrollments), String(user.events), user.first, user.last]))}
  </table>

  <h2>5. Detail par utilisateur: numero epi et UID supprime</h2>
  <table>
    <tr><th>Utilisateur</th><th>Date suppression</th><th>Type</th><th>UID supprime</th><th>Numero epi</th><th>Numero alerte</th><th>Nom du cas</th><th>TEI</th><th>Enrollment</th><th>Stage</th></tr>
    ${tableRows(detail.map((row) => [
      row.deletedByUsername || row.deletedBy,
      row.updatedAt,
      row.objectType,
      row.uid,
      row.numeroEpi,
      row.numeroAlerte,
      row.nomCas,
      row.trackedEntity,
      row.enrollment,
      row.programStageName || row.programStage,
    ]))}
  </table>

  <h2>6. Note de lecture</h2>
  <p>Le numero epi provient de l'attribut <code>MVE - Numero Epid - Alerte MVE</code> (${htmlEscape(options.epiAttribute)}). Le numero d'alerte provient de l'attribut <code>MVE-N-Numero d'identification de l'alerte</code> (${htmlEscape(options.alertAttribute)}).</p>
  <p>Le champ <code>UID supprime</code> correspond a l'UID de l'objet DHIS2 marque <code>deleted=true</code>: enrollment ou event.</p>
</body>
</html>`;
}

function generateMarkdown(program: D2Program, rows: CsvRow[], options: Options): string {
  const byType = countBy(rows, (row) => row.objectType);
  const users = userSummary(rows);

  const userLines = users
    .map((user) => `| ${user.user} | ${user.total} | ${user.enrollments} | ${user.events} | ${user.first} | ${user.last} |`)
    .join("\n");
  const detailLines = rows
    .slice()
    .sort((left, right) => (left.deletedByUsername || "").localeCompare(right.deletedByUsername || "") || (right.updatedAt || "").localeCompare(left.updatedAt || ""))
    .map((row) => `| ${row.deletedByUsername || row.deletedBy} | ${row.updatedAt} | ${row.objectType} | ${row.uid} | ${row.numeroEpi} | ${row.numeroAlerte} | ${row.trackedEntity} | ${row.enrollment} | ${row.programStageName || row.programStage} |`)
    .join("\n");

  return `# Rapport d'investigation - Suppressions Tracker MVE

Programme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})

Date du rapport: ${options.reportDate}

## Synthese

| Type | Nombre |
|---|---:|
| Enrollment | ${byType.get("enrollment") ?? 0} |
| Event | ${byType.get("event") ?? 0} |
| Total | ${rows.length} |

## Synthese par utilisateur

| Utilisateur | Total | Enrollments | Events | Premiere suppression | Derniere suppression |
|---|---:|---:|---:|---|---|
${userLines}

## Detail par utilisateur: numero epi et UID supprime

| Utilisateur | Date | Type | UID supprime | Numero epi | Numero alerte | TEI | Enrollment | Stage |
|---|---|---|---|---|---|---|---|---|
${detailLines}

CSV enrichi: \`${options.enrichedCsv}\`
`;
}

async function writeDocx(html: string, options: Options): Promise<void> {
  const directory = dirname(options.reportDocx);
  if (directory && directory !== ".") mkdirSync(directory, { recursive: true });

  const docx = await HTMLtoDOCX(html, undefined, {
    title: "Rapport d'investigation - Suppressions Tracker MVE",
    creator: "Tracker User Delete",
    font: "Arial",
    fontSize: 21,
    table: { row: { cantSplit: true } },
  });

  writeFileSync(options.reportDocx, docx);
  console.log(`Rapport Word DOCX ecrit: ${options.reportDocx}`);
}

async function main(): Promise<void> {
  loadDotEnv();

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: npm run report:mve -- --source=reports/mve-deleted-tracker-objects.csv --report-date=\"20 juillet 2026\"");
    return;
  }

  const options = parseOptions();
  const rows = readCsv(options.sourceCsv);
  const enrollmentUids = rows.map((row) => row.enrollment).filter(Boolean);
  const enrollments = await fetchEnrollmentsByUid(enrollmentUids, options);
  const enrichedRows = enrichRows(rows, enrollments, options);
  const program = await getJson<D2Program>(`/api/programs/${options.programUid}.json`, {
    fields: "id,uid,name,displayName,programType",
  });
  const reportHtml = generateDoc(program, enrichedRows, options);

  writeCsv(options.enrichedCsv, enrichedRows);
  writeFileSync(options.reportDoc, reportHtml, "utf8");
  writeFileSync(options.reportMd, generateMarkdown(program, enrichedRows, options), "utf8");
  await writeDocx(reportHtml, options);

  console.log(`CSV enrichi ecrit: ${options.enrichedCsv}`);
  console.log(`Rapport Word source ecrit: ${options.reportDoc}`);
  console.log(`Rapport Markdown ecrit: ${options.reportMd}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
