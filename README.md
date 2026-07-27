# Tracker User Delete

Objectif: identifier un programme Tracker DHIS2, scanner les objets supprimes par utilisateur, produire un rapport, et generer des liens API/Postman pour rechercher les contacts MVE.

## 1. Configuration DHIS2

Copier `.env.example` vers `.env`, puis renseigner l'URL DHIS2 et une methode d'authentification.

Exemple sans secret:

```env
DHIS2_BASE_URL="https://ezd.snisrdc.com/dhis"
DHIS2_PAT="..."
```

Ne jamais partager le token. Le script lit le token depuis `.env`, mais ne l'affiche pas.

Les variables principales utilisees par les scripts d'investigation sont:

```env
EBOLA_PROGRAM_QUERY=MVE
EBOLA_PROGRAM_UID=wDFB7FFlYQM
EBOLA_PROGRAM_STAGE_UID=fqrtWpCo7za
EBOLA_PROGRAM_STAGE_NAME=Investigation
EBOLA_DIAGNOSTIC_ATTRIBUTE_UID=
EBOLA_DIAGNOSTIC_VALUE=
```

Note: les noms `EBOLA_*` sont historiques dans le code. Ils peuvent contenir les UIDs MVE.

Dans notre contexte recent:

| Usage | UID | Description |
| --- | --- | --- |
| Programme suppressions MVE | `wDFB7FFlYQM` | `MVE - Notification d'alerte et investigation de cas` |
| Stage investigation MVE | `fqrtWpCo7za` | Stage d'investigation utilise pour limiter certains scans |
| Programme suivi contacts | `wyLS271t8Id` | `MVE - Fiche d'identification et suivi individuel des contacts` |
| Unite d'organisation de recherche | `Q4cbnIAo10f` | OU utilisee dans `src/api-search.ts` |
| Nom du contact | `luaR4AtJPBC` | Attribut filtre par `--name`, `--name-part-1`, `--name-part-2` |
| Nom du cas source | `GK0zoBqrpAx` | Attribut optionnel filtre par `--case-name` |
| Date dernier contact | `rFE7EHPn5S8` | Attribut utilise pour le filtre des 21 jours |

## 2. Identifier le programme et le stage

Rechercher un programme par mot-cle:

```bash
npm run identify:program -- MVE
```

Verifier le programme configure dans `.env`:

```bash
npm run inspect:program
```

Verifier un programme precis sans modifier `.env`:

```bash
npm run inspect:program -- wDFB7FFlYQM
```

Diagnostiquer les events visibles par stage:

```bash
npm run diagnose:stage -- --stage-name=Investigation
```

Ou avec un UID exact de stage:

```bash
npm run diagnose:stage -- --program-stage=fqrtWpCo7za
```

Inspecter les champs d'un stage:

```bash
npm run inspect:stage-fields -- --stage-name=Investigation --query=ebola
```

Inspecter les attributs du programme:

```bash
npm run inspect:program-attributes -- --query=epi
```

## 3. Scanner les suppressions Tracker

Scan simple avec les UIDs du `.env`:

```bash
npm run scan:deleted
```

Scan sur un programme precis:

```bash
npm run scan:deleted -- wDFB7FFlYQM
```

Limiter a un stage par UID:

```bash
npm run scan:deleted -- --program-stage=fqrtWpCo7za
```

Limiter a un stage par nom:

```bash
npm run scan:deleted -- --stage-name=Investigation
```

Scanner tous les stages:

```bash
npm run scan:deleted -- --all-stages
```

Ajouter une periode de mise a jour DHIS2:

```bash
npm run scan:deleted -- --updated-after=2026-01-01T00:00:00 --updated-before=2026-07-20T23:59:59
```

Limiter le volume pendant un test:

```bash
npm run scan:deleted -- --page-size=100 --max-pages=5
```

Changer le fichier CSV de sortie:

```bash
npm run scan:deleted -- --csv=reports/mve-deleted-tracker-objects.csv
```

Le script produit un resume global, un resume par utilisateur, et un CSV.

## 4. Rapport MVE

Apres avoir produit `reports/mve-deleted-tracker-objects.csv`, generer le rapport:

```bash
npm run report:mve
```

Le script genere maintenant:

```text
reports/rapport-investigation-mve.doc
reports/rapport-investigation-mve.docx
reports/rapport-investigation-mve.md
reports/mve-deleted-tracker-objects-enriched.csv
```

Le fichier `.docx` est genere par Node.js, sans dependance a `textutil` ou a macOS.

Ou avec des chemins explicites:

```bash
npm run report:mve -- --source=reports/mve-deleted-tracker-objects.csv --doc=reports/rapport-investigation-mve.doc --docx=reports/rapport-investigation-mve.docx --md=reports/rapport-investigation-mve.md
```

La date du rapport est dynamique. Par defaut, elle prend la date du jour en timezone `Africa/Kinshasa`.

Forcer une date officielle si necessaire:

```bash
npm run report:mve -- --report-date="20 juillet 2026"
```

Changer la timezone:

```env
REPORT_TIME_ZONE=Africa/Kinshasa
```

Le rapport ajoute les informations utiles comme le numero EPI, l'UID, le nom du cas et le resume par utilisateur quand les donnees sont disponibles.

## 5. Interface web locale

L'interface web permet de generer le rapport depuis un bouton, puis de telecharger les fichiers produits.

Prerequis serveur:

```text
Node.js >= 18.19.0
```

Installer les dependances:

```bash
npm ci
```

Construire l'interface:

```bash
npm run web:build
```

Demarrer le serveur local:

```bash
npm start
```

Ouvrir ensuite:

```text
http://127.0.0.1:8787
```

En production, le meme serveur Node sert le build `dist` sur `/` et garde les routes React actives. Pour exposer l'interface hors de la machine locale:

```env
WEB_HOST=0.0.0.0
WEB_PORT=8787
```

Commande de production recommandee:

```bash
npm ci
npm run web:build
npm start
```

Si le serveur affichait une erreur liee a `rolldown` ou `node:util.styleText` sous Node 18, nettoyer les anciennes dependances avant de reconstruire:

```bash
git pull
rm -rf node_modules
npm ci
npm run web:build
npm start
```

Le build attendu doit afficher `vite v5.4.20`. Le projet utilise `tailwindcss v3.4.17` pour rester compatible Node 18 et eviter `@tailwindcss/oxide`.

Si une autre version apparait, verifier:

```bash
npm ls vite tailwindcss @tailwindcss/oxide rolldown
```

Le serveur web lit `.env`, lance d'abord `npm run scan:deleted -- --csv=reports/mve-deleted-tracker-objects.csv`, puis `npm run report:mve` cote serveur. Cela permet de partir d'un dossier `reports` vide: le clic genere le CSV source, le CSV enrichi et les rapports.

Ensuite il expose les telechargements:

| Endpoint | Role |
| --- | --- |
| `GET /api/report/status` | Etat du dernier rapport et fichiers disponibles |
| `POST /api/report/generate` | Demarre la generation du rapport MVE et retourne un `jobId` |
| `GET /api/report/events/:jobId` | Flux SSE des logs en temps reel pendant la generation |
| `GET /api/report/download/docx` | Telecharge le rapport Word `.docx` |
| `GET /api/report/download/doc` | Telecharge la source Word `.doc` |
| `GET /api/report/download/md` | Telecharge le Markdown |
| `GET /api/report/download/csv` | Telecharge le CSV enrichi |

Dans l'interface, la date officielle du rapport peut rester en mode `Auto` ou etre choisie avec le champ date. Le serveur convertit ensuite cette date au format lisible du rapport.
Pendant la generation, l'interface ouvre automatiquement le flux SSE et affiche les sorties `scan:deleted` puis `report:mve` au fur et a mesure.

En developpement local, si l'interface affiche `Aucun jobId retourne par le serveur`, le frontend est a jour mais le serveur API encore lance est probablement une ancienne instance. Arreter puis relancer:

```bash
npm run web:api
```

Pendant le developpement frontend, utiliser deux terminaux:

```bash
npm run web:api
```

```bash
npm run web:dev
```

## 6. Recherche contacts MVE et liens Postman

Le fichier concerne:

```text
src/api-search.ts
```

Les UIDs sont definis directement au debut du fichier:

