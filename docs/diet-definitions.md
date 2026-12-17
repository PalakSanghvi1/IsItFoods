# Diet definitions (draft v0.2)

The rules the app uses to decide whether an ingredient, and then a product, fits vegetarian, vegan, or Jain. The starter ingredient list that goes with it is [ingredients-starter.csv](../data/ingredients-starter.csv). How the app is built and how products are looked up is in [architecture.md](architecture.md).

## How a verdict is decided

Every ingredient is tagged with **source categories** (below), in two ways:

- **Always contains:** categories the ingredient definitely involves. Gelatin always contains `slaughter`.
- **May come from:** possible origins, at least one of which applies, though the label doesn't say which. Mono- and diglycerides may come from `plant` or `slaughter`.

Each diet lists the categories it excludes. Some exclusions are fixed and some are user settings. For each ingredient:

| Verdict | When |
|---|---|
| **No** | An "always" category is excluded, or every "may" option is excluded, or the maker uses several sources, one of them is excluded, and they won't say which is in this product |
| **Can't confirm** | Some "may" options are excluded and some aren't, and nobody has a real answer yet |
| **Yes** | Nothing excluded |
| **Incomplete** | Something in it isn't in the ingredient database |

**Sub-ingredients** (label-reading rule 3):
- A composite food, like cheese, seasoning, sauce, bread or sweetened chocolate, is settled by its full list of sub-ingredients. "Cheese (milk, cultures, salt, microbial enzymes)" is Yes for vegetarians. What the food always contains still counts, so "butter (cream, salt)" is still butter.
- Anything else in the name is still judged on its own. In "cayenne pepper sauce (...)", the list settles the sauce and the peppers count as peppers. In "soy sauce sugar (water, wheat, soybeans, salt)", where a comma is missing, the sugar is still a question.
- A single substance, like whey or natural flavors, isn't settled by its parenthetical. The worse of the two counts.
- A parenthetical that only names allergens ("seasoning (milk)") or starts a partial list ("spices (including paprika)") settles nothing.
- An unrecognized name is settled by a full list ("leavening (baking soda)"), but not by allergens alone.
- In a name that's only partly recognized, the unrecognized words are settled only when the list is plainly the recipe of the food the name names: the name has a composite food in it ("ancho kimchi seasoning (...)"), it's a section header whose last word names a part of the product ("vanilla sandwich cookie:", "filling:"), or everything recognized in the name is in the list too ("rice crisp (rice flour, sugar, salt)"). Otherwise they stay unrecognized: in "whey mystery (salt)" nothing ties the list to "mystery", so it's Incomplete, and so is "salt mystery: water". Only what the list definitely contains counts: in "salt mystery (salt or water)" the salt is just an option, so that's Incomplete too. Either way, the recognized entries are judged as above, so the whey is still a question.

**Options** (rule 4): "lard and/or soybean oil" is No only if every option is No, and Yes only if every option is Yes. Otherwise it's Can't confirm.

**The US allergen statement** (rule 6): when the label has a "Contains:" statement, every allergen in it is recognized and its brackets match up, a missing milk or egg rules out those possible sources everywhere on the label. It never rules out every possible source of an ingredient, and never rules out meat.

**"May contain" and shared-equipment warnings never count** (decided 2026-10-30). They're about cross-contact for people with allergies, not what's in the recipe. The parser still pulls them out, so "may contain milk" isn't read as an ingredient. The app shows them in a note under the verdict, which says they don't change it (step 4.8c).

Labels also use "May contain" for optional recipe ingredients, and the parser can't tell the two apart, so those don't count either. This is a known limit: "Oats, salt. May contain honey." is Yes for vegan, though the honey may be in the recipe. It goes for a "may contain" in the middle of the list too, outside brackets: a plain breadcrumbs label in the USDA sample, "Enriched bread (...), may contain salt, yeast, sugar, honey, ..., whey, ..., butter, skim milk, buttermilk, ...", is Yes for vegetarian, vegan and Jain, because everything after "may contain" is read as the warning. In the USDA sample, 9 of 4,837 lists have a "May contain" the parser reads as a warning, and most list optional ingredients ("Cured with: water, salt, sodium nitrite. May contain sugar or honey."). Inside brackets, "may contain" is read as part of the list ("cheese (milk, salt, may contain whey)"), so those count. The result's note says such warnings are "usually" about shared equipment, and lists every item, so the honey, whey and butter still show.

