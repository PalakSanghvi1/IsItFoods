# Build plan (v0.1, 2026-10-25)

How we get from an empty repo to an app in the US App Store. It builds on [architecture.md](architecture.md) and [diet-definitions.md](diet-definitions.md).

## How to use this plan

- **Each step is one branch and one pull request**, following the Git workflow in [CLAUDE.md](../CLAUDE.md). Step IDs (like `1.3`) go in the branch name, for example `feature/1.3-matcher`.
- **Owner:** **You** means you do it (accounts, photos, decisions, testing in a store). **Claude** means Claude Code writes the code and tests and opens the PR, and you review and merge.
- **Done when** is the check that the step is finished. Tick the box in this file in the step's PR.
- **Timing** is a rough guide for steady part-time work. It's not a commitment.

## What you need

### Tools

| Tool | Status |
|---|---|
| Node.js | Installed (v24) |
| Git and GitHub CLI | Installed, signed in as PalakSanghvi1 |
| Claude Code | In use |
| An iPhone | For testing. You run the app on a real phone. |
| A Mac | **Not needed.** Expo's cloud build service (EAS) builds the iOS app from Windows. |

### Accounts

| Account | Cost | Needed by |
|---|---|---|
| GitHub | Free (2,000 Actions minutes a month for private repos) | Done |
| Expo | Free tier (monthly build limit) | Phase 4 |
| Supabase | Free tier at first; paid plan once there's real traffic | Phase 3 |
| Anthropic API key | Pay per use. Testing should cost a few dollars at most. | Phase 2 |
| USDA FoodData Central API key | Free (from api.data.gov) | Phase 3 |
| Apple Developer Program | $99/year | Phase 4, to install the app on your iPhone. Also needed for TestFlight and the App Store. |
| Domain or web page for a privacy policy | Small yearly cost, or free hosting | Phase 7 |
| RevenueCat | Free up to a revenue threshold | After launch (paid tier) |

### Project layout (set up in step 0.2)

```
IsItFoods/
├── apps/
│   ├── mobile/        Expo app (iOS first)
│   └── admin/         admin web app (Phase 5)
├── packages/
│   └── engine/        rules engine and ingredient database (Phase 1)
├── supabase/          database migrations, seed data, Edge Functions (Phase 3)
├── scripts/           data tools (CSV generator, USDA and Open Food Facts importers)
├── data/              generated data
└── docs/              specs and this plan
```

One repo with npm workspaces, TypeScript everywhere, Vitest for tests, and GitHub Actions running the tests on every PR.

## Overview

| Phase | What | Depends on | Rough timing |
|---|---|---|---|
| 0 | Foundations: accounts, repo skeleton, CI | — | Week 1 |
| 1 | Rules engine | 0 | Weeks 1–3 |
| 2 | Label-reading test | 0, your test photos | Weeks 2–3, alongside 1 |
| 3 | Backend and product data | 0 | Weeks 3–5 |
| 4 | Mobile app MVP | 1, 3 (and 2 for label photos) | Weeks 4–8 |
| 5 | Corrections and admin | 3, 4 | Weeks 7–10 |
| 6 | Beta on TestFlight | 4, 5 | Weeks 10–12 |
| 7 | Launch prep and App Store submission | 6 | Weeks 12–14 |
| 8 | After launch | 7 | Ongoing |

---

## Phase 0: Foundations

- [x] **0.1 Create accounts** (You)
  - Create the Expo, Supabase and Anthropic accounts, and get a USDA FoodData Central key. The Apple Developer account can wait until Phase 4.
  - Keep keys in a password manager. Never paste them into chat or commit them.
  - *Done when:* all four accounts exist.
- [x] **0.2 Repo skeleton** (Claude)
  - npm workspaces, shared TypeScript config, ESLint and Prettier, Vitest.
  - Empty `packages/engine` with one passing test.
  - `.env.example` listing the variables we'll need, with no values.
  - *Done when:* `npm install` and `npm test` work from the repo root.
- [x] **0.3 CI** (Claude)
  - A GitHub Actions workflow that runs lint, type checks and tests on every PR.
  - *Done when:* a PR shows a passing check.
- [ ] **0.4 Start the label test set** (You, ongoing)
  - Photograph 30–50 ingredient lists from real US products. Include curved bags, small print, long lists and nested parentheses.
  - For each photo, save the correct ingredient list as text. You can type it, or have Claude draft it from the photo and correct it yourself.
  - *Done when:* at least 30 photos with checked lists are in `data/label-test/`.
  - *Status:* 24 photos so far: 21 US labels, 2 Indian and 1 French, with 6 more to go. You checked every list against its photo, and `labels.json` also records each label's allergen and cross-contact statements and its certification marks. The second batch (12–24) added cereals in English and Spanish, snack cakes, nut butter, jelly, granola, bars, a two-flavor fruit snack pack, seasoned peanuts and canned fruit.

## Phase 1: Rules engine

The core of the app. It's pure TypeScript with no network or storage access, so it runs the same way on the phone and on the server.

- [x] **1.1 Ingredient database as data** (Claude)
  - Move the categories, diets, settings, presets and 92 ingredients out of `scripts/build-ingredients.mjs` into versioned JSON in `packages/engine/data/`. That JSON becomes the single source of truth.
  - The CSV is still generated from it, so you can review entries in Excel.
  - *Done when:* the generated CSV is identical to today's.
- [x] **1.2 Ingredient list parser** (Claude)
  - Turns label text into a tree. Handles commas, nested parentheses and brackets, "and/or" and "contains one or more of", "Contains:" and "May contain" statements, trailing periods, and capitalization.
  - *Done when:* tests cover at least 20 real label formats, including your test set's lists.
  - *Status:* the parser has 49 tests of label formats. `label-test.test.ts` checks every list in your test set: its allergen and cross-contact statements must parse, and every ingredient must be recognized. New photos are covered as soon as they're added. Your first 11 labels led to support for Indian and European conventions: INS numbers like "501(i)", "Allergen Note:", decimal commas, and origin statements.
- [x] **1.3 Matcher** (Claude)
  - Maps each ingredient to the database:
    - the longest match wins
    - qualifiers settle a source ("microbial", "vegetable", "soy", "from algae", "organic cane")
    - E-numbers and INS numbers are the same thing
    - simple plurals and spelling variants match
  - Anything unmatched is marked unknown.
  - *Done when:* "cocoa butter" isn't butter, "eggplant" isn't egg, and "microbial enzymes" isn't "enzymes", all covered by tests.
- [x] **1.3b Everyday ingredients** (Claude)
  - Add the plain ingredients most US labels use, such as water, salt, flours, oils, vitamins, and meat and fish, so that unknowns are the exception.
  - Pick them from real labels: a random sample of US products from USDA FoodData Central, with a report that ranks what's still unrecognized.
  - *Done when:* most products in the sample have every ingredient recognized, and the judgement calls are decided by you and recorded in [diet-definitions.md](diet-definitions.md).
  - *Status:* 64.7% of 4,837 sampled products have every ingredient recognized, up from 2.2%. The ranked list of what's left is in `data/ingredient-coverage.csv`.
- [x] **1.4 Verdicts** (Claude)
  - A verdict per ingredient and per diet, using the settings, presets and personal overrides.
  - A product verdict where the worst ingredient decides: No, then Incomplete, then Can't confirm, then Yes.
  - Sub-ingredients override their parent.
  - *Done when:* the Cheddar Crackers example gives exactly the mockup's results for Vegetarian, Jain Standard and Jain Strict.
  - *Status:* the example gives the mockup's verdicts: Can't confirm for vegetarians (whey and natural flavors) and No for Jain Standard (onion powder). Jain Strict, which the mockup doesn't show, is No too. The mockup shows the cheese's enzymes as verified by a brand rule; that needs step 1.5, so for now they're Can't confirm, which doesn't change any verdict.
- [x] **1.5 Brand and product rules** (Claude)
  - Scopes from product up to manufacturer, where the most specific wins.
  - Market (US).
  - The label-text fingerprint check: a rule stops applying when the label text changes.
  - *Done when:* tests cover scope precedence and recipe changes.
  - *Status:* with a brand rule for the cheese's enzymes, the Cheddar Crackers example now shows them as verified, as in the mockup.
