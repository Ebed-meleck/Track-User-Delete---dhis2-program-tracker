import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  displayNameOf,
  formatUser,
  getJson,
  isTrackerProgram,
  loadDotEnv,
  normalizeText,
  requiredEnv,
  uidOf,
  type D2Pager,
  type D2Program,
  type D2ProgramStage,
  type D2User,
} from "./dhis2.ts";

type TrackerEntity = {
  trackedEntity?: string;
  id?: string;
  trackedEntityType?: string;
  orgUnit?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  attributes?: AttributeValue[];
};

type AttributeValue = {
  attribute?: string;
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
};

type CollectionResponse<T> = {
  pager?: D2Pager;
  trackedEntities?: T[];
  enrollments?: T[];
  events?: T[];
};

type DeletedRecord = {
  objectType: "trackedEntity" | "enrollment" | "event";
  uid: string;
  trackedEntity: string;
  enrollment: string;
  programStage: string;
  orgUnit: string;
  status: string;
  occurredAt: string;
  updatedAt: string;
  deletedBy: string;
  deletedByUid: string;
  deletedByUsername: string;
};

type ScanOptions = {
  programUid: string;
  pageSize: number;
  maxPages: number;
  orgUnitMode: string;
  updatedAfter?: string;
  updatedBefore?: string;
  programStage?: string;
  stageName?: string;
  diagnosisAttribute?: string;
  diagnosisValue?: string;
  csvPath?: string;
  json: boolean;
  detailsLimit: number;
};

const PROGRAM_FIELDS = [
  "id",
  "uid",
  "code",
  "name",
  "displayName",
  "programType",
  "trackedEntityType[id,uid,name,displayName]",
  "programStages[id,uid,name,displayName]",
].join(",");

const USER_FIELDS = "uid,id,username,firstName,surname";

function parseNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function hasArg(name: string): boolean {
  return process.argv.includes(name);
}

function parseOptions(): ScanOptions {
  const args = process.argv.slice(2);
  const programUid = args.find((arg) => !arg.startsWith("--")) || requiredEnv("EBOLA_PROGRAM_UID");
  const csvArg = argValue("--csv");
  const allStages = hasArg("--all-stages");
  const noDiagnosis = hasArg("--no-diagnosis");

  return {
    programUid,
    pageSize: parseNumber(argValue("--page-size") || process.env.SCAN_PAGE_SIZE, 100),
    maxPages: parseNumber(argValue("--max-pages") || process.env.SCAN_MAX_PAGES, Number.POSITIVE_INFINITY),
    orgUnitMode: argValue("--org-unit-mode") || process.env.DHIS2_ORG_UNIT_MODE || "ALL",
    updatedAfter: argValue("--updated-after") || process.env.DELETED_UPDATED_AFTER,
    updatedBefore: argValue("--updated-before") || process.env.DELETED_UPDATED_BEFORE,
    programStage: allStages ? undefined : argValue("--program-stage") || process.env.EBOLA_PROGRAM_STAGE_UID,
    stageName: allStages ? undefined : argValue("--stage-name") || process.env.EBOLA_PROGRAM_STAGE_NAME,
    diagnosisAttribute: noDiagnosis ? undefined : argValue("--diagnosis-attribute") || process.env.EBOLA_DIAGNOSTIC_ATTRIBUTE_UID,
    diagnosisValue: noDiagnosis ? undefined : argValue("--diagnosis-value") || process.env.EBOLA_DIAGNOSTIC_VALUE,
    csvPath: hasArg("--no-csv") ? undefined : csvArg || process.env.DELETED_OUTPUT_CSV || "deleted-tracker-objects.csv",
    json: hasArg("--json"),
    detailsLimit: parseNumber(argValue("--details") || process.env.DELETED_DETAILS_LIMIT, 25),
  };
}