The parser reads a warning up to the end of its sentence, or to the start of another statement such as "Contains:" or "Made in a facility", and a missing period moves that end. This is a known limit: in "May contain milk gelatin, carmine." the gelatin and carmine are read as part of the warning, and don't count. The same goes for a "Contains no" statement ("Contains no preservatives gelatin."). The parser catches it only when a bracket shows where the statement should have ended (see the brackets rule below).

**Product verdict:** the worst ingredient decides. The order, worst first, is No, then Incomplete, then Can't confirm, then Yes.

**A list whose brackets don't balance is never Yes**, and neither is one with a bracket closed by the wrong kind ("salt (sugar]"). The list may be cut short, or the parser may have put sub-ingredients in the wrong place, so a Yes becomes Incomplete, and the reason says so. A No or Can't confirm stands. An "or" list the parser read as all present doesn't count: that can only make a verdict stricter. Only the ingredients count: a stray bracket in a "May contain" warning, a footnote or the allergen statement hides nothing ("May contain milk ("). It does count when it hides where that statement ends and what follows reads as ingredients ("May contain milk (and eggs. Gelatin, sugar).").

**Section headers** like "Filling:" hold the items after them, up to the next header, and are judged like a parenthetical. "Noodles: wheat flour, palm oil, salt" settles the noodles, and "Filling:" is judged by what's under it. A header can still carry an ingredient that a missing comma put there ("salt, kosher rennet crust: water"). A header that names a purpose ("Emulsifier: soy lecithin") is read as what the next ingredient is for.

**Brand and product rules** (the admin-verified database) replace an ingredient's "may come from" list with the confirmed source for that product. That is how a Can't confirm becomes Yes or No. A rule about a composite food counts alongside its sub-ingredients: if the rule says this product's seasoning has meat in it, "seasoning (salt, paprika)" is No. A qualifier printed on the label still counts: "animal lecithin" with a rule that says plant is Can't confirm, not Yes. The most specific rule wins, and a rule stops applying when the label it was checked against changes, without a broader rule taking over unless that one was checked against the new label. [architecture.md](architecture.md) has the details.

## Source categories

| Key | Covers | Examples |
|---|---|---|
| `slaughter` | Meat, fish, seafood, and anything that requires killing an animal | Gelatin, lard, animal rennet, pepsin, fish sauce, L-cysteine from feathers |
| `egg` | Eggs and egg derivatives | Egg white, lysozyme, egg lecithin |
| `dairy` | Milk and milk derivatives | Milk solids, whey, casein, ghee |
| `butter` | Butter specifically (a traditional Jain restriction) | Butter, butter powder |
| `rennet_byproduct` | Dairy by-products of cheese made with animal rennet | Whey, lactose |
| `insect` | Insects killed in production | Carmine, shellac |
| `bee` | Bee products | Honey, beeswax, propolis |
| `wool` | Lanolin, which comes from wool without killing the sheep | Lanolin, most vitamin D3 |
| `processing_aid` | Animal-derived processing aids that never appear on the label | Bone char (sugar), isinglass and gelatin fining (wine, beer) |
| `anantkay` | Roots, bulbs, tubers, sprouts | Onion, garlic, potato, carrot, beet, fresh ginger, cassava, sprouts |
| `anantkay_dried` | Dried rhizome and root spices | Dried ginger, turmeric, dried horseradish |
| `beet_sugar` | Sugar refined from sugar beets | Beet sugar |
| `fungi` | Mushrooms and other fungi (yeast has its own category) | Mushrooms, mycoprotein, truffle |
| `yeast` | Yeast and yeast products | Yeast, yeast extract, nutritional yeast |
| `fermented` | Long or natural fermentation, often overnight or longer | Vinegar, soy sauce, miso, sourdough, pickles |
| `cultured` | Made with added live cultures, a short controlled fermentation | Cheese and yogurt cultures, yogurt, cultured milk, cultured dextrose |
| `fermentation_additive` | Purified additives made by microbes | Citric acid, xanthan gum, microbial enzymes, lactic acid |
| `alcohol` | Alcohol used as an ingredient | Wine, rum, cooking wine, mirin |
| `alcohol_trace` | Trace alcohol from flavor extracts | Vanilla and other extracts, alcohol carriers in natural flavors |
| `many_seeded` | Many-seeded foods (a traditional Jain restriction) | Eggplant, tomato, okra, figs, strawberries, kiwi |
| `cereal_grass` | Young cereal grasses, apart from wheatgrass | Barley grass, oat grass |
| `plant` | Every other plant | Corn, soy, wheat, cane sugar |
| `synthetic` | Synthetic or mineral | Many vitamins, calcium carbonate |