- [x] **1.6 Explanations** (Claude)
  - Each result carries structured reasons: the ingredient, its category, any rule or override that applied, and the hint text. The app turns these into sentences, using the database's own wording rather than generated text.
  - *Done when:* every verdict in the tests has a reason.
  - *Status:* every verdict in the tests is checked for a reason at its own verdict, and so are all 325,784 ingredient verdicts from the USDA sample across the four diet setups.
- [x] **1.7 Command-line checker** (Claude)
  - `npm run verdict -- "ingredients text" --diet jain-standard` prints the verdict and reasons. Handy for you and for testing.
  - *Done when:* you can check any label from your terminal.
  - *Status:* it's `npm run verdict` rather than `npm run check`, which already runs lint and the tests. It checks all four diet setups unless you pick some, and takes `--set` to change a setting, `--all` to list every ingredient, `--file` to read the list from a file, and `--json` for the full result.
- [x] **1.8 Review a real-label test set** (You and Claude)
  - Run 30 or more real ingredient lists through the checker.
  - You confirm the verdicts. Wrong results become new tests, or new and corrected database entries.
  - *Done when:* you agree with every verdict, and none of them says "Yes" when it shouldn't.
  - *Status:* 30 USDA labels, one per kind of food, are in `data/label-review/usda-set-1.json`, and `label-review.test.ts` pins all 120 verdicts. Before the review, fixes for section headers, sauces, bases, breads and a dozen spellings made every ingredient on them recognized. In the review you confirmed 118 verdicts. You made honey a Jain setting, and kept "plant-based" as not proof, so the other two stand as well.

## Phase 2: Label-reading test (alongside Phase 1)

- [x] **2.1 Test script** (Claude)
  - Sends each test photo to Claude Haiku 5.5 and Claude Sonnet 5.5 with a fixed output format (the ingredient tree, "Contains:", "May contain", certifications).
  - Scores each read against your correct lists and records the cost per label.
  - *Done when:* there's a report comparing accuracy and cost for both models.
  - *Status:* `npm run label:test` writes the report to `data/label-test/results/report.md`. On the 11 photos so far, Haiku costs about $2 per 1,000 labels and Sonnet about $20. Neither gave a kinder verdict than your lists, once a read that says part of the label is unreadable asks for a clearer photo. Haiku alone asked for one on 9 of 33 reads, and with Sonnet rereading those, on 3 of 33, at about $10 per 1,000. The results are summarized in [architecture.md](architecture.md), "Reading label photos".
- [x] **2.2 Decide and record** (You)
  - Choose Haiku alone or Haiku with a Sonnet fallback, then freeze prompt v1.
  - Record the decision in [architecture.md](architecture.md).
  - *Done when:* the decision is in the doc.
  - *Status:* You chose Haiku with a Sonnet fallback: Sonnet rereads a label when Haiku finds no list, says part of it is unreadable, or fails the check against the OCR text. You then froze prompt version 2 in `supabase/functions/_shared/label-reading.ts`. It leaves out the ingredient tree, which the app doesn't use, and that made the setup about a third cheaper ($6.42 instead of $9.77 per 1,000 labels) and nearly twice as fast. The decision is in [architecture.md](architecture.md), "Reading label photos".

## Phase 3: Backend and product data

- [x] **3.1 Supabase project and schema** (You create the project; Claude writes the migrations)
  - The tables from [architecture.md](architecture.md), with row-level security:
    - Anonymous users can read products and the ingredient database.
    - They can only write their own scans and submissions.
  - *Done when:* migrations apply cleanly to a fresh project.
  - *Status:* the `isitfoods` project (us-west-2) has all four migrations applied, and with no session it refuses every read and write. CI applies the migrations to a fresh database on every pull request and runs 26 access tests: what a signed-in anonymous shopper can read, and that they can write only their own scans, evidence and claims. `npm run db:push` applies new migrations. The ingredient database tables are empty until a sync script loads them from the JSON.
- [x] **3.2 Anonymous sign-in and rate limits** (Claude)
  - Each install gets an anonymous user.
  - Per-user limits on the AI-backed functions.
  - *Done when:* exceeding a limit returns a clear error.
  - *Status:* anonymous sign-ins are on in the project. `use_ai_quota` enforces hourly and daily limits per shopper and feature, and every AI function will call it before calling Claude (step 3.6 is the first). In CI, `scripts/check-ai-limits.ts` signs in anonymously against a local Supabase and goes over a limit: it gets HTTP 429 with a message like "You've reached the limit of 20 label reads an hour. Try again in 12 minutes." Database tests cover the hourly and daily limits, separate counts per shopper, clearing old uses, and that shoppers can't touch the usage records.
- [x] **3.3 USDA import** (Claude)
  - Downloads the Branded Foods bulk file and loads barcode, brand, name and ingredient text.
  - Creates products and ingredient snapshots with source and date.
  - *Done when:* a known US barcode returns its USDA ingredients.
  - *Status:* `npm run usda:import` loaded the October 2026 release into the project: 414,822 US products, each with its USDA ingredient list, written straight into `products` and `ingredient_snapshots` rather than a separate `usda_*` copy, to save space. It skipped 12,778 products sold outside the US, 2,343 without an ingredient list and 1,018 without a valid barcode, and merged 3,040 repeat listings. The database now uses 339 MB of the free plan's 500 MB. Barcode 00664164101852 returns Ozery Bakery's muesli buns with their USDA ingredients. In CI, the sample is imported into a local Supabase twice (the second run changes nothing), and an anonymous user looks products up by barcode through the API.
- [x] **3.4 Open Food Facts import** (Claude)
  - Loads US products from the daily export into separate `off_*` tables, with attribution, using the app's User-Agent string.
  - *Done when:* a barcode missing from USDA but present in Open Food Facts is found.
  - *Status:* `npm run off:import` loaded the 2026-11-01 export into `off_products`. That's 101,343 US products that USDA lacks, each with an ingredient list the engine can mostly read. It skipped 298,601 we already have from USDA, and 14,107 lists the engine can't read, mostly in other languages. Only the products USDA lacks are imported, to fit the free plan: the database now uses 381 MB of 500 MB, 42 MB of it this table. Barcode 00000000724807 returns Trader Joe's Organic Fat Free Cottage Cheese, which USDA doesn't have. In CI, nine real Open Food Facts rows are imported twice (the second run changes nothing), and an anonymous user finds the four that qualify.
- [x] **3.5 Barcode lookup function** (Claude)
  - Barcode in. Out: the product, the latest ingredient snapshot, its source and date, and whether to suggest "Check the label".
  - *Done when:* a request for a real barcode returns that.
  - *Status:* `lookup_product(barcode)` is a database function the app calls through the API, after turning the scan into the stored form with `normalizeBarcode`. It checks `products`, then `off_products`. On the project, `00016000200067` returns Frosted Lemon Cheerios with its USDA list from May 2025 and "check the label" (from a database, and old). `00000000724807` returns Trader Joe's cottage cheese from Open Food Facts, with its credit. An unknown barcode returns "not found" and suggests photographing the label. Each call takes 100–200 ms from a home connection. Testing it showed that USDA's placeholder all-zeros barcode had been imported for one product: `normalizeBarcode` now rejects all zeros, and that product was removed, leaving 414,821.
- [x] **3.6 Label-reading function** (Claude)
  - Photo upload and on-device OCR text in. Calls Claude with the frozen prompt and checks the result against the OCR text, falling back to Sonnet if Haiku finds no list, says part of it is unreadable, or fails the check.
  - Stores a new snapshot, and flags rules verified against older label text.
  - *Done when:* uploading a test photo returns its structured list and stores it.
  - *Status:* `read-label` is deployed to the project, with the Claude API key as a secret. A live run with the dried cranberries photo and a made-up barcode came back in 6 seconds. Haiku's read matched your checked list and passed the check against the OCR text, then was stored with its photo, so the barcode lookup returned it as a label photo. It cost $0.0007 and was logged. The test shopper, product, list, photo and log entry were then deleted. CI tests the rest: 22 database tests, 60 unit tests in Node, `deno check`, and the handler against a local Supabase with Claude stood in.