function printHelp(): void {
  console.log(`
Usage:
  npm run scan:deleted
  npm run scan:deleted -- PROGRAM_UID
  npm run scan:deleted -- --updated-after=2026-01-01T00:00:00 --page-size=100 --max-pages=10

Options:
  --page-size=N          Nombre d'objets par page. Defaut: 100
  --max-pages=N          Limite le scan pour tester rapidement.
  --org-unit-mode=MODE   Defaut: ALL
  --updated-after=DATE   Filtre updatedAfter DHIS2.
  --updated-before=DATE  Filtre updatedBefore DHIS2.
  --program-stage=UID    Limite les events a un program stage.
  --stage-name=TEXTE     Retrouve le stage par nom, ex: Ebola.
  --all-stages           Ignore EBOLA_PROGRAM_STAGE_UID et scanne les events de tous les stages.
  --no-diagnosis         Ignore EBOLA_DIAGNOSTIC_ATTRIBUTE_UID/EBOLA_DIAGNOSTIC_VALUE.
  --diagnosis-attribute=UID  Attribut qui identifie Ebola.
  --diagnosis-value=VALUE    Valeur Ebola. Exemple: EBOLA
  --csv=PATH             Chemin CSV de sortie. Defaut: deleted-tracker-objects.csv
  --no-csv               Ne pas ecrire de CSV.
  --json                 Afficher les objets supprimes en JSON.
`);
}

