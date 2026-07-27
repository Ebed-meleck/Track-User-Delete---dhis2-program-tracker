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
  type D2ProgramStage,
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

type DataElement = {
  id?: string;
  uid?: string;
  code?: string;
  name?: string;
  displayName?: string;
  valueType?: string;
  optionSet?: OptionSet;
};

type ProgramStageDataElement = {
  compulsory?: boolean;
  sortOrder?: number;
  dataElement?: DataElement;
};

type ProgramStageDetail = D2ProgramStage & {
  programStageDataElements?: ProgramStageDataElement[];
};

type DataValue = {
  dataElement?: string;
  value?: string;
};

type Event = {
  event?: string;
  id?: string;
  programStage?: string;
  enrollment?: string;
  trackedEntity?: string;
  orgUnit?: string;
  status?: string;
  deleted?: boolean | string;
  updatedAt?: string;
  updatedBy?: D2User | string;
  dataValues?: DataValue[];
};

type EventsResponse = {
  pager?: D2Pager;
  events?: Event[];
};

type Options = {
  programUid: string;
  programStage?: string;
  stageName: string;
  query: string;
  pageSize: number;
  maxPages: number;
  orgUnitMode: string;
};

const PROGRAM_FIELDS = "id,uid,name,displayName,programStages[id,uid,name,displayName]";
const STAGE_FIELDS = [
  "id",
  "uid",
  "name",
  "displayName",
  "programStageDataElements[compulsory,sortOrder,dataElement[id,uid,code,name,displayName,valueType,optionSet[id,uid,name,displayName,options[id,uid,code,name,displayName]]]]",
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
    programStage: argValue("--program-stage"),
    stageName: argValue("--stage-name") || process.env.SOURCE_STAGE_NAME || "Notification",
    query: argValue("--query") || process.env.EBOLA_FIELD_QUERY || "ebola",
    pageSize: parseNumber(argValue("--page-size") || process.env.SCAN_PAGE_SIZE, 50),
    maxPages: parseNumber(argValue("--max-pages") || process.env.SCAN_MAX_PAGES, 5),
    orgUnitMode: argValue("--org-unit-mode") || process.env.DHIS2_ORG_UNIT_MODE || "ALL",
  };
}

function printHelp(): void {
  console.log(`
Usage:
  npm run inspect:stage-fields -- --stage-name=Notification --query=ebola
  npm run inspect:stage-fields -- --program-stage=wVrLHHbixoP --query=ebola

Options:
  --stage-name=TEXTE     Stage a inspecter. Defaut: Notification
  --program-stage=UID    UID exact du stage.
  --query=TEXTE          Texte recherche dans les champs/options. Defaut: ebola
  --page-size=N          Events visibles a lire par page. Defaut: 50
  --max-pages=N          Defaut: 5
  --org-unit-mode=MODE   Defaut: ALL
`);
}

function stageUid(stage: D2ProgramStage): string {
  return stage.uid || stage.id || "";
}

function stageName(stage: D2ProgramStage | undefined): string {
  if (!stage) return "Stage inconnu";
  return stage.displayName || stage.name || stage.uid || stage.id || "Stage inconnu";
}

function dataElementUid(dataElement: DataElement | undefined): string {
  return dataElement?.uid || dataElement?.id || "";
}

function dataElementName(dataElement: DataElement | undefined): string {
  if (!dataElement) return "Data element inconnu";
  return dataElement.displayName || dataElement.name || dataElement.code || dataElementUid(dataElement);
}

function optionLabel(option: Option | undefined): string {
  if (!option) return "";
  const code = option.code ? `[${option.code}] ` : "";
  return `${code}${option.displayName || option.name || option.uid || option.id || ""}`.trim();
}

