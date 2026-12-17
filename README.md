# IsItFoods

Scan a packaged food and find out whether it fits a vegetarian, vegan, or Jain diet. The app highlights the ingredients that are a problem. When an ingredient could come from a plant or an animal and nothing settles it, the app says **Can't confirm** instead of guessing. Verified facts about brands and products, backed by evidence from shoppers and reviewed by an admin, settle those cases over time.

**Status:** Phase 4, the iPhone app. The rules engine and the backend are done. See the [build plan](docs/build-plan.md).

## Getting started

Requires Node.js 22.12 or later.

```bash
npm install
```

```bash
npm run check
```

`npm run check` runs lint, the format check, type checks and tests.

## Running the app on your iPhone

Once, to set up:

1. Install [Expo Go](https://apps.apple.com/app/expo-go/id982107779) from the App Store, and sign in to your Expo account in it.
2. Sign in to the same account on this computer. The browser sign-in crashes on Windows, so use the password prompt:

   ```bash
   npx expo login --no-browser
   ```

3. Let Node.js accept connections on your home network: Windows Security, Firewall & network protection, Allow an app through firewall, Change settings, then tick **Private** for both rows of Node.js JavaScript Runtime.
4. Give the app the Supabase project's address and public key: copy the two `EXPO_PUBLIC_SUPABASE_` lines from `.env` into a new file, `apps/mobile/.env`. It's git-ignored like the other one. Restart the dev server after changing it.

Then, with the phone on the same Wi-Fi as this computer, start the dev server:

```bash
npm run mobile
```

Tap the project under Development servers in Expo Go, or scan the QR code it prints with the iPhone's Camera app. Saved code changes reload on the phone. If you change Wi-Fi networks, restart the dev server so the QR code has the new address. If the phone still can't connect, `npm run mobile -- --tunnel` goes through the internet instead, which makes the dev server reachable by anyone with its random address.

## Docs

- [Architecture and decisions](docs/architecture.md)
- [Diet definitions](docs/diet-definitions.md)
- [Build plan](docs/build-plan.md)
- [Privacy: what goes where](docs/privacy.md), and the [privacy policy](docs/privacy-policy.md)
- [Test information for TestFlight](docs/testflight.md)
- [Starter ingredient list](data/ingredients-starter.csv)
- Screen designs: [Diet Scanner App Mock-up](https://claude.ai/artifact/2Cukp57MQcta843GSagi9R) (Claude Design, private)

## Working on the project

`main` only changes through pull requests:

1. Start from an up-to-date `main` and make a branch: `git switch main && git pull && git switch -c feature/short-name`
2. Commit on the branch and push it: `git push -u origin feature/short-name`
3. Open a pull request: `gh pr create`
4. Review it on GitHub, squash-merge it, and delete the branch.

## Checking a label

Paste an ingredient list to see the verdict and the reasons for each diet:

```bash
npm run verdict -- "Wheat flour, sugar, whey, natural flavors. Contains: Wheat, Milk."
```

Add `--diet vegetarian` (or `vegan`, `jain-standard`, `jain-strict`) to check just some diets, `--set veg_avoid_eggs=off` to change a setting, `--all` to list every ingredient, or `--file label.txt` to read the list from a file.

## Regenerating the ingredient list

The ingredient database lives in `packages/engine/data`, as JSON. The CSV is generated from it so it's easy to review in Excel. After editing the JSON, run:

```bash
npm run build:ingredients
```

`npm test` checks the data itself: duplicate spellings, unknown categories, and missing defaults.

To see how much of a real label the database recognizes, run the ingredient lists from a sample of US products through the parser and matcher:

```bash
npm run coverage:ingredients
```

It writes a ranked list of what's still unrecognized to `data/ingredient-coverage.csv`. `npm run usda:sample` refreshes the sample from USDA FoodData Central; it needs `USDA_FDC_API_KEY` in `.env`.
