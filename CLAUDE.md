# [App name]

An iOS app (React Native + Expo) that checks packaged foods against vegetarian, vegan, and Jain diets, and tells the shopper honestly when it can't be sure.

## Read before changing anything

- [docs/architecture.md](docs/architecture.md): decisions, stack, how products are looked up and verdicts are made
- [docs/diet-definitions.md](docs/diet-definitions.md): source categories, the three diets, settings, presets, parser rules
- [docs/build-plan.md](docs/build-plan.md): the phased build plan. Each step is one branch and one PR; tick the step's box in that PR.
- [packages/engine/data/](packages/engine/data): the ingredient database: categories, diets with their settings and presets, ingredients, and the qualifier and descriptor words the matcher reads. This JSON is the source of truth. [data/ingredients-starter.csv](data/ingredients-starter.csv) is generated from it for review. Never edit the CSV.
- Screen designs: the "Diet Scanner App Mock-up" canvas in Claude Design (https://claude.ai/artifact/2Cukp57MQcta843GSagi9R)

## Rules that must not be broken

1. **AI reads; rules decide.** An LLM may read labels, normalize spellings, and summarize evidence. It never decides whether something fits a diet. Every verdict comes from the rules engine.
2. **Four verdicts: Yes, Can't confirm, No, Incomplete.** The worst ingredient decides. Never return Yes while any ingredient is unresolved or unrecognized.
3. **Store facts, not verdicts.** A rule says "ingredient X in scope Y comes from category Z". Each diet maps categories to allowed or excluded.
4. **Every verdict is traceable** to its ingredients, categories, rules, and evidence. Explanations come from the ingredient database's text, never from generated prose.
5. **The Claude API key never ships in the app.** All AI calls go through Supabase Edge Functions.
6. **Stored ingredient lists are a dated cache.** A newer label photo replaces them. Rules store the fingerprint of the label text they were verified against, and go back to Can't confirm when it changes.

## Stack

- App: React Native + Expo SDK 58 with Expo Router (iOS first), `expo-camera` for barcodes, Apple Vision for on-device OCR
- Backend: Supabase (Postgres, anonymous sign-in, storage, Edge Functions)
- Rules engine: one TypeScript package shared by the app and the backend
- AI: Claude Haiku 5.5 for reading labels, Claude Sonnet 5.5 as the fallback (Edge Functions only)
- Data: our own cache, then USDA FoodData Central Branded Foods, then Open Food Facts

## Layout

- `apps/mobile/`: the iPhone app (`@isitfoods/mobile`, step 4.1 on). `src/app/` holds the screens (Expo Router: every file is a route; `_layout.tsx` loads the fonts and the saved diet choices, and offers only the first-run screen, `welcome.tsx`, until a diet is picked). `src/diets/` holds the shopper's diet choices: `preferences.ts` (plain and tested: presets, settings, overrides, and reading saved choices back against the current ingredient database), `storage.ts`, which saves them on the phone with AsyncStorage, and `PreferencesProvider`, which shares them with the screens. `src/api/` is the connection to Supabase: `supabase.ts` signs in anonymously and calls database functions over plain HTTP, with the network passed in so the tests run it in Node, and `client.ts` sets it up with `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_KEY` from `apps/mobile/.env` (git-ignored, public values) and keeps the session on the phone. `src/scan/` holds the barcode lookup (`lookup.ts`, reading `lookup_product`'s answer), the recent scans (`recent.ts`, saved by `storage.ts` and shared by `ScansProvider`, keeping facts and working verdicts out again with the current diets), the name search (`search.ts`, calling `search_products`), what the result shows (`product.ts`), the links to package photos on Open Food Facts (`photo.ts`), the package claims shown as tags (`claims.ts`), what each screen says when a call fails (`messages.ts`), and the camera permission states (`camera-access.ts`). `src/label/` is the label photo flow: `take-photo.ts` takes and shrinks the photo, `photo-file.ts` puts it in the upload form, `read-label.ts` sends it to the `read-label` Edge Function through `Api.callFunction` and reads the answer, and `sample.ts` holds the made-up "Try a sample" list. `src/knowledge/` keeps the ingredient database and verified rules the engine judges with (step 4.8b): `release.ts` (plain and tested: the copy the app ships with, reading a saved download back, asking `knowledge_base_update` for a newer release, and which copy wins), `storage.ts`, which saves the download with AsyncStorage, and `KnowledgeProvider`, which checks for updates and shares the copy in use with the screens through `useKnowledge()`. `src/result/explain.ts` turns the engine's reasons into the result screen's headline, count of what to check, "Why" list (with the facts we checked), highlighted ingredient list, "May contain" note and email to the brand, with fixed templates filled from the ingredient database's text, and `src/result/check-package.ts` holds the "check the package if unsure" note, whose wording the owner decided. `src/correction/` is the "Suggest a correction" form (step 5.2): `form.ts` (what a claim can be about, its choices with what each diet would make of them, the scopes, and the form's problems), `submit.ts` (sending it to the `submit-correction` Edge Function, with a request id so a retry is stored once) and `evidence-photo.ts` (a screenshot or photo, shrunk like a label photo); its screen is `src/app/correction/[barcode].tsx`. `src/ingredient/` is the ingredient lookup (step 4.8d): `lookup.ts` finds the entries for what the shopper types, by the matcher's spellings and then the matcher itself, and `entry.ts` has the engine judge one entry, or a phrase that is just that entry narrowed by a qualifier ("soy lecithin"), for each checked diet. Its screens are in `src/app/ingredient/`, and share `src/components/ingredient/IngredientDetails.tsx` with a result's ingredient screen. `src/theme/tokens.ts` has the mockup's colors, fonts, type scale and spacing, and `src/components/` shared pieces such as `AppText`, which draws text in the app's fonts, the settings controls in `controls.tsx`, and the scan screen's camera box and recent scans in `scan/`.
- `packages/engine/`: the rules engine (`@isitfoods/engine`). Its TypeScript source is used directly, with no build step. `data/` holds the ingredient database, `src/knowledge-base/` loads and validates it, `src/parser/` turns label text into an ingredient tree (and `clean-label.ts` separates a list from package text such as a nutrition panel), `src/matcher/` finds each ingredient in the database, `src/rules/` picks the verified brand and product rules that cover a product, `src/judge/` decides the verdict for each diet, `src/review/` checks a shopper's suggestion against the rules once Claude has read its evidence (step 5.3: the places on the list a rule can reach, whether the evidence supports the claim, the narrowest rule, and its conflicts), and `src/release/` builds and reads the versioned release of the ingredient database and rules that the app downloads.
- `docs/`: specs
- `data/`: generated data, plus hand-made sets: `label-review/` (the real labels whose verdicts the owner confirmed in step 1.8), `pre-check-test/` (made-up suggestions with drawn evidence for the pre-check's test, step 5.3) and `label-test/` (the owner's label photos with their checked ingredient lists, from step 0.4, and in `results/` the label-reading test's reads and report)
- `scripts/`: tools that generate data, `db-push.ts` for applying migrations, `usda-import.ts` and `off-import.ts` for loading product data (sharing `database.ts`), `label-reading-test.ts` (step 2.1), `pre-check-test.ts` (step 5.3), `publish-knowledge-base.ts` (step 3.7), and checks that CI runs against a local Supabase (`check-*.ts`)
- `supabase/`: the backend. `migrations/` holds the database schema, `tests/` checks who can read and write what (pgTAP), `functions/read-label/` is the label-reading function (step 3.6), `functions/submit-correction/` stores a shopper's suggested correction with its evidence (step 5.2) and then pre-checks it in the background (step 5.3), `functions/_shared/` holds what they share with each other and the tests in `scripts/` (the REST calls to Supabase in `supabase-rest.ts`; for labels, the prompt and output format in `label-reading.ts`, the call to Claude in `claude-label-reader.ts`, and the check against the phone's OCR text in `label-check.ts`; for evidence, the prompt and output format in `evidence-reading.ts`, the call to Claude in `claude-evidence-reader.ts`, the pre-check in `pre-check.ts` and its calls to Supabase in `pre-check-rest.ts`), and `config.toml` configures the Supabase CLI. The hosted project is linked by its ref; the link itself stays local in `supabase/.temp/`.