## The three diets

✅ allowed · ❌ always excluded · ⚙️ a setting, with its default shown

| Category | Vegetarian | Vegan | Jain (Standard) | Jain (Strict) |
|---|---|---|---|---|
| `slaughter` | ❌ | ❌ | ❌ | ❌ |
| `egg` | ⚙️ avoid | ❌ | ❌ | ❌ |
| `dairy` | ✅ | ❌ | ✅ | ✅ |
| `butter` | ✅ | ❌ | ⚙️ allow | ⚙️ avoid |
| `rennet_byproduct` | ⚙️ avoid | ❌ | ⚙️ avoid | ⚙️ avoid |
| `insect` | ❌ | ❌ | ❌ | ❌ |
| `bee` | ✅ | ❌ | ⚙️ avoid | ⚙️ avoid |
| `wool` | ✅ | ⚙️ avoid | ⚙️ allow | ⚙️ avoid |
| `processing_aid` | ⚙️ allow | ⚙️ avoid | ⚙️ avoid | ⚙️ avoid |
| `anantkay` | ✅ | ✅ | ❌ | ❌ |
| `anantkay_dried` | ✅ | ✅ | ⚙️ avoid | ⚙️ avoid |
| `beet_sugar` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `fungi` | ✅ | ✅ | ❌ | ❌ |
| `yeast` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `fermented` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `cultured` | ✅ | ✅ | ⚙️ allow | ⚙️ allow |
| `fermentation_additive` | ✅ | ✅ | ⚙️ allow | ⚙️ allow |
| `alcohol` | ✅ | ✅ | ❌ | ❌ |
| `alcohol_trace` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `many_seeded` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `cereal_grass` | ✅ | ✅ | ⚙️ allow | ⚙️ avoid |
| `plant`, `synthetic` | ✅ | ✅ | ✅ | ✅ |

### Vegetarian

No meat, poultry, fish, or seafood, and nothing that comes from killing an animal: no gelatin, animal fat, animal rennet, or animal enzymes. No insects killed in production (carmine, shellac). Dairy and honey are fine.

| Setting | Default | Why |
|---|---|---|
| Avoid eggs | On | Indian vegetarian convention. Turn it off for Western ovo-lacto vegetarians. |
| Avoid whey/lactose from animal-rennet cheese | On | Strict vegetarians treat rennet by-products like rennet itself. |
| Avoid animal processing aids (bone-char sugar) | Off | Most vegetarians don't track processing aids. Very strict users can turn it on. |

### Vegan

No animal-derived ingredients at all. That means everything vegetarian excludes, plus eggs, all dairy, and honey and other bee products. Lanolin is avoided by default.

| Setting | Default | Why |
|---|---|---|
| Avoid animal processing aids (bone-char sugar, fining) | On | Most vegans avoid bone-char sugar. |
| Avoid lanolin | On | Lanolin comes from wool, so it isn't vegan. Users who accept it can turn this off. |

### Jain

Vegetarian without eggs, plus:

- no honey or other bee products (a setting, on by default)
- no roots, bulbs, tubers, or sprouts (anantkay)
- no mushrooms or other fungi
- no alcohol (trace alcohol from flavor extracts is a setting)

Dairy, including ghee, is fine.

Traditional lists of forbidden foods (abhakshya) differ between texts and between households. That's why everything beyond the core is a setting, grouped into two presets.