- [x] **3.7 Publishing the ingredient database** (Claude)
  - A versioned file the app downloads containing ingredients, spellings, diets and rules, so verdicts work offline.
  - *Done when:* the app can fetch it and tell when it has changed.
  - *Status:* `npm run kb:publish` loaded the ingredient database into its tables on the project (186 ingredients, 1,888 spellings, 3 diets with 18 settings), which had been empty since 3.1, and published version `a7581661d3b19c03` with no rules yet. Run again, it changed nothing. A signed-in shopper calling `knowledge_base_update` got the release, and the engine's `readRelease` accepted it. With the version the app ships with, the shopper heard "unchanged" and downloaded nothing. In CI, `scripts/check-knowledge-base.ts` adds a rule, publishes again, and checks the app hears the release changed.

## Phase 4: Mobile app MVP

- [x] **4.1 Expo app scaffold** (Claude)
  - `apps/mobile` with Expo Router.
  - The mockup's colors and fonts as design tokens.
  - The engine package wired in.
  - *Done when:* the app opens in Expo Go on your iPhone.
  - *Status:* `apps/mobile` is on Expo SDK 58 (React Native 0.88). The mockup's colors, verdict tones, fonts (Figtree, IBM Plex Mono), type scale and spacing are in `src/theme/tokens.ts`. The mockup has no Incomplete color, so Incomplete uses a neutral gray. The app opened in Expo Go on the owner's iPhone, and its placeholder home screen showed the engine's verdicts for a sample label, worked out on the phone: Vegetarian: Can't confirm, Vegan: No, Jain · Standard: No. Getting there took three things on Windows: allowing Node.js through the firewall on private networks, a fresh dev server (the first one advertised an old IP address), and signing in to the same Expo account in Expo Go and with `npx expo login --no-browser` (the browser sign-in crashes on Windows). CI now bundles the app for iOS on every PR.
- [x] **4.2 My diets and onboarding** (Claude)
  - Pick diets, presets, settings and personal overrides, saved on the device.
  - *Done when:* it matches the mockup's My diets screen.
  - *Status:* a new install opens on a first-run screen until a diet is picked. My diets, opened from the sliders button on the home screen, has the diets to check, a card for each ticked diet (what it always avoids, the Jain presets, every setting, and "Custom" when the settings match neither preset), My overrides, and Treat "Can't confirm" as No. Choices are saved on the phone with AsyncStorage and read back against the current ingredient database. The owner checked it on their iPhone against the mockup. It differs from the mockup in four ways. The settings and their wording come from `diets.json`, which is newer, so Jain also has honey, added cultures, and barley and oat grass. "Always avoided" is built from the category names. The "May contain" row is left out, because those warnings never count. An override is looked up in the ingredient database as it's typed, since it applies to a whole entry. Category overrides, which the engine supports and the mockup doesn't show, aren't in the app yet.
- [x] **4.3 Scan screen** (Claude)
  - Barcode scanning with `expo-camera`, a list of recent scans, and "Type a name instead".
  - *Done when:* scanning a real product opens its result.
  - *Status:* the home screen is now the mockup's scan screen. The camera reads UPC and EAN barcodes, looks the product up with `lookup_product`, and opens a basic result: the product, where its ingredients came from and when, each diet's verdict, the list, and the Open Food Facts credit. Step 4.4 turns it into the full result. The app signs in anonymously in the background with plain HTTP calls in `src/api/supabase.ts`, and reads the project URL and publishable key from `apps/mobile/.env`. Recent scans are saved on the phone with the lookup's facts, so their verdicts follow the current diets. The owner scanned real products on their iPhone and each opened its result. Up close the barcode blurred, because an iPhone's main camera can't focus closer than about 15 to 20 cm, and Expo Go's built-in camera code probably predates expo-camera's switch to the ultra-wide lens for close-ups. The scanner now zooms in about 1.5x to 2x, as Apple recommends, and suggests moving back after 5 seconds; the owner found it better. A development build (step 4.5) brings the newer camera code. Name search is step 4.7, so the link reads "Type the barcode instead" for now and opens a screen for the numbers under the bars. Verdicts don't use verified rules yet, because the app doesn't download the published ingredient database.
- [x] **4.4 Result and ingredient detail** (Claude)
  - A tab for each diet, the verdict card, reasons, and highlighted ingredients.
  - The source and date line with "Check the label".
  - The "Ask the brand" email draft.
  - *Done when:* it matches the mockup for real products.
  - *Status:* the result screen has a tab for each checked diet. Each tab shows:
    - the verdict card, with a title and summary
    - for a Can't confirm, what would settle it, from each ingredient's "how to resolve" text, and an email to the brand with one question per uncertain ingredient, which can be copied or opened in Mail
    - the "Why" list, worst first
    - the ingredient list as printed, with the ingredients behind the verdict colored

    Tapping a reason opens the ingredient's screen: its verdict for each diet, what the database says about it, the settings that rule out one of its sources with a link to change them, whether a verified rule settles it, and what would. Every sentence is a fixed template filled with the ingredient database's text, in `src/result/explain.ts`. "Check the label" explains how to compare the package with our copy until label photos arrive (step 4.6). The owner checked real products on their iPhone against the mockup. Left out for now:
    - "Suggest a correction", "I know the answer" and the evidence link, which wait for the correction form (step 5.2)
    - shopper reports, which wait for phase 5
    - product photos
    - rule-settled ingredients, because the app doesn't download the published rules yet
- [ ] **4.5 OCR library spike** (Claude)
  - Prove that one Apple Vision OCR library works in an Expo development build. This needs the Apple Developer account and an EAS build installed on your iPhone.
  - *Done when:* the phone reads text from a label in a test screen.
  - *Status:* waiting for the Apple Developer Program. From Windows, the only way to put our own native code on an iPhone is an EAS build, which needs the paid program, so the owner will enroll later. The code is ready in draft PR #29: a local Expo module that reads photos with Apple Vision (no packaged option fit: one ignores photo orientation and returns no positions, another is a 0.x library with five native dependencies), a test screen, and the development build setup. Steps 4.7 and 4.8 come first, since they work in Expo Go.
- [x] **4.6 Label photo flow** (Claude)
  - Ingredient mode on the Scan screen with live framing guidance, then capture, upload and result.
  - A clearly marked rough answer when there's no signal.
  - Besides a photo: type or paste a list, or try a sample, so a list can be checked without a product in hand.
  - Show the list it read, for the shopper to fix before it's checked.
  - *Done when:* photographing an unknown product gives a verdict.
  - *Status:* built for Expo Go, without on-device OCR: Ingredients mode and a shutter on the scan screen, the photo shrunk and sent to the label-reading function, a label screen with the verdicts, fixing the text, typing or pasting a list, and a sample. "Check the label" on a result, and "Photograph the ingredients" on a product without a list, photograph that product's label; after the shopper confirms the list matches the package, it's published if it matches the list already shown, and otherwise waits for a second shopper's matching photo or the owner's approval. The rough answer without a signal, and tuning the OCR check, wait for Apple Vision in step 4.5. The owner read a label on their iPhone and got its verdicts, then photographed a boxed macaroni and cheese and confirmed the read. Its package has a newer recipe than USDA's 2021 list (annatto instead of Yellow 5 and 6, among other changes), so the read waits for a second photo or the owner's approval, as designed. Testing found that every photo failed as "no connection": Expo SDK 58's fetch can't send React Native's `{ uri, name, type }` file parts, so the photo now goes up as an expo-file-system `File`.
- [x] **4.7 Name search** (Claude)
  - Search our data by name, as the fallback when there's no barcode.
  - *Done when:* typing a product name finds it.
  - *Status:* `search_products` does full-text search over the names and brands of about 517,000 products, closest matches first, in about 300 ms; the scan screen's "Type a name instead" opens it, and typing a barcode's numbers looks that barcode up. The owner found products by name on their iPhone. Testing it, they opened a look-alike cookie whose Open Food Facts list was a different recipe, so each result now shows its barcode number as printed, where its list came from and when, and a package photo from Open Food Facts: 183,551 products have one. A follow-up added each product's package size and claims such as "gluten free", and tidied USDA's names, since names often didn't say what sets a product apart.
