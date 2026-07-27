import {
  displayNameOf,
  formatUser,
  getJson,
  loadDotEnv,
  normalizeText,
  requiredEnv,
  uidOf,
  type D2Pager,
  type D2Program,
  type D2User,
} from "./dhis2.ts";

type Option = {
  id?: string;
  uid?: string;
  code?: string;
  name?: string;
  displayName?: string;
};

type OptionSet = {
  id?: string;
  uid?: string;
  name?: string;
  displayName?: string;
  options?: Option[];
};

type TrackedEntityAttribute = {
  id?: string;
  uid?: string;
  code?: string;
  name?: string;
  displayName?: string;
  valueType?: string;
  optionSet?: OptionSet;
};

type ProgramTrackedEntityAttribute = {
  mandatory?: boolean;
  searchable?: boolean;
  sortOrder?: number;
  trackedEntityAttribute?: TrackedEntityAttribute;
};

type ProgramDetail = D2Program & {
  programTrackedEntityAttributes?: ProgramTrackedEntityAttribute[];
};

type AttributeValue = {
  attribute?: string;
  value?: string;
};

type Enrollment = {
  enrollment?: string;
  trackedEntity?: string;
  orgUnit?: string;
  status?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  attributes?: AttributeValue[];
};

type EnrollmentsResponse = {
  pager?: D2Pager;
  enrollments?: Enrollment[];
};

type Options = {
  programUid: string;
  query: string;
  pageSize: number;
  maxPages: number;
  orgUnitMode: string;
};