| Setting | Standard | Strict |
|---|---|---|
| Avoid honey & other bee products (beeswax, royal jelly) | On | On |
| Avoid whey/lactose from animal-rennet cheese | On | On |
| Avoid trace alcohol from flavor extracts (vanilla extract) | Off | On |
| Avoid sugar refined from beets | Off | On |
| Avoid lanolin | Off | On |
| Avoid animal processing aids (bone-char sugar) | On | On |
| Avoid dried ginger, turmeric & dried root spices | On | On |
| Avoid yeast & long-fermented foods (vinegar, soy sauce, sourdough) | Off | On |
| Avoid foods made with added cultures (yogurt, cheese) | Off | Off |
| Avoid butter | Off | On |
| Avoid many-seeded foods (eggplant, tomato, okra, figs, strawberries) | Off | On |
| Avoid barley grass & oat grass | Off | On |
| Avoid purified fermentation-made additives (citric acid, xanthan gum, microbial enzymes) | Off | Off* |

\* Off even in Strict, because turning it on flags most packaged food.

**Out of scope** are rules that aren't about ingredients: eating after sunset, freshness windows, and combining raw dairy with pulses (dvidal).

## App-wide settings

| Setting | Default | Notes |
|---|---|---|
| Treat "Can't confirm" as No | On | The label still reads "Can't confirm", so the user knows why. It just won't count as safe in filters and lists. |
| Market | US | Some rules depend on the market: what "spices" can include, allergen labeling, and recipes, which differ by country. |

## Personal overrides

Users can personalize the shared definitions on their own device:

- change any category's setting for a diet, beyond the listed settings
- mark a specific ingredient as always OK or always avoid

Overrides sit on top of the shared definitions and only change that user's own verdicts. When a verdict depends on an override, the app says so ("Allowed by your override"). Overrides are stored on the device for now and will sync once accounts exist.

## Label-reading rules (for the parser)

Rules 3 and 4 are handled by the parser in `packages/engine/src/parser`. It also pulls out:

- allergen statements: "Contains:", and "Allergen Note:" on Indian labels
- cross-contact warnings: "May contain", including the misprint "May contains", and facility statements that name what they share ("Made in a facility that also processes peanuts"). A facility statement that names nothing it shares, or says what it doesn't ("Made in a peanut-free facility", "... that never processes peanuts"), is a note, so the result's "May contain" note never lists it
- where the ingredients come from, which goes into the notes: "Flour and malt: origin France", and in the list, inside brackets or out, "Product of Vietnam", "Made in U.S.A.", "Imported from Italy" or "Country of origin: India", with any countries listed after it and a comma between them ("Product of Brazil, India, Vietnam"). It's a note only when countries follow, so "packed in pork casing" and "product of animal origin" stay ingredients. A semicolon or a new sentence ends the list of countries, and so does anything that isn't a country. A country whose name is also another word (Turkey, Chile, Brazil, Jordan, Jamaica, Ceylon, Guinea, Georgia, Niger, Malta, Togo, US, America) is a place only straight after "product of", "country of origin", "imported from" or "grown in", which can only name a country, and never after "the": "Made in turkey" can say what stuffing was cooked in, and in "Product of USA, Turkey" the turkey stays an ingredient. "Product of Turkey" reads as the country even though a badly translated label could mean the bird (decided 2026-11-23): it fixed dried apricots that were a wrong No, and US labels name turkey meat as "turkey", not "product of turkey". When in doubt the parser keeps an item as an ingredient, so a misreading gives a wrong No or Incomplete rather than hiding something
- a sentence like "Refined sunflower oil is used as a processing aid", which becomes an ingredient

Inside brackets, a period printed where a comma should be separates ingredients too: "cheese (milk. salt. enzymes)". It isn't read that way after an initial, an abbreviation or before a number ("L. acidophilus", "vit. B6", "Red No. 40"), nor before "or", "one or more of" or "contains soy", which would change what the whole list means.

Rules 1, 2 and 5 are handled by the matcher in `packages/engine/src/matcher`, which also marks every ingredient it can't find as unknown (rule 8). The verdicts in `packages/engine/src/judge` apply rules 3, 4, 6 and 8 (see "How a verdict is decided"). Rule 7 is built into the "Spices (US label)" entry; other markets aren't supported yet.