function isDeleted(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function resolveStage(program: D2Program, options: Options): D2ProgramStage | undefined {
  const stages = program.programStages ?? [];
  if (options.programStage) {
    return stages.find((stage) => stageUid(stage) === options.programStage);
  }

  const needle = normalizeText(options.stageName);
  return stages.find((stage) => normalizeText(`${stage.displayName || ""} ${stage.name || ""}`).includes(needle));
}

function findMatchingOptions(stage: ProgramStageDetail, query: string): Array<{ dataElement: DataElement; option: Option }> {
  const needle = normalizeText(query);
  const matches: Array<{ dataElement: DataElement; option: Option }> = [];

  for (const psde of stage.programStageDataElements ?? []) {
    const dataElement = psde.dataElement;
    if (!dataElement?.optionSet?.options) continue;

    for (const option of dataElement.optionSet.options) {
      const optionText = normalizeText(`${option.code || ""} ${option.name || ""} ${option.displayName || ""}`);
      if (optionText.includes(needle)) {
        matches.push({ dataElement, option });
      }
    }
  }

  return matches;
}

function fieldText(dataElement: DataElement | undefined): string {
  if (!dataElement) return "";
  return normalizeText(`${dataElement.code || ""} ${dataElement.name || ""} ${dataElement.displayName || ""}`);
}

function printDataElements(stage: ProgramStageDetail, query: string): void {
  const needle = normalizeText(query);
  const elements = [...(stage.programStageDataElements ?? [])].sort(
    (left, right) => (left.sortOrder ?? 9999) - (right.sortOrder ?? 9999),
  );

  console.log("");
  console.log(`Data elements du stage: ${elements.length}`);
  for (const [index, psde] of elements.entries()) {
    const de = psde.dataElement;
    const options = de?.optionSet?.options ?? [];
    const fieldMatch = fieldText(de).includes(needle);
    const optionMatches = options.filter((option) =>
      normalizeText(`${option.code || ""} ${option.name || ""} ${option.displayName || ""}`).includes(needle),
    );
    const marker = fieldMatch || optionMatches.length > 0 ? " <-- candidat" : "";

    console.log(
      `${index + 1}. ${dataElementName(de)} (${dataElementUid(de) || "UID inconnu"}) | type=${de?.valueType || "?"} | obligatoire=${psde.compulsory ? "oui" : "non"} | options=${options.length}${marker}`,
    );

    for (const option of optionMatches.slice(0, 10)) {
      console.log(`   option: ${optionLabel(option)}`);
    }
  }
}

function buildOptionLookup(stage: ProgramStageDetail): Map<string, Map<string, string>> {
  const lookup = new Map<string, Map<string, string>>();

  for (const psde of stage.programStageDataElements ?? []) {
    const deUid = dataElementUid(psde.dataElement);
    const options = psde.dataElement?.optionSet?.options ?? [];
    if (!deUid || options.length === 0) continue;

    const optionLookup = new Map<string, string>();
    for (const option of options) {
      const label = optionLabel(option);
      for (const key of [option.code, option.uid, option.id, option.name, option.displayName]) {
        if (key) optionLookup.set(key, label);
      }
    }
    lookup.set(deUid, optionLookup);
  }

  return lookup;
}

function buildDataElementLookup(stage: ProgramStageDetail): Map<string, DataElement> {
  const lookup = new Map<string, DataElement>();
  for (const psde of stage.programStageDataElements ?? []) {
    const uid = dataElementUid(psde.dataElement);
    if (uid && psde.dataElement) lookup.set(uid, psde.dataElement);
  }
  return lookup;
}

async function fetchEvents(options: Options, programStage: string): Promise<Event[]> {
  const events: Event[] = [];
  let page = 1;

  while (page <= options.maxPages) {
    const data = await getJson<EventsResponse>("/api/tracker/events", {
      program: options.programUid,
      programStage,
      includeDeleted: "true",
      orgUnitMode: options.orgUnitMode,
      page: String(page),
      pageSize: String(options.pageSize),
      totalPages: "false",
      fields: `event,id,programStage,enrollment,trackedEntity,orgUnit,status,deleted,updatedAt,updatedBy[${USER_FIELDS}],dataValues[dataElement,value]`,
    });

    const pageEvents = data.events ?? [];
    events.push(...pageEvents);
    console.log(`Events stage ${programStage}: page ${page}, ${pageEvents.length} lignes`);

    if (pageEvents.length === 0) break;
    if (data.pager?.pageCount && page >= data.pager.pageCount) break;
    if (pageEvents.length < options.pageSize) break;
    page += 1;
  }

  return events;
}

function printEventValues(stage: ProgramStageDetail, events: Event[], query: string): void {
  const dataElements = buildDataElementLookup(stage);
  const options = buildOptionLookup(stage);
  const needle = normalizeText(query);

  console.log("");
  console.log(`Events visibles dans ce stage: ${events.length}`);
  if (events.length === 0) {
    console.log("Aucun event visible dans ce stage avec ce compte/API.");
    return;
  }

  for (const event of events.slice(0, 20)) {
    console.log("");
    console.log(
      `Event ${event.event || event.id || "-"} | deleted=${isDeleted(event.deleted)} | updatedAt=${event.updatedAt || "-"} | updatedBy=${formatUser(event.updatedBy) || "-"}`,
    );

    for (const dataValue of event.dataValues ?? []) {
      const de = dataElements.get(dataValue.dataElement || "");
      const optionValue = options.get(dataValue.dataElement || "")?.get(dataValue.value || "");
      const displayValue = optionValue || dataValue.value || "";
      const match = normalizeText(`${dataElementName(de)} ${displayValue}`).includes(needle);
      const marker = match ? " <-- match" : "";
      console.log(`  - ${dataElementName(de)} (${dataValue.dataElement || "-"}) = ${displayValue}${marker}`);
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
  const program = await getJson<D2Program>(`/api/programs/${options.programUid}.json`, {
    fields: PROGRAM_FIELDS,
  });
  const selectedStage = resolveStage(program, options);
  const selectedStageUid = selectedStage ? stageUid(selectedStage) : options.programStage;

  if (!selectedStageUid) {
    throw new Error(`Stage introuvable pour "${options.stageName}". Utilise --program-stage=UID.`);
  }

  const stage = await getJson<ProgramStageDetail>(`/api/programStages/${selectedStageUid}.json`, {
    fields: STAGE_FIELDS,
  });

  console.log(`Programme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})`);
  console.log(`Stage inspecte: ${stageName(stage)} (${stage.uid || stage.id || selectedStageUid})`);
  console.log(`Recherche: ${options.query}`);

  printDataElements(stage, options.query);

  const optionMatches = findMatchingOptions(stage, options.query);
  console.log("");
  console.log(`Options contenant "${options.query}": ${optionMatches.length}`);
  for (const match of optionMatches) {
    console.log(
      `- ${dataElementName(match.dataElement)} (${dataElementUid(match.dataElement)}) -> ${optionLabel(match.option)}`,
    );
    if (match.option.code) {
      console.log(`  Filtre possible event: filter=${dataElementUid(match.dataElement)}:eq:${match.option.code}`);
    }
  }

  console.log("");
  const events = await fetchEvents(options, selectedStageUid);
  printEventValues(stage, events, options.query);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