- [x] **4.8 Errors, offline and disclaimer** (Claude)
  - No signal, unknown product, camera permission denied, and the "check the package if unsure" note.
  - *Done when:* each of these has a screen state.
  - *Status:* the owner tried each state in Expo Go on their iPhone, and all looked right. The app now tells no connection, no answer in time, and a request it couldn't send apart, so the 4.6 kind of bug no longer reads as "No connection". Without a signal, a product the phone already has opens from its saved copy and says so, a typed list still gets checked, and every failed lookup, search and label read has Try again. Unknown products offer photographing or typing the list. The camera box handles permission refused (Settings, and typing instead), coming back from Settings, and a camera that doesn't start. The note's wording and places are the owner's (2026-11-22): the first-run screen, under the verdicts on the result and label screens, and the ingredient screen, without an allergy line. See "When something fails, and the note" in the architecture.

Steps 4.8b to 4.8e come from comparing the app with two similar apps on 2026-11-21. Both read a label photo and flag what it says; neither has a product database or our own checked facts.

- [x] **4.8b Verified facts in the app** (Claude)
  - The app downloads the published ingredient database and the active rules (step 3.7), keeps them on the phone, and judges with them, so checked facts settle doubts and verdicts work offline.
  - An ingredient settled by a rule says so on the result and the ingredient screen: checked by us, with the kind of evidence and its date.
  - This is the app's side of our database of checked facts: step 5.1 fills it, and steps 5.2 to 5.5 grow it. Similar apps can only say what might be animal-based; this is where ours goes further.
  - *Done when:* a rule entered on the hosted project turns a "Can't confirm" into a settled verdict on the phone.
  - *Status:* built. The app asks for a newer release at launch, when it comes back to the front, and every half hour, saves it, and judges with it; the copy it ships with is the fallback. A product's rules count on its result, ingredient screen, recent-scan chips and a label photo or typed list for its barcode, matched by the fingerprint of the text judged. A settled ingredient shows in the Why list with "Checked by us", the scope, the kind of evidence and its month. The owner saw it work on the iPhone on 2026-11-23: a test rule for one product's natural flavors (published as release 3fbb95e5b99ecc6f) turned its Can't confirm into Yes on all three diets, while the same drink in another size stayed Can't confirm. The test rule was then retired.
