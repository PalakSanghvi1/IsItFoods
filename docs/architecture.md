# Architecture and decisions (v0.1, 2026-10-24)

What we've decided so far about how the app works and how it will be built. The diet rules are in [diet-definitions.md](diet-definitions.md), and the starter ingredient list is in [ingredients-starter.csv](../data/ingredients-starter.csv).

## What the app does

A shopper scans a packaged food, and the app says whether it fits their diet: vegetarian, vegan, or Jain (Standard or Strict). It highlights the ingredients that are a problem. When an ingredient could come from a plant or an animal and nothing settles it, the app says **Can't confirm** instead of guessing. A database of verified, evidence-backed facts about brands and products settles those cases over time. Users can submit evidence, and an admin reviews it.

## Principles

1. **AI reads; rules decide.** AI reads labels and evidence. A fixed rules engine makes every verdict. AI never decides whether something fits a diet.
2. **Honest verdicts.** A product is **Yes**, **Can't confirm**, **No**, or **Incomplete**, and its worst ingredient decides.
3. **Store facts, not verdicts.** A rule records where an ingredient comes from for a product or brand ("enzymes: microbial"). Each diet decides what that fact means.
4. **Every verdict is traceable** from verdict to ingredient to source category to rule to evidence. Explanations come from the ingredient database's own text and are never generated on the fly.
5. **Diet definitions are data, not code.** Defaults can change without an app update.
6. **The label in the shopper's hand is the source of truth.** Stored ingredient lists are a dated cache, never the final word.

## Launch scope

| Decision | Choice |
|---|---|
| Platform | iOS first, Android later |
| Market | US only at launch |
| Accounts | None at launch (anonymous sign-in in the background). Real accounts come later, so a paid tier can be added. |
| Who builds it | You, with Claude Code |

## Tech stack

| Part | Choice | Notes |
|---|---|---|
| App | React Native + Expo (SDK 58, Expo Router) | `expo-camera` scans barcodes on the phone, for free. The app imports the engine's source from the workspace, so verdicts on the phone come from the same code as everywhere else. |
| On-device OCR | Apple Vision, through an Expo-compatible module | Library not chosen yet: check VisionCamera v5 compatibility first |
| Backend | Supabase | Postgres, anonymous sign-in, file storage (label photos, evidence), Edge Functions |
| Rules engine | One TypeScript package shared by the app and the backend | Runs on the phone. The ingredient database is small enough to download, so changing a setting re-scores instantly, even offline. |
| AI | Claude API, called only from Edge Functions | Claude Haiku 5.5 reads labels and fronts of packages. Claude Sonnet 5.5 is the fallback when a check fails. |
| Admin | React and Vite web app on the same backend (`apps/admin`) | Run from a GitHub Codespace. See "The admin app" |
| Payments (later) | Apple in-app purchases, probably managed with RevenueCat | Not decided yet |

## Looking up a product

### Ways in

1. **Barcode.** The main path, and the fastest.
2. **Front-of-package photo.** Claude reads the brand, name, and size, and we search for matches. The app always asks "Is this the one?" and shows a few likely matches, because flavors and sizes look alike. Certification logos on the front (for example, Certified Vegan) count as evidence.
3. **Type the name.** The fallback.
4. **Ingredient-list photo.** Optional. The app offers it when we have no ingredient data, when what we have is old or came from a database, or when the shopper wants to be sure.

If we have no ingredients from any source, the app says "We don't have this product's ingredients yet." Then it offers the label photo, which is the only way to get a verdict in that case.

**The barcode lookup** is the database function `lookup_product(barcode)`, which signed-in users call through the API. The app first turns the scanned barcode into the stored 14-digit form with the engine's `normalizeBarcode`. The function looks in `products` first (USDA data and label photos), then in `off_products` (Open Food Facts). It returns:

- the product: name, brand, and the brand, product line and manufacturer ids that rule scopes use
- the product's current ingredient list, with its source and date (see "Which list is current" under "Ingredient data is a dated cache")
- `check_label` and the reasons for it: `missing` (no list), `database` (from USDA or Open Food Facts), or `old` (more than about six months old)
- the Open Food Facts credit and links, when the result comes from there

The app then runs the list through the engine on the phone. The rules that can settle it come with the published ingredient database (see "Publishing the ingredient database").

**The name search** is the database function `search_products(search)`, the fallback when there's no barcode. It searches the name and brand of every product in `products` and `off_products`:
- **Full text, with English stemming.** "Crackers" finds "cracker", and the last word also matches as the start of a word, once it has three letters, so results appear while the shopper types.
- **Order.** The closest matches come first: names where the words are close together, and short names over long ones. Only the results are checked for an ingredient list, since checking every candidate made a broad search take seconds.
- **Limits.** At most 20 results by default and 50 at most. Each table gives at most 2,000 matches to rank, which keeps a broad search like "cheese" fast; more words narrow it.
- **One result per product.** A product of ours without a USDA list can be in both tables, and both names can match, so the app keeps only the first, best-ranked result of each barcode.
- **Safety.** Only letters and digits from the search are used, so nothing typed can change the query.
- **Indexes.** GIN indexes on the searched text: 10 MB for `products` and 3.5 MB for `off_products`.
- **Speed.** Tried on the hosted data in a transaction that was rolled back, searches took 80 to 230 ms, including broad ones like "che" and "cheese".

Each result also says where its current ingredient list came from and when, picked as the barcode lookup picks it, and the app shows its barcode number as printed under the bars. Look-alikes are common: varieties and package sizes of one cookie have different barcodes and sometimes different recipes. Testing it, the owner opened "Chips Ahoy! Chewy" and got a gluten-free recipe, because that Open Food Facts entry is a different product from the package in hand. The barcode number lets the shopper match the package, and the source and date show an old or crowd-sourced list.

Results, and the result screen, also show a small photo of the package when Open Food Facts has one, which is easier to match than a barcode number. USDA has no photos, but Open Food Facts often has one for products whose list came from USDA. `npm run off:import` keeps, in `product_photos`, where the front photo of each product we have is on images.openfoodfacts.org (such as `004/400/008/3779/front_en.9`), and the app builds the link: 200 pixels for lists (about 10 KB), 400 for the result (about 30 KB). From the November 17, 2026 export, 183,551 of our products have one: 114,656 from USDA and 68,895 from Open Food Facts, in 21 MB, bringing the database to 419 MB. Only that path is stored, and both the database and the app check its shape, so a photo can only load from Open Food Facts. The phone loads the photos straight from there, so Open Food Facts sees which photos are opened, from which IP address, but nothing else about the shopper. Photos are crowd-sourced and can show older packaging, which is why the barcode number stays beside them. Their license is Creative Commons Attribution-ShareAlike 3.0, so the app credits Open Food Facts' contributors under every photo.

Names often don't say what sets a product apart either: USDA's names leave out sizes, and Open Food Facts' "Chips Ahoy! Chewy" was the gluten-free version without saying so. So products also carry:

- **Their package size**, as the package prints it, shortened to its first part ("19 oz/538 g" as "19 oz"): `products.size` from USDA's package weight, and `off_products.size` from Open Food Facts' quantity, which a third of its products have.
- **Claims that usually mean a different recipe**, in `product_claims`: gluten free, organic, no added sugar, sugar free and lactose free, from Open Food Facts' labels, for every product we have, like photos. Diet claims such as "vegan" are left out, so a package's claim never sits next to a different verdict from the rules. Results that show these claims credit Open Food Facts, as its license asks. The app shows a claim as an outlined tag unless the name already says it.
- **Tidier names.** The app leaves out of a name the brand at its start, since the brand is shown beside it, and a flavor at the end that the name already says: "BUTTERMILK COMPLETE PANCAKE MIX, BUTTERMILK" reads "Buttermilk Complete Pancake Mix".

From the October 2026 USDA release and the November 17, 2026 Open Food Facts export, 373,280 USDA products and 38,326 Open Food Facts products have a size, and 52,141 products have claims: 27,370 gluten free, 25,663 organic, 2,001 no added sugar, 1,797 lactose free and 259 sugar free.

Filling `products.size` writes every USDA product again. With the database near the free plan's 500 MB, the USDA import vacuums every 20,000 changed rows, so the space of the old rows is reused instead of doubling the table; the Open Food Facts import does the same for `off_products`. Even so, sizes and claims took the database from 419 MB to 448 MB: `products` grew 13 MB, `off_products` 10 MB and `product_claims` is 6 MB. The space freed inside the rewritten tables stays there for later imports to reuse, but the database itself doesn't shrink, and `VACUUM FULL` would need about as much free space again as the table it compacts. So there's about 50 MB left on the free plan.

Tapping a result runs the same barcode lookup as a scan. Typing only the numbers under a barcode offers to look that barcode up directly.

### Where ingredients come from, in order

| # | Source | Cost | How we use it |
|---|---|---|---|
| 1 | Our own database (the cache) | Free | Checked first |
| 2 | USDA FoodData Central, Branded Foods | Free, public domain (CC0) | Import the full download (updated twice a year, April and October) with `npm run usda:import`. The API searches by keyword, not barcode, and allows 1,000 requests per hour per key, so lookups use our imported copy. |
| 3 | Open Food Facts | Free (ODbL license) | Import the US products without a USDA list from the nightly export into their own table, `off_products`, with `npm run off:import`. Keeping them apart limits the license's share-alike to their data. The API is meant for one call per real scan and allows 15 product reads per minute per IP, so bulk use goes through the export. |
| 4 | Paid API (FatSecret, Spoonacular, Nutritionix, Edamam) | Free tiers up to hundreds of dollars a month | Only if we find coverage gaps |
| 5 | The shopper's label photo | ~$6 per 1,000 labels: Haiku reads each one, and Sonnet rereads the ones Haiku is unsure of (measured in step 2.2) | Whenever the data is missing, old, or the shopper asks |

### Ingredient data is a dated cache

