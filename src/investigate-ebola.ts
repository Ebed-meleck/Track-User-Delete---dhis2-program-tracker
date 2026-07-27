import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  displayNameOf,
  formatUser,
  getJson,
  loadDotEnv,
  requiredEnv,
  uidOf,
  type D2Pager,
  type D2Program,
  type D2User,
} from "./dhis2.ts";

type AttributeValue = {
  attribute?: string;
  value?: string;
};

type DataValue = {
  dataElement?: string;
  value?: string;
};

type Enrollment = {
  enrollment?: string;
  id?: string;
  trackedEntity?: string;
  orgUnit?: string;
  status?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  attributes?: AttributeValue[];
};

type TrackerEntity = {
  trackedEntity?: string;
  id?: string;
  orgUnit?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  attributes?: AttributeValue[];
};

type Event = {
  event?: string;
  id?: string;
  trackedEntity?: string;
  enrollment?: string;
  programStage?: string;
  orgUnit?: string;
  status?: string;
  occurredAt?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  dataValues?: DataValue[];
};

type ChangeLog = {
  createdBy?: D2User;
  createdAt?: string;
  type?: "CREATE" | "UPDATE" | "DELETE" | string;
  change?: unknown;
};

type CollectionResponse<T> = {
  pager?: D2Pager;
  enrollments?: T[];
  trackedEntities?: T[];
  events?: T[];
  changeLogs?: T[];
};

type Options = {
  programUid: string;
  diagnosisAttribute: string;
  diagnosisValue: string;
  pageSize: number;
  maxPages: number;
  orgUnitMode: string;
  csvPath: string;
  changeLogCsvPath: string;
};

type Finding = {
  findingType: "OBJECT_SOFT_DELETE" | "ATTRIBUTE_VALUE_DELETE" | "EVENT_DATA_VALUE_DELETE";
  objectType: "trackedEntity" | "enrollment" | "event";
  objectUid: string;
  trackedEntity: string;
  enrollment: string;
  event: string;
  programStage: string;
  orgUnit: string;
  deletedAt: string;
  deletedBy: string;
  deletedByUid: string;
  deletedByUsername: string;
  source: string;
  detail: string;
};

type ChangeLogEvidence = {
  objectType: "trackedEntity" | "event";
  objectUid: string;
  createdAt: string;
  type: string;
  createdBy: string;
  createdByUid: string;
  createdByUsername: string;
  detail: string;
};

const PROGRAM_FIELDS = "id,uid,name,displayName,programType";
const USER_FIELDS = "uid,id,username,firstName,surname";

function parseNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function parseOptions(): Options {
  const args = process.argv.slice(2);
  const csvPath = argValue("--csv") || process.env.EBOLA_INVESTIGATION_CSV || "ebola-deletion-investigation.csv";
  return {
    programUid: args.find((arg) => !arg.startsWith("--")) || requiredEnv("EBOLA_PROGRAM_UID"),
    diagnosisAttribute: argValue("--diagnosis-attribute") || requiredEnv("EBOLA_DIAGNOSTIC_ATTRIBUTE_UID"),
    diagnosisValue: argValue("--diagnosis-value") || requiredEnv("EBOLA_DIAGNOSTIC_VALUE"),
    pageSize: parseNumber(argValue("--page-size") || process.env.SCAN_PAGE_SIZE, 100),
    maxPages: parseNumber(argValue("--max-pages") || process.env.SCAN_MAX_PAGES, 50),
    orgUnitMode: argValue("--org-unit-mode") || process.env.DHIS2_ORG_UNIT_MODE || "ALL",
    csvPath,
    changeLogCsvPath:
      argValue("--change-log-csv") ||
      process.env.EBOLA_CHANGE_LOG_CSV ||
      csvPath.replace(/\.csv$/i, "-change-logs.csv"),
  };
}