- [x] **4.8c Clearer results** (Claude)
  - Each diet's tab shows its verdict, so every diet reads at a glance.
  - The headline counts what needs attention, such as "3 things to check".
  - "May contain" warnings show as a note that they're about shared equipment and don't change the verdict. They never count (decided 2026-10-30), but the app didn't show them, and strict eaters may still want to know.
  - Fixed templates filled from the ingredient database's text, as for the rest of the result.
  - *Done when:* a real result shows every diet's verdict, the count and its "may contain" note.
  - *Status:* built. Each diet's tab shows its verdict's icon and word in its color. A Can't confirm or Incomplete counts the Why list's open items under its title ("3 things to check"); a No names what rules it out instead (the owner's choice, 2026-11-22). The label's "May contain" items show in a note after the ingredient list (moved there from under the verdict after the owner's test, 2026-11-23), every item on every tab, with the owner's wording: "Warnings like this are usually about shared equipment, not the recipe, so they don't change the verdict." It says "usually" because, in the USDA sample, most "May contain" sentences list optional recipe ingredients ("May contain sugar or honey"), which the engine doesn't count either (see "May contain" in the diet definitions). A facility statement that warns about nothing ("Made in a peanut-free facility") is now a note, so the note never lists it. The owner checked it in Expo Go on their iPhone and said it looked right (2026-11-22).
- [x] **4.8d Ingredient lookup** (Claude)
  - Search any ingredient or spelling and see the ingredient database's text: what it is, what it can come from, what it usually is, how to settle it, and what each of the shopper's diets makes of it.
  - Reuses the ingredient detail screen, and the ingredient search in My diets' "My overrides".
  - *Done when:* searching "whey" or "mono and diglycerides" opens its entry.
  - *Status:* "Look up an ingredient" on the scan screen (the owner's choice, 2026-11-22; the mockup has no lookup) finds entries by any spelling, compared as the matcher compares them, so "Mono- & Diglycerides", "E471" and "471" all open mono- and diglycerides, and reads other text as a label would. Each result shows every checked diet's verdict, and opens the result's ingredient screen without the product card: the entry's group, spellings, what it can come from, what it usually is, how likely a problem is, what would settle it, and the settings and override involved. The engine judges a one-ingredient label of the entry. "Soy lecithin" is judged as typed, and says what "soy" rules out; text with more than one ingredient, options or unknown words offers each entry on its own terms. Codex reviewed the plan and the diff; its findings were fixed, apart from two noted in the PR. The owner tried it in Expo Go on their iPhone.
- [x] **4.8e Common Indian label words** (Claude)
  - Many shoppers buy Indian packs at Indian grocers, and those use words the database doesn't know yet: "palmolein" (palm oil) made an Indian snack Incomplete for every diet but Jain.
  - Collect the common ones from real Indian labels (oils, spices, INS additive codes), add them as spellings or ingredients with tests, and publish.
  - *Done when:* a typical Indian snack's label is fully recognized.
  - *Status:* the words were ranked from the 7,257 English ingredient lists of products sold in India in the Open Food Facts export, and from the US-sold Indian packs in it. The database gained 281 spellings (palmolein, vanaspati, besan, gram, dal, atta, jowar, ragi, jeera, haldi, kalonji and the Hindi names of roots), 167 INS and E-numbers, label words like "edible", "toned" and "lodised" (a misprint of iodised), and seven entries: Indian spice blends, compounded asafoetida, Class II preservatives, ammonium phosphatides (E442), fat and vitamins whose source isn't stated, and sago. The parser reads INS variants without brackets ("INS 500ii"). "Curry leaves" no longer reads as curry powder, "mustard oil" as prepared mustard, or "vegetable ghee" as dairy ghee. The owner decided that Indian spice blends may contain onion and garlic, that "chilli powder" is plain ground chilli, and that compounded asafoetida may hold tapioca starch (2026-11-22). Codex reviewed the change, and its findings were fixed. Every ingredient is now recognized in 45.5% of the Indian lists (17.7% before), and the puffed rice mix that "palmolein" made Incomplete is fully recognized. On the USDA sample, no verdict changed except Incompletes that are now recognized. Publishing waits for the merge.
- [x] **4.8f A label fingerprint that sees what the parser sees** (Claude)
  - A rule stops counting when the label text it was checked against changes, by comparing fingerprints. The first fingerprint (version 1) ignored case and most punctuation, but the parser reads some of it: "Salt. *Gelatin" makes the gelatin a footnote, while "Salt. Gelatin" doesn't, and both got the same fingerprint. In 4,901 real lists (the USDA sample, the reviewed labels, the Open Food Facts sample and the label photos), an edit the fingerprint can't see changes what the parser reads in 370 of 611 lists for periods, 321 of 1,088 for colons, 135 of 451 for "/", 152 of 439 for "&", 31 of 212 for footnote marks and 7 of 4,900 for capitals. On 308 pairs of reads of the same label photos, ignoring punctuation made only 11 more pairs (3.6%) match.
  - A versioned fingerprint of the text with only spacing tidied, as the parser does, keeping case and punctuation.
  - Re-fingerprint the stored lists from their text without changing their dates: `ingredient_snapshots`, `off_products` and the label photo candidates in `label_reads`. `rule_labels` stores no text, so each rule's fingerprint is worked out again from the exact list it was checked against, or the rule is checked again. Then the import scripts, the `read-label` function, the app and `kb:publish` all use the new version.
  - Decided 2026-11-23 as its own step, from Codex's review of step 4.8b. It's cheapest before there are active rules.
  - *Done when:* every stored fingerprint is the new version, and a list that differs only in a footnote mark no longer matches.
  - *Status:* built. Version 2 hashes the text with only its spacing tidied, and the parser now starts from the same tidied text (`tidySpacing`), so two lists that tidy the same parse the same, and the fingerprint changes whenever the tidied text does (barring a hash collision); it starts with "v2:", so it never matches version 1. Measured again with each edit counted as a change wherever it changes the text: on 4,901 lists and 4 diet presets, edits version 1 couldn't see changed what the parser reads in 354 lists for periods, 328 for colons, 410 for "/", 1 for "&", 30 for footnote marks and 7 for capitals, and a verdict in 29, 31, 5, 0, 17 and 2 of them; version 2 sees all of them, and still gives all 4,901 lists the same fingerprint with their spacing changed. Every parse and verdict on the 4,901 lists is the same as before. `npm run fingerprints:update` moves stored fingerprints to version 2 from each list's own text, without touching any date; a rule's label moves only when the list it was checked against is known (none of the product's lists has changed since the check), otherwise the rule is listed to check again. The USDA and Open Food Facts imports now give a list a new fingerprint without redating it, and the USDA import counts a list as changed only when its text changes beyond spacing, or its date changes. `label_text_key` now tidies exactly as the fingerprint does (a new migration). Dry run on the hosted project (2026-11-23, after #42 to #46 merged): 414,739 USDA lists, 101,689 Open Food Facts lists and 1 photo candidate to update; the one rule label (the retired test rule from 4.8b) and the one recorded claim move, and none is left to check again. Claims recorded with the list they were about (`submissions.label_fingerprint`, step 5.2) move the same way. Codex reviewed the plan and the diff. Rolled out on the hosted project on 2026-11-24, after the merge: the migration, `read-label`, then the update, which moved every stored fingerprint (414,739 USDA lists, 101,689 Open Food Facts lists, 1 photo candidate, 1 rule label and 1 claim) and left none on version 1. Every fingerprint was worked out again from its stored text and matches, and the texts, parsed lists, sources and dates are unchanged. Publishing had nothing to change. The database grew from 449 to 469 MB. So seeding rules (step 5.1) no longer waits for this step.
- [ ] **4.9 Store test** (You)
  - Scan 50 products in a real store. Every wrong or odd result becomes an issue to fix.
  - *Done when:* you trust the verdicts.

## Phase 5: Corrections and admin

- [ ] **5.1 Seed brand rules** (You, with Claude's help)
  - Enter verified facts for the products you and your testers buy most. Spice blends and sugar sources first, since they affect the most Jain results.
  - Use the admin app: Brand & product rules, then Write a rule. Find the product by its barcode or name, say where an ingredient comes from, and add your evidence (a link or a note, what it is, and its date). Rules reach phones when you press Publish to phones there. For other sizes and flavors that the same evidence is about, press Use it for more products on the rule.
  - *Done when:* at least 20 rules are entered, each with evidence.
  - *Status:* the admin app can write them (Claude). The owner wrote and published the first one on 2026-11-25, and the 24 others on the checklist, whose makers say where an ingredient comes from, the same day: 25 in all, each with evidence. Trying them, the owner found that one jar size had its rule and another size of the same thing didn’t, so a rule’s evidence can now be used for more of the brand’s products (Claude).
- [x] **5.2 Suggest a correction** (Claude)
  - The in-app form from the mockup: claim, which products, and evidence (photo, link or note).
  - It refuses a "safer" claim without evidence.
  - *Done when:* a submission arrives in the database with its evidence file.
  - *Status:* done. The owner sent a real suggestion from their iPhone on 2026-11-23: a note about a soft drink's natural flavors with a photo, stored as pending with the list it was about, and the photo in the private bucket. "Something look wrong? Suggest a correction" on a result, and "I know the answer" on its ingredients, open the mockup's form. A claim names one of the places the ingredient can come from, in the database's own words, with what each checked diet would make of it; the rules engine says whether it's stricter or safer, comparing with active rules too, and only a claim that can only be stricter goes without evidence. The `submit-correction` Edge Function checks it, uses one of the shopper's claim checks, puts the photo in the private `evidence-photos` bucket and stores the suggestion with `store_submission`, which records the list the shopper was shown. Shoppers can no longer write suggestions directly. Wording is the owner's (2026-11-22). Codex reviewed the plan; its findings were taken (rules as a baseline, the label from the server, one category, mixed results, retries, body limits). It reviewed the diff too; taken: a suggestion is refused when the list the shopper saw has changed since, retries can't overwrite a photo, every active rule is read, a retry gets its first answer, cut-off photos are refused. The email draft's "Got a reply? Add it as evidence" link is left out for now. Reworded on 2026-11-24, from the owner's second test: "Where does this ingredient come from?" with answers in shoppers' words, and what it would mean shown only for the answer picked. Fixed on 2026-11-24: two tries of the same suggestion at the same moment used the quota twice, and one could remove the photo the other had been stored with (found by Codex in step 5.3). Rolled out on 2026-11-24. The owner's suggestion that day, from their iPhone, was stored as pending with its photo at a path of its own, used the quota once with its request id, and left no unused photo.
- [x] **5.3 AI pre-check** (Claude)
  - For each submission:
    - summarize the evidence
    - check whether it supports the claim
    - suggest the narrowest rule it supports
    - look for conflicts with existing rules
    - mark whether the change is stricter or safer
  - *Done when:* the whey example produces the suggestion shown in the mockup.
  - *Status:* done with Claude's real answers, on a drawn copy of the mockup's email (`npm run precheck:test`): "The evidence supports a different rule", enzymes in the cheese, for this product, with the mockup's checks. It runs in the background of `submit-correction`, on the quota the shopper spent sending the suggestion. Claude reads the evidence and can only point at the places on the product's list; the rules engine works out whether that supports the claim, the narrowest rule, its conflicts (by judging the product with and without it) and its direction. The result is structured data in `submissions.ai_check`, which shoppers can't read. Since prompt version 2, "the sauce contains milk" isn't read as only milk: what an ingredient includes is kept apart from all it comes from. Codex reviewed the plan and the diff; its findings are in the PR. Rolled out on 2026-11-24, after step 4.8f, and deployed again that day with version 2 of the pre-check. It checked two of the owner's test suggestions, whose photos say nothing about the product, and rightly said so and drafted no rule: one with version 1, one with version 2.
- [x] **5.4 Admin web app** (Claude)
  - The review queue with filters, evidence, the pre-check, and approve, edit, reject or ask for more info.
  - Also lists unrecognized ingredients and label changes.
  - Only you can sign in.
  - *Done when:* it matches the mockup and uses real data.
  - *Status:* rolled out on 2026-11-24, and the owner has signed in. `apps/admin` is a React and Vite page that the owner opens from a GitHub Codespace and signs in to with an email and password (the owner's choices, 2026-11-24: no authenticator app for now, and GitHub rather than their PC). It has the mockup's queue with its filters, evidence, pre-check and suggested rule; approve, edit, reject, ask for more info, close without a rule and undo; "Check again"; the rules, with what phones don't have yet; the ingredients we don't have; and label changes: rules to check again, and label photos waiting. The database decides who the owner is and checks every action, and `admin-review` has the rules engine check a rule before it counts: the owner confirms each rule's statement, and nothing may have changed since they looked. Everything is logged. The mockup's Products section has no screen, so it's left out. Codex reviewed the plan and the diff; its findings are in the PR. Tested in a browser against the real migrations and function with a read-only copy of the hosted rows (the three test suggestions and the waiting label photo), and in CI against a local Supabase. They closed their three test suggestions with it that day; nothing has been approved or published yet. After the owner's first look, a word we don't have can be marked reviewed, which takes it off the queue.
- [x] **5.5 Re-scoring** (Claude)
  - Approving a rule or ingredient re-scores the products it affects.
  - *Done when:* a verdict on the phone changes after an approval.
  - *Status:* done on 2026-11-25. The owner wrote their first rule in the admin app, for the mono- and diglycerides in a can of potato crisps, and it was published with `npm run kb:publish`. On their iPhone the can went from Can't confirm to Yes for vegetarian. Nothing had to be built: no verdict is stored, so the phone works each one out with the newest rules it has, for old scans too. It asks for a newer release when it opens, when it comes back to the front (at most every 5 minutes) and every half hour while it's open.

Steps 5.6a to 5.6g come from the owner's decision on 2026-11-25, after storing 490 product rules for 10 brands with "Use it for more products" in one day: a maker's statement about a whole brand becomes one brand rule, which keeps a list of the products it covers, and the admin app tops the list up. The plan is in [architecture.md](architecture.md), "Brand rules with a list of products", and the owner settled its seven open decisions on 2026-12-14, each as recommended. Codex reviewed the plan twice, and its findings were taken, apart from holding back from releases a member whose maker an import changed (see the queue item there). Phones don't change: each covered product still reaches them as a product rule.

- [x] **5.6a Brand rules: tables and matching** (Claude)
  - `brand_rules`, `brand_rule_exceptions` and `brand_rule_seen`, each with row-level security and access tests, and `brand_rule_id` and `added_by` on `rules`.
  - The engine's `brand.ts`, with tests: which products a brand rule's names, makers, market and exceptions take in (with the sources' precedence), the barcodes stores reuse, and whether a product is another size of a member. Only a maker's statement or a certification can make a brand rule.
  - *Done when:* the tests pass, including fixtures from the hosted data: BelGioioso's Asiago and Vegetarian Parmesan, Sargento's cheeses, the Skippy jars from two makers, and the Tillamook cheddar with a store barcode.
  - *Status:* built on 2026-12-14. A migration adds `brand_rules`, `brand_rule_exceptions` and `brand_rule_seen`, which only the database owner writes and the service role reads, and `brand_rule_id` and `added_by` on `rules`, with a trigger that keeps each member saying what its brand rule says. The pgTAP tests try each table as anon, a shopper, another account, the owner's session and the service role, and check what each refuses. `packages/engine/src/rules/brand.ts` has `brandTakesIn`, `isStoreBarcode`, `nameWords`, `sameProduct` and `brandRuleProblems`, tested with the products as the hosted project had them that day (read-only). Where the built tables differ from the plan is in architecture.md, "As built in step 5.6a". Nothing writes the tables until step 5.6b. The owner applied the migration to the hosted project with `npm run db:push` on 2026-12-14: a read-only check found the three tables with row-level security, the two columns on `rules` and the triggers, no rows yet, and the 515 active rules untouched.
- [x] **5.6b Storing, retiring and checking members** (Claude)
  - The database functions and `admin-review` actions, each checked by the engine, under the rules lock and each product's label lock, and logged once in `admin_actions` with its products: write a brand rule with its members (as drafts, then all active at once), add members, retire one with its exception, retire the brand rule with all of them, add or remove an exception, and check one member again. Members are stored by `store_rules`.
  - `admin_retire_rule` and `recheck_rule` refuse a member. CLAUDE.md's conventions name the new functions.
  - *Done when:* in CI, against a local Supabase: a brand rule's members reach a release as product rules; `brand_rule_id` doesn't change the release's version; retiring the brand rule retires every member in one transaction; a confirmation of more than 500 products, paged through while products are added and with an import changing some lists meanwhile, stores each product once, skips none and stores none it shouldn't; retiring during a publish, and a lost answer sent again, are handled; and the access tests pass.
  - *Status:* built on 2026-12-15. A migration adds the functions, and `brand_rule_drafts`, which keeps what each draft product was judged with until they're all made active. `admin-review` has five new actions (`brand-rules.ts`), each run through the engine's new `review/members.ts`: write a brand rule, store a batch of its products, make them active, add an exception, and check a member again. The owner's page retires a member or a brand rule, takes an exception out, and pages through a brand's products itself. Where it differs from the plan is in architecture.md, "As built in step 5.6b": batches aren't logged, only the approval that makes them active, and making them active takes only the rules lock. `publish_rules` isn't changed. `scripts/check-brand-rules.ts` does all of the *Done when* in CI with 520 products; pgTAP covers what each function stores, refuses and logs, and who may call it. Codex reviewed the plan and the diff; its findings are in the PR. A review before merging found that a draft left behind could hold up every later approval, and that making drafts active took time in proportion to the square of their number: a batch now drops the drafts it doesn't store, the page can list and drop a run's drafts, and making them active works out every product's refusal first, in one pass, timed with 5,000 drafts in CI. Not on the hosted project yet: `npm run db:push`, then `npx supabase functions deploy admin-review --use-api`, when the owner says so. Nothing uses them until step 5.6d's page.
- [x] **5.6c Release size with thousands of rules** (Claude; You time it on the iPhone)
  - Keep the 5 newest releases of each format in both publishers, instead of 20 (decided 2026-12-14). Measure the bytes a release with 5,000 made-up product rules sends to a phone, time reading it on the iPhone, time a batch of members in `admin-review` against the Edge Function's CPU limit, and measure how much the rules, their indexes and the log grow at 5,000 members on a local Supabase.
  - Early, because the plan rests on phones getting one entry per product.
  - *Done when:* those are measured and recorded here, against limits the owner sets, and the database keeps 5 releases of each format.
  - *Status:* built on 2026-12-15. Both publishers keep the 5 newest releases of each format: a migration redefines `publish_rules` with only that changed, `kb:publish` keeps 5 too, and pgTAP and `check-knowledge-base.ts` check that the 5 kept are the newest, with another format's left alone. Releases past 5 go at the next publish of either kind. `check-brand-rules.ts` measures a brand rule with 5,000 products in CI, on a local Supabase, and checks the limits below that CI measures; how, and every number, is in architecture.md, "Measured in step 5.6c". Codex reviewed the plan and the diff; its findings are in the PR. Not on the hosted project yet: `npm run db:push` when the owner says so.
  - *Measured,* against the limits proposed for the owner to approve:

    | What | Measured | Proposed limit |
    |---|---|---|
    | The release a phone downloads, 5,000 product rules | 1.89 MB, 357 bytes a rule; 232 KB gzipped | 2.5 MB; 400 KB compressed |
    | Each release stored | 0.40 MB, so 2 MB for 5 | 0.5 MB |
    | Reading it in Node (`readRelease`), a stand-in for the phone | 7 ms to parse, 53 ms to check | |
    | Reading the saved release at launch, on the iPhone in Expo Go | the owner times it (below) | 1 s |
    | `admin-review`'s CPU for a request, in CI's Node stand-in for the Edge Function's 2 s | a batch of 100 products: 344 ms at most; making 5,000 active: 40 ms; publishing them: 213 ms | 1 s |
    | The same for a batch of 100 once 5,000 rules are published | 329 ms (970 to 1,527 before the engine was changed) | 1 s |
    | The database, for each member with its line in the log | 850 bytes | 1 KB |

    - The local API sends the release uncompressed, though the request accepts gzip and brotli. Whether the hosted API compresses it isn't checked yet.
    - At 5,000 members the database needs about 11 MB (the members 4.2 MB, the space their drafts held 4.9 MB, 5 releases 2 MB) of the 21.7 MB left, against the 14 MB estimated.
    - **Met since a follow-up** (2026-12-15): once thousands of rules for an ingredient were published, a batch of 100 used 1 to 1.5 s of CPU, because the engine checked every active rule again for each product. They're now checked once a batch, with the same answers (architecture.md says how). Not on the hosted project yet: `npx supabase functions deploy admin-review --use-api` when the owner says so.
  - *You, on the iPhone* (in Expo Go, which runs a development build, slower than TestFlight's):
    1. On the PC, in the repo: `npm run mobile`, then open the app in Expo Go.
    2. Open My diets and scroll to the bottom: "Release timing (development only)". Its first line says how long this launch took to read the saved release, with today's rules.
    3. Tap "Time a 5,000-rule release" three times, and send the lines it shows.
    - Acceptable: "At launch" under 1 s each time. Between 1 and 3 s, the full check of the saved copy moves off the splash screen. Over 3 s, the compact release format (one entry per brand rule, with its members' labels) comes forward. A pass in Expo Go settles it, since a release build is faster; after a fail, a release build is timed before deciding.
- [x] **5.6d Write a brand rule in the admin app** (Claude)
  - "Write a brand rule" under Brand & product rules, and on a product rule whose evidence is about the brand: pick the brand's names and makers from those in our data (with how many products each has, so look-alikes show), the ingredient, its spot, where it comes from, the evidence and the exceptions; then every product it takes in, page by page, with what each answer becomes, and one approval.
  - A card per brand rule on the rules page: its evidence's date (there's no age limit: decided 2026-12-14), how many products are covered, waiting and changed, its exceptions, its products on demand, and retire it, retire one product, or check one again. "Publish to phones" groups its changes by brand rule.
  - *Done when:* the owner writes a brand rule for a brand that has no rules yet, publishes it, and sees its products settled on their iPhone.
  - *Status:* done on 2026-12-16. The owner wrote the first brand rule in the admin app, for the enzymes in Kraft's products, approved 575 products with it, published them, and said it works. A migration adds what the page reads (`admin_brand_names`, `admin_brand_rules`, `admin_brand_rule_members`, and which brand rule a rule is in, in `admin_rules`); `admin-review` isn't changed. An approval that stops on the way has a card, to carry on with or drop, and a product whose list changed is checked again on its brand rule's card. The card says how many products are waiting, but adding them comes with step 5.6e's queue. Where it differs from the plan is in architecture.md, "As built in step 5.6d". `scripts/check-brand-rules.ts` now judges and approves with the page's own code in CI, and finishes an approval that lost three answers. Tried in a browser against a local copy of the database with a made-up brand of 139 products. The migration was applied to the hosted project on 2026-12-16.
- [ ] **5.6e New and changed products in the queue** (Claude)
  - A queue card for each brand rule with products waiting: those its names find that aren't members or exceptions, or already looked at with their current list; members whose list changed; and members it wouldn't take in now.
  - One confirmation covers those ticked, each checked on its own list. "Not this one" adds an exception. A changed member is checked again with the brand rule's evidence, in one click (decided 2026-12-14). The label changes page leaves members to their card.
  - The USDA and Open Food Facts imports end by saying how many brand rules have new products.
  - *Done when:* a product added to a brand in a test import shows in the queue, covering it from there reaches the iPhone, and a member whose list changed waits there while still holding its place.
  - *Status:* built on 2026-12-17, and not on the hosted project yet. A migration adds `brand_rule_news` and what the owner can do with a product (put it away, bring those back, keep one), and gives `brand_rule_seen` its three reasons; `admin-review` isn't changed. The queue has a card for each brand rule with something waiting, its card under the rules can cover products too, and Label changes leaves them to the queue. Both imports end by saying which brand rules have products waiting. Two things differ from the plan, with why in architecture.md, "As built in step 5.6e": a changed engine also brings back products without the ingredient, and refused products aren't recorded. `scripts/check-brand-rules.ts` runs the real USDA import in CI with a made-up brand, then finds, covers, puts away, keeps and checks its products again with the page's own code, and reads them on a phone's release. pgTAP covers what comes back and when, and who may call what. Tried in a browser against a local copy with a made-up brand of 270 products.
  - *You:*
    1. In the repo, on the PC, after merging and pulling: `npm run db:push`, then `npx supabase functions deploy admin-review --use-api`. This step doesn't change the function, but it has to judge with the same engine as the page, which changed in #79. Then pull and restart the admin page in the Codespace.
    2. Open the review queue. Kraft has no card, since nothing is new, and its two exceptions don't show.
    3. To see one: on Kraft's card under Brand & product rules, show its products and retire one, then take that product's exception out, under "Left out by you". It's in the review queue now: tick it, approve it, and publish. On the iPhone, its answer is what it was.
    4. After the next USDA or Open Food Facts import, its last lines say which brand rules have products waiting. If the admin page is open, press Refresh in the review queue.
- [ ] **5.6f Fold today's rules into brand rules** (Claude builds; You run it once)
  - `npm run brands:fold` (with `-- --dry-run` first) converts them automatically, with nothing for the owner to enter again. The active product rules with the same ingredient, spot, sources and evidence (link, note, file, kind and date) become one brand rule's members without changing them. Its brand names and makers come from its products, and it starts with no exceptions and automatic coverage off. Pringles' two notes, one with a typo, fold into one brand rule, and the folded rules keep their own evidence rows (both decided 2026-12-14).
  - Before it commits, it judges every product with a folded rule for every diet preset, with the rules before and after, and commits only if every verdict and reason is the same.
  - *Done when:* the dry run on the hosted project lists the brand rules it would make and finds no difference; after the run, every active rule whose evidence is about a brand is a member of one (on 2026-11-25, 515 rules in 10 brand rules), every rule's id, label, list text, fingerprint and evidence row is unchanged, no log row changed, "Publish to phones" has nothing to send, and the products the owner didn't tick show in the queue once.
- [ ] **5.6g Other sizes covered automatically** (Claude)
  - A product with exactly a member's list, the same name as words, maker and company prefix as a member the owner approved, and the same effects, is covered without a click (decided 2026-12-14). It happens when the owner opens the queue, the rules or "Publish to phones", only on brand rules the owner turned it on for (it's off until they do), with the engine's check run on it, and is logged as `cover_matches`.
  - Not built: a brand rule for named products only. That waits until adding exceptions one by one gets tiresome (decided 2026-12-14).
  - *Done when:* tests cover another size being covered, and going to the queue instead: BelGioioso's Asiago (its Vegetarian Parmesan's list), the Unilever Skippy jars (another maker), and the Tillamook cheddar (a store barcode).
- [x] **5.7 When the maker uses several sources** (Claude)
  - A maker that confirms it uses, say, both animal and microbial enzymes, and won't say which product has which, is No for a diet that avoids one of them, not Can't confirm (the owner's decision, 2026-12-16): asking again won't settle it. Can't confirm stays for what nobody has answered yet.
  - A fact of its own on a product rule or a brand rule (`usesAll`), so rules that only leave several sources open don't change. The owner picks it in the admin app's rule editors once two sources are ticked, and the result screen says why.
  - Before the owner writes a brand rule for such a brand, since a brand rule can't be edited once it's stored.
  - *Done when:* the owner writes one, publishes it, and sees No with its reason on their iPhone.
  - *Status:* done on 2026-12-16, in TestFlight build 3 (a phone with an older build shows Can't confirm). The owner's brand rule for Kraft's enzymes uses it. Judged with the published release, of its 575 products 509 went from Can't confirm or Incomplete to No for vegetarians, and 46 were No already. 13 whose label says "enzymes (non-animal)" stay Yes, and 7 more keep the answer they had, for other ingredients. Two of the 509 (00021000001095 and 00021000060924) also say non-animal, but USDA's text has lost a comma or has periods in place of commas, so the matcher didn't give the words to the enzymes. They were Incomplete before. A follow-up (#76) fixes that: with it the first is Yes, and the second is Can't confirm for its natural flavor, once it's in a TestFlight build.

## Phase 6: Beta

- [ ] **6.1 TestFlight build** (Claude builds; you invite testers)
  - Invite 10–30 strict vegetarian, vegan and Jain testers.
  - *Set up (2026-12-14):* the owner applied to the Apple Developer Program as an individual and paid, and Apple confirmed the enrollment on 2026-12-15. The app is linked to the EAS project `@palaksanghvi/isitfoods` (`extra.eas.projectId` and `owner` in `app.json`, from `eas init`). The bundle ID is `com.palaksanghvi.isitfoods`, which can't change after the first upload. `apps/mobile/eas.json` has a `production` profile: store distribution, with EAS keeping the build number and raising it for each build. `apps/mobile/app.json` has:
    - a placeholder icon (`assets/icon.png`, a check mark on the accent green) until step 7.1
    - `usesNonExemptEncryption: false`: the app only uses HTTPS through iOS. The owner, who claims the export exemption as the developer, confirmed it on 2026-12-14.
    - the privacy manifest's reasons for the system APIs React Native and Expo's modules use
  - *Building,* once Apple confirms the enrollment. The owner runs these from `apps/mobile`, signing in to Expo and Apple themselves:
    1. Once, and again whenever they change: `npx eas-cli env:push production --path .env`. This copies the Supabase address and publishable key (public values, which every copy of the app carries) into the EAS project's `production` environment, which `eas.json`'s `production` profile names. `apps/mobile/.env` stays out of git, so EAS doesn't upload it. Build 1 (2026-12-15) was made without them, and could look nothing up: "This copy of the app can't reach our server". `app.config.ts` now stops a build on EAS that's missing either.
    2. `npx eas-cli build --platform ios --profile production`. The first build makes the signing certificate and profile.
    3. `npx eas-cli submit --platform ios --latest`. The first submit makes the app's record in App Store Connect. Then `ascAppId` and `appleTeamId` go in `eas.json`'s `submit` profile.
    4. Internal testing first: a TestFlight group of App Store Connect users (up to 100). It doesn't need Apple's review.
  - *Before outside testers,* each of these must be done (found while setting up, from Apple's TestFlight help and App Review Guidelines). The owner can test alone before then.
    - [ ] The privacy policy (step 7.2), linked from App Store Connect and from the app (guideline 5.1.1(i)). *Status (2026-12-17):* published, and the app links to it from the first-run screen, the question about Claude and the Privacy screen. **You:** give your name and a public contact email, which are still blank on the page ("Publishing the policy" in [privacy.md](privacy.md)), and put its address in App Store Connect.
    - [x] Label photos and suggestion evidence go to Claude, so the app says so and asks the shopper's permission before the first one is sent (guideline 5.1.2(i), on sharing personal data with a third-party AI). Done on 2026-12-17: see "Asking before Claude reads anything" in [architecture.md](architecture.md).
    - [ ] The test information for TestFlight App Review, which the first build for an external group goes through: a description of what to test, a feedback email and a contact for the reviewer. *Status (2026-12-17):* written in [testflight.md](testflight.md). **You:** copy it into App Store Connect, and fill in the email and contact there, not in this repo.
  - *Done when:* the testers have the app installed.
- [x] **6.1b Label photo safeguards before outside testers** (Claude)
  - From the reviews of step 4.6 (Codex and a review agent, 2026-11-21):
    - [x] "Another shopper" is another anonymous install, so one person could publish a list alone with two installs and two photos. *Settled (2026-12-17):* the owner chose to approve every new or changed list, so a second photo never publishes one. App Attest can't tell two installs on one phone apart, and DeviceCheck would need an Apple key, a new build and a way to reset it ("Why a second photo isn't enough" in [architecture.md](architecture.md)). Look at DeviceCheck again when there are too many lists to approve by hand.
    - [x] Notify the owner when a photo changes a product's list: the admin page's Label changes lists each list two shoppers' photos changed, with a count, until the owner marks it seen (no email or push yet).
    - [x] Delete photos whose read was never confirmed or published after a set time, and the photo of a read whose log failed to save; decide how long published photos are kept, and say so in the privacy policy. The times are proposed in [architecture.md](architecture.md) ("How long label photos are kept"), for the owner to confirm, and a daily job deletes them.
    - [x] Skip saving a repeat photo of the same list from the same shopper.
    - [x] A total cap on AI spending per day, on top of each shopper's limits ($5 a day to start, a row the owner can change).
  - *Done when:* each of these has a test or a check in CI. They do: pgTAP in `label_candidates.test.sql` and `label_photo_safeguards.test.sql`, `scripts/check-photo-cleanup.ts`, `check-ai-limits.ts` and `check-label-reading.ts`.
  - *Rollout, in this order:* the updated functions read `use_id` from `use_ai_quota`, which only the migration adds, so a function deployed first would answer 503 to every label read and suggestion.
    1. `npm run db:push`. If it stops on cron permissions, turn on Cron under Integrations in the dashboard and push again.
    2. Deploy `read-label`, `submit-correction`, `admin-review` and `photo-cleanup` (`npx supabase functions deploy <name> --use-api`). Until the first three are deployed, the daily budget isn't enforced.
    3. Set `PHOTO_CLEANUP_SECRET` (`npx supabase secrets set`), and in the SQL editor put the same value in Vault as `photo_cleanup_secret`, with the project's address as `project_url` (`select vault.create_secret('<value>', '<name>');`). Until then the daily job does nothing.
    4. Run the clean-up once by hand (`select public.request_photo_cleanup();`) and check `net._http_response`. The first run deletes photos already past their time.
    5. Rebuild the admin page (the Codespace does it on start).
    6. For the owner's approval of every list (2026-12-17): `npm run db:push`. Nothing to deploy. Until then, two shoppers' photos still publish a list.
- [ ] **6.2 Feedback and monitoring** (Claude)
  - Crash reporting, a privacy-friendly usage count, and an in-app "report a problem".
  - *Done when:* crashes and reports reach you.
- [ ] **6.3 Front-of-package lookup** (Claude)
  - Photo of the package front, then "Is this the one?", then the result.
  - *Done when:* it works on 20 test packages.
- [ ] **6.4 Fix and grow** (You and Claude)
  - Work through the reports, add unrecognized ingredients, and seed more rules.
  - Measure how often a barcode isn't found and how often results come back Incomplete.
  - *Done when:* no tester has found a wrong "Yes", and the miss rates are low enough for launch (you decide the bar).

## Phase 7: Launch prep

- [ ] **7.1 Name, icon and App Store listing** (You decide; Claude helps draft)
  - *Done when:* the name is final and the listing is written.
- [ ] **7.2 Privacy policy, terms and disclaimer** (You and Claude)
  - A privacy policy hosted at a public web address. It says that label photos and the evidence shoppers send (photos, notes, and the pages they link to) are read by Anthropic's Claude, and how long label photos are kept (the wording is in [architecture.md](architecture.md), "How long label photos are kept", step 6.1b).
    - *Drafted (2026-12-17)* from what the code does: [privacy-policy.md](privacy-policy.md), to publish as in [privacy.md](privacy.md).
  - App Store privacy answers.
    - *Drafted (2026-12-17)* in [privacy.md](privacy.md). Adding crash reporting (step 6.2) changes them.
  - A way for users to delete their data.
    - *Built (2026-12-17):* "Delete my data" on the app's Privacy screen, since Apple wants it in the app, even for an automatic sign-in. What goes and what stays is in [privacy.md](privacy.md), and how it works in [architecture.md](architecture.md), "Deleting a shopper's data".
    - *Changed for build 8 (2026-12-17):* once the server has deleted the data, the phone starts over too: diets, settings, recent scans and the answer about Claude go, and the first-run screen opens. The policy says so, so it needs publishing again (item 4 below).
    - *Rollout, in this order:* the function needs the migration, and the button needs the function.
      1. `npm run db:push`.
      2. `npx supabase functions deploy delete-my-data --use-api`.
      3. A new build for TestFlight (step 6.1). Until then, the build testers have says to send us the ID, which still works ([privacy.md](privacy.md)).
      4. Publish the policy again, with a new date ("Publishing the policy" in [privacy.md](privacy.md)): its "Deleting your data" is the button now.
  - *Done when:* all of these are published and linked in the app.
- [ ] **7.3 Spending alerts and backups** (Claude)
  - Usage alerts for Supabase and Anthropic.
  - Database backups.
  - *Done when:* the alerts are set.
- [ ] **7.4 Submit** (You submit; Claude prepares the build with EAS Submit)
  - *Done when:* the app is live in the US App Store.

## Phase 8: After launch

- Accounts and the paid tier, with Apple in-app purchases through RevenueCat
- Syncing settings and overrides across devices
- Contributor reputation
- Alerts when a scanned product's verdict changes
- Confirmed alternatives ("similar products that are a Yes")
- Android
- More diets and markets

## Risks to watch

| Risk | How we handle it |
|---|---|
| A wrong "Yes" | Strict defaults, the four-verdict rule, engine tests for every diet rule, and the step 1.8 and 4.9 reviews |
| No OCR library works with Expo | Spike it early (4.5). Fallback: send the photo to Claude without on-device OCR. |
| Product data doesn't cover enough of the US | Measure the miss rate in the beta. The label photo always works. Add a paid data source if needed. |
| Too many "Can't confirm" results (spices, sugar, natural flavors) | Seed brand rules for the most common products first, and show what would settle each one |
| App Store rejection | Privacy policy, a clear disclaimer, no medical claims, and notes for the reviewer |
| Runaway API costs | Read each product once and cache it, per-user rate limits, and spending alerts |

## Still open

- The app's final name (the working one is in `app-name.json`)
- Which OCR library
- Which crash reporting and usage-count tools to use
- The freshness threshold for "Check the label" (6 months is a starting point)
- What the paid tier includes