```ts
const API_BASE_URL = "https://ezd.snisrdc.com/dhis";
const PROGRAM_UID = "wyLS271t8Id";
const ORG_UNIT_UID = "Q4cbnIAo10f";

const CONTACT_NAME_ATTRIBUTE_UID = "luaR4AtJPBC";
const CASE_NAME_ATTRIBUTE_UID = "GK0zoBqrpAx";
const LAST_CONTACT_DATE_ATTRIBUTE_UID = "rFE7EHPn5S8";
```

Ce script utilise l'API:

```text
/api/analytics/enrollments/query/{PROGRAM_UID}.json
```

Il genere un lien lisible pour Postman. Par defaut, il applique:

```text
date dernier contact <= date de reference - 21 jours
```

Le 20 juillet 2026, avec `--days=21`, le seuil devient:

```text
rFE7EHPn5S8:LE:2026-06-29
```

Generer un lien Postman sans executer l'appel:

```bash
npm run api:search -- --name-part-1=BALIDJA --name-part-2=ESPERANCE --page-size=10
```

Executer l'appel avec le token `.env`:

```bash
npm run api:search -- --name-part-1=BALIDJA --name-part-2=ESPERANCE --page-size=10 --run
```

Par defaut, deux parties de nom sont en mode `OU`.

Exemple: `BALIDJA` ou `ESPERANCE`.

Le script affiche deux liens Postman, un par partie du nom, puis avec `--run` il fusionne les resultats sans doublons.

Pour forcer le mode `ET`, c'est-a-dire chercher un nom qui contient les deux parties:

```bash
npm run api:search -- --name-part-1=BALIDJA --name-part-2=ESPERANCE --match=all --page-size=10 --run
```

Rechercher avec un seul nom:

```bash
npm run api:search -- --name=BALIDJA --page-size=10 --run
```

Ignorer le filtre nom et garder uniquement la date dernier contact:

```bash
npm run api:search -- --no-name --page-size=10 --run
```

Changer le nombre de jours:

```bash
npm run api:search -- --name=BALIDJA --days=14 --page-size=10 --run
```

Fixer une date de reference precise:

```bash
npm run api:search -- --name=BALIDJA --reference-date=2026-07-20 --days=21 --page-size=10 --run
```

Ajouter un filtre sur le nom du cas source:

```bash
npm run api:search -- --name=BALIDJA --case-name=MUNGUROMO --page-size=10 --run
```

Afficher la version encodee de l'URL:

```bash
npm run api:search -- --name=BALIDJA --page-size=10 --encoded-url
```

## 7. Options utiles

| Option | Script | Role |
| --- | --- | --- |
| `--program-stage=UID` | `scan:deleted`, `diagnose:stage`, `inspect:stage-fields` | Utilise un UID exact de stage |
| `--stage-name=TEXTE` | `scan:deleted`, `diagnose:stage`, `inspect:stage-fields` | Retrouve le stage par nom |
| `--updated-after=DATE` | `scan:deleted` | Debut de periode sur `lastUpdated` |
| `--updated-before=DATE` | `scan:deleted` | Fin de periode sur `lastUpdated` |
| `--page-size=N` | Tous les scans/recherches | Nombre de lignes par page |
| `--max-pages=N` | Scans/diagnostics | Limite pour tester sans tout parcourir |
| `--csv=PATH` | `scan:deleted`, `investigate:ebola` | Chemin du CSV de sortie |
| `--report-date=TEXTE` | `report:mve` | Force la date affichee dans le rapport |
| `--name-part-1=TEXTE` | `api-search.ts` | Premiere partie du nom du contact |
| `--name-part-2=TEXTE` | `api-search.ts` | Deuxieme partie du nom du contact |
| `--match=all` | `api-search.ts` | Force le mode `ET` sur les parties du nom |
| `--days=N` | `api-search.ts` | Nombre de jours depuis le dernier contact |
| `--reference-date=YYYY-MM-DD` | `api-search.ts` | Date de reference pour calculer le seuil |
| `--run` | `api-search.ts` | Execute l'appel API avec le token `.env` |

## 8. Verification rapide

Verifier TypeScript et construire le frontend:

```bash
npm run typecheck
npm run web:build
```

Tester la recherche API:

```bash
npm run api:search -- --name=BALIDJA --page-size=2 --run
```

Tester le scan des suppressions sur peu de pages:

```bash
npm run scan:deleted -- --max-pages=2 --page-size=50
```