function printHelp(): void {
  console.log(`
Usage:
  npm run investigate:ebola
  npm run investigate:ebola -- --max-pages=50 --page-size=100

Variables .env requises:
  EBOLA_PROGRAM_UID
  EBOLA_DIAGNOSTIC_ATTRIBUTE_UID
  EBOLA_DIAGNOSTIC_VALUE

Options:
  --diagnosis-attribute=UID  Defaut: EBOLA_DIAGNOSTIC_ATTRIBUTE_UID
  --diagnosis-value=VALUE    Defaut: EBOLA_DIAGNOSTIC_VALUE
  --page-size=N              Defaut: 100
  --max-pages=N              Defaut: 50
  --org-unit-mode=MODE       Defaut: ALL
  --csv=PATH                 Defaut: ebola-deletion-investigation.csv
  --change-log-csv=PATH      Defaut: ebola-deletion-investigation-change-logs.csv
`);
}

function isDeleted(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function uidFromUser(user: D2User | string | undefined): string {
  if (!user || typeof user === "string") return "";
  return user.uid || user.id || "";
}

function usernameFromUser(user: D2User | string | undefined): string {
  if (!user) return "";
  if (typeof user === "string") return user;
  return user.username || "";
}

function objectUid(entity: { id?: string } & Record<string, unknown>, key: string): string {
  return String(entity[key] || entity.id || "");
}

function matchesDiagnosis(attributes: AttributeValue[] | undefined, options: Options): boolean {
  return (attributes ?? []).some(
    (attribute) => attribute.attribute === options.diagnosisAttribute && attribute.value === options.diagnosisValue,
  );
}

async function fetchPaged<T>(
  label: string,
  path: string,
  key: "enrollments" | "trackedEntities" | "events" | "changeLogs",
  params: Record<string, string | undefined>,
  options: Options,
): Promise<T[]> {
  const all: T[] = [];
  let page = 1;

  while (page <= options.maxPages) {
    const data = await getJson<CollectionResponse<T>>(path, {
      ...params,
      page: String(page),
      pageSize: String(options.pageSize),
    });
    const items = data[key] ?? [];
    all.push(...items);
    console.log(`${label}: page ${page}, ${items.length} lignes`);

    if (items.length === 0) break;
    if (data.pager?.pageCount && page >= data.pager.pageCount) break;
    if (items.length < options.pageSize) break;
    page += 1;
  }

  return all;
}

async function fetchAllEnrollments(options: Options): Promise<Enrollment[]> {
  return fetchPaged<Enrollment>(
    "Enrollments",
    "/api/tracker/enrollments",
    "enrollments",
    {
      program: options.programUid,
      includeDeleted: "true",
      orgUnitMode: options.orgUnitMode,
      totalPages: "false",
      fields: `enrollment,id,trackedEntity,orgUnit,status,deleted,updatedAt,updatedBy[${USER_FIELDS}],attributes[attribute,value]`,
    },
    options,
  );
}

async function fetchTrackedEntitiesByIds(ids: string[], options: Options): Promise<TrackerEntity[]> {
  if (ids.length === 0) return [];
  return fetchPaged<TrackerEntity>(
    "Tracked entities explicites",
    "/api/tracker/trackedEntities",
    "trackedEntities",
    {
      program: options.programUid,
      trackedEntities: ids.join(","),
      includeDeleted: "true",
      orgUnitMode: options.orgUnitMode,
      totalPages: "false",
      fields: `trackedEntity,id,orgUnit,deleted,updatedAt,updatedBy[${USER_FIELDS}],attributes[attribute,value]`,
    },
    options,
  );
}

async function fetchEventsForTrackedEntity(trackedEntity: string, options: Options): Promise<Event[]> {
  return fetchPaged<Event>(
    `Events TEI ${trackedEntity}`,
    "/api/tracker/events",
    "events",
    {
      program: options.programUid,
      trackedEntity,
      includeDeleted: "true",
      orgUnitMode: options.orgUnitMode,
      totalPages: "false",
      fields: `event,id,trackedEntity,enrollment,programStage,orgUnit,status,occurredAt,deleted,updatedAt,updatedBy[${USER_FIELDS}],dataValues[dataElement,value]`,
    },
    options,
  );
}

async function fetchTrackedEntityChangeLogs(trackedEntity: string, options: Options): Promise<ChangeLog[]> {
  return fetchPaged<ChangeLog>(
    `Change logs TEI ${trackedEntity}`,
    `/api/tracker/trackedEntities/${trackedEntity}/changeLogs`,
    "changeLogs",
    {
      program: options.programUid,
      order: "createdAt:desc",
    },
    options,
  );
}

async function fetchEventChangeLogs(event: string, options: Options): Promise<ChangeLog[]> {
  return fetchPaged<ChangeLog>(
    `Change logs event ${event}`,
    `/api/tracker/events/${event}/changeLogs`,
    "changeLogs",
    {
      order: "createdAt:desc",
    },
    options,
  );
}

function objectDeleteFinding(
  objectType: "trackedEntity" | "enrollment" | "event",
  object: TrackerEntity | Enrollment | Event,
): Finding | undefined {
  if (!isDeleted(object.deleted)) return undefined;

  const updatedBy = object.updatedBy;
  const uid =
    objectType === "trackedEntity"
      ? objectUid(object, "trackedEntity")
      : objectType === "enrollment"
        ? objectUid(object, "enrollment")
        : objectUid(object, "event");

  return {
    findingType: "OBJECT_SOFT_DELETE",
    objectType,
    objectUid: uid,
    trackedEntity: String(object.trackedEntity || uid || ""),
    enrollment: String("enrollment" in object ? object.enrollment || "" : ""),
    event: String("event" in object ? object.event || "" : ""),
    programStage: String("programStage" in object ? object.programStage || "" : ""),
    orgUnit: object.orgUnit || "",
    deletedAt: object.updatedAt || "",
    deletedBy: formatUser(updatedBy),
    deletedByUid: uidFromUser(updatedBy),
    deletedByUsername: usernameFromUser(updatedBy),
    source: "object.updatedBy",
    detail: "Objet tracker marque deleted=true; updatedBy est le meilleur candidat pour deletedBy.",
  };
}

function changeLogFinding(
  findingType: "ATTRIBUTE_VALUE_DELETE" | "EVENT_DATA_VALUE_DELETE",
  objectType: "trackedEntity" | "event",
  objectUidValue: string,
  log: ChangeLog,
): Finding | undefined {
  if (log.type !== "DELETE") return undefined;

  return {
    findingType,
    objectType,
    objectUid: objectUidValue,
    trackedEntity: objectType === "trackedEntity" ? objectUidValue : "",
    enrollment: "",
    event: objectType === "event" ? objectUidValue : "",
    programStage: "",
    orgUnit: "",
    deletedAt: log.createdAt || "",
    deletedBy: formatUser(log.createdBy),
    deletedByUid: uidFromUser(log.createdBy),
    deletedByUsername: usernameFromUser(log.createdBy),
    source: objectType === "trackedEntity" ? "trackedEntity.changeLogs" : "event.changeLogs",
    detail: JSON.stringify(log.change ?? {}),
  };
}

function csvEscape(value: string): string {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function writeCsv(path: string, findings: Finding[]): void {
  const headers: Array<keyof Finding> = [
    "findingType",
    "objectType",
    "objectUid",
    "trackedEntity",
    "enrollment",
    "event",
    "programStage",
    "orgUnit",
    "deletedAt",
    "deletedBy",
    "deletedByUid",
    "deletedByUsername",
    "source",
    "detail",
  ];

  const lines = [
    headers.join(","),
    ...findings.map((finding) => headers.map((header) => csvEscape(String(finding[header] ?? ""))).join(",")),
  ];

  const directory = dirname(path);
  if (directory && directory !== ".") mkdirSync(directory, { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

function writeChangeLogCsv(path: string, evidence: ChangeLogEvidence[]): void {
  const headers: Array<keyof ChangeLogEvidence> = [
    "objectType",
    "objectUid",
    "createdAt",
    "type",
    "createdBy",
    "createdByUid",
    "createdByUsername",
    "detail",
  ];

  const lines = [
    headers.join(","),
    ...evidence.map((row) => headers.map((header) => csvEscape(String(row[header] ?? ""))).join(",")),
  ];

  const directory = dirname(path);
  if (directory && directory !== ".") mkdirSync(directory, { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

function changeLogEvidence(
  objectType: "trackedEntity" | "event",
  objectUidValue: string,
  log: ChangeLog,
): ChangeLogEvidence {
  return {
    objectType,
    objectUid: objectUidValue,
    createdAt: log.createdAt || "",
    type: log.type || "",
    createdBy: formatUser(log.createdBy),
    createdByUid: uidFromUser(log.createdBy),
    createdByUsername: usernameFromUser(log.createdBy),
    detail: JSON.stringify(log.change ?? {}),
  };
}

function printObjectStatus(
  trackedEntities: TrackerEntity[],
  enrollments: Enrollment[],
  events: Event[],
): void {
  console.log("");
  console.log("Statut des objets Ebola visibles");

  for (const entity of trackedEntities) {
    console.log(
      `TEI ${entity.trackedEntity || entity.id || "-"} | deleted=${isDeleted(entity.deleted)} | updatedAt=${entity.updatedAt || "-"} | updatedBy=${formatUser(entity.updatedBy) || "-"}`,
    );
  }

  for (const enrollment of enrollments) {
    console.log(
      `Enrollment ${enrollment.enrollment || enrollment.id || "-"} | TEI=${enrollment.trackedEntity || "-"} | status=${enrollment.status || "-"} | deleted=${isDeleted(enrollment.deleted)} | updatedAt=${enrollment.updatedAt || "-"} | updatedBy=${formatUser(enrollment.updatedBy) || "-"}`,
    );
  }

  for (const event of events) {
    console.log(
      `Event ${event.event || event.id || "-"} | enrollment=${event.enrollment || "-"} | stage=${event.programStage || "-"} | status=${event.status || "-"} | deleted=${isDeleted(event.deleted)} | updatedAt=${event.updatedAt || "-"} | updatedBy=${formatUser(event.updatedBy) || "-"}`,
    );
  }
}

function printChangeLogSummary(evidence: ChangeLogEvidence[]): void {
  console.log("");
  console.log("Resume des change logs consultes");
  if (evidence.length === 0) {
    console.log("Aucun change log visible.");
    return;
  }

  const counts = new Map<string, number>();
  for (const row of evidence) {
    const key = `${row.objectType}.${row.type || "UNKNOWN"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  for (const [key, count] of [...counts.entries()].sort()) {
    console.log(`${key}: ${count}`);
  }

  const latest = [...evidence].sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || "")).slice(0, 10);
  console.log("");
  console.log("Derniers change logs");
  for (const row of latest) {
    console.log(
      `${row.createdAt || "-"} | ${row.objectType} ${row.objectUid} | ${row.type || "UNKNOWN"} | ${row.createdBy || "-"}`,
    );
  }
}

function printFindings(findings: Finding[]): void {
  console.log("");
  console.log("Suppressions detectees");
  if (findings.length === 0) {
    console.log("Aucune suppression visible via API Tracker et change logs.");
    return;
  }

  for (const finding of findings) {
    console.log(
      `${finding.deletedAt || "-"} | ${finding.findingType} | ${finding.objectType} ${finding.objectUid} | ${finding.deletedBy || "(utilisateur inconnu)"}`,
    );
  }
}

function printUserSummary(findings: Finding[]): void {
  const summary = new Map<string, number>();
  for (const finding of findings) {
    const user = finding.deletedByUsername || finding.deletedByUid || finding.deletedBy || "(inconnu)";
    summary.set(user, (summary.get(user) ?? 0) + 1);
  }

  console.log("");
  console.log("Resume par utilisateur");
  if (summary.size === 0) {
    console.log("Aucun utilisateur detecte.");
    return;
  }

  for (const [user, total] of [...summary.entries()].sort((left, right) => right[1] - left[1])) {
    console.log(`${user}: ${total}`);
  }
}

async function main(): Promise<void> {
  loadDotEnv();

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printHelp();
    return;
  }

  const options = parseOptions();
  const program = await getJson<D2Program>(`/api/programs/${options.programUid}.json`, {
    fields: PROGRAM_FIELDS,
  });

  console.log(`Programme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})`);
  console.log(`Critere Ebola: ${options.diagnosisAttribute} = ${options.diagnosisValue}`);
  console.log(`orgUnitMode=${options.orgUnitMode}, pageSize=${options.pageSize}, maxPages=${options.maxPages}`);
  console.log("");

  const allEnrollments = await fetchAllEnrollments(options);
  const ebolaEnrollments = allEnrollments.filter((enrollment) => matchesDiagnosis(enrollment.attributes, options));
  const ebolaTrackedEntityIds = [...new Set(ebolaEnrollments.map((enrollment) => enrollment.trackedEntity || "").filter(Boolean))];

  console.log("");
  console.log("Perimetre Ebola visible");
  console.log(`Enrollments visibles tous diagnostics: ${allEnrollments.length}`);
  console.log(`Enrollments Ebola visibles: ${ebolaEnrollments.length}`);
  console.log(`Tracked entities Ebola visibles via enrollments: ${ebolaTrackedEntityIds.length}`);

  const trackedEntities = await fetchTrackedEntitiesByIds(ebolaTrackedEntityIds, options).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Tracked entities explicites ignorees: ${message}`);
    return [] as TrackerEntity[];
  });

  const eventLists = await Promise.all(
    ebolaTrackedEntityIds.map((trackedEntity) => fetchEventsForTrackedEntity(trackedEntity, options)),
  );
  const events = eventLists.flat();

  console.log("");
  console.log("Objets lies aux cas Ebola visibles");
  console.log(`Tracked entities recuperees explicitement: ${trackedEntities.length}`);
  console.log(`Events lies aux TEI Ebola: ${events.length}`);
  printObjectStatus(trackedEntities, ebolaEnrollments, events);

  const findings: Finding[] = [];
  const changeLogEvidenceRows: ChangeLogEvidence[] = [];

  for (const entity of trackedEntities) {
    const finding = objectDeleteFinding("trackedEntity", entity);
    if (finding) findings.push(finding);
  }

  for (const enrollment of ebolaEnrollments) {
    const finding = objectDeleteFinding("enrollment", enrollment);
    if (finding) findings.push(finding);
  }

  for (const event of events) {
    const finding = objectDeleteFinding("event", event);
    if (finding) findings.push(finding);
  }

  for (const trackedEntity of ebolaTrackedEntityIds) {
    const logs = await fetchTrackedEntityChangeLogs(trackedEntity, options).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Change logs TEI ${trackedEntity} ignores: ${message}`);
      return [] as ChangeLog[];
    });
    for (const log of logs) {
      changeLogEvidenceRows.push(changeLogEvidence("trackedEntity", trackedEntity, log));
      const finding = changeLogFinding("ATTRIBUTE_VALUE_DELETE", "trackedEntity", trackedEntity, log);
      if (finding) findings.push(finding);
    }
  }

  for (const event of events) {
    const eventUid = event.event || event.id || "";
    if (!eventUid) continue;
    const logs = await fetchEventChangeLogs(eventUid, options).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Change logs event ${eventUid} ignores: ${message}`);
      return [] as ChangeLog[];
    });
    for (const log of logs) {
      changeLogEvidenceRows.push(changeLogEvidence("event", eventUid, log));
      const finding = changeLogFinding("EVENT_DATA_VALUE_DELETE", "event", eventUid, log);
      if (finding) findings.push(finding);
    }
  }

  findings.sort((left, right) => (right.deletedAt || "").localeCompare(left.deletedAt || ""));
  changeLogEvidenceRows.sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));
  printChangeLogSummary(changeLogEvidenceRows);
  printFindings(findings);
  printUserSummary(findings);
  writeCsv(options.csvPath, findings);
  writeChangeLogCsv(options.changeLogCsvPath, changeLogEvidenceRows);

  console.log("");
  console.log(`CSV ecrit: ${options.csvPath}`);
  console.log(`CSV change logs ecrit: ${options.changeLogCsvPath}`);

  if (findings.length === 0) {
    console.log("");
    console.log("Lecture precise du resultat:");
    console.log("- Aucun enrollment/event/TEI Ebola visible n'est marque deleted=true.");
    console.log("- Aucun change log DELETE visible sur les attributs TEI ou data values d'events lies.");
    console.log("- Si des suppressions existent, elles sont hors du perimetre d'acces de ce compte/API, ou absentes des change logs configures.");
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
