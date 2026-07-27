import {
  displayNameOf,
  getJson,
  isTrackerProgram,
  loadDotEnv,
  requiredEnv,
  uidOf,
  type D2Program,
} from "./dhis2.ts";

const PROGRAM_FIELDS = [
  "id",
  "uid",
  "code",
  "name",
  "shortName",
  "displayName",
  "displayShortName",
  "programType",
  "trackedEntityType[id,uid,name,displayName]",
  "programStages[id,uid,name,displayName]",
  "createdBy[id,uid,username,firstName,surname]",
  "lastUpdatedBy[id,uid,username,firstName,surname]",
].join(",");

function programUidFromArgs(): string {
  const argUid = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  return argUid || requiredEnv("EBOLA_PROGRAM_UID");
}

function printHelp(): void {
  console.log(`
Usage:
  npm run inspect:program
  npm run inspect:program -- PROGRAM_UID

Variables .env requises:
  DHIS2_BASE_URL
  EBOLA_PROGRAM_UID
  DHIS2_AUTH_HEADER ou DHIS2_PAT ou PERSONAL_TOKEN ou DHIS2_USERNAME + DHIS2_PASSWORD
`);
}

async function main(): Promise<void> {
  loadDotEnv();

  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printHelp();
    return;
  }

  const uid = programUidFromArgs();
  const program = await getJson<D2Program>(`/api/programs/${uid}.json`, {
    fields: PROGRAM_FIELDS,
  });

  const stages = program.programStages ?? [];
  console.log(`Programme: ${displayNameOf(program)}`);
  console.log(`UID: ${uidOf(program) || uid}`);
  console.log(`Type: ${program.programType || "inconnu"}`);
  console.log(`Tracker probable: ${isTrackerProgram(program) ? "oui" : "non / a verifier"}`);
  if (program.code) console.log(`Code: ${program.code}`);
  if (program.trackedEntityType) {
    console.log(
      `Tracked entity type: ${program.trackedEntityType.displayName || program.trackedEntityType.name || program.trackedEntityType.id}`,
    );
  }
  console.log(`Program stages: ${stages.length}`);
  for (const stage of stages) {
    console.log(`- ${stage.displayName || stage.name || stage.id} (${stage.uid || stage.id || "UID inconnu"})`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Erreur: ${message}`);
  process.exitCode = 1;
});