Planned: `apps/admin`.

## Commands

Run these from the repo root:

- `npm install`: install everything (npm workspaces)
- `npm run check`: lint, then format check, then type checks, then tests. Run it before every commit.
- `npm test` / `npm run typecheck` / `npm run lint` / `npm run format`. `npm test` runs the engine's tests, then the app's, then the Edge Functions' tests (in Node).
- `npm run mobile`: start the app's dev server. The owner opens it in Expo Go on the same Wi-Fi, from Development servers or by scanning the QR code with the iPhone's Camera app. Expo Go only opens projects when it and the Expo CLI are signed in to the same Expo account (`npx expo whoami` to check; the owner signs in with `npx expo login --no-browser`, since the browser sign-in crashes on Windows). Restart the server after changing networks. `-- --tunnel` exposes the server to the internet, so only the owner starts it.
- `npx expo install <package>` (in `apps/mobile`): add a package to the app at the version that matches its Expo SDK. Expo Go only has the native modules it ships with; anything else needs a development build (from step 4.5).
- `npm run build:ingredients`: regenerate `data/ingredients-starter.csv` from the JSON in `packages/engine/data`
- `npm run usda:sample`: pull a random sample of US labels from USDA FoodData Central into `data/usda-sample.json` (needs `USDA_FDC_API_KEY` in `.env`)
- `npm run usda:import -- <Branded Foods JSON zip>`: load USDA's Branded Foods download into the linked Supabase project, after each release (April and October). Add `--dry-run` to read and count without writing; `data/usda-sample.json` works as a small test file.
- `npm run off:import -- <en.openfoodfacts.org.products.csv.gz>`: load the US products without a USDA list from Open Food Facts' nightly export into `off_products`, and, for every product we have, where its package photo is into `product_photos` and its claims (gluten free and the like) into `product_claims`. Run it after the USDA import. Add `--dry-run` to count without writing; `data/off-sample.tsv` works as a small test file.
- `npm run label:test`: send the label photos in `data/label-test` to Haiku and Sonnet, score each read against the checked lists, and write `data/label-test/results/report.md` (needs `ANTHROPIC_API_KEY` in `.env`; one pass of both models costs about $0.17). Pick with `--model`, `--effort`, `--label` and `--runs <n>`; `--rescore` scores the saved reads again for free. Prompt version 2 is frozen: a changed prompt needs a new draft version in `label-reading.ts`, and a rerun. Reads from other versions stay in the report for comparison.
- `npm run precheck:test`: run the made-up suggestions in `data/pre-check-test` through the AI pre-check with Claude's real answers, and write what it made of each to `data/pre-check-test/results` (needs `ANTHROPIC_API_KEY` in `.env`; a run costs about 2 cents, or 16 with `--model claude-sonnet-5-5`). Pick with `--model`, `--case` and `--runs <n>`. Prompt version 1 is frozen: a changed prompt needs a new draft version in `evidence-reading.ts`, and a rerun.
- `npm run verdict -- "ingredient list" [--diet jain-standard] [--set <setting>=off] [--all] [--json]`: check a label from the terminal and print the verdict and reasons for each diet
- `npm run coverage:ingredients`: run the sample through the parser and matcher, and rank what's still unrecognized in `data/ingredient-coverage.csv`. Rerun it after changing ingredient data or the matcher.
- `npm run kb:publish`: publish the ingredient database to the linked project. It loads `packages/engine/data` into the ingredient database tables and stores a new release for the app, with the active rules, if anything changed (needs `SUPABASE_DB_PASSWORD` in `.env`). Run it after merging changes to the ingredient data, and after rules change. Add `-- --dry-run` to see what it would change.
- `npx supabase migration new <name>`: start a new migration in `supabase/migrations`
- `npm run db:push`: apply new migrations to the linked Supabase project (needs `SUPABASE_DB_PASSWORD` in `.env`). Add `-- --dry-run` to see what it would apply.
- `npm run db:test`: run the database access tests. It needs Docker, so it usually runs in CI.
- `npx supabase functions deploy read-label --use-api`: deploy the label-reading function to the linked project. `--use-api` bundles without Docker, and includes the engine files the function imports. The function needs `ANTHROPIC_API_KEY` as a Supabase secret.
- `npx supabase functions deploy submit-correction --use-api`: deploy the correction function the same way. Its pre-check uses the same `ANTHROPIC_API_KEY` secret.