1. **Longest match wins.** "Cocoa butter" isn't butter, "eggplant" isn't egg, and "microbial enzymes" isn't "enzymes". Matching uses whole words, and ignores case, accents, simple plurals, British spellings, dotted abbreviations ("M.S.G.") and a few common misspellings. "Chilli" is the exception: it stays apart from "chili" (decided 2026-11-22).
2. **Qualifiers settle the question:** vegetable, plant-based, soy, sunflower, microbial, non-animal, from algae, from lichen, organic (for cane sugar), beet.
   - The words, and what each one rules out, are in `qualifiers.json`. Beet is covered by the "beet sugar" spelling.
   - A qualifier narrows only the ingredient next to it: "soy lecithin", "lecithin (soy)", "lecithin from soy", "modified corn starch". "Soy and/or sunflower lecithin" means one of the two.
   - When a missing comma runs several ingredients together, a source in parentheses describes the one right before it: "cheddar cheese enzymes (non-animal)" is cheese and non-animal enzymes. The others in the name are judged as if it weren't there. When it can't be about that one ("enzymes salt (non-animal)"), it counts as unrecognized, so the answer is Incomplete rather than a guess. The same goes for one in the middle of a name, "glycerin (vegetable) enzymes", which isn't about the enzymes. A plant that could be a sub-ingredient, as in "vegetable oil corn starch (palm)", stays an ingredient.
   - Some names never describe what follows, nor are described by what's before: salt, enzymes, cheese cultures, sugar, citric acid, niacin and a few others. Two of those in a row are two ingredients: "salt enzymes" reads as "salt, enzymes", and the result shows the comma. The list is short on purpose, since most pairs are one name: "garlic salt", "salt caramel", "wheat flour". Splitting a name never changes the answer, because each ingredient in it was already judged.
   - It never narrows a mixture: natural and artificial flavors, spices, seasoning blends, sweetened chocolate, caramel, pasta, prepared mustard and a few others. In "natural flavor (soy)", the soy is an allergen note, not the only source.
   - Plant names like corn, soy, rice and palm are both ingredients and qualifiers. On its own, "corn" is corn. Right before another ingredient, as in "corn maltodextrin", it says where that ingredient comes from.
   - A plant's name says where something comes from, not how it was made. "Rice sugar" can still be filtered through bone char, and "olive extract" can still be carried in alcohol.
   - A qualifier that contradicts the ingredient, like "vegan butter", is ignored and flagged, because it means the spelling matched the wrong thing. "Animal" is never ignored: "microbial/animal enzymes" is Incomplete.
   - Qualifiers that can't all be true, like "enzymes (microbial/animal)", mean one of them, so the ingredient can still come from either.
   - Descriptors like "natural", "nonfat", "pasteurized" and the nut trade's "R/S" (roasted and salted; "R-S" and "R S" read the same) don't change the source. "Flavor" isn't one: "butter flavor" is read as butter plus natural flavors.
3. **Sub-ingredients in parentheses, or after a section header, are checked one by one** and replace the parent when they're complete. For example, "cheese (milk, salt, cultures, microbial enzymes)".
4. **"And/or" lists and "contains one or more of" lists are alternatives.** "Lard and/or soybean oil" may come from `slaughter` or `plant`.
5. **E-numbers and INS numbers are the same thing:** E471 = INS 471 = (471). A variant like "501(i)" counts as 501, and so do "501i" and "501 i" with two or more letters ("500ii", "503 ii"), as Indian labels print them. "(508 & 412)" is two numbers.
6. **US allergen statements count as evidence.** US law requires milk, egg, fish, and shellfish to be declared even inside flavors and enzymes. So a US label with no "Contains: Milk, Egg" rules out dairy and egg in "natural flavors". It can't rule out meat, which isn't an allergen.
7. **US "spices" can't include onion or garlic.** It can include dried ginger, turmeric, or horseradish. Outside the US, treat "spices" as possibly containing onion or garlic. Indian "spices & condiments" and masala blends are read that way (decided 2026-11-22).
8. **An unrecognized ingredient makes the product Incomplete** and goes to the admin queue. The AI never guesses an ingredient's status.

## When the maker uses several sources

Decided by the owner on 2026-12-16. A maker can confirm that it uses, say, both animal and microbial enzymes, and not say which product has which. Can't confirm is for what someone can still email or call about. This has been asked and answered, so it's **No** for a diet that avoids one of those sources.

