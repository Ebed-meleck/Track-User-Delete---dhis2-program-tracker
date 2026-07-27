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
};

type EventsResponse = {
  pager?: D2Pager;
  events?: Event[];
};

type Options = {
  programUid: string;
  stageName?: string;
  programStage?: string;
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

function parseOptions(): Options {
  const args = process.argv.slice(2);
  const cliProgramStage = argValue("--program-stage");
  const cliStageName = argValue("--stage-name");
  return {
    programUid: args.find((arg) => !arg.startsWith("--")) || requiredEnv("EBOLA_PROGRAM_UID"),
    stageName: cliStageName || (cliProgramStage ? undefined : process.env.EBOLA_PROGRAM_STAGE_NAME),
    programStage: cliProgramStage || (cliStageName ? undefined : process.env.EBOLA_PROGRAM_STAGE_UID),
    pageSize: parseNumber(argValue("--page-size") || process.env.SCAN_PAGE_SIZE, 100),
    maxPages: parseNumber(argValue("--max-pages") || process.env.SCAN_MAX_PAGES, 20),
    orgUnitMode: argValue("--org-unit-mode") || process.env.DHIS2_ORG_UNIT_MODE || "ALL",
  };
}

function printHelp(): void {
  console.log(`
Usage:
  npm run diagnose:stage -- --stage-name=Ebola
  npm run diagnose:stage -- --program-stage=QySccNXHQnL

Options:
  --stage-name=TEXTE     Retrouve un stage par nom, ex: Ebola.
  --program-stage=UID    UID exact du program stage.
  --page-size=N          Defaut: 100
  --max-pages=N          Defaut: 20
  --org-unit-mode=MODE   Defaut: ALL
`);
}

function isDeleted(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function stageUid(stage: D2ProgramStage): string {
  return stage.uid || stage.id || "";
}

function stageName(stage: D2ProgramStage | undefined): string {
  if (!stage) return "Stage inconnu";
  return stage.displayName || stage.name || stage.uid || stage.id || "Stage inconnu";
}

function resolveStage(program: D2Program, options: Options): D2ProgramStage | undefined {
  const stages = program.programStages ?? [];
  if (options.programStage) {
    return stages.find((stage) => stageUid(stage) === options.programStage);
  }

  if (!options.stageName) return undefined;
  const needle = normalizeText(options.stageName);
  return stages.find((stage) => normalizeText(`${stage.displayName || ""} ${stage.name || ""}`).includes(needle));
}

async function fetchEvents(options: Options, programStage?: string): Promise<Event[]> {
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
      fields: `event,id,programStage,enrollment,trackedEntity,orgUnit,status,deleted,updatedAt,updatedBy[${USER_FIELDS}]`,
    });

    const pageEvents = data.events ?? [];
    events.push(...pageEvents);
    const label = programStage ? `Events stage ${programStage}` : "Events tous stages";
    console.log(`${label}: page ${page}, ${pageEvents.length} lignes`);

    if (pageEvents.length === 0) break;
    if (data.pager?.pageCount && page >= data.pager.pageCount) break;
    if (pageEvents.length < options.pageSize) break;
    page += 1;
  }

  return events;
}

function printStageCounts(program: D2Program, events: Event[]): void {
  const stagesByUid = new Map((program.programStages ?? []).map((stage) => [stageUid(stage), stage]));
  const counts = new Map<string, { total: number; deleted: number }>();

  for (const event of events) {
    const uid = event.programStage || "(stage absent)";
    const current = counts.get(uid) ?? { total: 0, deleted: 0 };
    current.total += 1;
    if (isDeleted(event.deleted)) current.deleted += 1;
    counts.set(uid, current);
  }

  console.log("");
  console.log("Events visibles par stage");
  if (counts.size === 0) {
    console.log("Aucun event visible dans ce programme avec ce compte/API.");
    return;
  }

  for (const [uid, count] of [...counts.entries()].sort((left, right) => right[1].total - left[1].total)) {
    const stage = stagesByUid.get(uid);
    console.log(`${stageName(stage)} (${uid}) | total=${count.total} | deleted=${count.deleted}`);
  }
}

function printSample(events: Event[], title: string): void {
  console.log("");
  console.log(title);
  if (events.length === 0) {
    console.log("Aucune ligne.");
    return;
  }

  for (const event of events.slice(0, 10)) {
    console.log(
      `${event.updatedAt || "-"} | ${event.event || event.id || "-"} | stage=${event.programStage || "-"} | deleted=${isDeleted(event.deleted)} | updatedBy=${formatUser(event.updatedBy) || "-"}`,
    );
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

  console.log(`Programme: ${displayNameOf(program)} (${uidOf(program) || options.programUid})`);
  console.log(`orgUnitMode=${options.orgUnitMode}, pageSize=${options.pageSize}, maxPages=${options.maxPages}`);
  if (selectedStageUid) {
    console.log(`Stage cible: ${stageName(selectedStage)} (${selectedStageUid})`);
  }
  console.log("");

  const allEvents = await fetchEvents(options);
  printStageCounts(program, allEvents);
  printSample(allEvents, "Exemples tous stages");

  if (selectedStageUid) {
    console.log("");
    const stageEvents = await fetchEvents(options, selectedStageUid);
    const deletedInStage = stageEvents.filter((event) => isDeleted(event.deleted));
    console.log("");
    console.log(`Stage cible total=${stageEvents.length}, deleted=${deletedInStage.length}`);
    printSample(stageEvents, "Exemples stage cible");
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