const PROGRAM_FIELDS = [
  "id",
  "uid",
  "name",
  "displayName",
  "programType",
  "programTrackedEntityAttributes[mandatory,searchable,sortOrder,trackedEntityAttribute[id,uid,code,name,displayName,valueType,optionSet[id,uid,name,displayName,options[id,uid,code,name,displayName]]]]",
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

function parseOptions(): Options {
  const args = process.argv.slice(2);
  return {
    programUid: args.find((arg) => !arg.startsWith("--")) || requiredEnv("EBOLA_PROGRAM_UID"),
    query: argValue("--query") || process.env.EBOLA_FIELD_QUERY || "ebola",
    pageSize: parseNumber(argValue("--page-size") || process.env.SCAN_PAGE_SIZE, 50),
    maxPages: parseNumber(argValue("--max-pages") || process.env.SCAN_MAX_PAGES, 5),
    orgUnitMode: argValue("--org-unit-mode") || process.env.DHIS2_ORG_UNIT_MODE || "ALL",
  };
}

function printHelp(): void {
  console.log(`
Usage:
  npm run inspect:program-attributes -- --query=ebola

Options:
  --query=TEXTE          Texte recherche dans les attributs/options. Defaut: ebola
  --page-size=N          Enrollments visibles a lire par page. Defaut: 50
  --max-pages=N          Defaut: 5
  --org-unit-mode=MODE   Defaut: ALL
`);
}

function attributeUid(attribute: TrackedEntityAttribute | undefined): string {
  return attribute?.uid || attribute?.id || "";
}

function attributeName(attribute: TrackedEntityAttribute | undefined): string {
  if (!attribute) return "Attribut inconnu";
  return attribute.displayName || attribute.name || attribute.code || attributeUid(attribute);
}

function optionLabel(option: Option | undefined): string {
  if (!option) return "";
  const code = option.code ? `[${option.code}] ` : "";
  return `${code}${option.displayName || option.name || option.uid || option.id || ""}`.trim();
}

function isDeleted(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function attributeText(attribute: TrackedEntityAttribute | undefined): string {
  if (!attribute) return "";
  return normalizeText(`${attribute.code || ""} ${attribute.name || ""} ${attribute.displayName || ""}`);
}

function printAttributes(program: ProgramDetail, query: string): void {
  const needle = normalizeText(query);
  const attributes = [...(program.programTrackedEntityAttributes ?? [])].sort(
    (left, right) => (left.sortOrder ?? 9999) - (right.sortOrder ?? 9999),
  );

  console.log("");
  console.log(`Program tracked entity attributes: ${attributes.length}`);

  for (const [index, ptea] of attributes.entries()) {
    const attribute = ptea.trackedEntityAttribute;
    const options = attribute?.optionSet?.options ?? [];
    const fieldMatch = attributeText(attribute).includes(needle);
    const optionMatches = options.filter((option) =>
      normalizeText(`${option.code || ""} ${option.name || ""} ${option.displayName || ""}`).includes(needle),
    );
    const marker = fieldMatch || optionMatches.length > 0 ? " <-- candidat" : "";

    console.log(
      `${index + 1}. ${attributeName(attribute)} (${attributeUid(attribute) || "UID inconnu"}) | type=${attribute?.valueType || "?"} | obligatoire=${ptea.mandatory ? "oui" : "non"} | searchable=${ptea.searchable ? "oui" : "non"} | options=${options.length}${marker}`,
    );

    for (const option of optionMatches.slice(0, 10)) {
      console.log(`   option: ${optionLabel(option)}`);
    }
  }
}

function buildAttributeLookup(program: ProgramDetail): Map<string, TrackedEntityAttribute> {
  const lookup = new Map<string, TrackedEntityAttribute>();
  for (const ptea of program.programTrackedEntityAttributes ?? []) {
    const uid = attributeUid(ptea.trackedEntityAttribute);
    if (uid && ptea.trackedEntityAttribute) lookup.set(uid, ptea.trackedEntityAttribute);
  }
  return lookup;
}

function buildOptionLookup(program: ProgramDetail): Map<string, Map<string, string>> {
  const lookup = new Map<string, Map<string, string>>();

  for (const ptea of program.programTrackedEntityAttributes ?? []) {
    const attribute = ptea.trackedEntityAttribute;
    const attrUid = attributeUid(attribute);
    const options = attribute?.optionSet?.options ?? [];
    if (!attrUid || options.length === 0) continue;

    const optionLookup = new Map<string, string>();
    for (const option of options) {
      const label = optionLabel(option);
      for (const key of [option.code, option.uid, option.id, option.name, option.displayName]) {
        if (key) optionLookup.set(key, label);
      }
    }
    lookup.set(attrUid, optionLookup);
  }

  return lookup;
}

function printOptionMatches(program: ProgramDetail, query: string): void {
  const needle = normalizeText(query);
  const matches: Array<{ attribute: TrackedEntityAttribute; option: Option }> = [];

  for (const ptea of program.programTrackedEntityAttributes ?? []) {
    const attribute = ptea.trackedEntityAttribute;
    if (!attribute?.optionSet?.options) continue;

    for (const option of attribute.optionSet.options) {
      const optionText = normalizeText(`${option.code || ""} ${option.name || ""} ${option.displayName || ""}`);
      if (optionText.includes(needle)) matches.push({ attribute, option });
    }
  }

  console.log("");
  console.log(`Options attributaires contenant "${query}": ${matches.length}`);
  for (const match of matches) {
    console.log(`- ${attributeName(match.attribute)} (${attributeUid(match.attribute)}) -> ${optionLabel(match.option)}`);
  }
}

async function fetchEnrollments(options: Options): Promise<Enrollment[]> {
  const enrollments: Enrollment[] = [];
  let page = 1;

  while (page <= options.maxPages) {
    const data = await getJson<EnrollmentsResponse>("/api/tracker/enrollments", {
      program: options.programUid,
      includeDeleted: "true",
      orgUnitMode: options.orgUnitMode,
      page: String(page),
      pageSize: String(options.pageSize),
      totalPages: "false",
      fields: `enrollment,trackedEntity,orgUnit,status,deleted,updatedAt,updatedBy[${USER_FIELDS}],attributes[attribute,value]`,
    });

    const pageEnrollments = data.enrollments ?? [];
    enrollments.push(...pageEnrollments);
    console.log(`Enrollments: page ${page}, ${pageEnrollments.length} lignes`);

    if (pageEnrollments.length === 0) break;
    if (data.pager?.pageCount && page >= data.pager.pageCount) break;
    if (pageEnrollments.length < options.pageSize) break;
    page += 1;
  }

  return enrollments;
}

function printEnrollmentAttributes(program: ProgramDetail, enrollments: Enrollment[], query: string): void {
  const attributes = buildAttributeLookup(program);
  const options = buildOptionLookup(program);
  const needle = normalizeText(query);

  console.log("");
  console.log(`Enrollments visibles: ${enrollments.length}`);
  if (enrollments.length === 0) {
    console.log("Aucun enrollment visible avec ce compte/API.");
    return;
  }

  for (const enrollment of enrollments.slice(0, 20)) {
    console.log("");
    console.log(
      `Enrollment ${enrollment.enrollment || "-"} | trackedEntity=${enrollment.trackedEntity || "-"} | status=${enrollment.status || "-"} | deleted=${isDeleted(enrollment.deleted)} | updatedAt=${enrollment.updatedAt || "-"} | updatedBy=${formatUser(enrollment.updatedBy) || "-"}`,
    );

    for (const value of enrollment.attributes ?? []) {
      const attribute = attributes.get(value.attribute || "");
      const optionValue = options.get(value.attribute || "")?.get(value.value || "");
      const displayValue = optionValue || value.value || "";
      const match = normalizeText(`${attributeName(attribute)} ${displayValue}`).includes(needle);
      const marker = match ? " <-- match" : "";
      console.log(`  - ${attributeName(attribute)} (${value.attribute || "-"}) = ${displayValue}${marker}`);
    }
  }
}

async function main(): Promise<void> {
  loadDotEnv();

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printHelp();
    return;
  }

  const options = parseOptions();
  const program = await getJson<ProgramDetail>(`/api/programs/${options.programUid}.json`, {
    fields: PROGRAM_FIELDS,
  });

  console.log(`Programme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})`);
  console.log(`Recherche: ${options.query}`);

  printAttributes(program, options.query);
  printOptionMatches(program, options.query);

  console.log("");
  const enrollments = await fetchEnrollments(options);
  printEnrollmentAttributes(program, enrollments, options.query);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