- **It takes the maker's own word** that it uses each of them. A verified rule says so (`usesAll`), on a statement from the maker.
- **A rule that only leaves several sources open stays Can't confirm.** "Free of milk and eggs" doesn't say that a flavor's other possible sources are all in it.
- **A maker that won't say anything stays Can't confirm**, since nothing says it uses something the diet avoids.
- **The label still counts.** "Enzymes (microbial)" is microbial, whatever else the maker uses.
- The app gives the reason: "the maker uses both ... and ..., and doesn't say which is in this product".

## Evidence that can settle a "Can't confirm"

From strongest to weakest:

1. A written statement from the manufacturer, specific to the product and dated
2. A recognized certification:
   - Certified Vegan (Vegan Action)
   - Vegan Society trademark
   - BeVeg
   - Vegetarian Society Approved
   - India's green dot, which means vegetarian with no eggs but says nothing about Jain rules
3. A qualifier printed on the label itself
4. Community reports. These are shown, but never used in a verdict until an admin verifies them.

Every verified rule stores the ingredient text it was checked against. If a later scan shows different text, the rule goes back to "Can't confirm".

**These look like proof but aren't:**
- Kosher pareve: no meat or dairy, but eggs and fish are allowed, and kosher gelatin exists.
- Halal.
- "Plant-based" and "natural": both unregulated.
- "Non-dairy": these products can contain caseinate.

## Decisions made (2026-10-22)

1. **Vegetarian means no eggs by default**, with a setting to allow them.
2. **Whey and lactose stay strict.** They're Can't confirm for vegetarian and Jain until the rennet source is known.
3. **Beet sugar is allowed in Jain Standard and avoided in Strict**, with a setting in both. Plain "sugar" now passes Jain Standard.
4. **Trace alcohol from flavor extracts is its own setting**, separate from alcohol used as an ingredient, which always fails Jain. It's allowed in Jain Standard and avoided in Strict, with a setting in both.
5. **Yeast is allowed in Jain Standard** and avoided in Strict.
6. **Lanolin is a setting.** Vegan avoids it by default. Jain allows it in Standard and avoids it in Strict, with a setting in both. Vegetarian always allows it.
7. **Low-concern ingredients stay Can't confirm.** The `typical_source_us` hint tells the user how likely the problem source really is.
8. **Jain Standard avoids animal processing aids and dried root spices by default** (decided 2026-10-24), the same as Strict. Users can still switch either setting off. As a result, plain "sugar", "cane sugar" and US "spices" are Can't confirm for Jain Standard, and turmeric and dried ginger are No.

## Decisions made (2026-10-30)

Adding everyday ingredients (build plan step 1.3b) needed some judgement calls:

1. **Malt is allowed.** Malt is made from grain that grows above ground, and kilning ends the sprouting, so it's a plain grain rather than a sprout. Fresh sprouts are still `anantkay`.
2. **Added cultures are separate from long or natural fermentation.** A label never says how long something fermented, so the ingredient decides:
   - `fermented` covers foods fermented naturally, overnight or longer: vinegar, soy sauce, miso, tempeh, sourdough, kombucha and pickles. Jain Strict avoids these (the yeast and fermented foods setting).
   - `cultured` covers short, controlled fermentation with added cultures: cheese and yogurt cultures, yogurt, sour cream, cultured milk and cultured dextrose. Both Jain presets allow these, and a new setting lets users avoid them.
3. **Cheese molds (Penicillium) are fungi**, which Jain always excludes, so a blue cheese or brie that lists its mold is No for Jain.
4. **Leeks and chives count as onion and garlic.**
5. **Vitamin D2 can come from yeast or mushrooms:** Can't confirm for Jain Standard, No for Jain Strict.
6. **Many-seeded foods** are eggplant, figs, okra, tomato, strawberries, raspberries, blackberries, guava, kiwi, jackfruit, passion fruit and dragon fruit. Jain Strict avoids them and Jain Standard allows them, with the setting in both. Fruit or berries whose kind isn't named ("fruit juice", "mixed berries") are Can't confirm for Jain Strict. Pomegranate stays a plain plant.
7. **Bamboo shoots count as sprouts.**
8. **Amino acids** (leucine, lysine and others) are Can't confirm for vegetarians, because some are made from feathers or hair.
9. **"Chocolate" on its own is read as sweetened chocolate that may contain milk**, not as unsweetened chocolate.