TypeScript is pinned to 6.0 because typescript-eslint doesn't support TypeScript 7 yet.

React is pinned to 19.3.0 for the whole repo with `overrides` in the root `package.json`. React Native 0.88.1 only runs with that exact version, and without the override npm installs a second, newer copy at the root. Change it only together with the Expo SDK, to the version the new SDK's template uses.

## Conventions

- TypeScript everywhere, except the existing Node script in `scripts/`. TypeScript scripts run with `tsx`.
- The rules engine stays pure, with no network or storage access. Every change to diet rules comes with unit tests.
- Diet definitions and ingredient entries are data, not code paths. They live in `packages/engine/data/*.json`, and reach the app and the database through `npm run kb:publish`. The "decided diet defaults" tests in `knowledge-base.test.ts` pin the defaults the owner chose, so changing a default means updating that test in the same PR.
- Placeholders still in use: `[App name]`, `[Brand]`. Don't invent product or brand names.
- Every Edge Function that calls Claude first calls `use_ai_quota` as the signed-in shopper and returns its HTTP 429 refusal as it is. Add a row to `ai_limits` for each new AI feature.
- Edge Function code, and the engine files it imports, import with `.ts` extensions (and JSON with `{ type: 'json' }`), which Deno needs. It gets the network (Claude, Supabase) passed in, so Vitest runs it in Node. It judges with the published release, never the engine's bundled `knowledgeBase`. Only each function's `index.ts` uses Deno's APIs; CI type-checks it with `deno check`.
- Every database table enables row-level security in the migration that creates it, and `supabase/tests` covers who can read and write it. Migrations are append-only once applied to the hosted project: change the schema with a new migration.
- App screens take colors, fonts and sizes from `apps/mobile/src/theme/tokens.ts`, never raw values, and draw text with `AppText`. They judge with the ingredient database and rules from `useKnowledge()`, never the engine's bundled `knowledgeBase`, which is only the fallback until a release is downloaded. Code that the app's tests run in Node stays free of React Native imports. CI bundles the app with `expo export`, which catches anything Metro can't resolve.
- Expo SDK 58 replaces the global `fetch` with `expo/fetch`. A file in a `FormData` goes in as an expo-file-system `File`: `expo/fetch` rejects React Native's `{ uri, name, type }` parts before sending. `src/api/supabase.ts` reports that as a `request` error, not as no connection: only `expo/fetch`'s own `FetchError` ("fetch failed: …") or a connection lost mid-answer is `offline`, and our timeout is `timeout`. Screens pick their no-signal state with `isNoConnection` in `src/scan/messages.ts`.
- Launch scope: iOS only, US only, no accounts. Every install signs in anonymously in the background; real accounts come later.

## Git workflow

- **Never commit or push directly to `main`.** `main` only changes through merged pull requests.
- **Start every task on a new branch from an up-to-date `main`:** `git switch main && git pull && git switch -c <type>/<short-name>`.
- **Branch names:** `feature/...`, `fix/...`, `docs/...`, `chore/...`, for example `feature/rules-engine`.
- **Commit in small steps** on the branch, push it with `git push -u origin <branch>`, and open a pull request into `main` with `gh pr create`.
- **CI must pass.** GitHub Actions (`.github/workflows/ci.yml`) runs `npm run check` on every PR and push to `main`, and fails if `data/ingredients-starter.csv` doesn't match what the script generates. Run `npm run check` locally before pushing.
- **The owner reviews and merges.** Never merge a PR yourself unless asked. Use squash merges, so `main` gets one commit per task, then delete the branch.
- **Not enforced by GitHub.** Branch protection isn't available for private repos on the free plan, so this rule is followed by convention.