function isDeleted(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function userUid(user: D2User | string | undefined): string {
  if (!user || typeof user === "string") return "";
  return user.uid || user.id || "";
}

function userUsername(user: D2User | string | undefined): string {
  if (!user) return "";
  if (typeof user === "string") return user;
  return user.username || "";
}

function collectionParams(options: ScanOptions, fields: string): Record<string, string | undefined> {
  return {
    program: options.programUid,
    includeDeleted: "true",
    orgUnitMode: options.orgUnitMode,
    pageSize: String(options.pageSize),
    totalPages: "false",
    updatedAfter: options.updatedAfter,
    updatedBefore: options.updatedBefore,
    fields,
  };
}

function diagnosisFilter(options: ScanOptions): string | undefined {
  if (!options.diagnosisAttribute || !options.diagnosisValue) return undefined;
  return `${options.diagnosisAttribute}:eq:${options.diagnosisValue}`;
}

function matchesDiagnosis(attributes: AttributeValue[] | undefined, options: ScanOptions): boolean {
  if (!options.diagnosisAttribute || !options.diagnosisValue) return true;
  return (attributes ?? []).some(
    (attribute) => attribute.attribute === options.diagnosisAttribute && attribute.value === options.diagnosisValue,
  );
}

function resolveStageUid(program: D2Program, options: ScanOptions): string | undefined {
  if (options.programStage) return options.programStage;
  if (!options.stageName) return undefined;

  const needle = normalizeText(options.stageName);
  const stages = program.programStages ?? [];
  const match = stages.find((stage) => {
    const label = normalizeText(`${stage.displayName || ""} ${stage.name || ""}`);
    return label.includes(needle);
  });

  return match?.uid || match?.id;
}

function stageLabel(stage: D2ProgramStage | undefined): string {
  if (!stage) return "";
  return `${stage.displayName || stage.name || stage.id} (${stage.uid || stage.id})`;
}

async function fetchAll<T>(
  label: string,
  path: string,
  collectionKey: "trackedEntities" | "enrollments" | "events",
  params: Record<string, string | undefined>,
  options: ScanOptions,
): Promise<T[]> {
  const all: T[] = [];
  let page = 1;

  while (page <= options.maxPages) {
    const data = await getJson<CollectionResponse<T>>(path, {
      ...params,
      page: String(page),
    });
    const items = data[collectionKey] ?? [];
    all.push(...items);
    console.log(`${label}: page ${page}, ${items.length} lignes`);

    if (items.length === 0) break;
    if (data.pager?.pageCount && page >= data.pager.pageCount) break;
    if (items.length < options.pageSize) break;
    page += 1;
  }

  return all;
}

function deletedRecordFromTrackedEntity(entity: TrackerEntity): DeletedRecord {
  const updatedBy = entity.updatedBy;
  return {
    objectType: "trackedEntity",
    uid: entity.trackedEntity || entity.id || "",
    trackedEntity: entity.trackedEntity || entity.id || "",
    enrollment: "",
    programStage: "",
    orgUnit: entity.orgUnit || "",
    status: "",
    occurredAt: "",
    updatedAt: entity.updatedAt || "",
    deletedBy: formatUser(updatedBy),
    deletedByUid: userUid(updatedBy),
    deletedByUsername: userUsername(updatedBy),
  };
}

function deletedRecordFromEnrollment(enrollment: Enrollment): DeletedRecord {
  const updatedBy = enrollment.updatedBy;
  return {
    objectType: "enrollment",
    uid: enrollment.enrollment || enrollment.id || "",
    trackedEntity: enrollment.trackedEntity || "",
    enrollment: enrollment.enrollment || enrollment.id || "",
    programStage: "",
    orgUnit: enrollment.orgUnit || "",
    status: enrollment.status || "",
    occurredAt: "",
    updatedAt: enrollment.updatedAt || "",
    deletedBy: formatUser(updatedBy),
    deletedByUid: userUid(updatedBy),
    deletedByUsername: userUsername(updatedBy),
  };
}

function deletedRecordFromEvent(event: Event): DeletedRecord {
  const updatedBy = event.updatedBy;
  return {
    objectType: "event",
    uid: event.event || event.id || "",
    trackedEntity: event.trackedEntity || "",
    enrollment: event.enrollment || "",
    programStage: event.programStage || "",
    orgUnit: event.orgUnit || "",
    status: event.status || "",
    occurredAt: event.occurredAt || "",
    updatedAt: event.updatedAt || "",
    deletedBy: formatUser(updatedBy),
    deletedByUid: userUid(updatedBy),
    deletedByUsername: userUsername(updatedBy),
  };
}

function csvEscape(value: string): string {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function writeCsv(path: string, records: DeletedRecord[]): void {
  const headers = [
    "objectType",
    "uid",
    "trackedEntity",
    "enrollment",
    "programStage",
    "orgUnit",
    "status",
    "occurredAt",
    "updatedAt",
    "deletedBy",
    "deletedByUid",
    "deletedByUsername",
  ];

  const lines = [
    headers.join(","),
    ...records.map((record) => headers.map((header) => csvEscape(String(record[header as keyof DeletedRecord] ?? ""))).join(",")),
  ];

  const directory = dirname(path);
  if (directory && directory !== ".") mkdirSync(directory, { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
}

function printUserSummary(records: DeletedRecord[]): void {
  const summary = new Map<string, { total: number; trackedEntity: number; enrollment: number; event: number; first: string; last: string }>();

  for (const record of records) {
    const user = record.deletedByUsername || record.deletedByUid || record.deletedBy || "(inconnu)";
    const current = summary.get(user) ?? { total: 0, trackedEntity: 0, enrollment: 0, event: 0, first: "", last: "" };
    current.total += 1;
    current[record.objectType] += 1;

    if (record.updatedAt) {
      if (!current.first || record.updatedAt < current.first) current.first = record.updatedAt;
      if (!current.last || record.updatedAt > current.last) current.last = record.updatedAt;
    }

    summary.set(user, current);
  }

  console.log("");
  console.log("Resume par utilisateur");
  console.log("Utilisateur | Total | TEI | Enrollments | Events | Premiere | Derniere");
  for (const [user, item] of [...summary.entries()].sort((left, right) => right[1].total - left[1].total)) {
    console.log(
      `${user} | ${item.total} | ${item.trackedEntity} | ${item.enrollment} | ${item.event} | ${item.first || "-"} | ${item.last || "-"}`,
    );
  }
}

function focusOnDiagnosis(
  trackedEntities: TrackerEntity[],
  enrollments: Enrollment[],
  events: Event[],
  options: ScanOptions,
): { trackedEntities: TrackerEntity[]; enrollments: Enrollment[]; events: Event[] } {
  if (!options.diagnosisAttribute || !options.diagnosisValue) {
    return { trackedEntities, enrollments, events };
  }

  const diagnosisTrackedEntities = new Set(
    trackedEntities
      .filter((entity) => matchesDiagnosis(entity.attributes, options))
      .map((entity) => entity.trackedEntity || entity.id || "")
      .filter(Boolean),
  );

  const diagnosisEnrollments = enrollments.filter((enrollment) => {
    return matchesDiagnosis(enrollment.attributes, options) || diagnosisTrackedEntities.has(enrollment.trackedEntity || "");
  });

  for (const enrollment of diagnosisEnrollments) {
    if (enrollment.trackedEntity) diagnosisTrackedEntities.add(enrollment.trackedEntity);
  }

  const diagnosisEnrollmentUids = new Set(
    diagnosisEnrollments.map((enrollment) => enrollment.enrollment || enrollment.id || "").filter(Boolean),
  );

  const diagnosisEvents = events.filter((event) => {
    return diagnosisTrackedEntities.has(event.trackedEntity || "") || diagnosisEnrollmentUids.has(event.enrollment || "");
  });

  return {
    trackedEntities: trackedEntities.filter((entity) => diagnosisTrackedEntities.has(entity.trackedEntity || entity.id || "")),
    enrollments: diagnosisEnrollments,
    events: diagnosisEvents,
  };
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
  const resolvedProgramStage = resolveStageUid(program, options);
  const resolvedStage = (program.programStages ?? []).find((stage) => (stage.uid || stage.id) === resolvedProgramStage);

  console.log(`Programme confirme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})`);
  console.log(`Type: ${program.programType || "inconnu"} | Tracker probable: ${isTrackerProgram(program) ? "oui" : "non / a verifier"}`);
  console.log(`Scan: pageSize=${options.pageSize}, orgUnitMode=${options.orgUnitMode}`);
  if (options.updatedAfter) console.log(`updatedAfter: ${options.updatedAfter}`);
  if (options.updatedBefore) console.log(`updatedBefore: ${options.updatedBefore}`);
  if (resolvedProgramStage) {
    console.log(`programStage: ${resolvedProgramStage}${resolvedStage ? ` | ${stageLabel(resolvedStage)}` : ""}`);
  }
  if (options.diagnosisAttribute && options.diagnosisValue) {
    console.log(`diagnosis filter: ${options.diagnosisAttribute}:eq:${options.diagnosisValue}`);
  }
  console.log("");

  let trackedEntities: TrackerEntity[] = [];
  try {
    trackedEntities = await fetchAll<TrackerEntity>(
      "Tracked entities",
      "/api/tracker/trackedEntities",
      "trackedEntities",
      {
        ...collectionParams(
          options,
          `trackedEntity,id,trackedEntityType,orgUnit,deleted,updatedAt,updatedBy[${USER_FIELDS}],attributes[attribute,value]`,
        ),
        filter: diagnosisFilter(options),
      },
      options,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("");
    console.warn("Tracked entities: scan ignore.");
    console.warn(
      "DHIS2 peut exiger un filtre d'attribut pour rechercher les tracked entities de ce programme.",
    );
    console.warn(`Detail: ${message}`);
    console.warn("Le script continue avec les enrollments et events.");
    console.warn("");
  }

  const enrollments = await fetchAll<Enrollment>(
    "Enrollments",
    "/api/tracker/enrollments",
    "enrollments",
    collectionParams(options, `enrollment,id,trackedEntity,orgUnit,status,deleted,updatedAt,updatedBy[${USER_FIELDS}],attributes[attribute,value]`),
    options,
  );

  const events = await fetchAll<Event>(
    "Events",
    "/api/tracker/events",
    "events",
    {
      ...collectionParams(options, `event,id,trackedEntity,enrollment,programStage,orgUnit,status,occurredAt,deleted,updatedAt,updatedBy[${USER_FIELDS}]`),
      programStage: resolvedProgramStage,
    },
    options,
  );

  const focused = focusOnDiagnosis(trackedEntities, enrollments, events, options);

  const records = [
    ...focused.trackedEntities.filter((entity) => isDeleted(entity.deleted)).map(deletedRecordFromTrackedEntity),
    ...focused.enrollments.filter((enrollment) => isDeleted(enrollment.deleted)).map(deletedRecordFromEnrollment),
    ...focused.events.filter((event) => isDeleted(event.deleted)).map(deletedRecordFromEvent),
  ].sort((left, right) => (right.updatedAt || "").localeCompare(left.updatedAt || ""));

  console.log("");
  console.log("Resume global");
  console.log(`Tracked entities scannees: ${trackedEntities.length}`);
  console.log(`Enrollments scannes: ${enrollments.length}`);
  console.log(`Events scannes: ${events.length}`);
  if (options.diagnosisAttribute && options.diagnosisValue) {
    console.log(`Tracked entities cible diagnostic: ${focused.trackedEntities.length}`);
    console.log(`Enrollments cible diagnostic: ${focused.enrollments.length}`);
    console.log(`Events cible diagnostic: ${focused.events.length}`);
  }
  console.log(`Objets supprimes trouves: ${records.length}`);

  if (options.json) {
    console.log(JSON.stringify(records, null, 2));
  } else {
    console.log("");
    console.log(`Derniers objets supprimes (max ${options.detailsLimit})`);
    for (const record of records.slice(0, options.detailsLimit)) {
      console.log(
        `${record.updatedAt || "-"} | ${record.objectType} | ${record.uid} | ${record.deletedBy || "(utilisateur inconnu)"}`,
      );
    }
  }

  printUserSummary(records);

  if (options.csvPath) {
    writeCsv(options.csvPath, records);
    console.log("");
    console.log(`CSV ecrit: ${options.csvPath}`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