The tests in `knowledge-base.test.ts` ("decided ingredient facts") pin these.

## Decisions made (2026-10-31)

From the real-label review (build plan step 1.8) and the first label test photos (step 0.4):

1. **Honey is a setting for Jain.** Both presets avoid honey and other bee products (beeswax, royal jelly, propolis, bee pollen) by default, and users who accept honey can turn it off. Vegan always avoids them, and vegetarian always allows them.
2. **"Plant-based" on the package still isn't proof.** A plant-based oat drink fortified with vitamin A palmitate stays Can't confirm for vegetarian and vegan, because the vitamin can be coated in gelatin or made from fish liver oil. A statement from the maker or a vegan certification can settle it, as a verified rule for that product.
3. **Wheatgrass is fine for Jain**: it's the young leaves of the wheat plant, not a sprout. **Barley grass and oat grass** are allowed in Jain Standard and avoided in Jain Strict, with a setting in both.

The tests in `knowledge-base.test.ts` pin the first and third. The reviewed labels in `label-review.test.ts` pin the second, along with every other verdict from the review.

## Decisions made (2026-11-22)

From adding the words common on Indian labels (build plan step 4.8e):

1. **Indian spice blends may contain onion and garlic.** India's food rules count dried onion and garlic as spices and condiments, so "spices & condiments", "condiments" and masala blends (garam, chaat, sambar and others) may come from plants, onion and garlic, or dried roots. They're Yes for vegetarian and vegan, and Can't confirm for Jain unless the label lists what's in them. Under the default settings that's the same as US "spices"; it's stricter only for a shopper who allows dried roots.
2. **"Chilli powder" is plain ground chilli.** With a double l, as Indian labels spell it ("chilli powder", "red chilli powder", "chilly powder"), it's read as ground chilli, which fits every diet. US "chili powder" and "chile powder" stay a blend that may contain garlic and onion, so they're still Can't confirm for Jain. A label that calls it a blend ("chilli powder blend") is read as one.
3. **Compounded asafoetida may hold tapioca starch.** Hing powder is asafoetida resin with gum arabic and flour or starch. Most use wheat or rice flour, but India's standard allows any edible starch, so "compounded asafoetida" may come from plants or roots: Can't confirm for Jain unless the label lists the flour. Plain "asafoetida" stays a plant.

The tests in `knowledge-base.test.ts` ("decided ingredient facts") pin all three.

## Starter ingredient list

[ingredients-starter.csv](../data/ingredients-starter.csv) has 194 entries covering 2,338 label spellings. 74 are ambiguous. The rest are definite: the everyday ingredients most US labels use (water, salt, flours, oils, vitamins, meat and fish), hidden animal ingredients, Jain roots, and a few "sounds animal, isn't" entries that prevent false alarms.

The everyday entries were picked from real labels:

- `npm run usda:sample` pulls a random sample of US products from USDA FoodData Central into `data/usda-sample.json`. It needs `USDA_FDC_API_KEY` in `.env`.
- `npm run coverage:ingredients` runs the sample through the parser and matcher, and ranks what's still unrecognized in `data/ingredient-coverage.csv`.

On the 4,837-product sample from 2026-10-29, 68.8% of products have every ingredient recognized (2.2% before step 1.3b, and 64.7% after it), and so are 95.8% of all ingredient mentions. The rest is a long tail. A sauce, base, bread, coating or filled pasta whose label doesn't list its sub-ingredients is Can't confirm, not Incomplete.

The words common on Indian packs (build plan step 4.8e) were picked the same way, from the 7,257 distinct English ingredient lists of products sold in India in Open Food Facts' export of 2026-11-17: oils (palmolein, vanaspati), pulses and flours (besan, gram, dal, atta, jowar, ragi), spices and roots by their Hindi names (jeera, haldi, kalonji, lahsun), label terms ("edible", "toned milk", "class II preservatives", "spices & condiments") and the INS numbers missing from the database. Every ingredient is now recognized in 45.5% of those lists (17.7% before), and so are 83.0% of all mentions (69.3% before). The rest is mostly cosmetics, nutrition panels and footnotes that Open Food Facts stored as ingredients.