- Each stored ingredient list records its **source, date, raw text, parsed list, and a fingerprint of the text**.
- The result screen shows that source and date, for example "Label photo, Oct 2026" or "USDA data, Apr 2026".
- If the data is more than about **6 months** old or came from a database, the result shows **"Check the label?"**, which opens the camera.
- **A new photo with different text replaces the stored list for everyone, once the owner approves it** (the owner's choice, 2026-12-17). The shopper first confirms that the list matches the package. A photo of the list shoppers already see is published at once: it only shows the list is current. A changed list, or a product's first, waits privately in `label_reads` until the owner approves it in the admin app (`admin_publish_label`, through `approve_label_read`), however many shoppers' photos say the same. One photo of the wrong package, or a read that silently stopped early, can't change everyone's answer. See "Why a second photo isn't enough" below. Every rule verified against the old text goes back to **Can't confirm**.
- **Why a second photo isn't enough** (step 6.1b). From 2026-11-21 until 2026-12-17, a second shopper's matching photo published a list too. But a shopper is an anonymous install, so one person could be both, with two installs or a reinstall. Checked against Apple's documentation on 2026-12-17:
  - **App Attest** proves a genuine app on a genuine device. Its key belongs to one install, and nothing in it says two installs are on one phone.
  - **DeviceCheck** keeps two bits per phone, which outlast a reinstall, so it could let each phone count once. It needs a key from Apple, a native module of our own, a new build and a way to ask for a reset, and people who reinstall might not count for months. It doesn't stop someone with two phones.
  - The owner approving each list closes the gap with neither, for as long as there are few enough to look at. Past that, DeviceCheck first, then App Attest for the photos, with the owner deciding whatever they can't settle. An unchecked phone must never count.
- **A shopper's own photo always wins** for their own verdict.
- **Which list is current.** A product can have lists from USDA, label photos and Open Food Facts. The current one is what the barcode lookup and the name search show, what verified rules are compared against (`rules_to_recheck`, and the engine's `rulesForProduct` with the list the lookup gave), and what a label photo is checked against before it's published. The database function `current_ingredient_list(barcode)` picks it, and all of these use it (decided 2026-11-23, after Codex found three places picking it differently):
  1. **Our own lists first.** Of the lists in `ingredient_snapshots` (USDA and label photos), the newest by the date the data is from, then the one stored last, then the larger id, so two lists never tie.
  2. **Open Food Facts only when we have none.** Its list in `off_products` counts only for a barcode with no list of ours, even when its date is newer. Its date is when its product page was last edited, for any reason, so a newer page doesn't mean a newer list. A published label photo was confirmed by a shopper holding the package, and a list that differed from the one shoppers saw needed the owner's approval (or, until 2026-12-17, a second shopper's photo). And `off_products` keeps Open Food Facts' row for every product without a USDA list, label-photo products included, so comparing dates would let any edit to an Open Food Facts page replace a list a shopper confirmed.
- *Decided against:* a setting to trust only recent label photos.

### When something fails, and the note (step 4.8)

The app tells three failures apart, in `src/api/supabase.ts`, because only one of them is "no connection":

- **No connection** (`offline`): Expo SDK 58's fetch reports the native request's own failure as a `FetchError` ("fetch failed: …"), and a connection lost partway through an answer also counts.
- **No answer in time** (`timeout`): the whole answer, body included, has to arrive within 15 seconds (90 for a label read).
- **The app couldn't send it** (`request`): an error thrown before anything left the phone, such as fetch refusing a form part. It's a bug, so the shopper hears "Something went wrong", and the dev server's log has the details.

No connection and no answer in time both lead to the no-signal states, which point to what still works on the phone:

- **Scan screen.** A product the phone already has (a recent scan, or a lookup since the app started) opens from that copy. Otherwise the camera box says so and offers "Scan again" and "Type the list", since the engine checks a typed list on the phone.
- **Result.** A saved copy that couldn't be looked up again says "No connection", with Try again; the list's own source and date stay on the product card. With nothing saved, a card says so, with Try again and "Type the list".
- **Search.** A failed search, or a failed open, has Try again.
- **Label photo.** No connection and a read that took too long are worded apart, and Try again sends the same photo once more (not over the hourly limit, nor once the shopper has checked a list of their own). Confirming a read twice is safe: the function answers a repeat with the first answer.

**Unknown product.** A barcode we don't have, or a product without a list, offers photographing the ingredients and typing the list; a name search that finds nothing offers both too.

**Camera permission.** Before asking, the camera box says what the camera is for. Once the shopper has said no, it points to Settings and to typing instead, and reads the permission again when the app comes back to the front. A camera that doesn't start says so, with Try again. The shutter is off whenever the camera isn't ready.

**The note.** "Verdicts come from the ingredient list and our rules. Recipes change and lists can be wrong, so if you're unsure, check the package." It shows on the first-run screen, under the verdicts on the result and label screens, and on the ingredient screens, the lookup's included. It doesn't mention allergies (decided 2026-11-22).

### Reading a result at a glance (step 4.8c)

The result and label screens share their verdicts part (`src/components/result/Verdicts.tsx`). Its wording comes from fixed templates in `src/result/explain.ts`, like the rest of the result.

- **A tab per diet, each with its verdict.** With more than one diet checked, each tab shows the diet's name and, under it, its verdict's icon and word in the verdict's color, so every diet reads without tapping. VoiceOver reads each tab as one stop: "Vegan: Can't confirm". The tab shows the engine's verdict even when the shopper treats Can't confirm as No; the verdict card says so.
- **A count of what needs attention.** A Can't confirm or an Incomplete counts the Why list's open items under its title: "3 things to check". An "and/or" group counts once, as it's one row, and an ingredient the shopper's override allowed doesn't count. A No shows no count, since its summary already names what rules it out, and a Yes has nothing to check (decided 2026-11-22). A list whose only problem is its brackets has no rows to count, so its summary says to check it against the package.
- **"May contain" warnings, shown but never counted.** The label's "May contain" and shared-equipment items show in a note after the ingredient list, the least important part of the result (the owner's choice, 2026-11-23), the same on every tab: "May contain: milk, eggs, peanuts", then "Warnings like this are usually about shared equipment, not the recipe, so they don't change the verdict." Every item is listed as printed (in lower case if the label is in capitals), so nothing in the warning is judged or hidden. The wording is the owner's (2026-11-22). It says "usually" because labels also use "May contain" for optional recipe ingredients (see "May contain" in [diet-definitions.md](diet-definitions.md)).
- **The ingredient list, as printed, with lost commas put back** (2026-12-17). Where USDA's text runs two ingredients together and the engine read them apart, the list shows the comma: "SALT ENZYMES" as "SALT, ENZYMES", and a period in place of a comma inside brackets. Only what's shown changes: the stored text, its fingerprint and the text a shopper can edit on the label screen stay as they are.

The verdict card counts the same rows the Why list shows, and the note uses the same parse as the verdicts (`checkLabel` in `src/scan/product.ts`).

### Checked facts on the result (step 4.8b)

A product's verified rules (see "Brand and product rules") reach its verdicts on the phone, from the downloaded release.

- **Where they count:** a looked-up product's result, its ingredient screen, its chips in the recent scans, and a label photo or typed list for its barcode. Not the sample, a list without a barcode, or the ingredient lookup: with no product, no rule applies.
- **Which product:** the barcode, and the brand, product line and maker ids `lookup_product` returns (`ruleProduct` in `src/scan/product.ts`). In November 2026 the imported products have none of those ids yet, so only product rules reach them.
- **Which list:** the fingerprint is worked out on the phone from the very text being judged (`productRules`), never taken from the lookup, so a rule checked against a product's label counts only for that label's text. A label photo or typed list for the product counts its own text. For stored lists the two agree: on 2026-11-22 the stored fingerprint of 58 USDA products all equaled the one the phone works out.
- **The Why list** shows an ingredient a rule settled, last, with a "Checked by us" chip, and never counts it in "3 things to check". Its line is a fixed template filled from the rule and the database's category names: "Checked by us for this product: comes from other plants. Evidence: a statement from the maker, Mar 2026." A rule naming several sources says "could come from", one whose maker uses them all says "the maker uses both ... and ..., and doesn't say which is in this product" (and adds what the label says where that settles it), and a rule that leaves an ingredient Can't confirm, or makes it No, gives the same line under that verdict. Who it covers is "this product", "this product line", "this brand" or "this maker". The evidence is "a statement from the maker", "a certification", "wording printed on the label" or "reports from shoppers".
- **A rule checked against a different list** of this product doesn't count (rule 6), and the ingredient's line says so: "We checked it for this product against a different version of the ingredient list, so that check doesn't count here." It doesn't say which list is newer, since a different fingerprint can't tell.
- **The ingredient list** marks an ingredient a rule settled as "Checked by us".
- **The ingredient screen**'s "For this product" card gives the same lines, with the ingredient a rule is limited to as printed ("..., in the cheese: ..."), or "We haven't checked it for [product] yet."

## Reading label photos

| Step | Tool | Job |
|---|---|---|
| Capture | Apple Vision (on the phone) | Detect the ingredient list in frame, wait until the image is sharp, crop out the nutrition panel, and auto-capture. Free and instant. Without a signal it gives a quick first read, marked as preliminary. |
| Read | Claude Haiku 5.5 | Transcribe the ingredient list with its "Contains:" and "may contain" statements as printed, list the certifications, and say what it couldn't read. Our parser turns the text into ingredients with their sub-ingredients. |
| Check | Rules on the backend | Haiku must find the list and be able to read all of it, its brackets must balance, and its text must match the OCR text word for word, allowing for small misreads. Every ingredient must be recognized, or the product becomes Incomplete. |
| Fallback | Claude Sonnet 5.5 | Read the photo again when the check fails, and use Sonnet's read instead of Haiku's. If that also fails, ask for a clearer photo. |

- **The prompt and output format** are in `supabase/functions/_shared/label-reading.ts`, and the call to Claude is in `claude-label-reader.ts` beside it. The label-reading test and the label-reading function both use them, so the prompt and request that were tested are the ones that ship.
- **The check against the OCR text** (`supabase/functions/_shared/label-check.ts`) lines the read up with the phone's text word by word. Words split, joined or misread by a letter or two still match. It then looks at the stretches where they differ, within the part of the OCR text the read covers, so the rest of the package (the product name, the nutrition panel) doesn't count:
  - words the OCR text has and the read doesn't: an ingredient left out
  - words the read has and the OCR text doesn't: an ingredient added, read twice, or out of order
  - If less than half of the read is in the OCR text, the OCR text can't be compared, and the check rests on Claude's read alone.
  - Run against your checked lists as stand-in OCR text, it caught both of Haiku's silent mistakes from the test ("millet sprout" left out, "soy protein" read twice), and passed every read that matched the label.
  - It can't catch a read that stops early, because the OCR text after it looks like the rest of the package. Claude saying part of the list is unreadable covers that, as with the fold on the crackers.
  - The tolerances are a starting point, to tune against real phone OCR once Apple Vision is in (step 4.5), where a list in columns or printed in two languages may need more care.

**In the app (step 4.6), before on-device OCR.** Apple Vision needs a development build (step 4.5), so the first version runs in Expo Go without it:

- The scan screen's Ingredients mode shows the taller frame. The shopper presses the shutter.
- The photo is shrunk to 1,600 pixels on its longer side, as a JPEG of a few hundred kilobytes. It goes to the label-reading function as an expo-file-system `File` (Expo SDK 58's fetch can't send React Native's `{ uri }` file parts), without OCR text, so the function relies on Claude's read and the Sonnet fallback.
- "Check the label" on a product's result, and "Photograph the ingredients" where there's no list yet, open Ingredients mode for that product. A trusted read shows its verdicts, and "This matches the package" saves it for the barcode, as described in "Ingredient data is a dated cache". If it's published, the product's result opens again with the new list. A list the shopper fixed is theirs only.
- A photo without a barcode, or a read in doubt, shows its list on the label screen. There the shopper can fix the text, and the phone judges it.
- The shopper can also type or paste a list, or try a made-up sample. Typed lists aren't saved.
- Without a signal, the photo can't be read. The screen says so and offers typing the list. The rough on-device answer comes with Apple Vision.

### The label-reading function

`read-label` is a Supabase Edge Function (`supabase/functions/read-label`) that signed-in shoppers call. The app sends a multipart form:

- `photo`: JPEG, PNG or WebP, up to 3.75 MB, which is Claude's 5 MB limit once encoded
- `ocr_text` (optional): the phone's OCR text for the whole photo
- `barcode` (optional): in any printed form; with one, a trusted read can be saved for the product once the shopper confirms it

It answers with:

- `outcome`:
  - `read`: trusted
  - `unclear`: ask for a clearer photo
  - `no_list`: the photo shows no ingredient list
- `read`: the transcription with its "Contains" and "May contain" lists, certifications, and what couldn't be read
- `doubts`, and `fallback` with why Haiku's read went to Sonnet
- `read_id` and `can_save`: for a trusted read with a barcode, the private candidate to confirm (`save_error` when it couldn't be kept). For a repeat of a photo or a list the shopper sent before, the earlier read, with `repeat: true` (see "Repeat photos" below)
- `fingerprint`, `prompt_version` and `quota`

To save a read, the app sends a second form with only `confirm` set to the `read_id`, after the shopper taps "This matches the package". This doesn't call Claude or use the quota. The function checks the shopper's token with Supabase Auth and calls `confirm_label_read`, which answers `published` (with whether it's now the list shoppers see) or `pending`. It returns 401 without a valid session, 404 for a read that isn't the shopper's, and 409 for one that can't be saved (too old, untrusted or without a barcode).

How it works:

1. **Refuse first.** It refuses a bad request (400, 413 or 415) before using the shopper's quota. Then it calls `use_ai_quota` as the shopper, reserves the read from the daily AI budget (see "Accounts, security, and abuse"), and returns a refusal (429) as it is. Once Claude has answered, the read is settled at what it cost.
2. **Read.** Haiku reads first, and Sonnet only when Haiku is in doubt. If Claude can't be reached at all, the function returns 502.
3. **Keep as a candidate.** For a trusted read with a barcode, the photo goes into the private `label-photos` bucket, at `<barcode>/<date>-<id>.<type>`, and the read's text, fingerprint, photo path and photo SHA-256 are kept privately in `label_reads`. Not for a repeat (below).
4. **Log.** Every read is logged in `label_reads`: each call to Claude, its doubts, its comparison with the OCR text, tokens and cost. The log shows how often Haiku is unsure in real use, which decides what label reading costs. If the database refuses the log's row, nothing points to the photo, so the function deletes it at once. If the answer was lost instead, the row may be there, so the photo stays for the daily clean-up, which deletes it with its read or as one nothing points to.
5. **Publish, once confirmed and approved.** `confirm_label_read` publishes a confirmed candidate through `store_label_snapshot` only when it's the list shoppers already see. Any other waits, and `approve_label_read` lets the owner publish it, which settles every other waiting photo of the same list. `store_label_snapshot` adds a `label_photo` snapshot (the engine parses it on demand) and creates the product if it's new. Rules checked against an older version of the label stop applying to the product, and are listed in the `rules_to_recheck` view for an admin.

`handler.ts` does the work, and gets Claude and Supabase passed in, so the unit tests run it in Node. `index.ts` is the Deno entry point, which only wires them in. In CI, `scripts/check-label-reading.ts` runs the handler against a local Supabase, with Claude's answers stood in. Deploy with `npx supabase functions deploy read-label --use-api`, which bundles the engine files the function imports. The function needs `ANTHROPIC_API_KEY` as a Supabase secret, and answers 503 until it has one.
- **Cost, measured** on 11 photos with prompt version 2 (step 2.2): about $1.30 per 1,000 labels on Haiku and about $14 per 1,000 on Sonnet. A full-size phone photo is about 5,100 tokens in, which is now most of the cost: about 40% of Haiku's, after its thinking (about 1,200 tokens), and three quarters of Sonnet's. Cropping the photo to the list on the phone would cut it. Each product is read once and then cached, so later scans of it cost nothing.
- **Test results** (`npm run label:test`, report in `data/label-test/results/report.md`):
  - Prompt version 1 (step 2.1) asked for the ingredients both as text and as a tree. Using the transcription, put through our parser, was more accurate than using the model's tree. From its tree, Haiku gave 2 wrong Yes verdicts in 33 reads; from its text, none.
  - A read sometimes says part of the list is unreadable, because of a fold, a thumb or glare. When such a read is never better than Incomplete, and asks for a clearer photo, no setup gave a kinder verdict than the checked lists.
  - With version 1, Haiku alone asked for a clearer photo on 9 of 33 reads. With Sonnet rereading those, it asked on 3 of 33, at about $10 per 1,000 labels. Sonnet stopped at the same fold on one label every time.
  - Haiku made a few mistakes without flagging them: it left out one ingredient once on the densest label, and read a doubled "soy protein" on another. The check against the OCR text is what would catch these.
  - Version 2 (step 2.2) leaves the tree out. Haiku thinks about half as much, so Haiku with Sonnet rereading costs about $6 per 1,000 labels instead of $10, and takes about 8 seconds per label instead of 15. Verdicts were about as accurate, and none was kinder than the checked lists. It asked for a clearer photo on 6 of 33 reads instead of 3, all because Sonnet's one read of a photo with a thumb over the start of the lines said that part was unreadable, where with version 1 it hadn't.
  - The same photo can read differently each time, so the test can repeat reads (`--runs`).
- **Decided (step 2.2): Haiku reads every label, and Sonnet rereads the ones Haiku is unsure of.** With prompt version 2, that asked for a clearer photo on 6 of 33 reads in the test, where Haiku alone asked on 10, for about $6 per 1,000 labels instead of $1.30.
  - Haiku is unsure when it finds no list, says part of the list is unreadable, or fails the check against the OCR text.
  - If Sonnet is unsure too, the app asks for a clearer photo. Until then, the product is never better than Incomplete.
  - The verdicts come from the read's transcription, through our parser. The prompt doesn't ask for an ingredient tree.
  - Prompt version 2 is frozen, with fingerprint `159986f3`, and `npm run label:test` refuses to run it if its wording changes. A change is a new version, tested again before it ships.
  - The choice rests on 11 photos, and the test had no OCR text, so the OCR check may send more labels to Sonnet than it showed. More photos (30 is the goal for step 0.4) would show how often Haiku is unsure on other labels.

### Repeat photos (step 6.1b)

A shopper's new trusted read of a barcode keeps no photo of its own when it reads the same list as a read of theirs that still keeps its photo and that the owner didn't turn down (`label_read_repeat`). The same list is the same text, ignoring spacing, as when a read is confirmed: the shopper confirms the earlier read, so it must say what they were shown. A photo read as a different list is kept, as a read of its own. The earlier read must be:

- **Not confirmed yet,** from the last hour. After an hour a new photo is kept, so the read the shopper gets always has most of its day left to be confirmed.
- **Waiting** for the owner, within the 180 days it can be published.
- **Published,** while it's still the product's list, from the last day, or from the same photo (its SHA-256) however long ago: sending it again isn't a newer look at the package. A new photo of the same list later shows it's still current, which gives it the newer date.

The answer carries the earlier read's `read_id`, which confirms as before (a repeat of a confirmed read answers as one), and the new read is logged with `repeat_of` and without a candidate. Two reads at the same moment can both be kept: they can't second each other, and the clean-up deletes the one nobody confirms.

### How long label photos are kept (step 6.1b)

*Proposed for the owner to confirm, 2026-11-26.* Only the photo is deleted: the list as read, its fingerprint and the photo's SHA-256 stay, and a published list stays published, with its date.

| A label photo | Is kept until | Why |
|---|---|---|
| Read but never confirmed | a day and an hour after it was taken | It can only be confirmed for a day |
| Turned down by the owner | the next clean-up | It no longer counts as a photo of the list |
| Confirmed, waiting for the owner | 180 days and an hour after it was taken | The owner can't publish it after that, and the admin page stops offering it |
| Published (the photo the owner approved, and the others of the same list it settled) | 1 year after it was taken | So the owner can check a list someone questions; after 6 months a list is "old" anyway |
| One nothing points to (its read couldn't be logged) | deleted at once, or 1 day after it was stored | A read may still be logging a photo stored a moment ago |

**For the privacy policy** (step 7.2): "When you photograph an ingredient list, we keep the photo privately. If you don't confirm the list, we delete the photo a day or two later. If you confirm it, we keep the photo while the list waits to be checked, for up to 180 days, and a photo whose list we publish for one year. We then delete the photo, and keep the ingredient list read from it." (Until 2026-12-17 the last sentence said "only the ingredient list". The log row of the read stays too, with the shopper's ID, which the [policy](privacy-policy.md) says in its table.)

Each time is from when the photo was taken, plus up to a day until the next clean-up. A photo past its time can't come back into use: a read can be confirmed only for a day, the owner can publish a waiting one only for 180 days, and a turned-down one never again. The hour on top lets a confirmation or a publication that started just before the cut-off finish first. So the clean-up never deletes a photo something is about to use.

**How it runs.** `label_photo_expiry` in the database says, for every photo in the bucket and every photo a read or a published list points to, when it may go and why (a list published before step 4.6 has no read, so a list's own photo counts by its date). A photo two things point to goes when both are done with it.

- Once a day at 04:23 UTC, pg_cron runs `request_photo_cleanup`, which uses pg_net to call the `photo-cleanup` Edge Function with a secret of its own. The project's address and the secret are in Vault (`project_url`, `photo_cleanup_secret`), added by the owner when rolling it out; without them it does nothing, as in a local database.
- The function (`supabase/functions/photo-cleanup`, `verify_jwt` off, the secret compared in constant time) asks `label_photos_to_delete` for up to 500 photos at a time, deletes them through the Storage API, the only way to remove the files themselves, and has `label_photos_deleted` forget the paths of those really gone: reads and lists stop pointing to them, and a read records when (`photo_deleted_at`). One still there keeps its path and is tried again. It stops after 20 rounds, leaving any more for the next day.
- **Cost:** nothing on the free plan. One function call a day (500,000 a month are free), no call to Claude, one row a day in `cron.job_run_details`, and pg_net keeps its answers for six hours.
- **Watching it:** the admin page's Label changes says when any photo is more than two days past its time (`label_photos_overdue`), which means the job isn't running.
- *Decided against:* checking for old photos on each label read. Nothing would be deleted while nobody reads a label, so the times above couldn't be promised.

### Asking before Claude reads anything (step 6.1)

Label photos and the evidence in suggestions go to Claude, so the app asks the shopper first, once for both (App Review Guideline 5.1.2(i)). [privacy.md](privacy.md) has the whole picture: what leaves the phone and what's kept, what a no does, what deleting their data does, and the App Store's privacy answers. The [privacy policy](privacy-policy.md) says it to shoppers. In short:

- **The question takes the place of sending.** On the label screen it shows instead of "Reading the label", and in the correction form instead of "Send for review", when there's a photo, note or link. It names Claude and Anthropic, what they get, why, and for how long.
- **No yes, no sending.** `readLabel` and `submitCorrection` need an `AiPermission` (`src/privacy/ai-permission.ts`), which only a yes to the current notice gives. They throw without one, and a new caller that forgets it doesn't compile.
- **After a no,** the shopper types the list, and a suggestion that needs no evidence still goes.
- **The answer stays on the phone,** with the notice's version. Raising `AI_NOTICE_VERSION` asks everyone again. My diets, under Privacy, changes it.
- **The server doesn't check it.** The answer is the app's to keep, and the owner's "check again" reads evidence sent earlier without asking again, which the notice says.

### Deleting a shopper's data (step 7.2)

"Delete my data" on the Privacy screen deletes everything we have from one shopper, after saying what goes and what stays. [privacy.md](privacy.md) says what stays and why, and how to do it by hand. App Review Guideline 5.1.1(v) asks for it, even for an automatic sign-in.

- **The database says when it's done.** Only the Storage API can remove a photo's file, so the `delete-my-data` Edge Function and `delete_shopper` in the database take turns. While any of the shopper's photos is in storage, `delete_shopper` changes nothing and names them, up to 500 a bucket, and the function deletes those. Once none is left, it deletes the rest in one transaction, the user last. So a run that stops anywhere is finished by running it again.
- **Who:** the function takes the shopper's ID from their session, checked with Supabase Auth, and reads nothing from the request. It refuses the owner's account (`admins`).
- **Nothing slips in between.** Every row a shopper adds has a foreign key to their user. `delete_shopper` locks the user's row first, so a label read or a suggestion being stored right then finishes first and is deleted too, and one stored later fails, which makes its function remove its photo. It takes the rules lock before that, so an approval resting on their evidence finishes first or finds the suggestion gone.
- **New tables:** a column for a shopper needs a foreign key to `auth.users` with `on delete cascade`, or `delete_shopper` has to delete its rows. `delete_shopper.test.sql` fails for one with neither, and searches every public table for the ID afterwards.
- **A lost answer.** The app says it's deleted only when the server has said so. Otherwise it says that it isn't finished, and offers to try again. The old token outlives its user by up to an hour, and Supabase Auth then says the user is gone (`user_not_found`), which the function answers as deleted. After that hour, or whenever the sign-in is refused, the app has signed up again by itself, so `Api.deleteShopper` compares IDs first: it never deletes the new, empty one and calls that "deleted". It says the server doesn't accept the old ID any more.
- **Afterwards** the app forgets the session, and the phone starts over as after a fresh install (`src/privacy/start-over.ts`, put together by `StartOverProvider`): the diets and settings, recent scans and lookups, the answer about Claude and label photos waiting to be read are forgotten in memory at once, then removed from storage after any save already queued (`SaveQueue`), so an older save can't bring them back. expo-image's cache of package photos goes too, and a session `deleteShopper` couldn't remove from storage is tried again (`clearForgottenSession`). The `Stack.Protected` guard turns, and Expo Router takes every other screen out of the history, leaving the first-run screen, which says the data is deleted. A lookup that answers later opens nothing (`useStartOver().watch`), and only one deletion runs at a time, so a second tap can't wipe a fresh start. Nothing happens on the phone unless the server said it's done: for an ID it no longer accepts, or a phone without one, the shopper can clear only the phone. The downloaded ingredient database stays. The next call signs in as someone new.
- **What's left:** a suggestion's photo that arrives after the last look, if the function then fails to remove it too. It would sit in the private `evidence-photos` bucket, in a folder named after an ID that no longer exists. A label photo in the same spot goes with the daily clean-up.
- **Limits:** deleting gives a new ID with fresh AI limits, as installing the app again does. The daily budget still holds.

`scripts/check-delete-my-data.ts` runs the app's own client and the function's handler against a local Supabase in CI. Deploy with `npx supabase functions deploy delete-my-data --use-api`, after the migration.

## Verdicts

The full rules are in [diet-definitions.md](diet-definitions.md). In short:

1. **Match** each ingredient to the ingredient database:
   - the longest match wins ("cocoa butter" is not "butter")
   - qualifiers settle a source ("microbial enzymes")
   - sub-ingredients are checked one by one
   - "and/or" lists count as alternatives
   - E-numbers and INS numbers are the same thing
2. **Apply brand and product rules.** The most specific scope wins.
3. **Apply the diet.** Use the shared definitions and the user's settings, then their **personal overrides**, which are stored on the device.
4. **Score each ingredient,** then the product, where the worst ingredient decides.
5. **Unrecognized ingredient:** the product is **Incomplete**, and the admin app lists the ingredient when it's on a label photo or a product with a suggestion.
6. **Explain** every verdict with structured reasons in the ingredient database's own words: the entry and its hint text, the category and why the diet excludes it (always, a setting, or the shopper's override), any rule with its scope and evidence, and any words that weren't recognized. The app turns these into sentences. Nothing is generated.

**Looking up an ingredient** (step 4.8d) works the same way, without a product. The scan screen's "Look up an ingredient" (the owner's choice, 2026-11-22) finds entries for what the shopper types: first an exact spelling, compared with the matcher's own normalization, so "Mono- & Diglycerides", "E471" and "INS 471" all find mono- and diglycerides; otherwise the matcher reads the text as a label would; then entries with a word that starts with what was typed. Each entry's screen is the result's ingredient screen without the product card, and each checked diet's verdict comes from the engine judging a one-ingredient label of that entry, with the shopper's settings and overrides. A qualifier counts only when the text is that one ingredient and nothing else: "soy lecithin" is judged as typed, and the screen says what "soy" rules out, while "soy lecithin, gelatin" or "soy and/or sunflower lecithin" offers each entry on its own terms. There are no verified rules without a product, so an entry that could come from something a diet avoids stays Can't confirm.

## Brand and product rules

- **Scope**, from most specific to least: product (barcode), product line, brand, manufacturer. Each rule also has a market (US).
- **Fact:** ingredient X in this scope comes from source category Y.
- Each rule stores its **evidence**, who verified it, when, and the **fingerprint of the label text** it was checked against.
- **A rule can cover one spot**, like the enzymes in the cheese rather than every enzyme on the label.
- **How it applies:** it replaces the ingredient's "may come from" list for that product. What the ingredient always contains still counts, and the shopper's own overrides still win.
- **A qualifier printed on the label still counts** (principle 6, decided 2026-11-23 after a review by Codex). When one narrowed where the ingredient can come from ("soy lecithin", "enzymes (animal)"), the rule keeps only the sources the label allows: "vegetable glycerin" (plant or synthetic) with a rule that says synthetic or slaughter is synthetic. When the rule names none of them, the label and the rule disagree, and all their sources count: "animal lecithin" (egg) with a rule that says plant is Can't confirm for vegans, not Yes, and it's No only when the diet excludes every one. The allergen statement doesn't settle such a conflict either: "soy lecithin" with a rule that says egg stays Can't confirm, even when "Contains:" doesn't list egg. If equally specific rules count and the label disagrees with any of them, all of them count. The reasons give the label's words whenever they narrowed a rule or disagree with it (`labelQualifiers`), and mark a disagreement (`ruleDisagrees`), so the app can say what the label says. In 4,901 real lists, mostly the USDA sample, 32% have such a qualifier, mostly "soy lecithin" and "modified corn starch".
- **When the maker uses several sources** (step 5.7, decided 2026-12-16), and won't say which product has which, a rule says so with `usesAll`: the maker uses every one of its sources. It's a fact like any other, and the engine makes it No for a diet that excludes one of them (`sourceVerdict`), since asking again won't settle it. See "When the maker uses several sources" in [diet-definitions.md](diet-definitions.md).
  - Without it, a rule's sources are those nobody ruled out, and the ingredient can stay Can't confirm. The 73 rules for a drink brand's natural flavors are like that, so this had to be a fact of its own. It's left out rather than false, so older rules, releases and approval keys didn't change.
  - It takes at least two different sources and a statement from the maker (`validateRules`, `checkApproval`, and a check on `rules` and `brand_rules`). It can name every source the database lists, which an ordinary rule can't.
  - A qualifier on the label that narrows it still counts, and so does the allergen statement. Where equally specific rules count, or the label disagrees, it holds only when every rule says it and the label doesn't disagree.
  - Two rules for a spot with the same sources disagree when only one of them says it (`saysTheSame`).
  - The AI pre-check never drafts one: only the owner says it.
  - A phone on a build from before it ignores it, and shows Can't confirm. So the release format is still 1.
- **The most specific rule wins:** product, then product line, brand and manufacturer. Within a scope, a rule for one spot beats a general one. If equally specific rules disagree, they all count, so the ingredient stays Can't confirm until an admin settles it.
- **Recipe changes:** a rule lists the labels it was checked against. When one of those products' label text changes, the rule stops applying to that product, and the ingredient goes back to what the label and the database say, usually Can't confirm, until someone checks again.
- **A stale rule still holds its place** (decided 2026-11-23). Where it applied, a broader or equally specific rule doesn't take over unless it was checked against the new text itself: before the change the stale rule overruled it, and the change may be the very one it was about. So when a product rule for the enzymes goes stale, a brand rule for enzymes doesn't settle them on the changed list. It holds only its own spot: a stale rule for the enzymes in the cheese leaves the brand rule to cover enzymes elsewhere on the list. A more specific rule still counts, and a broader rule still covers the products in its scope that it wasn't checked against, where nothing more specific went stale. A composite food with a full list of what's in it is settled by that list once its rule goes stale, as with no rule. The reasons name the stale rules for each spot (`staleRules`).
- **The fingerprint** (`labelFingerprint`, version 2 since step 4.8f) hashes the text with only its spacing tidied (`tidySpacing`: every run of spaces, tabs and line breaks becomes one space, none at the ends). The parser reads that same tidied text, so two lists that tidy the same parse the same, and the fingerprint changes whenever the tidied text does (barring a hash collision). So anything the parser could read differently makes a new label: a period, colon, slash, footnote mark, capitals or the "Ingredients:" heading. It starts with its version ("v2:"), so a fingerprint from version 1, which ignored case and most punctuation, never matches. In 4,901 real lists, edits version 1 couldn't see changed a verdict in 29 lists for periods, 31 for colons, 17 for footnote marks, 5 for "/" and 2 for capitals; its tolerance made only 11 more of 308 pairs of reads of the same label photo match. It's a compact hash (two 32-bit FNV-1a), not a cryptographic one, and fingerprints are only ever compared for one product. The phone works it out from the text it judges, and the imports and the `read-label` function store it with each list. `npm run fingerprints:update` gives every stored list and photo candidate the current version, from its own text, without changing any dates (a candidate without text is left as it is and reported), and does the same for rule labels and claims, from the list each was recorded for; a rule's label, or the list a claim was about (`submissions.label_fingerprint`), moves only when that list is known (none of the product's stored lists has changed since the check or the claim, and those with its version 1 fingerprint, for a claim from the source and date it recorded, read the same); otherwise it keeps its old fingerprint, which never matches: the rule is checked again, and the claim is listed for its reviewer. Two label photos show the same list when their text tidies the same: `label_text_key` in the database tidies exactly as `tidySpacing` does.
- **Where they live:** the rules engine takes rules as input (`packages/engine/src/rules`). They're stored in the `rules` table, with the labels each was checked against in `rule_labels`.
- **Brand rules with a list of products** (steps 5.6a to 5.6d built their tables, matching, functions and page; the rest is planned) put a maker's statement about a whole brand over the product rules it covers, each checked against its own list. They don't use the `brand` scope: see "Brand rules with a list of products".
- **Evidence strength**, from strongest: a dated, product-specific statement from the manufacturer; a recognized certification; a qualifier printed on the label; community reports (shown but never used in a verdict). Some labels look like proof but aren't, for example kosher pareve. See [diet-definitions.md](diet-definitions.md).

## Publishing the ingredient database

The engine runs on the phone, so the app needs the ingredient database and the verified rules on the phone too, offline included (step 3.7).

**What a release is.** The engine's `buildRelease` (`packages/engine/src/release`) packages three things:

- the knowledge base from `packages/engine/data`: categories, diets with their settings and presets, ingredients with their spellings, qualifiers and descriptors
- the active rules, with the labels each was checked against
- a version: a fingerprint of the content, so the same content always gets the same version, and any change gets a new one

The whole thing is about 120 KB.

**How the app uses it** (step 4.8b, `apps/mobile/src/knowledge/`):

1. The app ships with a copy built from the same JSON, with no rules, so it works from the first launch.
2. It calls `knowledge_base_update(have, supported_format)` with the version it has and the release format it reads: at launch, when it comes back to the front if the last answer is more than 5 minutes old, and every 30 minutes while it stays open. A failed call is tried again at the next of those.
3. The answer says whether the newest release in that format has changed, and includes the release only when it has.
4. The engine's `readRelease` checks a downloaded release before the app swaps it in: the format, the validators (which also check each rule's evidence date and labels), and that the content matches its version. The app also checks that it's the version the answer names. A release it refuses is logged, and it keeps what it has.
5. A new release is used at once and saved on the phone (AsyncStorage). If saving fails, the next check downloads it again. At launch the saved copy is checked again with `readRelease`, before the splash screen hides; a damaged copy, or one in a format an updated app no longer reads, is dropped for the shipped copy until the next download.
6. The shopper's diet choices are always read against the database in use, so when a release arrives no screen sees settings or overrides it doesn't have (the engine refuses them). The saved choices stay the source of truth: what a release lacks, such as an override for an ingredient it dropped, stays saved and counts again with a release that has it.
7. Without a signal, the app keeps using what it has, including a rule retired since, until it next reaches the backend.
8. `RELEASE_FORMAT` goes up only when the shape changes in a way older apps can't read. Older apps then keep getting the newest release in their own format.

**Which copy wins.** The download, whenever the phone has one, since it's the newest release published: the version is a fingerprint of the content, so it can't say which of two copies is newer. Publish after merging changes to the ingredient data: until then, a phone that has downloaded keeps the published data, even after an app update that ships newer data. Development builds are the exception, so unpublished data can be tried in Expo Go: when the data the app was built with differs from the download, they judge with the built-in data and no rules, and say so in the log. The rules don't come along, because they were checked against the published data, and an id can mean something else in the changed one.

**Without a download** (a new install that hasn't reached the backend yet, or a damaged saved copy) the app judges with no rules. That's the engine's verdict without checked facts, as before step 4.8b: a rule that made something stricter doesn't count until the next download.

**Publishing:** `npm run kb:publish` does it all in one transaction:

1. It checks the JSON with the engine's validator.
2. It loads the JSON into the ingredient database tables, removing what the JSON no longer has. An ingredient a rule uses can't be removed.
3. It reads the active rules and checks them against the JSON.
4. It stores a new release in `knowledge_base_releases`, unless the newest one already has that version, and keeps the 20 newest.

Run it after merging changes to the ingredient data. `-- --dry-run` shows what it would change. In CI, `scripts/check-knowledge-base.ts` publishes to a local Supabase and downloads the release as a shopper would. It checks that publishing again changes nothing, and that a newly approved rule makes the app hear the release changed.

**Publishing rules alone.** The owner can send phones the active rules from the admin app, with "Publish to phones" on Brand & product rules. It makes a new release from them and the ingredient database that's published already, so it can't publish ingredient data that's only in the code.

1. The page lists each rule that phones would gain, lose or have otherwise, with what's different, and sends the release it's looking at and the version the engine gives the new one (`nextRelease`).
2. The `admin-review` function reads the newest release and every active rule itself, builds the new release, and checks it with `readRelease`, as a phone would. Another release or another version than the page's is refused (409), so nothing is published that wasn't on screen.
3. `publish_rules` takes the lock that `kb:publish` and the admin app's rule changes take, and refuses if the newest release, or any active rule or label, isn't what the engine checked. It puts the release together in the database, from the newest one and its own active rules (`release_rules`): only the version comes from outside, and phones check it against the content. It keeps the 20 newest, and logs which rules it added, changed and removed.
4. The same request sent again answers the same. Its release is always later than the one it's based on, so it's the newest, whatever the clock says.

The service role can't write `knowledge_base_releases` any more: only these two ways can.

## Corrections and review

1. **The user submits** a claim, which products it covers, and evidence (a screenshot, photo, link, or note).
2. **AI pre-check** (step 5.3). Claude reads the evidence. The rules engine works out whether it supports the claim, the narrowest rule it does support, that rule's conflicts with existing rules, and whether it makes verdicts **stricter** or **safer**.
3. **An admin decides:** approve, edit, reject, or ask for more information.
   - Stricter changes get lighter review.
   - Safer changes need real evidence.
4. **On approval,** the rule is active, and it reaches phones with the next published release. No verdict is stored, so every product it affects is judged with it from then on, recent scans included.
5. **"Ask the brand":** the app drafts an email to the manufacturer, and the reply becomes evidence.

### Suggesting a correction (step 5.2)

**In the app.** "Something look wrong? Suggest a correction" at the foot of a result, and "I know the answer" on a result's ingredient that can come from more than one kind of place, open the form from the mockup (`src/app/correction/[barcode].tsx`, with its logic in `src/correction/`):

- **Which ingredient?** An ingredient on the list that a claim can settle (those with something to check first), or something else about the product. Opened from an ingredient, it's that one.
- **Where does this ingredient come from?** Each place it can come from, in the ingredient database's words for shoppers (`sourceAnswers` in the engine; the owner's choice, 2026-11-24), or "None of these, or I only know part of it", explained in the note. Picking one says what each checked diet would make of the ingredient ("If that's right, this ingredient is: Yes for Vegetarian. No for Vegan."). It's shown only for the answer picked: under every answer, it nudged shoppers to the one they want.
- **An answer claims one category and no other,** so it says what it leaves out: "Plants, but not roots, bulbs, tubers or sprouts" where onion is another answer, "With no fermentation" where microbes are, and "Only" for what can hold several at once, like a sauce. A brand's "plant-based" then doesn't pass for `plant`, "cane sugar" doesn't pass for no bone char, and "no animal rennet" doesn't pass for microbial rennet.
- **A mixture that could hold seven or more things** (flavors, seasoning, sauces, bread) only offers what someone could know: that it's only plants, with what that leaves out on the line under it, or that it has meat or insects in it. Those two mean "contains", not "only", which is safe because every diet always excludes them. The rest goes in the note (the owner's choice, 2026-11-24). A checklist of what it has and doesn't was considered, and waits for what real suggestions say.
- **Which products is this true for?** just this product, "[Brand] products like this one" or everything from the brand. We rarely know a product's line, so the reviewer narrows it.
- **How do you know?** The evidence: a screenshot or photo (from the library, or a new photo), a link, and a note. The photo is shrunk to a 1,600-pixel JPEG, which also leaves out where it was taken, and goes up as an expo-file-system `File`.
- **The note under a claim:** "This could make the product OK to eat, so it needs evidence before it changes anything." or "This makes the verdict stricter, so it's reviewed faster." (the owner's wording, 2026-11-22). After sending, "Sent for review" promises no notification, since there are none yet, and offers a personal override.

**Stricter or safer comes from the rules engine,** never AI: `claimDirection` (`packages/engine/src/judge/sources.ts`) compares the ingredient's verdict with its database list, and with every active rule's sources for it, against its verdict if the claim were a rule, for every combination of each diet's settings. A claim is `safer`, `stricter`, `mixed` (safer with some settings, stricter with others) or `no_change`. Only a claim that can only be stricter goes without evidence: "the enzymes are from slaughter" does, while "the whey is from animal-rennet cheese" needs a note, because a Jain who avoids fermentation-made additives but not rennet whey would get a Yes. `sourceVerdict` in the same file is the one copy of how sources become an ingredient's verdict, which `judgeLabel` uses too. The file has no imports, so the Edge Function imports it from Deno.

**The `submit-correction` Edge Function** stores it, acting for the shopper with the service role:

1. It checks the shopper's token with Supabase Auth before reading the body, caps the body's real size (3.75 MB photo), takes each field once, and checks the photo's bytes as well as its type (JPEG, PNG or WebP): it must start and end like a whole file of that type, so a cut-off upload isn't stored. It doesn't decode the image.
2. A request id from the app makes a repeat answer with the first copy (`stored_submission`), without using the quota again. This comes first, so a retry gets the first answer even if the rules have changed since.
3. For a claim about a source, it reads the ingredient, the diets and every active rule from the published tables (a page at a time, since PostgREST answers at most 1,000 rows at once), and the engine says whether it needs evidence (422 without).
4. It uses one of the shopper's claim checks (`use_ai_quota('check_submission', <request id>)`, 10 an hour and 30 a day, which reads "suggestions"). Every try of the request shares that use, up to ten. That use pays for the suggestion's one AI pre-check too (below), since this is the only moment we have the shopper's session.
5. The photo goes into the private `evidence-photos` bucket at `<shopper>/<request id>/<try>.<type>`, where the try is a random id of its own, and never over a photo already there. Then `store_submission` writes the evidence and the suggestion in one transaction. It takes the product and its current list from `lookup_product`, so the list's fingerprint, source and date are the server's. The app sends the fingerprint of the list it showed, and a suggestion is refused if the product's list has changed since (the app keeps recent scans on the phone), so a claim and its evidence are always about the list the shopper saw. It writes the claim in the database's words, and refuses a claim that isn't stricter without evidence too, or one whose photo isn't in the bucket. When the database refuses it, the function removes the photo this try put there.

**Two tries of the same suggestion** can run at the same moment: the app sends it again when the answer doesn't come back, and the first try may still be running. The database settles it, whatever order their calls arrive in (`20261124192000_submission_tries.sql`). Until then, both tries used the quota, and shared one photo, which the try that had uploaded it could remove after the other was stored.

- **The quota** is used once. `use_ai_quota` takes one call at a time per shopper, and a request that has its use in the last day isn't refused or charged again. A use covers ten tries, so one can't pay for uploading photos without end.
- **The suggestion** is stored once. `store_submission` takes one call at a time per request, and answers the later ones with the first (`repeat: true`, and otherwise the same).
- **The photo** is the stored try's own. No other try can touch it, since each has its own path. The answer names the request's photos that no evidence points to: another try's, or one left by a try that died. Nothing will ever point to those once the suggestion is stored, so the function removes them.
- **A lost answer.** When the function never hears back from `store_submission` (the connection breaks, or a gateway answers instead), the suggestion may be stored all the same. It calls once more, which usually finds out. Unless that answers with the stored suggestion, the photo stays, even if the second call is refused: the first may be late, and stored after it. The app's next try clears up.
- **What's left:** losing evidence is worse than keeping a photo too many, so a photo can stay in the private bucket with nothing pointing to it. That takes a try that died between uploading and storing, an upload that finished after its try gave up on it, or a lost answer, and a shopper who never sends that suggestion again.

`race.test.ts` runs two tries in every order their calls can arrive, with each way a try can fail, and `scripts/check-corrections.ts` runs the worst orders against a local Supabase.

`scripts/check-corrections.ts` runs the handler against a local Supabase in CI. Deploy with `npx supabase functions deploy submit-correction --use-api`. The pre-check needs the `ANTHROPIC_API_KEY` secret that `read-label` uses; without it, suggestions are stored without one.

### The AI pre-check (step 5.3)

For the reviewer, and nobody else: it never changes a verdict, a rule or a suggestion's status.

**Where it runs.** Inside `submit-correction`, in the background (`EdgeRuntime.waitUntil`), right after the suggestion is stored and answered. The shopper never waits for Claude or sees it fail, and a Claude outage can't lose a suggestion. The shopper's one quota use, spent in the same request, pays for it. There's no second `ai_limits` row: it could store a suggestion and then refuse its check. A separate function would need a way to be called without a shopper's session.

- `claim_submission_check` hands a suggestion to one run at a time: only a pending one that isn't checked, hasn't been taken in the last five minutes, and has had fewer than two runs. So a repeat of the same request tries again if the first run died, and can't run Claude over and over.
- `store_submission_check` stores the result in `submissions.ai_check` (version 3 of `PreCheck` in `_shared/pre-check.ts`, which records its places; version 1's facts don't say how much of the ingredient they're about, below), or the reason it failed in `ai_check_error`, and only from the latest run. A suggestion that couldn't be checked stays in the queue without a check.
- Shoppers can't read any of it, even for their own suggestions, since it would show what gets past it.

**AI reads.** `_shared/evidence-reading.ts` has the frozen prompt and output format. Claude gets the product, its current list, the *places* on it, the claim in the database's words, and the evidence: the photo, the note, and the link, which Anthropic's web fetch tool opens, so our function never opens a shopper's link. The tool may open one page of that link's site, and only the link itself counts as opened. It answers with a short summary, what kind of evidence it is, who it's from and its date, which products it covers, and the facts: for each place the evidence says something about, the sources it names and whether the ingredient comes from them *only*, *includes* something from them, or has them *ruled out*, where it says so (photo, page or note), and its exact words. All of that is Claude's reading, and a screenshot can be forged, so the checks say "looks like".

- **Places** (`labelPlaces` in `packages/engine/src/review`) are the engine's: each ingredient on the list that can come from more than one kind of place, once for each time it's printed, with what it's inside. "Cheese (milk, cultures, salt, enzymes), whey" has the enzymes in the cheese and the whey. The cheese isn't offered, because its own list settles it, unless the claim is about the cheese. Claude points at a place by its number and picks from that place's sources, so it can't invent either.
- **Haiku 5.5 first, then Sonnet 5.5** when the call fails, or the answer names a place or source that isn't offered, or quotes words that aren't in one piece in the note or on the page it says they're from. If Sonnet's answer doesn't hold up either, there's no check, and the reason is kept without the evidence's words.
- **Evidence can try to steer the reading.** Everything from outside is escaped inside its own tags, and Claude copies any words that say what to report or approve into a field of its own. If there are any, no rule is drafted.
- Without evidence, Claude isn't called.

**Rules decide** (`reviewSuggestion`, pure and tested, so the admin app can run it again when the rules or the list have changed):

- **Only the photo and the page show a fact.** The shopper's note is their word, so a fact only the note gives supports nothing, even beside a real reply from the maker.
- **Words about one ingredient say nothing about another.** In testing, Haiku sometimes took "the cheese is made with microbial enzymes" for a fact about the whey, the mistake in the mockup's example. So a fact is left out, and the check says so, when its words name other ingredients on the list (as the database spells them) but not this one or a food it's in.
- **"It includes X" isn't "it comes only from X".** A rule replaces the whole "may come from" list, so a rule "dairy" from "the sauce contains milk" would drop the meat, egg and onion a sauce can also have, and give a wrong Yes. Version 1 asked Claude for "just that one" source in that case, and drafted exactly that rule. Now:
  - A fact that says what's in an ingredient never supports a claim about all of it in full, and never drafts a rule that drops its other sources (with one exception, below). Something in it that isn't the claim's source contradicts the claim. A source it rules out is taken off the list by the engine, and the rule keeps every other one. Evidence that says different things about one ingredient settles nothing, and leaves the claim unclear.
  - For an ingredient that can hold several sources at once (`mixture` or `composite`), the engine doesn't take Claude's word for "only". Words that say what it contains, includes or is made with, what its allergens are, where a part of it comes from ("the enzymes in our dough conditioner") or that other things are in it too only ever say what's in it, unless they say "only" or the like. A cheese's rennet or enzymes are all its sources are about, so "made with microbial rennet" does settle it. In testing, Haiku took some answers about a dough conditioner's enzymes, and one about a sauce's only allergen, for all of it.
  - For any ingredient, a source is only ruled out by words that rule something out, and a question or "may contain" says nothing for sure. These are word checks, so they only catch what they know; they can only leave more open.
  - Each such fact is a line for the reviewer, with the diets that never allow what's in it: "…says the natural flavors include meat, fish & slaughter by-products but leaves the rest open, so no rule is drafted from it. If it’s true, that’s a No for Vegetarian, Vegan, and Jain, whatever the rest is." A rule can't say that yet.
  - The one exception is a claim that a mixture has something in it, not that there's nothing else (`answerMeansContained`): the form's short answers "It has meat… in it" and "It has shellac, carmine… in it", for eight mixtures. Evidence that says so supports it in full, and drafts a rule that names only that (the owner's choice, 2026-11-24). The owner still approves every rule. The rule leaves out what else may be in there, which is safe because every diet always excludes both (checked each time), so it can only be stricter: No for every diet. A shopper's own "allow" on the ingredient still overrides it. The engine can also allow a whole category, which the app doesn't offer; such a shopper would get a Yes from the rule whatever else is in there, so offering it means checking these rules. Its Fact reads "Includes", though the rule is stored as any other. Adding a diet that allows either means checking those rules again. Other things in the mixture don't contradict the claim.
  - A version 1 check's fact about such an ingredient could be either, so it settles nothing when the review is run again.
- **Whether it supports the claim** comes from the facts, never from Claude's opinion: the claimed source and no other, at every place the ingredient is printed, in evidence that's about this product. Only "something else", which names no source, uses Claude's answer.
- **The narrowest rule.** Always for this product alone, limited to the food the ingredient is in when that's where the evidence puts it, and checked against the current list. A check says when the evidence covers more or less than the shopper asked. A rule is drafted only when the evidence says the same about every place it would reach: one about the cheddar's enzymes would also cover the romano's, so it isn't drafted.
- **No rule is drafted** from the shopper's word alone, from evidence about another product or that doesn't say which, or when the list has changed since the suggestion was sent. Words printed on the package that our list doesn't have suggest updating the list instead, and words the engine already reads need no rule.
- **Stricter or safer** is `claimDirection`, as for the claim. A rule that could make a verdict less strict gets a warning to open the evidence and confirm who it's from.
- **Conflicts** come from judging the product with and without the rule (`ruleImpact`), so the judge itself says which active rules it would tie with, take over from, or lose to, which ones are stale, and whether the label's own words disagree. Any rule for exactly the same spot that says otherwise counts too, since publishing refuses both. The same comparison gives each diet preset's verdict before and after.
- **The checks' sentences** are fixed templates filled from the database's names. The only text of Claude's is the summary and the evidence's own words, in quotes.

**The test** (`npm run precheck:test`) runs 26 made-up suggestions in `data/pre-check-test` with Claude's real answers, starting with the mockup's whey example. On 2026-11-24, with prompt version 2, 125 of 130 (each case five times, Haiku first) came out as they should, the whey example all five times, and no rule was drafted that shouldn't be. Four of the five misses were about the shopper's note, and one read nothing; none drafted more. Sonnet alone got all 26. Those runs are from before evidence of meat in a mixture supported a claim that it has meat in it, so the recorded natural flavors example still shows no rule; the readings are the same. Version 1 got 81 of 85 on the 17 cases it had. Before the engine left carried-over words out, one run in three of the whey example, in one set of runs, drafted a rule for the whey. A check costs about $0.001 with Haiku, and about $0.01 more when Sonnet is needed.

## The admin app (step 5.4)

A web page for the owner alone, in `apps/admin` (React and Vite). It shows the review queue from the mockup, the rules, the ingredients our database doesn't have, and what changed on labels. A rule changes verdicts on phones only once it's published, which the page says is due, and does when the owner presses "Publish to phones" (see "Publishing the ingredient database").

**Who can use it.** The owner's choices (2026-11-24): an email and password for now, without an authenticator app, and GitHub Codespaces rather than their PC.

- The owner makes their account in the Supabase dashboard, and adds it to the `admins` table in the SQL editor. `admins` is keyed by user id, and nothing else can write it, the service role included, so nobody becomes an admin by signing up.
- `is_admin()` is the one check: the session says it isn't anonymous, the account isn't either, and it's in `admins`. Taking the row away stops an open session at once.
- Every admin function in the database checks it first, whatever the page does. They are functions rather than policies because shoppers share the `authenticated` role: a grant on the pre-check for the owner would be one for shoppers too.
- The page holds only the publishable key and the owner's session, kept for the one browser tab. It refuses to build with a secret key. Its content security policy allows its own scripts, styles and fonts, and requests to Supabase.
- It works with a password alone because that's what was chosen. Asking for a code later means one condition in `is_admin()` (`aal2`) and a sign-in step.

**Where it runs.** `.devcontainer` sets up a Codespace that builds the page and serves it on port 5190, which stays private: only the GitHub account that opened the Codespace can load it. `npm run admin` does the same on a computer. The page is a static build, so it can be hosted later; the `admin-review` function then needs that address added (`ORIGIN` in its handler).

**What the owner's session can do by itself:** read through `admin_queue`, `admin_submission`, `admin_rules`, `admin_label_changes`, `admin_lists`, `admin_brand_products`, `admin_reviewed_words` and, for brand rules, `admin_brand_names`, `admin_brand_rules`, `admin_brand_rule_members`, `admin_brand_rule_products`, `admin_brand_rule_drafts` and `admin_brand_rule_news`; see the private evidence and label photos (a policy on storage, for those two buckets); reject, ask for more information, or close a suggestion without a rule (`admin_decide`); mark a list shoppers' photos changed as seen (`admin_mark_list_change_seen`, logged the first time only); undo a decision, which retires the rules it made (`admin_reopen`); retire a rule (`admin_retire_rule`); publish a waiting label photo, beside the list it was shown next to, or turn it down (`admin_publish_label`, `admin_dismiss_label`); mark a word we don't have reviewed, or put it back (`admin_review_word`, `admin_unreview_word`).

**What makes a rule count goes through the `admin-review` Edge Function,** with the service role, because the rules engine checks it first. Nothing the page sends is taken on trust:

1. The caller is checked with Supabase Auth and with `is_admin()` as them.
2. The function reads the suggestion, the product's current list, the active rules and the published ingredient database itself, and runs `checkApproval` (`packages/engine/src/review/approval.ts`, which the page runs too, to show problems as the owner types). A rule is for this product alone, checked against its current list. It's refused when:
   - its ingredient isn't where it says on the list, or a source isn't one the database lists for it, or it names all of them
   - the label's own words contradict it, or it changes no verdict
   - there's an active rule for exactly that spot
   - the evidence has no kind, or no date, or one in the future
   - it could make a verdict less strict (`claimDirection`), and rests on a shopper's word alone
   - the list has changed since the suggestion was sent, and the owner adds nothing of their own about the new one
3. **No AI's reading counts here.** Whether the evidence says it is the owner's to judge, so each rule is put in one statement: where the ingredient comes from, what that leaves out, and every place on the list it counts for ("The enzymes in the cheese come only from …. Not from …. On the list: …"). A mixture's says that nothing else is in it, or, for what every diet always excludes, that the rest doesn't matter. With more than one source ticked, the owner also picks whether it could be any of them, or the maker uses them all and won't say which (step 5.7), and the statement says what that makes of it. The owner ticks each one, and the function compares the ticks word for word. One that could make a verdict less strict needs a second tick, that they opened the evidence and it's from who it says.
4. The page sends what was on screen (`approvalKey`: the list, the release, the rules, the statements, the evidence, and every verdict before and after). If the engine doesn't get exactly the same now, the function answers 409, and the page loads it all again.
5. `approve_submission` writes the rule, its label and its evidence, and decides the suggestion, in one transaction. It holds one lock for all rule changes (`kb:publish` takes it too) and the product's label lock, and refuses if the list, the release, the evidence, or any active rule for an ingredient on the list has changed since the engine read them, or the evidence photo is gone. It reads the list once, so a rule keeps the fingerprint of the very list it was judged with: if an import commits another at that moment, the rule is stale rather than wrong. A unique index allows one active rule for each spot. Sending the same request again answers the first result.

Nothing else writes rules with the service role: its rights to write `rules` and `rule_labels`, and to run `approve_label_read`, are taken away, so no other function can make a rule count by mistake. It can still call `approve_submission`, `add_rule` or `publish_rules` with the owner's id, so a leaked service key could forge one, as it could anything else.

**A rule without a suggestion** (step 5.1). Under "Brand & product rules", the owner finds a product by its barcode (`lookup_product`) or its name (`search_products`), as the app does, sees its current list, and writes rules for it in the same editor, on evidence of their own: a link, a note, or both, with its kind and date. A name search never picks a product by itself, and the page shows what tells look-alikes apart: the size, the barcode as printed, the package's claims, and where the list is from. It also shows the rules the product has, and links to any suggestion about it that's waiting, which is approved in the queue instead.

- The `admin-review` function's `add_rule` action goes through the same `checkApproval`, key and ticks as an approval, with no shopper's evidence to fall back on. Its key also has the barcode, so a tick for one product can't count for another with the same list.
- `add_rule` in the database stores them, with `store_rules`, which `approve_submission` uses too, so both have the same locks, checks and refusals. Nothing but those two may run `store_rules`. It settles no suggestion, so the rule's `submission_id` is empty; it's followed back through its evidence and its line in the log, which lists every rule the request made (`details.rule_ids`).
- A request sent again answers the first result, but only with the same product, rules, evidence and note. If the owner changed something after an answer was lost, it's refused as stored already, and the page looks the product up again, with the rules it has now.

**The same evidence for more products.** A maker's statement is often about every size and flavor, and a rule is about one barcode, so an active product rule has "Use it for more products". The page lists the brand's other products that have the rule's ingredient in the same place (`admin_brand_products`, from our data and Open Food Facts), and runs `checkApproval` with the same sources and evidence on each one's own list: what its answers would become, or why the engine refuses, or that it has a rule already. The owner ticks those the evidence is about. Its text stays in view, for exceptions it names.

- One confirmation covers exactly the products ticked, all listed there whatever the filter shows, under the statement each is stored with. A change to the selection, or to anything behind it, takes it back.
- Each product then gets a rule of its own through `add_rule`, one after another: the function and the database check every one separately, as if it were written by hand, so a list that changed meanwhile is refused, said, and loaded again. A lost answer, or leaving the page, stops the run, and the rest can be stored again without storing one twice.
- Not for evidence about one package (wording printed on the label), a shopper's word, a rule whose only evidence is a photo, or one whose own list has changed, until it's checked again.
- It isn't a rule for the brand: products imported later aren't covered until the owner opens it again, and a product whose list changes stops counting by itself, as any product rule does. For what a maker says about the whole brand, the page points to writing a brand rule instead (below), which keeps its list of products.

**A rule checked again** (`recheck_rule`, for a rule whose product's list changed) goes through the same checks against the new list, and needs new evidence: the old is about the old recipe. Only a rule for one product: a broader one's evidence is about more than the product whose list changed. The list a rule was checked against is kept with its label (`rule_labels.list_text`), so the owner sees both.

**Check again.** `claim_submission_recheck` and `store_submission_recheck` run the pre-check again for a suggestion that's still open, whatever version its check is, or if it has none. The check it has stays until the new one is stored, so a Claude outage can't lose it. It uses a quota of the owner's own (`use_ai_quota('check_again')`, 20 an hour and 100 a day). The shopper's functions from step 5.3 are unchanged.

**A stored check, today.** The page runs `reviewSuggestion` again with the stored reading and today's list, rules and release, and says whether that still says the same. A reading points at places by number, and a changed list or ingredient database can give a number to something else, so a reading only counts for the same list, with the same places; since version 3 a check records its places, and an older one only counts for the same release too (`readingFits`). Otherwise the page shows what was stored, and says so.

**New and changed lists** (step 6.1b). Label changes lists every confirmed label photo that would change a product's list, or be its first, and nobody else sees one until the owner publishes it: the photo, its list beside the one shoppers see now, with the words that differ, and how many rules it would leave to check again. Publishing one settles the other waiting photos of the same list, so each list is looked at once. Turning one down leaves the others waiting. Lists that two shoppers' photos published by themselves, before 2026-12-17 (`label_list_changes`), show above them while there are any. There's no email or push yet, and no way here to take a published list back.

**Ingredients we don't have.** The page runs the engine over the label photos read for a product and the lists of products with suggestions (`admin_lists`), and lists the words it doesn't recognize. The owner can mark one reviewed, with a note: `reviewed_words` keeps that by the matcher's spelling of the word, which takes it off the queue and changes no verdict. It stays on the Ingredients page until the published ingredient database has it, or no list the page looks through does. The page can't add an ingredient: the JSON stays the source of truth.

**The log.** `admin_actions` records who did what and when, in the same transaction, with what's needed to see later why: the rules, the statements confirmed, the list's text and source, the engine's direction and effects, and the release and rules it judged with. Of the rules, those for the product's own scopes are kept in full (`details.rules_seen.covering`, the only ones that can change its verdicts, with the stale among them named), and of the others how many there were and where they say each ingredient comes from, which is all the check reads from them; `checked.rules_state` fingerprints them all. Rows logged before this change copied every active rule for the list's ingredients instead (`details.active_rules`), which grew with every rule made. Nothing can change or delete a row. A rule points to its evidence, and to its suggestion if it came from one.

**What shoppers can read:** their suggestion's status and `decision_notes`, through the API; the app doesn't show them yet, and the page tells the owner so. Notes on approvals, retirements and label photos are only in the log.

**Not here:** evidence photos of the owner's own, changing a rule (retire it and write another), rules for a brand or a product line (nothing has their ids yet; brand rules with a list of products do that instead, below), AI-drafted ingredient entries, replacing a list from an evidence photo, and the mockup's Products section, which has no screen in it.

## Brand rules with a list of products (steps 5.6a to 5.6g)

When a maker says something about all of a brand's products ("all US Pringles flavors: the mono- and diglycerides come only from plants"), the owner writes it once, as a brand rule, and approves the products it covers. The owner decided this on 2026-11-25, after storing 490 product rules for 10 brands with "Use it for more products" in one day, rather than a live brand rule for everything with the brand's name. Step 5.6a built the tables and the engine's matching (2026-12-14), step 5.6b the functions that store, retire and check members (2026-12-15), step 5.6d the page that writes one (2026-12-16), and step 5.6e its new and changed products in the review queue (2026-12-17), with the differences in the "As built" parts below; the rest is planned.

**What a brand rule is.**

- A brand (the brand names and makers it takes in, as the sources print them), a market (US), an ingredient and the spot it's about, where it comes from, one piece of evidence, and the exceptions the maker names: a product, or words in its name ("Maker's Reserve").
- **Its members** are the products it covers. Each was approved by the owner, or is another size of one that was (below), and each was checked against its own list.
- **Only a maker's statement, a certification, or what a company representative said** can make one (decided 2026-11-25): evidence of kind `manufacturer_statement` (a representative's answer is one, with who said it in the note, as in the Pringles rule today) or `certification`. Not a shopper's word, and not wording printed on one package.
- **Not the engine's `brand` scope.** A rule with scope `brand` covers every product with that brand's id, including those nobody checked, which isn't what the owner wants. A brand rule covers only its members, and the engine never sees it as a brand rule at all (below).

**The data model: product rules grouped under a brand rule.**

- `brand_rules`: the brand's name as shown, the brand names it takes in (`brand_texts`, in lower case) and the makers (`brand_owners`, as USDA prints them, in lower case), market, ingredient, `within`, sources, its evidence row with its kind and date (a check allows only the two kinds above), status (active or retired), and who approved it and when.
- **Each member is an ordinary active product rule** (`rules`, scope `product`) with its own label in `rule_labels` (the fingerprint and text of the list it was checked against). It points at its brand rule (`rules.brand_rule_id`) and the brand rule's evidence row, and says how it joined (`added_by`: `approved`, `automatic` or `folded`). `store_rules` stores it, given the brand rule, as it stores every product rule. `store_rules` takes no locks itself: its callers, the brand rule's functions as `add_rule` today, take the rules lock and each product's label lock, and check as they commit that the brand rule is active, the product is still taken in, and its list, the release and the active rules are what the engine checked (a batch compares the rules as they were before it, without its own).
- **A spot has one rule.** A product can be a member of only one brand rule for a spot, and not beside a product rule for it (`rules_one_active_per_spot`). Where one is in the way, the page says which, and the owner can retire it to let the other in.
- `brand_rule_exceptions`: a barcode, or words a product's name must not have, each from the maker's evidence or the owner's own: a look-alike ("not this brand's"), or a product the owner left out (not ticked, or "Not this one"). Each has a note.
- `brand_rule_seen`: the products a brand rule looked at and didn't take in because the ingredient isn't at its spot or the engine refuses it, with the fingerprint of the list it looked at. One comes back when its list or the ingredient database changes. A product with another rule for the spot isn't recorded: that's worked out each time, so it comes back when that rule is retired.
- Each of them enables row-level security, and only the `admin_*` functions and `admin-review` read or write them. Shoppers don't need them: phones get the product rules.

Why product rules under a parent, rather than a rule with a table of members that publishing expands into product entries:

- **Everything that reads rules keeps working**: the engine, `release_rules`, the app, one active rule per spot (`rules_one_active_per_spot`, so a member can't double a product rule written by hand; a unique index can't span two tables), `rules_to_recheck`, `recheck_rule`, the checks `publish_rules` makes, and the log's `rules_seen`. Phones still get one entry per product, so there's no new release format and no app update.
- **Folding today's rules in only sets `brand_rule_id`** on them. No rule's id, label or content changes, so the release's version stays the same, which shows that folding changed nothing on phones. With a members table, folding would retire 515 rules and publish them again under new ids.
- **It costs more space:** about 1.5 KB per member against about 0.5 KB in a members table, so about 5 MB more at 5,000 covered products (see "Space and release size").

**The engine.** Judging doesn't change: members are product rules, so a brand rule covers only its checked members by construction, and today's `brand` scope stays as it is, unused. New pure functions in `packages/engine/src/rules/brand.ts`, which the admin page and `admin-review` both run:

- **`brandTakesIn`**: the product's brand is one of the brand rule's names, exactly, after lower case and trimming. That's USDA's brand, or Open Food Facts' only when we have none, each of its comma-separated brands on its own, as `admin_brand_products` reads them; its maker, where USDA names one, is one of the brand rule's makers; its market is the brand rule's; its barcode isn't one that stores reuse (a UPC starting with 2 or 4, or an EAN starting with 20 to 29: 11 of the 10 brands' 1,681 USDA products, all of them cheeses, none covered); and it isn't an exception (its barcode, or every word of an exception in its name).
- **`sameProduct`**: whether a product is another size of a member (below).
- Writing a brand rule, the engine refuses any other kind of evidence, and runs `checkApproval` on each product's own list with the brand rule's sources and evidence, as "Use it for more products" does: what each answer becomes, why it refuses, or that the product has a rule for that spot already.
- **Rule 6 is unchanged.** A member's label is its own list's fingerprint. When that list changes, its product rule stops counting on phones at once, because the phone works out the fingerprint from the text it judges, and it holds its place as any stale rule does. The brand rule's other members aren't touched.

**Brand ids aren't needed.** `brands` stays empty and products keep no `brand_id`. The owner approves every member that isn't another size of one they approved, so matching by brand name, with the barcode checks above, is enough, as long as the owner picks the names. The names are messy: "Tillamook Country Smoker" (31 products, jerky) isn't Tillamook, "Thomas Farms" isn't Thomas', and "Silk Road" isn't Silk, while "Cabot Creamery" is Cabot, and Open Food Facts' "BelGioioso, Mauro & Gianni" names two brands. Even an exact name can be another maker's: USDA has Skippy jars from Unilever Bestfoods, while the 35 covered ones, and the 2023 certification their rule rests on, are Hormel's. So writing a brand rule starts from the names in our data that contain the brand's, and the makers USDA gives for them, each with how many products it has, and the owner ticks the ones that are it. Brand ids would only be needed for a rule that covers products nobody looked at.

**An identical list isn't always another size** (found while planning; the owner decided on 2026-12-14 that automatic coverage needs more than the list).

- The 515 covered products have 277 different lists. 238 of them share their list with another covered product, but only 48 share its name too: most identical lists are different products with the same short list.
- 41 products of the 10 brands that the owner didn't tick have the same list as one they did. BelGioioso's Asiago and Sharp Provolone have the list of its covered Vegetarian Parmesan, but aren't on BelGioioso's list of vegetarian cheeses. 19 Sargento cheeses (Swiss, mozzarella, cheddar) have the list of its Asiago and Sharp Provolone, whose enzymes the rule says are from slaughter. Covering them automatically would give the BelGioioso ones a wrong Yes, and the Sargento ones a wrong No.
- **So automatic coverage also needs the same name**, compared as words without the brand's, sizes ("16 oz", "12 count"), punctuation or repeats, so "Peanut Butter Spread, Creamy, Creamy" is "Creamy Peanut Butter Spread". It also needs the same maker and the same company prefix in the barcode, which a maker's sizes share. Of the 35 of the 41 with a USDA name, only some Skippy jars and one Tillamook cheddar have the same name too, and none would be covered: USDA says Unilever Bestfoods made those jars (prefix 048001, where the covered jars are Hormel's 037600), and the cheddar has a store barcode. Everything else goes to the queue, where one click covers many.

**Covered automatically: another size of a member** (decided 2026-11-25, and the checks after the list's on 2026-12-14). A product the brand rule takes in is covered without a click only when:

- the owner turned automatic coverage on for this brand rule, which is logged. It's off until they do, and the page doesn't suggest it where the evidence lists the products it's about rather than its exceptions.
- its current list is exactly a member's: the same fingerprint, and the same text
- it's another size of that member (`sameProduct`): the same name as words, with at least one word besides the brand's; the same maker, which USDA must name for both; and the same first eight digits of the 14-digit barcode, which hold a US maker's company prefix
- that member was approved by the owner or folded in, not covered automatically itself; it's active, and its own list hasn't changed; and no product the owner left out has the same list and name
- the engine passes it, and gives it word for word the statement, direction, confirmations and effects on each diet preset that the owner approved for that member, as its approval in the log records them. Any difference, from a changed ingredient database or another rule, sends it to the queue.
- it has no rule for that spot already, it isn't an exception, and it's in the brand rule's market (`brandTakesIn`)

How it runs:

- **Finding them.** `admin_brand_rule_news()` lists, for each active brand rule, the products its names find (as `admin_brand_products` does, but a page at a time rather than 500 at most) that aren't members, exceptions, or seen with their current list. After an import, those are the new products and the changed lists; otherwise there are few.
- **The admin page runs the engine on them** in the browser, as "Use it for more products" does, and sends the matches to `admin-review` (`cover_matches`) a batch at a time, small enough for an Edge Function's CPU limit and for `admin-review`'s 100,000-character requests. The function checks each again and stores it as a member (`added_by` `automatic`), verified by the owner on the strength of their approval of the member it matched. Those the engine leaves out are recorded as seen.
- **When:** whenever the owner opens the queue or the rules, and always before "Publish to phones" builds a release, so they're in the release it shows. `kb:publish` publishes the rules that are active without covering any, so those wait for the next release. Nothing reaches phones until the owner publishes, so covering them then loses no time, and only `admin-review` makes a rule count, after `checkApproval`, for the owner (CLAUDE.md). Covering them at the end of each import was considered: it would be a second way to make a rule count, outside `admin-review`, for no gain.
- **New products** come from `usda:import` and `off:import`, which end by saying how many brand rules have some, so the owner knows to open the queue. A product first stored from a label photo has no brand of ours, so it's found by its Open Food Facts brand, if it has one. A label photo that changes a member's list stops that member counting at once (rule 6), and puts it on its brand rule's card and in the queue.
- **Logged** in `admin_actions` as `cover_matches`, one row per request: the brand rule and its evidence, and for each product its barcode, its new rule's id, the member it matched and that member's approval in the log, its list's fingerprint, source and date, its statement and effects, and the release and active rules it was judged with (`rules_state`, since a release doesn't have the rules not published yet). The list's text is in the new member's label.

**The queue item** (decided 2026-11-25: in the existing queue, as its own kind of item).

- One card per brand rule with something waiting: "Pringles rule could cover 3 new products", "2 products' lists changed".
- Opening it lists them as "Use it for more products" does: what each answer becomes, why the engine refuses some, and the evidence's text, for the exceptions it names. One confirmation covers the products ticked, under the statements they're stored with. `admin-review` (`add_members`) checks each on its own list and stores it, as below for writing one, so a list that changed meanwhile is refused and loaded again.
- **Not this one** adds an exception, the maker's or the owner's, so it doesn't come back.
- **A changed member** stays active, with the list it was checked against, so it holds its place while it waits, as any stale rule does. One click checks it against its new list with the brand rule's evidence (decided 2026-12-14), or retires it with an exception.
- **No longer taken in:** a member that an import changed so that the brand rule wouldn't take it in now (its brand or maker changed, or its name now has an exception's words) still counts on phones, and waits here for the owner to keep it or retire it. It isn't held back from releases: the barcode and the list it was checked against haven't changed, only what a source says about it.
- **Markets:** every product we import is taken as US (USDA's without a country too, as the import does), so the market check only matters once there are others.
- **A product with another rule for the spot** is shown with that rule, the hand-written one or another brand rule's.
- The label changes page leaves members to their brand rule's card, so a USDA import doesn't list hundreds of them one by one.

**The rules page.**

- One card per brand rule: the brand, ingredient, where it comes from and its evidence, with the evidence's date; how many products are covered (and how many of those automatically), waiting and changed; its exceptions; and its products, on demand.
- **Retire it:** the brand rule and every member, in one transaction, logged once with the members' rule ids (decided 2026-11-25).
- **Retire one member:** its rule, with an exception for its barcode so it doesn't come back.
- **Add an exception:** retires the members it takes out, at once, once the page has shown what their verdicts go back to. That isn't always stricter: for a rule that says "from slaughter", it's kinder. Removing an exception puts the products it kept out back in the queue.
- **Check one member again:** against its current list, as `recheck_rule` does, but with the brand rule's evidence.
- `admin_retire_rule` and `recheck_rule` refuse a member and point to its brand rule's card, so retiring one always adds its exception, and checking one again never swaps its evidence for another. `admin_reopen`, undoing the suggestion a member came from, adds the exception too.
- Retiring a member, like any product rule, lets a broader rule count where it held its place. There are none today, since nothing has a brand id.
- "Publish to phones" groups its changes by brand rule: "Pringles: 3 products more, 1 fewer".
- Product rules that aren't in a brand rule stay as they are.

**Writing one** takes over from "Use it for more products" for evidence about a brand; that button stays for evidence about a few products. The owner starts from the brand's name, or from a product rule whose evidence is about the brand, ticks the brand's names and makers, gives the ingredient, its spot, where it comes from and the evidence, adds the exceptions, and sees every product it would take in, with what each answer becomes, however many pages that takes. Products not ticked are recorded as left out.

- **One approval** stores the brand rule and its members as drafts (status `draft`, which `rules` already allows and `brand_rules` gets too; `store_rules` is told which), a batch at a time. Then `admin-review`, for the owner, makes them all active in one transaction, which checks each again (the approval, the member it matched if any, that it's still taken in, its list, and automatic coverage still on where it's used) and refuses those whose list changed meanwhile (they go to the queue). Imports take no lock, so a list an import commits at that moment makes the new rule stale rather than wrong, as for any rule today. Publishing reads only active rules, so phones never get half of one. A lost answer, or leaving the page, leaves the drafts, and the run carries on where it stopped without storing one twice. Adding members from the queue works the same way.

**Folding today's rules in** (decided 2026-11-25: automatically, with nothing for the owner to enter again).

- On 2026-11-25 there are 515 active rules, all for one product each, for 10 brands, with 11 different pieces of evidence: each rule has its own evidence row, with the same text as the others for its brand. Two of Pringles' differ only by a typo ("by by text", on 1 rule), and fold into one brand rule (decided 2026-12-14). The owner is publishing the 490 made with "Use it for more products" before any of this is built, so phones will have them all.
- **A script the owner runs once:** `npm run brands:fold`, with `-- --dry-run` first, connected as the database owner as `kb:publish` is. It groups the active product rules that have no brand rule by ingredient, spot, sources and evidence (link, note, file, kind and date), with the two Pringles notes as one group, and makes one brand rule for each group. Its brand names and makers are those of its products, as `brandTakesIn` reads them (USDA's brand owner, where there is one), its evidence row is the group's oldest, and its approver is who verified its rules. Each rule gets `brand_rule_id` and `added_by` `folded`, and nothing else. A database function only the database owner can run does the writing, under the rules lock, and logs one `fold_rules` row in `admin_actions` for each brand rule, with its rule ids. Run again, it finds nothing left to fold.
- **It isn't a way to make a rule count.** No rule is added, changed or retired, so it doesn't go through `admin-review` and `checkApproval`, which only a rule that's new or checked again needs.
- **Nothing an owner chose is invented.** A folded brand rule starts with no exceptions and with automatic coverage off, so it covers exactly the products it covered as product rules. From its card, the owner can add the exceptions its evidence names and turn automatic coverage on.
- **Checked before it commits.** In the same transaction, before committing, the script judges every product with a folded rule: its current list, with the engine and the published ingredient database, for every diet preset. It does that with the active rules as they were before and as they are after. It commits only if every verdict and every reason is the same. It also checks that every rule's id, status, sources, label, list text, fingerprint, verifier and evidence row is unchanged; that no `admin_actions` row changed; and that the release built from the active rules has the same version as before. So the next publish gives phones the same answers, and "Publish to phones" has nothing to send. The dry run does all of this, rolls back, and prints each brand rule it would make with its products, plus the result of the comparison. CI runs the script against a local Supabase with rules from several brands, including two pieces of evidence that differ by one character.
- **Evidence rows:** new members share their brand rule's row. Folded rules keep their own, so every evidence id in the log still leads somewhere (decided 2026-12-14). Removing the 504 duplicates would have saved about 0.4 MB.
- **Afterwards,** the products the owner didn't tick come to the queue once, as news for their brand rule, the 41 with an identical list among them. Nothing about them changes until the owner covers them or adds an exception. Where the evidence lists the products it's about rather than its exceptions, as BelGioioso's list of vegetarian cheeses does, each of the others is an exception the owner adds once.

**Space and release size at 5,000 covered products.**

- **Rules:** a member is a rules row (about 240 bytes) and a label with its list (about 225), plus about ten index entries, so about 1.5 KB with room to spare: 7.5 MB. Today's 515 rules take 1.7 MB (3.4 KB each), most of it each rule's own evidence row and the fixed size of small tables. A members table would take about 2.5 MB.
- **Products looked at:** about 100 bytes each; 1 MB at 10,000.
- **The log:** one row per request, with about 200 bytes per product, so 1 MB. On 2026-11-25, before #64, each product's `add_rule` row held 42 KB of details on average: 21 MB of text for 515 rules, stored in 6 MB.
- **The release:** 102 KB without rules, and each product rule adds about 335 bytes (measured on the published releases), so 275 KB for 515 rules and 1.8 MB for 5,000. That's about 250 KB gzipped, since ids and fingerprints don't compress; whether the API sends it compressed is to check (step 5.6c). The phone parses and checks it (`readRelease`) at launch and on each new release, which is to time on the iPhone. Measured in step 5.6c: below.
- **Stored releases:** the database keeps the 20 newest, compressed to under half (49 KB for a 110 KB release on 2026-11-25), so about 0.8 MB each at 5,000 and 16 MB in all. Only the newest of each format is ever sent, so both `publish_rules` and `kb:publish` keep the 5 newest of each format instead (decided 2026-12-14, built in step 5.6c): about 4 MB.
- **In all,** about 14 MB with 5 releases kept, against the 21.7 MB left on the free plan (478.3 of 500 MB on 2026-12-14); with 20 kept, it wouldn't fit. Beyond that, a later release format could send each brand rule's members as one entry with their labels (about 70 bytes each, so 350 KB at 5,000), which needs an app update, and serving both formats while older apps remain.

**Measured in step 5.6c** (2026-12-15). `scripts/check-brand-rules.ts` measures it in CI on a local Supabase: a brand rule written through `admin-review`, 5,000 products each with its own list (orders of the same eight ingredients, so every fingerprint differs), stored as drafts with what the log keeps about a real one, made active and published through `admin-review`'s handler, and downloaded as a phone with no release asks for it, with the encodings iOS accepts. Sizes are taken after `VACUUM FULL`, so free space left by earlier checks can't hide growth. The numbers print at the end of the job's log.

- **The release** with 5,001 rules (the one an earlier check leaves, and the 5,000) is 1,887,336 bytes: 357 bytes a rule over the 102 KB without them, a little over the 335 estimated from the published releases. Gzipped it's 232 KB, and 217 KB with brotli (quality 5), so 8 times smaller. That's for this fixture: one brand rule, so every rule has the same ingredient and sources, and its barcodes share a prefix. Rules from many brand rules will compress somewhat less; that isn't measured.
- **Compression:** the local API sends it as it is (no `Content-Encoding`, 1.89 MB over the wire), though the request accepts gzip, deflate and brotli. The hosted API, behind Supabase's own gateway, isn't checked yet; Supabase's docs don't say. If it doesn't compress, a phone downloads 1.9 MB for each new release once brand rules reach 5,000 products: within the proposed limit, but worth checking before testers.
- **Reading it** (`readRelease`) in Node: `JSON.parse` 7 ms (13 the first time), and the engine's check 53 ms (74 the first time), about half of it working out the version from the whole content (its canonical JSON and two hashes), and the rest the validators. The phone's made-up release is 1.76 MB rather than 1.89: the API's JSON has a space after each colon and comma. The iPhone runs Hermes, without Node's compiler, so it's slower: the owner times it (step 5.6c). Every Edge Function that judges (`read-label`, the pre-check, `admin-review`) loads and checks the newest release on each request too, so that's about 60 ms of CPU each at 5,000 rules.
- **Stored** (`pg_column_size`), the release takes 400 KB, so 2 MB for 5, half the estimate.
- **`admin-review`'s CPU,** timed as this process's CPU while its handler runs in Node: a stand-in for the Edge Function's 2 seconds, which don't count waiting for the database. Deno isn't Node and Supabase's machines aren't GitHub's, so it's an estimate. GitHub's runners vary too: a second run, on a faster one, took about 30% less each time (in brackets below).
  - A batch of 100 products (`store_members`) with no rules published: 231 ms median, 344 ms at most, over 5 batches (171 and 236), about 300 ms wall.
  - **The same batch once the 5,000 are published: 329 ms, 0.8 s wall** (194 ms median with none published, in the same run). As first measured it was 970 to 1,527 ms over four runs, over the proposed limit or at it, so the engine was changed (below).
  - Making 5,000 drafts active (`activate_members`): 40 ms of CPU (31), 0.9 s wall, most of it the database.
  - Publishing 5,001 rules (`publish_rules`): 213 ms of CPU (168), 0.6 s wall. The function sends the database every rule it checked (1.7 MB), which the hosted gateway may limit; not checked.
  - Retiring the brand rule with 5,000 products: 173 ms wall.
- **Keeping a batch cheap with thousands of rules** (2026-12-15). For each product, `checkApproval` checked every active rule again (`validateRules`), about 1 s a batch at 5,000, and `claimDirection` compared the claim with each one's sources, about 0.1 s. Neither can say anything new a second time: another product's rule can't disagree with this product's, and 5,000 rules with the same sources say no more than one does.
  - `claimDirection` compares with each different list of sources once. Every active rule for the ingredient still counts, other products' included.
  - `checkApproval` and `checkMember` take `rulesValid`: the caller has checked the active rules, all together, and found nothing wrong. Then only those that can meet the new rule are looked at again: the ones that cover the product, or have its id or spot. Left out, every rule is checked for each product as before, so the answer never depends on the caller remembering.
  - `store_members` checks the active rules once a batch. If one isn't valid, it passes false, and each product with that ingredient is refused for it, as before. Publishing checks the whole set too, so that isn't expected.
  - The answers are the same: the engine's tests compare them with and without 5,000 other products' rules, and the old engine and the new one agreed on 64,000 random cases. A test also counts how often each rule is checked, and CI fails if the batch uses 1 s or more.
- **The database** grows by 850 bytes a member, against the 1.5 KB estimated:
  - `rules` 2,216 KB (1,328 KB of rows, 888 KB of indexes) and `rule_labels` 1,400 KB (1,000 KB and 400 KB): 741 bytes a member. They share the brand rule's evidence row. Folded rules (step 5.6f) keep the evidence rows they have, so folding adds nothing.
  - The log: one row for the approval, 3.07 MB of text stored in 529 KB, so about 100 bytes a member. Publishing them adds a row of 216 KB, with the 5,000 ids.
  - Drafts: 5,000 in `brand_rule_drafts` take 4.9 MB, and `rules` and `rule_labels` hold them as drafts meanwhile. Making them active empties the table, but it keeps the space for the next drafts until a `VACUUM FULL`, so it's a high-water mark of about 1 KB a draft.
  - In all, the database grew 4.2 MB when they were made active.
- **So at 5,000 members,** about 4.2 MB, plus the drafts' 4.9 MB, plus 2 MB of releases: about 11 MB of the 21.7 MB left on the free plan, against the 14 MB estimated. Measured locally: the hosted database's indexes and free space differ, so the next read-only look at its size checks it.
- **Proposed limits,** for the owner to approve. `check-brand-rules.ts` checks those CI measures (the release's size, the database's growth and `admin-review`'s CPU). The iPhone's is the owner's to time:

  | What | Measured | Proposed limit |
  |---|---|---|
  | The release a phone downloads, 5,000 product rules | 1.89 MB; 232 KB gzipped | 2.5 MB; 400 KB compressed |
  | Each release stored | 0.40 MB | 0.5 MB |
  | Reading the saved release at launch, on the iPhone in Expo Go | the owner times it | 1 s |
  | `admin-review` CPU, in CI's Node stand-in, for each request | 344 ms (batch, nothing published), 40 ms (making 5,000 active), 213 ms (publishing them) | 1 s, half the Edge Function's 2 s |
  | The same for a batch of 100 with 5,000 rules published | 329 ms (970 to 1,527 before the engine was changed) | 1 s |
  | The database, a member with its line in the log | 850 bytes | 1 KB |

**As built in step 5.6a** (2026-12-14). The tables and `brand.ts` follow the plan above, with these additions and differences:

- **`brand_rules`** also has the brand's name as the page shows it, and `covers_other_sizes`, the switch for automatic coverage, off until the owner turns it on (step 5.6g). Its names and makers are each in lower case, without spacing at either end, and listed once. It can have no makers, for a brand only Open Food Facts has.
- **What a brand rule says can't change once it's stored:** its market, ingredient, `within`, sources and evidence (row, kind and date). Saying something else takes a new brand rule. Its names, makers and the switch can change.
- **A member says what its brand rule says:** a trigger refuses a member whose market, ingredient, `within`, or kind or date of evidence isn't its brand rule's, or whose sources aren't the same set. Its evidence row can be its own, so folded rules keep theirs. Only a product rule can be a member, and `added_by` is set exactly when `brand_rule_id` is. A brand rule with members can't be deleted, only retired. Whether a member's status matches its brand rule's is left to step 5.6b's functions.
- **Exceptions say why:** named in the maker's evidence (`evidence`), a look-alike (`look_alike`), or a product the owner left out (`left_out`, by barcode only). Each barcode, and each set of words whatever its case, is an exception once per brand rule.
- **Products looked at** keep the fingerprint of the list, the release they were judged with, and a fingerprint of that release's ingredient database alone (`knowledge_base_version`), so that publishing rules doesn't bring every one of them back (Codex's advice). Step 5.6e works it out and decides when one comes back.
- **Access:** only the database owner writes the three tables, and only it and the service role read them. The owner's session gets nothing directly, as with the log.
- **`brandTakesIn`** says why it doesn't take a product in: another market, a store's barcode, none of its brands is one of the rule's names, another maker, or an exception (and which), checked in that order. Where USDA prints only a maker, as "TILLAMOOK" on the store's cheddar, that's the product's brand, and the maker check still applies. An exception's words count in either of the product's names, ours or Open Food Facts'.
- **Store barcodes** are the plan's: a UPC-A starting with 2 or 4, or an EAN-13 starting with 20 to 29, stored as GTIN-14s starting with 002, 004 or 02. EAN-8s kept for stores aren't refused: the plan doesn't name them, and telling one from a UPC-E would need the barcode as printed, which we don't keep.
- **`nameWords`** drops only package sizes: a number with a unit of weight, volume or count as USDA's names print them ("16 oz", "8oz", "64 fl oz", "5 lbs", "24ct", "6 pack", "1/2 gal", "10 slices", "4 x 1.5 oz"). A number with any other word stays ("4 cheese", "100% whole wheat", "14-month"), and so do grams and milliliters ("10 g protein"), so a number can only tell two products apart.
- **`sameProduct`** says why a product isn't another size of a member: another name, maker or company prefix, in that order. It doesn't compare their lists: step 5.6g adds that.
- **`brandRuleProblems`** checks a brand rule before it's stored: the evidence's kind and date, the ingredient, spot and sources against the ingredient database, the names and makers as the table keeps them, and the exceptions.
- **The tests' fixtures** come from the hosted data on 2026-12-14. Besides the plan's: Tillamook's covered Medium Cheddar in 32 oz and 5 lbs, which are other sizes of each other; two of Sargento's Swiss slices whose names differ only in their order, neither covered; Tillamook's two Sharp Cheddar loaves, whose USDA entries name no maker, so neither is another size of the other; the jerky of "Tillamook Country Smoker"; and Open Food Facts' brands for BelGioioso ("Bel Gioioso,Belgioioso" is taken in, "Bel Gioioso,  Belgioioso Cheese  Inc." isn't).

**As built in step 5.6b** (2026-12-15). The functions follow the plan above, with these additions and differences:

- **Writing one** is three kinds of request to `admin-review`. `write_brand_rule` stores the brand rule as a draft (`store_brand_rule`), with its evidence as a new evidence row and its exceptions, once however often it's sent (`brand_rules.request_id`). `store_members` sends its products a batch at a time, at most 100 to a request (timed in step 5.6c, above). `activate_members` makes them all active. The engine checks each product with `checkMember` (`packages/engine/src/review/members.ts`): `brandTakesIn`, then `checkApproval` on its own list with the brand rule's evidence as evidence the owner found, as "Use it for more products" does. What the owner was looking at for each product is a short hash (`memberKey`), so a batch fits in one request.
- **A draft member** is a `rules` row with status `draft` and its label, stored by `store_rules`, and a row in `brand_rule_drafts` that keeps what it was judged with: its `memberKey`, the release, the ingredients on its list and the active rules for them (`rules_state`), and what the engine said about it, for the log.
- **Each batch** (`store_brand_rule_members`) checks, under the rules lock, the release and the rules for the batch's ingredients as they were before it, that the brand rule's exceptions are those `admin-review` read, and then each product under its label lock: its list, the ids the engine's rules cover it by (its brand, product line and maker, which a draft keeps), its barcode exceptions and the spot. It answers for each product: `stored`; judged `again` (its draft from an earlier try is replaced, so a lost answer stores nothing twice); already a `member`; or why not (`changed`, `exception`, `has_rule`, and the engine's `not_taken_in`, `no_list`, `not_at_spot`, `refused` and `not_found`). A product it doesn't store or judge again leaves no draft behind, so an old draft never holds up the others (found in review). The engine checks each with its own rule for the spot too, even where its list no longer has the ingredient (`memberRules`). Products the owner didn't tick become `left_out` exceptions while the brand rule is being written; for one in use, "Not this one" adds an exception. Batches aren't logged: they count for nothing until the drafts are made active, which logs everything.
- **Making them active** (`activate_brand_rule_members`): the page sends `draftsKey`, a hash of the barcode and `memberKey` of each product it confirmed. `admin-review` reads the drafts, compares, and checks with `brandTakesIn` that the brand rule still takes each in (an import can change a product's brand or name). The database checks, with nothing able to change in between, that the drafts are exactly those (rule id and key) and the exceptions those `admin-review` read. Then, for all of them at once, it works out those it can't make active: the list or the product's ids changed, an exception, the engine doesn't take it in now, or another rule is active for the spot. Those are deleted, since they never counted, and come back through the queue. Only for the others must the release and the rules for each draft's ingredients still be what it was judged with (Codex's advice); if not, it makes none active, and the page sends their batches again, which judge them again or drop their drafts. It's one pass, not one product at a time: 5,000 drafts are timed in CI (`check-brand-rules.ts`). Logged once, as `write_brand_rule` or `add_members`, with what the brand rule says, its evidence and exceptions, each member's statement, direction and the verdicts it changes, and those left out with why.
- **Only the rules lock while making them active**, not each product's label lock: a brand can have thousands of products, more locks than Postgres's lock table holds for one transaction. A label photo that replaces a list at that moment makes the member stale rather than wrong, as an import does: it holds its place, and is checked again.
- **Status follows the brand rule:** a trigger keeps an active member under an active brand rule only, and a draft under a draft or active one, and a brand rule can't go back to a draft, or be retired, while products of its count. Drafts left when the owner leaves the page count for nothing. `admin_brand_rule_drafts` lists them, so the page carries on where it stopped, and `admin_drop_brand_rule_drafts` drops them, adding no exception; retiring a draft brand rule drops its drafts too.
- **Exceptions:** `add_exception` retires the members the exception names (`isException`), which the page showed with what their verdicts go back to; `admin-review` compares them, and the database checks that the members are those it saw. Removing one (`admin_remove_brand_rule_exception`) changes no rule: its products come back through the queue (step 5.6e).
- **Retiring:** `admin_retire_member` adds a `left_out` exception for the product's barcode, and `admin_retire_brand_rule` retires every member and drops its drafts in one transaction, logged once with their rule ids. `admin_retire_rule` and `recheck_rule` refuse a member and name its brand rule; `admin_reopen` adds the exception. A publish at the same moment sends phones all of a brand rule's products or none: both take the rules lock.
- **Checking one again:** `recheck_member`, against its product's current list with the brand rule's own evidence (`recheckMember`), while the brand rule still takes the product in. The member's evidence row doesn't change.
- **Reading:** `admin_brand_rule_products` lists the products a brand rule's names find, a page at a time in barcode order, so products added meanwhile neither repeat nor shift a page; those added behind the page come up the next time, through the queue. `brand_product_facts` gives `admin-review` what `brandTakesIn` reads. Names and brands are compared trimmed as the engine trims them (`brand_text`: tabs and no-break spaces too).
- **`publish_rules` isn't changed:** members are product rules. Step 5.6c changes it to keep 5 releases.
- **For the page (step 5.6d):**
  - Send the batches one at a time. A batch's `left_out` exceptions change the brand rule's exceptions, so a batch sent alongside it would be refused for seeing the old ones.
  - Work out `draftsKey` from the products that came back `stored` or `again` only. Every other product sent, whatever its outcome, has no draft any more: the batch dropped it.
  - Check the active rules once (`validateRules`) and pass `rulesValid` to `checkMember` and `recheckMember`, as `store_members` does, or each product's check goes through every rule.
  - To carry on where a run stopped, read `admin_brand_rule_drafts` with the release format the page reads.
- **Not built yet:** folding (step 5.6f) and automatic coverage (step 5.6g).

**As built in step 5.6d** (2026-12-15). The page follows the plan above, with these additions and differences:

- **Finding the brand:** `admin_brand_names` lists the brand names in our data that have every word typed, each with its makers, how many products each has and up to three of their names. It lists 200 at most, the biggest first, and the page says so at 200. A word that's on tens of thousands of packages can take longer than the 8 seconds the database gives it ("cheese" took 6.5 on the hosted data, and a brand's name under 1), and the page then asks for more of the name. Similar names show beside the brand's own, and nothing is ticked for the owner, the makers included: one brand name can be several companies'. The page also says how many of the products have no maker in our data: `brandTakesIn` takes those in by name alone, so they're to look at one by one.
- **What it says** is typed beside the products it's about: the ingredients offered are those on the ticked products' lists, each spot with how many have it there, and each exception shows how many products it keeps out. What's wrong with it shows before the products do (the engine's `brandRuleProblems` and `brandEvidenceProblems`).
- **The products** (`model/brand-rule.ts`) are each judged with the engine's `checkMember` in the page, as `admin-review` judges them again. The page checks the active rules once for all of them (`rulesValid`), about 1 ms a product in Node with 5,000 rules active. They're shown 50 to a page, those whose answers change first, then those it can't cover, by why. Nothing starts ticked. The owner ticks a page at a time, and can't approve before every page has been on screen. A tick is for what the product was then (its list, its statement, the rules it meets and its answers), so one that changed has to be looked at again, while a typo fixed in the evidence unticks nothing. Their lists are read again when the ingredient database they were read with is no longer the published one. The two confirmations are for exactly the products ticked and left out, and a change takes them back.
- **One approval** (`model/brand-run.ts`): `write_brand_rule`, then batches of 50 one at a time, those left out first, then `admin_brand_rule_drafts` to drop any draft the owner didn't confirm this time, then `activate_members`. Each request that loses its answer is sent again with the same id, unless what it says has changed since. When the last one's answer is lost, "Carry on" asks what it did before anything else, whatever the page shows by then. What was approved and isn't covered after all is listed with why, and a brand rule none of whose products could be stored isn't called approved. Once `activate_members` is answered the approval is done: if it refused every product, the brand rule is in use and covers 0, and the page says so, with why.
- **An approval that stopped** has a card at the top of the rules page, however it stopped: leaving the page during one loads the rules again when its last request is answered. Products left out before it stopped are the brand rule's exceptions by then, and show as ones it can't cover. "Carry on" shows every product again, with the stored ones ticked if they're still as they were confirmed, and "Drop it" retires the draft with its products. What it says can't be changed by then: the owner drops it and writes another.
- **The card** counts as covered the products that count now; those whose list changed are counted apart. It counts waiting products too, and since step 5.6e covers them. It shows a product the brand rule wouldn't take in now (its brand or maker changed), and one whose list changed with both lists and "Check it again". A change that's refused because things aren't as the card showed them says so at the top of the page and loads them again. The evidence is under it, so a product's own rule (`admin_rules`) carries none when it shares the brand rule's: 500 copies would be most of the page's download.
- **Starting from a product rule:** "Write a brand rule from it" fills in what the rule says and its evidence, and looks for its brand. That product keeps its own rule, which the products list as one it can't cover. Folding it in is step 5.6f's.
- **Before `npm run db:push`,** the page works as it did, without brand rules: `admin_brand_rules` is missing, and it says nothing about them.

**As built in step 5.6e** (2026-12-17). The queue follows the plan above, with these additions and differences. `admin-review` isn't changed: covering more products is the same `store_members` and `activate_members` as writing a brand rule, and the log calls it `add_members`.

- **What's new** comes from `brand_rule_news`, a page at a time for one brand rule (`admin_brand_rule_news` for the owner's session; the imports run it as the database owner): the products its names find that aren't its members or exceptions and weren't put away, and its members to look at. SQL leaves out only what `brandTakesIn` surely refuses (another market, brand or maker, a store's barcode, an exception's barcode). An exception's words are left to the engine: the database finds names that may have them (`may_have_words`), never fewer than the engine does. Both were compared with the engine on 6,000 random products, and none was missed. A product we have no list for isn't new until it has one: there's nothing to judge.
- **Products looked at** (`brand_rule_seen`) are kept for one of three reasons, and the table changed for them:
  - `not_at_spot`: the engine says the ingredient isn't there. The page records these by itself as it reads them (`admin_note_not_at_spot`), so it doesn't read them all again each time it opens. One is looked at again when its list changes, or what it was judged with does (`judged_with`): the ingredient database **and the engine's source**, hashed as the page is built (`apps/admin/engine-sources.ts`). The plan had only the ingredient database, but an engine that reads lists differently can find the ingredient after all, as two fixes did in the two days after the first brand rule (#76 and #77).
  - `not_ticked`: the owner looked at it and didn't tick it (`admin_put_away_products`). It comes back when its list changes, whatever else does, or when the owner asks for all of them on the brand rule's card (`admin_show_products_again`). Products not ticked while a brand rule is being written are still `left_out` exceptions, as before.
  - `kept`: a member the brand rule wouldn't take in now, which the owner kept (`admin_keep_member`). It comes back when its names, brands or maker change again (`facts_key`), and waits as a changed list when its list does.
- **Refused products aren't recorded,** though the plan says so: a refusal can rest on another active rule, so one recorded could stay hidden after that rule is retired, which is why a product with another rule for the spot isn't recorded either. They're few, and worked out each time. They don't make a queue card by themselves; they show, with why, beside products the brand rule could cover and on its own card.
- **The card in the queue** is there while a brand rule could cover a product or has a member to look at, and counts as one in the menu. Cards come after the suggestions and before the new ingredients, with a filter of their own. They're read in the background one brand rule at a time (`useBrandNews`), once for the queue, the rules page and the menu's count, and again only when something they rest on changes (`newsKey`). The card that's open stays open when they arrive. A brand rule that couldn't be read says so, rather than having nothing new. A page that's already open doesn't hear of an import: "Refresh" looks again.
- **Covering them** is the screen and the run that writing a brand rule uses (`BrandProducts`, `runApproval`): every page looked at, then one confirmation. The products not ticked are put away last, once the others count, so an approval that stops hides nothing. With none ticked, they can all be put away. Approving waits while the list is read again, and while its changed products are being checked again, which changes what these are judged with; the rest of the card waits for an approval. "Not this one" makes a product an exception, with why and a note.
- **A changed member** shows both lists, what the evidence would say of the new one and what its answers become, with one button, "It still holds", whose text says what pressing it confirms. One more button does it for every changed product on the page, a request each: one that's refused doesn't hold up the others. The brand rule's card has the same button.
- **Not taken in any more:** "Keep it", or "Retire it", which adds its exception.
- **Taking an exception out** also forgets that its products were looked at, so they come back even if they had been put away before. Retiring a brand rule forgets everything it looked at.
- **Label changes** says how many products of brand rules have another list, with a link to the queue, and no longer sends or counts them (`admin_label_changes`).
- **The imports** (`scripts/brand-rule-news.ts`) run the engine on the same news with the page's code, so "Brand rules with new products: 1 of 11" is what the queue will show. They ignore `not_at_spot` records, since their engine can be another than the page's. If it can't be worked out, they only say so: the import is done by then.
- **Each of the owner's actions is logged** (`put_away_products`, `show_products_again`, `keep_member`), and what the engine says isn't.
- **Space and time.** A product looked at takes 167 bytes with its index. The first brand rule's names find 933 products on the hosted project (read-only, 2026-12-17): its 573 members, 2 exceptions, 38 of another maker and 320 without the ingredient, so recording those takes about 55 KB, and nothing shows in the queue at first. That search takes about 0.15 s there, and 1.6 s the first time. CI reads a brand rule with 5,000 members and 5,000 products looked at, and checks that it takes under 4 s.
- **Before `npm run db:push`,** the page works, and says the products waiting couldn't be counted.
- **For step 5.6f:** folded brand rules start without exceptions, so the products nobody ticked come up once by themselves. **For step 5.6g:** the matches would be taken out of `readNews`'s products before they're shown.

**Decided by the owner on 2026-12-14.** The plan's seven open decisions, each as recommended:

1. **Automatic coverage needs more than the same list:** the same name as words, the same maker, the same company prefix, a member the owner approved, the same effects, and the owner turning it on for each brand rule, which is off until they do. The owner decided this after looking at BelGioioso's Vegetarian Parmesan against its Asiago and Sharp Provolone, Sargento's Medium Asiago and the 19 cheeses with its list, and the Skippy jars that Unilever made.
2. **A changed member is checked again with the brand rule's own evidence,** in one click: the statement is about all the brand's products, so it covers a new recipe as it covers a new product, and the page shows the evidence's date beside the list's. A product rule checked again still needs new evidence, since its evidence was about one recipe.
3. **Pringles' two notes,** one with a typo, fold into one brand rule.
4. **The folded rules' duplicate evidence rows are kept,** so the log's ids lead somewhere.
5. **Both publishers keep the 5 newest releases of each format,** instead of 20.
6. **A brand rule's evidence has no age limit** for now; Skippy's certification is from July 2023. The card shows the evidence's date, and the owner retires the rule or writes a new one when the maker says something newer.
7. **A brand rule for named products only** ("only these"), for evidence like BelGioioso's list, waits until adding exceptions one by one gets tiresome.

## Accounts, security, and abuse

- **The Claude API key lives only on the server.** Every AI call goes through an Edge Function.
- **Anonymous sign-in.** Supabase signs in each install anonymously, which gives us per-device rate limits now. The anonymous account can be upgraded to a real one later without losing anything. Supabase limits how many anonymous accounts one IP address can create (30 an hour by default).
- **Limits on the AI features.** Each shopper can use each feature that calls Claude only so often. Every Edge Function that calls Claude first calls `use_ai_quota` as the signed-in shopper (through `useAiQuota` in `functions/_shared/supabase-rest.ts`), which records the use or refuses it. A call can name the request it's for, and then trying that request again doesn't use it again (suggestions do; each label read is a use). A refusal comes back as HTTP 429 with a message the app can show as it is ("You've reached the limit of 20 label reads an hour. Try again in 12 minutes.") and the wait in seconds. The limits are rows in `ai_limits`, so changing one needs no deploy:

  | Feature | Per hour | Per day |
  |---|---|---|
  | Reading a label photo | 20 | 100 |
  | Reading a package photo | 20 | 100 |
  | Checking a submitted claim | 10 | 30 |
  | Checking a suggestion again (the owner) | 20 | 100 |
- **A daily AI budget across all shoppers** (step 6.1b), on top of each shopper's limits: every run of calls to Claude, for every feature, in any 24 hours, can cost at most `ai_budget.per_day_usd`, $5 to start (one row; change it in the SQL editor).
  - Before a run, the function reserves from the budget, with the service role, the most one run can cost (`reserve_ai_budget`, `ai_limits.cost_usd`: 20 cents for each feature, about a Haiku read and a Sonnet reread that both run to their output limit). Once Claude has answered, it settles the run at what it really cost (`settle_ai_spend`), so the budget counts that: about 0.6 cents for a typical label. A run that's never settled keeps its reservation, which only counts for more than it cost. Each run is a row of `ai_spend`, dated when it was reserved.
  - **Label reads and the owner's repeat checks** reserve right after `use_ai_quota`. Past the budget, they're refused as HTTP 429 in the same shape as a shopper's own limits, with a message the app shows as it is ("We've reached today's limit of label reads for everyone. Try again in 3 hours.") and the wait in seconds, and the shopper's use is given back. When the budget can't be checked at all (the call fails), they're refused with a 503 and the use is given back too (`give_back_ai_use`).
  - **A suggestion's pre-check** reserves when its run starts, after the suggestion is stored, and so does a run a repeat of the request starts again. Past the budget, the suggestion is still stored, without a check, and the reviewer sees why ("It wasn't checked: the daily AI budget for everyone was spent. Check it again later."). When the budget couldn't be checked, the reviewer sees that instead, as a check to run again. A suggestion the database refuses reserves nothing. (Asked for as a 429 like the others; changed so a spent budget never loses a shopper's correction, and so every run Claude makes is counted.)
  - Only the Edge Functions reserve, with the service role, so a shopper calling `use_ai_quota` themselves uses up only their own limits, not everyone's.
  - Reserving and settling take one lock across everyone, so two at once can't both take the budget's last room, and the total can't change while it's worked out. A trigger keeps every feature's cost within the budget, so a run can always fit once enough older ones have left the 24 hours.
  - Anthropic's own spending limit (step 7.3) stays the last stop.
- **Apple App Attest** would block fake clients calling the backend. Not built: until then, a made-up client can use an anonymous shopper's limits, and nothing it sends changes what others see without the owner.
- **Settings and personal overrides live on the device** and will sync once accounts exist.

## Database tables

The migrations are in `supabase/migrations`, and `supabase/tests` checks who can read and write what. CI applies the migrations to a fresh database and runs those tests on every pull request.

| Table | Holds |
|---|---|
| `source_categories` | The categories in the diet spec (`slaughter`, `anantkay`, ...) |
| `ingredient_groups`, `ingredients` | Canonical ingredients: always-contains and may-come-from categories, mixture and composite flags, typical source, concern, how to resolve |
| `ingredient_aliases` | Label spellings and E/INS numbers, mapped to ingredients |
| `qualifiers`, `descriptors` | The words the matcher reads: qualifiers that settle a source, and descriptors that don't change it |
| `diets`, `diet_settings` | Diet definitions and their settings. Each diet lists its presets, and each setting has its default for every preset. |
| `manufacturers`, `brands`, `product_lines` | The ownership hierarchy that rule scopes use |
| `products` | Barcode, name, brand and brand owner as the source printed them, brand and product line rows (once matched), size, market. Barcodes are stored as zero-padded GTIN-14 by the engine's `normalizeBarcode`, which the app uses on scans too, so a UPC-A, the 13-digit form iOS reports it as, an EAN-13 and a UPC-E all find the same product. Both apps show it as packages print it (a UPC-E as its UPC-A), with the engine's `printedBarcode`. |
| `ingredient_snapshots` | Per product: source, the source's own id (like USDA's FDC id), the date the data is from, raw text, parsed list, text fingerprint, photo path. The newest is the product's current list, ahead of any from Open Food Facts (`current_ingredient_list`). Imports keep one list per product and source, updated in place; label photos keep their history. Imported lists aren't stored parsed, because the engine parses on demand and the parsed form would take about three times the space. |
| `rules` | Scope and scope id, market, ingredient and optional parent ingredient (`within`), confirmed categories, whether the maker uses them all (`uses_all`), evidence kind and date, a link to the evidence and to the suggestion it came from, status, verified by and when. Only active rules count, and each spot has at most one. A product rule that belongs to a brand rule names it (`brand_rule_id`), says how it joined (`added_by`: approved, automatic or folded), and says what the brand rule says. |
| `brand_rules` | A maker's statement or a certification about a whole brand (step 5.6a): the brand's name, the brand names and makers it takes in, market, ingredient, `within`, sources, whether the maker uses them all (`uses_all`), its evidence row with its kind and date, whether it covers other sizes automatically, status (draft, active or retired), and who approved it and when. What it says and its evidence don't change once stored. |
| `brand_rule_exceptions` | The products a brand rule doesn't take in, though their brand is one of its names: a barcode, or words a product's name must not have all of, why (named in the evidence, a look-alike, or left out by the owner), a note, and who added it and when |
| `brand_rule_drafts` | A brand rule's products stored as drafts while they're confirmed a batch at a time (step 5.6b): for each, what the owner was looking at (`memberKey`), the release, the ingredients on its list and the active rules for them, and what the engine said about it. Moved into the log, and deleted, when they're made active |
| `brand_rule_seen` | The products a brand rule needn't show again (step 5.6e), each with the fingerprint of the list that was looked at and why: the ingredient isn't at its spot (with what it was judged with), the owner didn't tick it, or the owner kept it though the brand rule wouldn't take it in now (with a hash of what our sources said it was) |
| `rule_labels` | The labels each rule was checked against: barcode, text fingerprint, and the list's text when it was approved or written in the admin app |
| `evidence` | Kind (set by an admin on review), file (in the private `evidence-photos` bucket), link, note, evidence date, submitter. Its `ai_summary` isn't used: the pre-check's is in `submissions.ai_check`. |
| `submissions` | Claim (in the database's words, or "Something else"), barcode and product, ingredient and the source category it claims, requested scope, evidence, the list the shopper was shown (fingerprint, source, date), direction from the rules engine and the diets it's safer and stricter for, request id, the AI pre-check's result or why it failed, with its runs (step 5.3), status (pending, needs info, approved, rejected, or done without a rule), submitter, reviewer, decision notes (the shopper's to read) |
| `scans` | User (each install, until accounts exist), product, snapshot used, time. Used for history and for "this verdict changed" alerts later. |
| `admins` | The owner's account, by user id (step 5.4). Only the database owner writes it |
| `reviewed_words` | The words on labels that the ingredient database doesn't have and the owner has looked at, with a note. Read and written only through the `admin_*` functions, and no verdict reads it |
| `admin_actions` | Everything the owner does in the admin app: what, when, on which suggestion, rule, label photo or word, and what it was judged with. Append-only, except that deleting a shopper's data takes their evidence out of it (`delete_shopper`) |
| `ai_limits`, `ai_usage` | Per-shopper limits on the AI features, with what one run can cost at most, and each shopper's uses in the last day, with the request a use was for and its tries. Only `use_ai_quota` writes the usage, and `reserve_ai_budget` gives back a use it refuses. |
| `ai_budget`, `ai_spend` | The most all shoppers' AI runs can cost in any 24 hours (one row), and each run of calls to Claude across all shoppers: what it reserved and when, and what it cost once settled (step 6.1b). Only `reserve_ai_budget` and `settle_ai_spend` write the runs. |
| `label_reads` | Every label read: shopper, barcode, outcome, the published list, prompt version, for a trusted read with a barcode the private candidate (text, fingerprint, photo, photo SHA-256, when it was confirmed and published, and when its photo was deleted), the earlier read a repeat repeats, each call to Claude (model, doubts, the comparison with the OCR text, tokens, cost, time), and the total cost |
| `label_list_changes` | Each product list two shoppers' photos changed or gave it first, before the owner approved every list (until 2026-12-17, step 6.1b): the list before, the one published, both reads, and when the owner saw it. Nothing adds to it any more |
| `rules_to_recheck` (view) | Active rules checked against a version of a product's label that is no longer its current list (`current_ingredient_list`, so Open Food Facts' list for a barcode only it has), with both fingerprints, for an admin to check again |
| `knowledge_base_releases` | Each published ingredient database: version, release format, the release itself, ingredient and rule counts, and when it was published. The app reads it only through `knowledge_base_update`. |
| `off_products` | US products from Open Food Facts without a USDA list: barcode, Open Food Facts' own code, name, brands, package size, ingredient list and its fingerprint, and when it was last edited there. That includes products of ours without one. A product first stored from a label photo has only its barcode in `products`, so the barcode lookup takes its name, brand and size from here, and a product whose USDA list was removed falls back to this list. Kept apart from our own data because of its license. |
| `product_claims` | Claims that tell versions of a product apart (gluten free, organic, no added sugar, sugar free, lactose free), by barcode, from Open Food Facts' labels via `npm run off:import`. Read-only for shoppers. |
| `product_photos` | Where the front-of-package photo of each product we have is on images.openfoodfacts.org, by barcode, from `npm run off:import`. Read-only for shoppers. |

Imports write straight into `products` and `ingredient_snapshots`, rather than into separate copies of each source, so each list is stored once. USDA's 414,822 US products take 339 MB of the free plan's 500 MB, most of it the ingredient text and the indexes that make barcode lookups fast. Open Food Facts wouldn't fit alongside it in full, so only the US products without a USDA list are imported, and only those whose ingredient list the engine can mostly read: 101,343 products in 42 MB, bringing the database to 381 MB. A product with a USDA list would never show Open Food Facts' list, since our own lists come first. Until November 23, 2026 it also left out products of ours without a USDA list.

**Package text in lists.** Some lists carry text that was photographed with them: the Nutrition Facts panel, the maker's address, a website. Testing name search, the owner opened a cookie whose Open Food Facts list was the whole back of the package. Both imports run each list through the engine's `cleanLabelText()`:

- A nutrition panel or company text before an "Ingredients:" heading is dropped, and the list ends where company text (a website, a phone number, "Distributed by") or a nutrition panel starts. A "Contains:" statement after it is kept.
- A list cut short could hide an ingredient and give a wrong Yes. So a cut list is unusable when even one ingredient the database recognizes, even in part, comes after the cut, since the list may carry on there. Only ingredients count: a food in a "May contain" warning after the cut doesn't. The list that's left must have a recognized ingredient too.
- Package text that only names a food counts as an ingredient too, as in "Distributed by [Brand] Gelatin Company", "best by date" (date the fruit) and the safe handling instructions on meat. That throws out some complete lists: about 300 Open Food Facts products in the November 2026 import. Excusing such phrases was tried and dropped (2026-11-22), because every version opened a way to hide a real ingredient, and the products can still be checked from a label photo.
- A nutrition panel can be read in columns and mixed into the list. After one, the list is also kept only if it ended before the panel, with a period or a closing bracket.
- A supplement's "Other ingredients:" is unusable too, since its facts panel holds the main ingredients.

An unusable Open Food Facts list leaves its product out, and an unusable USDA list is removed from its product. After the next Open Food Facts import, that product shows Open Food Facts' list if it has a usable one, and otherwise shows as having no list. Footnotes such as "*Adds a trivial amount of total fat" and "limit to 1-2 servings per day" aren't mistaken for a panel.

Known limits after a cut:

- **Unrecognized words don't count.** The check assumes that a word the database doesn't know is package text, as it usually is after a cut. If it's an ingredient, the list is kept without it: "Water, sugar. Nutrition Facts Calories 0. Zorblin." keeps "Water, sugar.".
- **Words a nutrition panel shares with ingredient lists don't count either**, after company text as well as after a panel: "sugar", "iron", "vitamin D". "Water, salt. Net wt 4 oz. Vitamin D." keeps "Water, salt.".
- **Run-on statements hide ingredients.** A "May contain" warning or a "Contains no" statement that runs into the ingredients without a period hides them (see "May contain" in [diet-definitions.md](diet-definitions.md)).

**Crediting Open Food Facts.** Its license requires credit wherever its data is used publicly. Every result that comes from `off_products` shows "Contains data from Open Food Facts, available under the Open Database License", with links to Open Food Facts and the license, and so does the About screen.

The ingredient database tables mirror the JSON in `packages/engine/data`, which stays the source of truth. `npm run kb:publish` loads them after the engine's validator has checked the JSON, along with each release (see "Publishing the ingredient database").

**Who can read and write what** (row-level security):

- Every install signs in anonymously, and nothing is readable without a session.
- Signed-in users can read the ingredient database, products, ingredient lists, and active rules with the labels behind them. Only the backend writes these, with the service role, so nobody can rewrite a shared ingredient list directly. New label photos go through the label-reading function (step 3.6).
- Shoppers can record, read and delete only their own scans.
- Shoppers send suggestions and evidence only through the `submit-correction` function (step 5.2), so the evidence rule and the limit can't be skipped, and read only their own, without the AI pre-check. They can't change one once it's sent, or set how it was decided. Evidence photos are in a private bucket that only the service role reads or writes. Only the service role can call `store_submission`, `stored_submission`, `claim_submission_check` and `store_submission_check`, and, for the admin app, `approve_submission`, `recheck_rule`, `rules_state`, `claim_submission_recheck` and `store_submission_recheck`, which check that the reviewer is the owner.
- Only the owner can call the `admin_*` functions and see evidence and label photos (see "The admin app"). Nobody can read `admins` or `admin_actions` directly but the service role, which can't write them, and nobody can read `reviewed_words`.
- Shoppers can read the AI limits, but can't see or change the usage records.
- Label photos are in a private storage bucket. Only the service role can read or write them, the label-read log and `rules_to_recheck`, or call `store_label_snapshot`, `confirm_label_read`, `label_read_repeat`, `label_photos_to_delete` and `label_photos_deleted`. The owner can see them, and publish a waiting one, in the admin app. Only the daily job can ask for the clean-up (`request_photo_cleanup`).
- Only the service role can delete a shopper (`delete_shopper`), for the `delete-my-data` function, which deletes whoever's session it gets.
- Only the service role can reserve from the daily AI budget, settle a run or give back a shopper's use (`reserve_ai_budget`, `settle_ai_spend`, `give_back_ai_use`), read the runs, and read or change the budget. Shoppers can't read either.
- Nobody adds to `label_list_changes` any more, and only the owner reads it and marks a change seen, through the admin functions.
- Signed-in users get the ingredient database releases only through `knowledge_base_update`. Only the publish script, connected as the database owner, writes them.
- Nobody reads or writes `brand_rules`, `brand_rule_exceptions`, `brand_rule_drafts` or `brand_rule_seen` directly but the database owner, the owner's session included: the admin app uses them through the `admin_*` functions and `admin-review` (step 5.6b). The service role reads them, as `admin-review` reads rules. Shoppers can read an active rule's `brand_rule_id` and `added_by` with the rest of it, but phones don't use them.

## Build order

The detailed, step-by-step plan is in [build-plan.md](build-plan.md). In short:

1. **Scan to verdict:**
   - barcode lookup, the label-photo pipeline, and the rules engine
   - the ingredient list (194 entries, chosen from real US and Indian labels)
   - diet settings and personal overrides
   - brand rules entered by the admin
2. **Corrections:**
   - evidence submission and the review queue with AI pre-check
   - re-scoring
   - detecting recipe changes
   - "Ask the brand" emails
   - front-of-package lookup
3. **Growth:**
   - accounts and the paid tier
   - contributor reputation
   - "this verdict changed" alerts
   - confirmed alternatives
   - Android
   - more diets and markets

## Still open

- The app's final name (the working one is in `app-name.json`)
- Which OCR library works with Expo
- The freshness threshold (6 months is a starting point)
- What the paid tier includes
- A paid data source, if coverage gaps show up
- Legal wording, such as terms of use (the in-app "check the package" note is decided: see step 4.8)

## Sources

- [FoodData Central API guide](https://fdc.nal.usda.gov/api-guide)
- [USDA Global Branded Food Products Database documentation](https://fdc.nal.usda.gov/GBFPD_Documentation)
- [FoodData Central help: update schedule](https://fdc.nal.usda.gov/help)
- [Open Food Facts API: rate limits and exports](https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/)
- [Open Food Facts license](https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/tutorials/license-be-on-the-legal-side/)
- [Apple VisionKit: scanning data with the camera](https://developer.apple.com/documentation/visionkit/scanning-data-with-the-camera.md)
- [Google Cloud Vision pricing](https://cloud.google.com/vision/pricing?hl=uk)
- [AWS Textract pricing](https://aws.amazon.com/about-aws/whats-new/2021/08/amazon-textract-reduced-pricing-analyzedocument-detectdocumenttext-region-expansion)
