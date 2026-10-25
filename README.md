# [App name]

Scan a packaged food and find out whether it fits a vegetarian, vegan, or Jain diet. The app highlights the ingredients that are a problem. When an ingredient could come from a plant or an animal and nothing settles it, the app says **Can't confirm** instead of guessing. Verified facts about brands and products, backed by evidence from shoppers and reviewed by an admin, settle those cases over time.

**Status:** planning. No app code yet.

## Docs

- [Architecture and decisions](docs/architecture.md)
- [Diet definitions](docs/diet-definitions.md)
- [Starter ingredient list](data/ingredients-starter.csv)
- Screen designs: [Diet Scanner App Mock-up](https://claude.ai/artifact/2Cukp57MQcta843GSagi9R) (Claude Design, private)

## Regenerating the ingredient list

The CSV is generated from `scripts/build-ingredients.mjs`. Edit the script, then run:

```bash
node scripts/build-ingredients.mjs data/ingredients-starter.csv
```

The script checks for duplicate spellings and unknown categories before it writes anything.