The source of truth is the ingredient database in [packages/engine/data](../packages/engine/data): `categories.json`, `diets.json`, `ingredients.json`, and `qualifiers.json` (qualifier and descriptor words). The CSV is generated from the ingredients so they're easy to review in Excel.

To change something:
1. Edit the JSON.
2. Run `npm run build:ingredients` to regenerate the CSV.

`npm test` checks the data itself: duplicate spellings (compared the way the matcher compares them), unknown categories, missing preset defaults, qualifier words that clash with ingredient spellings, and more. CI fails if the CSV is out of date.

The JSON also holds the answers to "Where does this ingredient come from?" in the correction form (decided 2026-11-24), which `sourceAnswers` in the engine puts together:
- **`asSource`** on a category: its words for shoppers, like "Roots, bulbs, tubers or sprouts, like onion, garlic or potato". The label stays for the diet settings and the explanations.
- **`notIn` and `without`** on a category: what it takes out of a broader answer beside it, like "roots" out of `plant`, or "alcohol" on the line under it. Every category that loose evidence could call plant-based needs one, and the tests check it.
- **`wholeMixture` and `asContained`** on a category: the answers a mixture of many things gets, like "Only plants" and "It has meat, fish, gelatin or animal fat in it". `asContained` is only for a category every diet always excludes, and the validator checks it.
- **`sourceAnswers`** on an ingredient: its own answers where the category's words would read wrong or say too little, like "Made with microbial rennet" for cheese.

They change no verdict. An answer still claims the category, and a suggestion is stored with the category's label.

| Column | Meaning |
|---|---|
| `aliases` | Label spellings, including E-numbers |
| `always_contains` / `may_come_from` | Source categories, as above |
| `typical_source_us` | What it usually is in practice. This becomes the hint the app shows next to "Can't confirm". |
| `concern` | How often the problem version shows up in US products |
| `how_to_resolve` | What evidence settles it |
| `vegetarian`, `vegan`, `jain_standard`, `jain_strict` | Results under the default settings. These are computed from the categories, not entered by hand. |
| `changes_with_settings` | Which settings would change the result |

Results under the default settings across all 194 entries:

| | OK | Can't confirm | No |
|---|---|---|---|
| Vegetarian | 135 | 46 | 13 |
| Vegan | 122 | 45 | 27 |
| Jain (Standard) | 95 | 65 | 34 |
| Jain (Strict) | 76 | 67 | 51 |

## Sources

- [21 CFR 101.22: definitions of spice and natural flavor](https://www.law.cornell.edu/cfr/text/21/101.22)
- [Open Food Facts: ingredient analysis and "maybe" statuses](https://wiki.openfoodfacts.org/Ingredients_Analysis_Quality)
- [Jain vegetarianism (overview)](https://en.wikipedia.org/wiki/Jain_vegetarianism)
- [JainWorld: list of non-Jain foods](https://jainworld.com/?p=1680)
- [Jinswara forum: dried ginger and turmeric](https://forum.jinswara.com/t/use-of-dried-ginger-soonth-and-turmeric-powder/1924)
- [Vegetarian Resource Group: organic sugar and bone char](https://www.vrg.org/blog/?p=21348)
- [PETA: bone char in white sugar](https://www.peta.org/faq/are-animal-ingredients-included-in-white-sugar/)
- [Disodium inosinate sources](https://en.wikipedia.org/wiki/Disodium_inosinate)
- [Vegetarian Resource Group: ribonucleotides](https://vrg.org/blog/?p=1625)
- [Snopes: Parmesan and calf rennet](https://www.snopes.com/fact-check/parmesan-cheese-stomach-lining-calves/)
- [FSSAI: standards for salt, spices, condiments and related products, including dehydrated onion and garlic](https://www.fssai.gov.in/upload/uploadfiles/files/Chapter%202_9_Salt_Spices_Condiments%20and%20related%20products.pdf)
- [FSSAI: food additives (Appendix A), for the INS numbers and preservatives on Indian labels](https://www.fssai.gov.in/upload/uploadfiles/files/appendix_a_and_b_revised(30-12-2011).pdf)
- [ADPI: dairy permeate standard, which labels call dairy product solids, from milk or whey](https://adpi.org/ingredient-resources/dairy-whey-permeate/)
- [Open Food Facts: data export](https://world.openfoodfacts.org/data)
