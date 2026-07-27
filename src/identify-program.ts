import {
  displayNameOf,
  getJson,
  isTrackerProgram,
  loadDotEnv,
  normalizeText,
  uidOf,
  type D2Program,
} from "./dhis2.ts";

type ProgramsResponse = {
  programs?: D2Program[];
};

type Candidate = {
  program: D2Program;
  score: number;
  matchedFields: string[];
  trackerLike: boolean;
};

const DEFAULT_FIELDS = [
  "id",
  "uid",
  "code",
  "name",
  "shortName",
  "displayName",
  "displayShortName",
  "programType",
  "createdBy[id,uid,username,firstName,surname]",
  "lastUpdatedBy[id,uid,username,firstName,surname]",
  "trackedEntityType[id,uid,name,displayName]",
  "programStages[id,uid,name,displayName]",
].join(",");

function fieldMatches(label: string, value: unknown, tokens: string[]): string | undefined {
  const text = normalizeText(value);
  if (!text) return undefined;
  const allTokensMatch = tokens.every((token) => text.includes(token));
  return allTokensMatch ? label : undefined;
}

function scoreProgram(program: D2Program, query: string): Candidate {
  const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
  const matchedFields: string[] = [];
  let score = 0;

  const weightedFields: Array<[string, unknown, number]> = [
    ["name", program.name, 5],
    ["displayName", program.displayName, 5],
    ["shortName", program.shortName, 4],
    ["displayShortName", program.displayShortName, 4],
    ["code", program.code, 4],
    ["trackedEntityType", program.trackedEntityType?.displayName || program.trackedEntityType?.name, 2],
    ["programStages", program.programStages?.map((stage) => stage.displayName || stage.name).join(" "), 1],
  ];

  for (const [label, value, weight] of weightedFields) {
    const match = fieldMatches(label, value, tokens);
    if (match) {
      matchedFields.push(match);
      score += weight;
    }
  }

  const trackerLike = isTrackerProgram(program);
  if (trackerLike) score += 3;

  return { program, score, matchedFields, trackerLike };
}

function printCandidates(candidates: Candidate[], query: string, limit: number): void {
  console.log(`Recherche programme DHIS2: "${query}"`);
  console.log(`Candidats trouves: ${candidates.length}`);
  console.log("");

  for (const [index, candidate] of candidates.slice(0, limit).entries()) {
    const program = candidate.program;
    const stages = program.programStages ?? [];
    const trackedEntityType = program.trackedEntityType;
    const marker = candidate.trackerLike ? "TRACKER probable" : "a verifier";

    console.log(`${index + 1}. ${displayNameOf(program)} (${marker})`);
    console.log(`   UID: ${uidOf(program)}`);
    console.log(`   Type: ${program.programType || "inconnu"}`);
    if (program.code) console.log(`   Code: ${program.code}`);
    if (trackedEntityType) {
      console.log(`   Tracked entity type: ${trackedEntityType.displayName || trackedEntityType.name || trackedEntityType.id}`);
    }
    console.log(`   Score: ${candidate.score}`);
    console.log(`   Champs correspondants: ${candidate.matchedFields.join(", ") || "aucun"}`);
    console.log(`   Program stages: ${stages.length}`);
    for (const stage of stages.slice(0, 5)) {
      console.log(`     - ${stage.displayName || stage.name || stage.id}`);
    }
    if (stages.length > 5) console.log(`     - ... ${stages.length - 5} autres`);
    console.log("");
  }

  if (candidates.length > 0) {
    const best = candidates[0].program;
    console.log(`Meilleur candidat: ${displayNameOf(best)} (${uidOf(best)})`);
    console.log(`Si c'est le bon tracker Ebola, ajoute EBOLA_PROGRAM_UID=${uidOf(best)} dans .env.`);
  }
}

function printHelp(): void {
  console.log(`
Usage:
  npm run identify:program -- [texte]
  node src/identify-program.ts [texte] [--json] [--limit=20]

Variables .env requises:
  DHIS2_BASE_URL
  DHIS2_AUTH_HEADER ou DHIS2_PAT ou DHIS2_USERNAME + DHIS2_PASSWORD

Exemple:
  npm run identify:program -- ebola
`);
}

async function main(): Promise<void> {
  loadDotEnv();

  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  const json = args.includes("--json");
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  const limit = Number(limitArg?.split("=")[1] ?? 20);
  const queryArg = args.find((arg) => !arg.startsWith("--"));
  const query = queryArg || process.env.EBOLA_PROGRAM_QUERY || "ebola";

  const data = await getJson<ProgramsResponse>("/api/programs.json", {
    fields: DEFAULT_FIELDS,
    paging: "false",
  });

  const programs = data.programs ?? [];
  const candidates = programs
    .map((program) => scoreProgram(program, query))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || displayNameOf(left.program).localeCompare(displayNameOf(right.program)));

  if (json) {
    console.log(JSON.stringify(candidates, null, 2));
    return;
  }

  printCandidates(candidates, query, Number.isFinite(limit) && limit > 0 ? limit : 20);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
