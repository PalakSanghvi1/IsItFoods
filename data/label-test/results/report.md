# Label-reading test

Build plan steps 2.1 and 2.2. Each photo in `data/label-test` was sent to each model with the label-reading prompt from `supabase/functions/_shared/label-reading.ts` (versions, with their fingerprints: 1 (e15bfdd8), 2 (159986f3); earlier versions are in that file's history), and each read was compared with the list you checked. Made by `scripts/label-reading-test.ts`; the reads themselves are in `reads.json`.

11 labels. Effort is the model's thinking setting. Haiku 5.5, medium, prompt 1: 3 runs; Sonnet 5.5, medium, prompt 1: 1 run; Haiku 5.5, medium, prompt 2: 3 runs; Sonnet 5.5, medium, prompt 2: 1 run.

## Summary

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Reads that worked | 33 of 33 | 11 of 11 | 33 of 33 | 11 of 11 |
| Reads that said part of the list was unreadable | 9 | 1 | 10 | 2 |
| **Transcription** |  |  |  |  |
| Text right, ignoring case and spacing | 21 of 33 | 8 of 11 | 21 of 33 | 9 of 11 |
| Text similarity, average | 97.1% | 93.9% | 96.4% | 93.6% |
| Text similarity, worst read | 76.1% | 33.7% | 52.9% | 33.7% |
| **From the text (through our parser)** |  |  |  |  |
| Ingredients read right | 653 of 684 | 223 of 228 | 629 of 684 | 221 of 228 |
| Extra ingredients | 7 | 0 | 8 | 2 |
| Reads with the same tree | 24 of 33 | 10 of 11 | 25 of 33 | 9 of 11 |
| Reads with the allergen statements right | 32 of 33 | 10 of 11 | 32 of 33 | 10 of 11 |
| Verdicts the same as the checked list | 130 of 132 | 41 of 44 | 127 of 132 | 41 of 44 |
| Verdicts kinder than the checked list | 0 | **3** (3 wrongly Yes) | **1** (0 wrongly Yes) | **3** (3 wrongly Yes) |
| **From the model's tree** |  |  |  |  |
| Ingredients read right | 639 of 684 | 217 of 228 | – | – |
| Extra ingredients | 35 | 12 | – | – |
| Reads with the same tree | 21 of 33 | 8 of 11 | – | – |
| Reads with the allergen statements right | 33 of 33 | 10 of 11 | – | – |
| Verdicts the same as the checked list | 126 of 132 | 41 of 44 | – | – |
| Verdicts kinder than the checked list | **2** (2 wrongly Yes) | **3** (3 wrongly Yes) | – | – |
| **Cost and time** |  |  |  |  |
| Cost per read, average | $0.0021 | $0.0202 | $0.0013 | $0.0137 |
| Cost per read, most | $0.0063 | $0.0586 | $0.0027 | $0.0216 |
| Cost per 1,000 labels | $2.14 | $20.23 | $1.27 | $13.72 |
| Tokens in / out (thinking), average | 5,520 / 3,167 (2,402) | 5,520 / 919 (170) | 5,123 / 1,516 (1,166) | 5,123 / 348 (0) |
| Seconds per read, average | 12.0 | 6.5 | 6.6 | 3.6 |
| Spent on these reads | $0.0705 | $0.2226 | $0.0419 | $0.1510 |

- **Text similarity** is 100% minus the share of characters that would have to change.
- **Ingredients read right** counts every ingredient on the checked list, sub-ingredients and section headers included, found in the read. Case, accents, footnote marks and percentages are ignored.
- **Verdicts** are the engine's, for vegetarian, vegan, Jain (standard) and Jain (strict) with their default settings: 4 per read. **Kinder** means the read's verdict is better than the checked list's (say, Can't confirm where it should be No). Those are the mistakes that matter most.
- **The model's tree** is written back out as a list and put through the same parser, so both paths are compared the same way. Prompt version 1 asked for one; a dash means the prompt didn't.
- **Cost** uses the list prices: Haiku 5.5 $0.10 in and $0.50 out per million tokens, Sonnet 5.5 $2 and $10. Thinking is billed as output.

## What the shopper would see

Each setup as the app would run it. A read that failed, found no list, or said part of the list was unreadable is **in doubt**: its verdicts are never better than Incomplete, and the app asks for a clearer photo. With a fallback, Haiku reads first and only the reads it's in doubt about go to Sonnet. Verdicts come from the read's text through our parser. **Kinder** counts verdicts better than the checked list's, except Incomplete, which asks for a clearer photo rather than telling the shopper anything.

| Setup | Sent to Sonnet | Ask for a clearer photo | Verdicts the same | Verdicts kinder | Cost per 1,000 labels | Seconds per label |
| --- | --- | --- | --- | --- | --- | --- |
| Haiku 5.5, medium, prompt 1, alone |  | 9 of 33 | 117 of 132 | 0 | $2.14 | 12.0 |
| Sonnet 5.5, medium, prompt 1, alone |  | 1 of 11 | 40 of 44 | 0 | $20.23 | 6.5 |
| Haiku 5.5, medium, prompt 2, alone |  | 10 of 33 | 116 of 132 | 0 | $1.27 | 6.6 |
| Sonnet 5.5, medium, prompt 2, alone |  | 2 of 11 | 38 of 44 | 0 | $13.72 | 3.6 |
| Haiku 5.5, medium, prompt 1, then Sonnet 5.5, medium, when in doubt | 9 of 33 | 3 of 33 | 120 of 132 | 0 | $9.77 | 14.8 |
| Haiku 5.5, medium, prompt 2, then Sonnet 5.5, medium, when in doubt | 10 of 33 | 6 of 33 | 114 of 132 | 0 | $6.42 | 8.2 |

The app will also compare each read with the phone's own OCR text (step 3.6), which this test can't, so it may send a few more reads on.

## Label by label

### 01-penne: Organic penne pasta

Checked verdicts: Vegetarian Yes, Vegan Yes, Jain (standard) Yes, Jain (strict) Yes.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 1 of 1 / 1 of 1 / 1 of 1 | 1 of 1 | 1 of 1 / 1 of 1 / 1 of 1 | 1 of 1 |
| Ingredients right, from the model's tree | 1 of 1 / 1 of 1 / 1 of 1 | 1 of 1 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0008 / $0.0008 / $0.0009 | $0.0124 | $0.0007 / $0.0007 / $0.0007 | $0.0113 |
| Seconds | 3.6 / 2.7 / 3.4 | 4.0 | 3.9 / 2.3 / 2.4 | 2.2 |

### 02-masala-noodles: Masala instant noodles

Checked verdicts: Vegetarian Can't confirm, Vegan Can't confirm, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 76.1% / 92.0% | 99.6% | 99.9% / 93.0% / 99.9% | 95.8% |
| Ingredients right, from the text | 43 of 43 / 28 of 43 / 38 of 43 | 43 of 43 | 43 of 43 / 40 of 43 / 42 of 43 | 41 of 43 |
| Ingredients right, from the model's tree | 40 of 43 / 26 of 43 / 33 of 43 | 39 of 43 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / Vegetarian Incomplete; Vegan Incomplete / all 4 the same | all 4 the same | all 4 the same / all 4 the same / Vegetarian Incomplete; Vegan No | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / **kinder:** Vegetarian Yes; **kinder:** Vegan Yes / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | yes / yes / yes | no | yes / yes / yes | yes |
| Cost | $0.0040 / $0.0060 / $0.0037 | $0.0231 | $0.0027 / $0.0026 / $0.0025 | $0.0163 |
| Seconds | 28.2 / 39.5 / 22.7 | 8.4 | 18.2 / 15.6 / 15.0 | 4.7 |

Haiku 5.5, medium, prompt 1, run 1:

- Missed, from the tree: 508 & 412; acidity regulators and humectant; 501 & 500
- Extra, from the tree: 412; acidity regulators; 501; 500; humectant; 508
- The model said it couldn't read: Left edge of the list is cut off in the photo, so the first words of the Noodles line (before 'oodles') are not fully visible; The lower-right lines of the list (around Refined wheat flour (Maida), Sugar, Starch and the Palm oil to Mineral lines) are partly covered by the thumb and their exact line breaks are uncertain

Haiku 5.5, medium, prompt 1, run 2:

- Text: left out `Refined wheat flour (Maida), Sugar, Starch, Palm oil, Iodized salt, Thickener (508), Acidity regulator (330), Flavour enhancer (635), Colour (150d), Mineral and Wheat gluten.` (after "Hydrolysed groundnut protein,")
- Missed, from the text: refined wheat flour; maida; sugar; starch; palm oil; iodized salt; thickener; 508; acidity regulator; 330; flavour enhancer; 635; colour; 150d; mineral and wheat gluten
- Extra, from the text: allergen note; contains wheat & nut
- Missed, from the tree: 508 & 412; acidity regulators and humectant; 501 & 500; refined wheat flour; maida; sugar; starch; palm oil; iodized salt; thickener; acidity regulator; 330; flavour enhancer; 635; colour; 150d; mineral and wheat gluten
- Extra, from the tree: 412; acidity regulators; 501; 500; humectant
- The model said it couldn't read: Part of the Masala ingredient list between 'Hydrolysed groundnut protein' and the 'Allergen Note' is covered by the thumb and blurred by glare, so it is left out; the 'Refined' / 'Palm oil' / 'Sugar, Starch' / 'Mineral and Wheat gluten' wording in that section could not be read with certainty.

Haiku 5.5, medium, prompt 1, run 3:

- Text: added `Clove powder,` (after "Black pepper powder,")
- Text: left out `Clove powder,` (after "Toasted onion powder,")
- Text: left out `wheat flour (Maida), Sugar, Starch,` (after "groundnut protein, Refined")
- Missed, from the text: refined wheat flour; maida; sugar; starch; palm oil
- Extra, from the text: refined palm oil
- Missed, from the tree: maida; 508 & 412; acidity regulators and humectant; 501 & 500; refined wheat flour; maida; sugar; starch; palm oil; mineral and wheat gluten
- Extra, from the tree: 412; acidity regulators; 501; 500; humectant; refined palm oil; 508
- The model said it couldn't read: Lower end of the masala ingredient list, roughly from Mineral onward, is hidden by the thumb and glare, so the final ingredients after Colour (150d) and the Mineral and Wheat gluten entry could not be read with certainty

Sonnet 5.5, medium, prompt 1:

- Text: printed `(ii))`, read `(i))` (after "(501(i) & 500")
- Text: printed `(Onion`, read `[Onion` (after "Mixed Spices (26.2%)")
- Text: printed `powder),`, read `powder],` (after "cardamom powder, Nutmeg")
- Missed, from the tree: 508 & 412; acidity regulators and humectant; 501 & 500; mineral and wheat gluten
- Extra, from the tree: 412; acidity regulators; 501; 500; humectant; 508; mineral; wheat gluten

Haiku 5.5, medium, prompt 2, run 1:

- Text: printed `INGREDIENTS`, read `INGREDIENTS:`
- The model said it couldn't read: Lower middle of the Masala and seasoning portion of the list, partly covered by the thumb and fingers (roughly from 'Refined wheat flour (Maida), Sugar, Starch' through 'Colour (150d)'), so some words there are uncertain; The rotated text is partly cut off at the left edge of the package, so the start of the Noodles line and its heading may be incomplete

Haiku 5.5, medium, prompt 2, run 2:

- Text: left out `wheat flour (Maida), Sugar, Starch,` (after "groundnut protein, Refined")
- Text: added `Sugar, Starch,` (after "Flavour enhancer (635),")
- Missed, from the text: refined wheat flour; maida; palm oil
- Extra, from the text: refined palm oil
- The model said it couldn't read: Masala seasoning section at the bottom left of the list, partly covered by the thumb and fingers and in glare, including the wording around Refined wheat flour (Maida), Sugar and Starch and the Flavour enhancer and Colour entries

Haiku 5.5, medium, prompt 2, run 3:

- Text: printed `(Maida),`, read `(Maida,` (after "Refined wheat flour")
- Missed, from the text: mineral and wheat gluten
- Extra, from the text: mineral and wheat gluten. allergen note: contains wheat & nut. may contain milk; oats and soy
- The model said it couldn't read: The lower part of the Masala ingredient list, where the photographer's thumb covers the text around 'Colour (150d)' and the 'Refined' / 'Palm oil' words, is partly hidden and was read from the visible fragments, so that section may be inaccurate.

Sonnet 5.5, medium, prompt 2:

- Text: printed `(ii))`, read `(i))` (after "(501(i) & 500")
- Text: added `Palm oil, Sugar, Starch,` (after "groundnut protein, Refined")
- Text: left out `Sugar, Starch, Palm oil,` (after "wheat flour (Maida),")
- Missed, from the text: refined wheat flour; palm oil
- Extra, from the text: refined palm oil; wheat flour
- The model said it couldn't read: The start of each line of the ingredient list is cut off by the edge of the pack and a finger, so the first letters of the lines are partly missing (read as 'INGREDIENTS', 'Noodles', 'Thickeners', 'Masala', 'chilli powder', 'powder', 'Green cardamom', 'Wheat flour', 'Regulator', 'Allergen Note'). These are inferred from the visible fragments.; The bracket after 'Acidity regulators' ('501(i) & 500 (i)') is partly hard to read at the line end.

### 03-dark-chocolate-fruit: Dark chocolate with fruit-flavored centers (açaí and blueberry)

Checked verdicts: Vegetarian No, Vegan No, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 99.5% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 28 of 28 / 28 of 28 / 28 of 28 | 28 of 28 | 28 of 28 / 28 of 28 / 28 of 28 | 28 of 28 |
| Ingredients right, from the model's tree | 28 of 28 / 28 of 28 / 28 of 28 | 28 of 28 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / yes | no |
| Cost | $0.0019 / $0.0020 / $0.0021 | $0.0222 | $0.0012 / $0.0014 / $0.0013 | $0.0151 |
| Seconds | 11.7 / 11.3 / 11.6 | 7.2 | 6.6 / 7.9 / 6.4 | 5.2 |

Haiku 5.5, medium, prompt 1, run 1:

- Text: added `ⓤD` (after "PGPR, CONFECTIONER'S GLAZE.")
- Extra, from the text: ud

Haiku 5.5, medium, prompt 2, run 3:

- The model said it couldn't read: The small symbol printed after CONFECTIONER'S GLAZE is not clear enough to identify

### 04-protein-bar: Tiramisu flavored crispy protein bar

Checked verdicts: Vegetarian Can't confirm, Vegan Can't confirm, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 97.2% / 97.2% / 97.2% | 100.0% | 97.2% / 97.2% / 100.0% | 100.0% |
| Ingredients right, from the text | 27 of 28 / 27 of 28 / 27 of 28 | 28 of 28 | 27 of 28 / 27 of 28 / 28 of 28 | 28 of 28 |
| Ingredients right, from the model's tree | 28 of 28 / 28 of 28 / 28 of 28 | 28 of 28 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | yes / no / no | no | no / no / no | no |
| Cost | $0.0022 / $0.0028 / $0.0020 | $0.0204 | $0.0012 / $0.0013 / $0.0015 | $0.0138 |
| Seconds | 13.1 / 14.9 / 10.6 | 7.9 | 6.7 / 5.8 / 7.1 | 4.1 |

Haiku 5.5, medium, prompt 1, run 1:

- Text: added `SOY PROTEIN` (after "TAPIOCA STARCH, SALT),")
- Missed, from the text: polydextrose
- Extra, from the text: soy protein polydextrose
- Extra, from the tree: soy protein
- The model said it couldn't read: Punctuation between 'SOY PROTEIN' at the end of the second line and 'POLYDEXTROSE' at the start of the third line is unclear; it is transcribed without a comma and split into two entries

Haiku 5.5, medium, prompt 1, run 2:

- Text: added `SOY PROTEIN` (after "TAPIOCA STARCH, SALT),")
- Missed, from the text: polydextrose
- Extra, from the text: soy protein polydextrose
- Extra, from the tree: soy protein

Haiku 5.5, medium, prompt 1, run 3:

- Text: added `SOY PROTEIN` (after "TAPIOCA STARCH, SALT),")
- Missed, from the text: polydextrose
- Extra, from the text: soy protein polydextrose
- Extra, from the tree: soy protein

Haiku 5.5, medium, prompt 2, run 1:

- Text: added `SOY PROTEIN` (after "TAPIOCA STARCH, SALT),")
- Missed, from the text: polydextrose
- Extra, from the text: soy protein polydextrose

Haiku 5.5, medium, prompt 2, run 2:

- Text: added `SOY PROTEIN` (after "TAPIOCA STARCH, SALT),")
- Missed, from the text: polydextrose
- Extra, from the text: soy protein polydextrose

### 05-dried-strawberries: Organic dried strawberries

Checked verdicts: Vegetarian Yes, Vegan Yes, Jain (standard) Yes, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 3 of 3 / 3 of 3 / 3 of 3 | 3 of 3 | 3 of 3 / 3 of 3 / 3 of 3 | 3 of 3 |
| Ingredients right, from the model's tree | 3 of 3 / 3 of 3 / 3 of 3 | 3 of 3 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0012 / $0.0011 / $0.0011 | $0.0144 | $0.0010 / $0.0009 / $0.0009 | $0.0127 |
| Seconds | 5.4 / 4.9 / 5.0 | 3.6 | 4.7 / 3.5 / 3.7 | 3.4 |

### 06-olives: Pitted olives (can)

Checked verdicts: Vegetarian Yes, Vegan Yes, Jain (standard) Yes, Jain (strict) Yes.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 98.6% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 |
| Ingredients right, from the model's tree | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0011 / $0.0011 / $0.0010 | $0.0127 | $0.0008 / $0.0008 / $0.0008 | $0.0111 |
| Seconds | 6.1 / 5.5 / 4.8 | 2.7 | 3.1 / 3.0 / 2.8 | 1.7 |

Haiku 5.5, medium, prompt 2, run 1:

- Text: printed `OLIVES, WATER,`, read `OLIVES,WATER,` (after "INGREDIENTS")

### 07-protein-powder: Organic plant-based protein powder with 50 superfoods

Checked verdicts: Vegetarian Can't confirm, Vegan Can't confirm, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 78.2% / 82.5% / 90.0% | 99.9% | 52.9% / 71.9% / 78.4% | 100.0% |
| Ingredients right, from the text | 76 of 83 / 83 of 83 / 82 of 83 | 83 of 83 | 35 of 83 / 83 of 83 / 83 of 83 | 83 of 83 |
| Ingredients right, from the model's tree | 76 of 83 / 83 of 83 / 82 of 83 | 83 of 83 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | Vegetarian Incomplete; Vegan Incomplete; **kinder:** Jain (standard) Incomplete / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | yes / yes / no | no | yes / yes / yes | no |
| Cost | $0.0062 / $0.0059 / $0.0063 | $0.0586 | $0.0021 / $0.0022 / $0.0026 | $0.0216 |
| Seconds | 37.1 / 34.7 / 36.5 | 22.5 | 12.7 / 12.7 / 15.5 | 6.4 |

Haiku 5.5, medium, prompt 1, run 1:

- Text: added `BROCCOLI SPROUT*,` (after "SPROUT*, ALFALFA SPROUT*,")
- Text: left out `BROCCOLI SPROUT*, SUNFLOWER SEED SPROUT*, ACAI*, WHEAT GRASS*, BARLEY GRASS*, OAT GRASS*, PINEAPPLE*, TURMERIC*,` (after "SPROUT*, ADZUKI SPROUT*,")
- Text: added `RASPBERRY*, CAULIFLOWER*,` (after "BELL PEPPER*, BLACKBERRY*,")
- Text: added `CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*,` (after "BLACKBERRY*, BRUSSELS SPROUT*,")
- Text: printed `PARSLEY*, RASPBERRY*, CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*), AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*,`, read `PARSLEY*),` (after "ONION*, WILD BLUEBERRY*,")
- Text: added `AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*,` (after "(AMLA FRUIT EXTRACT*),")
- Missed, from the text: sunflower seed sprout; acai; wheat grass; barley grass; oat grass; pineapple; turmeric
- Missed, from the tree: sunflower seed sprout; acai; wheat grass; barley grass; oat grass; pineapple; turmeric
- The model said it couldn't read: Small blurred print in the superfoods blend, roughly between ADZUKI SPROUT and PARSLEY; some item names there may be misread

Haiku 5.5, medium, prompt 1, run 2:

- Text: added `BROCCOLI SPROUT*,` (after "SPROUT*, ALFALFA SPROUT*,")
- Text: printed `BROCCOLI SPROUT*,`, read `BANANA*,` (after "SPROUT*, ADZUKI SPROUT*,")
- Text: printed `BANANA*,`, read `GREEN BELL PEPPER*,` (after "GRASS*, PINEAPPLE*, TURMERIC*,")
- Text: left out `GREEN BELL PEPPER*,` (after "STRAWBERRY*, TART CHERRY*,")
- Text: added `CAULIFLOWER*,` (after "BELL PEPPER*, BLACKBERRY*,")
- Text: added `CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*,` (after "BLACKBERRY*, BRUSSELS SPROUT*,")
- Text: printed `RASPBERRY*, CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*), AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*,`, read `RASPBERRY*),` (after "WILD BLUEBERRY*, PARSLEY*,")
- Text: added `AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*,` (after "(AMLA FRUIT EXTRACT*),")
- The model's tree nests some ingredients differently.
- The model said it couldn't read: Very small print in the ORGAIN ORGANIC 50 SUPERFOODS BLEND sub-list and the vitamin, probiotic and stevia lines is hard to resolve at this photo's resolution; the order and some items there may be misread

Haiku 5.5, medium, prompt 1, run 3:

- Text: left out `MILLET SPROUT*,` (after "SPROUT*, AMARANTH SPROUT*,")
- Text: added `BROCCOLI SPROUT*,` (after "SPROUT*, ALFALFA SPROUT*,")
- Text: left out `BROCCOLI SPROUT*,` (after "SPROUT*, ADZUKI SPROUT*,")
- Text: added `CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*,` (after "BLACKBERRY*, BRUSSELS SPROUT*,")
- Text: printed `RASPBERRY*, CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*),`, read `RASPBERRY*),` (after "WILD BLUEBERRY*, PARSLEY*,")
- Missed, from the text: millet sprout
- Missed, from the tree: millet sprout

Sonnet 5.5, medium, prompt 1:

- Text: printed `GUM*,`, read `GUM,` (after "SEA SALT, GUAR")

Haiku 5.5, medium, prompt 2, run 1:

- Text: left out `QUINOA SPROUT*, AMARANTH SPROUT*, MILLET SPROUT*, GARBANZO BEAN SPROUT*, ALFALFA SPROUT*, PUMPKIN SEED SPROUT*, FLAX SPROUT*, BUCKWHEAT SPROUT*, LENTIL SPROUT*, ADZUKI SPROUT*, BROCCOLI SPROUT*, SUNFLOWER SEED SPROUT*, ACAI*, WHEAT GRASS*, BARLEY GRASS*, OAT GRASS*, PINEAPPLE*, TURMERIC*, BANANA*, CRANBERRY*, MANGO*, BEET*, BROCCOLI*, CARROT*, SPINACH*, TOMATO*, STRAWBERRY*, TART CHERRY*, GREEN BELL PEPPER*, BLACKBERRY*, BRUSSELS SPROUT*, GINGER*, GARLIC*, ONION*, WILD BLUEBERRY*, PARSLEY*, RASPBERRY*, CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*), AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*, SEA SALT, GUAR` (after "BUCKWHEAT*, CINNAMON*, CHIA*,")
- Missed, from the text: quinoa sprout; amaranth sprout; millet sprout; garbanzo bean sprout; alfalfa sprout; pumpkin seed sprout; flax sprout; buckwheat sprout; lentil sprout; adzuki sprout; broccoli sprout; sunflower seed sprout; acai; wheat grass; barley grass; oat grass; pineapple; turmeric; banana; cranberry; mango; beet; broccoli; carrot; spinach; tomato; strawberry; tart cherry; green bell pepper; blackberry; brussels sprout; ginger; garlic; onion; wild blueberry; parsley; raspberry; cauliflower; cabbage; asparagus; celery; cucumber; agave inulin fiber; reb a; stevia extract; sea salt; guar gum; probiotic blend
- Extra, from the text: gum; probiotic blend . certified organic ingredients
- The model said it couldn't read: Middle of the ingredient list, from roughly the sprout and superfood-blend items after CHIA through the fruit and vegetable items before GUM, is too small and blurred to read with certainty and has been left out; Some items in the first lines of the list (for example the ORGAIN CREAMER BASE and PROTEIN BLEND parentheticals) may be affected by blur and should be checked against the package

Haiku 5.5, medium, prompt 2, run 2:

- Text: added `BROCCOLI SPROUT*,` (after "SPROUT*, ALFALFA SPROUT*,")
- Text: left out `BROCCOLI SPROUT*, SUNFLOWER SEED SPROUT*, ACAI*, WHEAT GRASS*, BARLEY GRASS*, OAT GRASS*, PINEAPPLE*, TURMERIC*,` (after "SPROUT*, ADZUKI SPROUT*,")
- Text: added `CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*,` (after "BLACKBERRY*, BRUSSELS SPROUT*,")
- Text: printed `CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*), AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*, SEA SALT,`, read `TURMERIC*, PINEAPPLE*, WHEAT GRASS*, BARLEY GRASS*, OAT GRASS*, SUNFLOWER SEED SPROUT*, ACAI*,` (after "BLUEBERRY*, PARSLEY*, RASPBERRY*,")
- Text: added `GUAVA*, HOLY BASIL*, LEMON EXTRACT*),` (after "GUM*, XANTHAN GUM,")
- Text: added `AGAVE INULIN FIBER*, REB A (STEVIA EXTRACT)*, SEA SALT,` (after "(AMLA FRUIT EXTRACT*),")
- Text: printed `BLEND (GUAVA*, HOLY BASIL*, LEMON EXTRACT*),`, read `BLEND,` (after "BASED B VITAMIN")
- The model said it couldn't read: Small print in the middle of the list (roughly the sprout and vegetable names and the stevia/sea salt/gum entries) is soft and blurred in the photo; the exact wording and order there may not be accurate; Parenthetical of the ORGANIC FOOD BASED B VITAMIN BLEND entry is not legible

Haiku 5.5, medium, prompt 2, run 3:

- Text: added `BROCCOLI SPROUT*,` (after "SPROUT*, ALFALFA SPROUT*,")
- Text: left out `BROCCOLI SPROUT*,` (after "SPROUT*, ADZUKI SPROUT*,")
- Text: added `CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*,` (after "BLACKBERRY*, BRUSSELS SPROUT*,")
- Text: printed `CAULIFLOWER*, CABBAGE*, ASPARAGUS*, CELERY*, CUCUMBER*),`, read `GUAR GUM*, XANTHAN GUM, GUAVA*, HOLY BASIL*, LEMON EXTRACT*),` (after "BLUEBERRY*, PARSLEY*, RASPBERRY*,")
- Text: left out `GUAR GUM*, XANTHAN GUM,` (after "EXTRACT)*, SEA SALT,")
- Text: printed `(GUAVA*, HOLY BASIL*, LEMON EXTRACT*),`, read `(BIFIDOBACTERIUM LONGUM, BIFIDOBACTERIUM BREVE, PEDIOCOCCUS ACIDILACTICI),` (after "B VITAMIN BLEND")
- Text: printed `BIFIDOBACTERIUM LONGUM, BIFIDOBACTERIUM BREVE, PEDIOCOCCUS ACIDILACTICI).`, read `...).` (after "COAGULANS, LACTIPLANTIBACILLUS PLANTARUM,")
- The model said it couldn't read: Superfoods section of the list is very small and slanted; exact order and spelling of some items near the middle, such as the sprout names and the GUAR GUM / XANTHAN GUM area, may not be certain; Probiotic blend strain list at the end is cut off at the lower edge of the photo after LACTIPLANTIBACILLUS PLANTARUM

### 08-enchilada-sauce: Red enchilada sauce

Checked verdicts: Vegetarian Can't confirm, Vegan Can't confirm, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 17 of 17 / 17 of 17 / 17 of 17 | 17 of 17 | 17 of 17 / 17 of 17 / 17 of 17 | 17 of 17 |
| Ingredients right, from the model's tree | 17 of 17 / 17 of 17 / 17 of 17 | 17 of 17 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0011 / $0.0011 / $0.0011 | $0.0158 | $0.0006 / $0.0007 / $0.0006 | $0.0120 |
| Seconds | 6.3 / 4.6 / 4.1 | 4.2 | 1.6 / 2.5 / 1.7 | 2.1 |

### 09-herb-crackers: Wheat malt and Provençal herb crackers

Checked verdicts: Vegetarian Yes, Vegan No, Jain (standard) No, Jain (strict) No.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 98.3% / 98.3% / 98.0% | 33.7% | 98.0% / 98.3% / 95.4% | 33.7% |
| Ingredients right, from the text | 10 of 10 / 10 of 10 / 10 of 10 | 5 of 10 | 10 of 10 / 10 of 10 / 9 of 10 | 5 of 10 |
| Ingredients right, from the model's tree | 10 of 10 / 10 of 10 / 10 of 10 | 5 of 10 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, **wrong** | right, right / right, right / right, right | right, **wrong** |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | **kinder:** Vegan Yes; **kinder:** Jain (standard) Yes; **kinder:** Jain (strict) Yes | all 4 the same / all 4 the same / all 4 the same | **kinder:** Vegan Yes; **kinder:** Jain (standard) Yes; **kinder:** Jain (strict) Yes |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | **kinder:** Vegan Yes; **kinder:** Jain (standard) Yes; **kinder:** Jain (strict) Yes | – / – / – | – |
| Said part was unreadable | yes / yes / yes | yes | yes / yes / yes | yes |
| Cost | $0.0020 / $0.0019 / $0.0020 | $0.0151 | $0.0016 / $0.0018 / $0.0017 | $0.0137 |
| Seconds | 12.1 / 11.3 / 12.5 | 4.4 | 9.6 / 11.4 / 10.9 | 4.5 |

Haiku 5.5, medium, prompt 1, run 1:

- Text: printed `France; Provençal`, read `France - Provence` (after "and malt: origin")
- The model said it couldn't read: In the English ingredient list, the text between "Ammonium bicarbonate," and "Sugar," is hidden by the bag's edge and fold, so one or more ingredients there can't be read; The end of the "Salt" and "MILK protein" line is partly obscured by the fold; The "Contains" allergen statement, if printed below the cross-contact line, is cut off at the bottom edge of the bag

Haiku 5.5, medium, prompt 1, run 2:

- Text: printed `France; Provençal`, read `France - provence` (after "and malt: origin")
- The model said it couldn't read: Ingredient list after 'Ammonium bicarbonate' is hidden by the bag fold, so any further ingredient (possibly sodium bicarbonate) cannot be read; The word 'Herbs' in 'Blend of Herbs' is partly obscured by the fold; The end of the 'May contains' statement at the bottom edge is cut off after 'and soya'

Haiku 5.5, medium, prompt 1, run 3:

- Text: printed `France; Provençal`, read `France - provence` (after "and malt: origin")
- Text: printed `contains`, read `contain` (after "herbs EU/non-EU. May")
- The model said it couldn't read: Between 'Ammonium bicarbonate' and 'Sugar' the English text is cut off at the right edge of the bag, so any further ingredient there is unreadable; Wording of the herb blend and the 'France - provence herbs' origin note is partly obscured by the bag fold; 'Salt' and 'MILK protein' are partly obscured near the fold; The end of the cross-contact statement ('hazelnut' and 'soya') is partly cut off at the bag edge

Sonnet 5.5, medium, prompt 1:

- Text: printed `bicarbonate, Sugar, WHEAT Gluten, Blend of herbs with garlic and onions (2,2%), Salt, MILK protein. Flour and malt: origin France; Provençal herbs EU/non-EU. May contains traces of sesame, egg, hazelnut and soya.`, read `bicarbonate` (after "maize starch, Ammonium")
- Missed, from the text: sugar; wheat gluten; blend of herbs with garlic and onions; salt; milk protein
- Missed, from the tree: sugar; wheat gluten; blend of herbs with garlic and onions; salt; milk protein
- May contain: read none, checked sesame; egg; hazelnut; soya
- The model said it couldn't read: The English ingredient list is cut off at the right edge from after 'Ammonium bicarbonate' onward: raising agents, sodium bicarbonate, Sugar, WHEAT Gluten, Blend of herbs with garlic and onions, Salt, milk protein, dextrose and black pepper are only partly visible; The English origin note ('Flour and malt: origin France, Provence herbs EU/non-EU') is partly obscured at the right edge; The 'May contain traces of sesame, egg, hazelnut, soy' statement at the bottom is partly cut off and blurred, so its allergens cannot be read with certainty

Haiku 5.5, medium, prompt 2, run 1:

- Text: printed `France; Provençal`, read `France - provence` (after "and malt: origin")
- Text: printed `contains`, read `contain` (after "herbs EU/non-EU. May")
- The model said it couldn't read: Part of the English ingredient list after 'Ammonium bicarbonate' is hidden by the folded edge and the French text, so the sodium bicarbonate entry and the text between 'bicarbonate' and 'Sugar' can't be read with certainty; 'Blend of herbs' is partly obscured near the bag's fold; The word 'Provence' in the origin note is partly covered by the fold; The end of the 'May contain' statement near the bottom edge of the bag is cut off, so the hazelnut and soya entries are only partly visible

Haiku 5.5, medium, prompt 2, run 2:

- Text: printed `France; Provençal`, read `France ; Provence` (after "and malt: origin")
- Text: printed `contains`, read `contain` (after "herbs EU/non-EU. May")
- The model said it couldn't read: Ingredient list: the part of the ingredient list after 'Ammonium bicarbonate' is hidden by a fold and glare, so the text between 'Ammonium bicarbonate' and 'Sugar' may be incomplete; Ingredient list: the words 'of herbs' after 'Blend' and the end of the 'Salt' entry are partly hidden by a fold; Cross-contact statement: the right edge of the statement is cut off, so the end of 'soya' is partly obscured

Haiku 5.5, medium, prompt 2, run 3:

- Text: left out `of herbs` (after "WHEAT Gluten, Blend")
- Text: printed `France; Provençal`, read `France -provence` (after "and malt: origin")
- Missed, from the text: blend of herbs with garlic and onions
- Extra, from the text: blend with garlic and onions
- The model said it couldn't read: Middle of the English ingredient list where the bag folds, between 'Ammonium bicarbonate' and 'Sugar' (possibly sodium bicarbonate and other items), not clearly readable; Between 'Blend' and 'with garlic and onions' in the English list, where the fold hides words; 'France -provence' and 'herbs' in the origin line are partly hidden by the fold; The end of the English 'May contains' statement at the bottom edge of the bag is cut off, so the final words may be incomplete

Sonnet 5.5, medium, prompt 2:

- Text: printed `bicarbonate, Sugar, WHEAT Gluten, Blend of herbs with garlic and onions (2,2%), Salt, MILK protein. Flour and malt: origin France; Provençal herbs EU/non-EU. May contains traces of sesame, egg, hazelnut and soya.`, read `bicarbonate` (after "maize starch, Ammonium")
- Missed, from the text: sugar; wheat gluten; blend of herbs with garlic and onions; salt; milk protein
- May contain: read none, checked sesame; egg; hazelnut; soya
- The model said it couldn't read: English ingredient list: the right edge is cut off by the curve of the pack, so the words after 'Ammonium bicarbonat' on that line and the ends of the other lines are lost; the raising agent wording, 'Sugar', the 'Blend' of herbs, salt, milk protein, dextrose and black pepper are only partly legible; The English ingredient list continues after 'Sugar, WHEAT Gluten, Blend' with words hidden at the pack edge and glare, including the text before 'protein' and 'Salt, MILK'; The 'May contain' statement at the bottom (French and English) is cut off at the right edge and partly blurred, so only 'sesame, egg' and 'soya' can be partly seen; the full list of allergens cannot be read

### 10-dried-cranberries: Dried cranberries

Checked verdicts: Vegetarian Yes, Vegan Can't confirm, Jain (standard) Can't confirm, Jain (strict) Can't confirm.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 |
| Ingredients right, from the model's tree | 4 of 4 / 4 of 4 / 4 of 4 | 4 of 4 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / all 4 the same / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0008 / $0.0008 / $0.0008 | $0.0127 | $0.0008 / $0.0007 / $0.0008 | $0.0111 |
| Seconds | 3.4 / 3.2 / 3.5 | 2.6 | 2.9 / 2.7 / 3.2 | 2.5 |

### 11-kala-khatta-syrup: Kala khatta syrup

Checked verdicts: Vegetarian Can't confirm, Vegan Can't confirm, Jain (standard) Can't confirm, Jain (strict) Can't confirm.

Where a setup was run more than once, its runs are separated by /.

|  | Haiku 5.5, medium, prompt 1 | Sonnet 5.5, medium, prompt 1 | Haiku 5.5, medium, prompt 2 | Sonnet 5.5, medium, prompt 2 |
| --- | --- | --- | --- | --- |
| Text similarity | 100.0% / 100.0% / 100.0% | 100.0% | 100.0% / 100.0% / 100.0% | 100.0% |
| Ingredients right, from the text | 7 of 7 / 7 of 7 / 7 of 7 | 7 of 7 | 7 of 7 / 7 of 7 / 7 of 7 | 7 of 7 |
| Ingredients right, from the model's tree | 5 of 7 / 4 of 7 / 5 of 7 | 5 of 7 | – / – / – | – |
| Contains / May contain | right, right / right, right / right, right | right, right | right, right / right, right / right, right | right, right |
| Verdicts, from the text | all 4 the same / all 4 the same / all 4 the same | all 4 the same | all 4 the same / all 4 the same / all 4 the same | all 4 the same |
| Verdicts, from the model's tree | all 4 the same / Vegetarian Incomplete; Vegan Incomplete; Jain (standard) Incomplete; Jain (strict) Incomplete / all 4 the same | all 4 the same | – / – / – | – |
| Said part was unreadable | no / no / no | no | no / no / no | no |
| Cost | $0.0014 / $0.0015 / $0.0016 | $0.0152 | $0.0009 / $0.0010 / $0.0009 | $0.0121 |
| Seconds | 7.1 / 7.8 / 8.5 | 4.2 | 3.6 / 4.7 / 3.8 | 2.3 |

Haiku 5.5, medium, prompt 1, run 1:

- Missed, from the tree: contains permitted synthetic food color fd&c red no.40 powder; fd&c yellow no. 5 powder & added flavour
- Extra, from the tree: contains permitted synthetic food color; fd&c red no.40 powder; fd&c yellow no. 5 powder; added flavour

Haiku 5.5, medium, prompt 1, run 2:

- Missed, from the tree: contains permitted synthetic food color fd&c red no.40 powder; fd&c yellow no. 5 powder & added flavour; natural-natue identical & artificial flavouring substances kala khatta
- Extra, from the tree: permitted synthetic food color; fd&c red no.40 powder; fd&c yellow no. 5 powder; added flavour; natural-natue identical; artificial flavouring substances kala khatta

Haiku 5.5, medium, prompt 1, run 3:

- Missed, from the tree: contains permitted synthetic food color fd&c red no.40 powder; fd&c yellow no. 5 powder & added flavour
- Extra, from the tree: contains permitted synthetic food color; fd&c red no.40 powder; fd&c yellow no. 5 powder; added flavour

Sonnet 5.5, medium, prompt 1:

- Missed, from the tree: contains permitted synthetic food color fd&c red no.40 powder; fd&c yellow no. 5 powder & added flavour
- Extra, from the tree: permitted synthetic food color; fd&c red no.40 powder; fd&c yellow no. 5 powder; added flavour

## Certifications

Not scored: the marks are described in free words, and some on your list are on the front of the package, outside the photo. Each setup's first run is shown.

**01-penne.** Checked: Certified organic by Quality Assurance International (QAI)

- Haiku 5.5, medium, prompt 1: Organic certification statement: Certified Organic By Quality Assurance International (QAI)
- Sonnet 5.5, medium, prompt 1: Certified Organic by Quality Assurance International (QAI)
- Haiku 5.5, medium, prompt 2: Organic: printed statement "Certified Organic By: Quality Assurance International (QAI)"
- Sonnet 5.5, medium, prompt 2: Certified Organic by Quality Assurance International (QAI)

**02-masala-noodles.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**03-dark-chocolate-fruit.** Checked: OU-D kosher mark (dairy); Gluten free

- Haiku 5.5, medium, prompt 1: Gluten-free mark (black badge reading GLUTEN FREE); Small kosher-style symbol after CONFECTIONER'S GLAZE, a U in a circle with D, possibly an OU-D kosher mark; small and blurry, certifier not clearly readable
- Sonnet 5.5, medium, prompt 1: Gluten Free mark; Circled D symbol (kosher dairy mark, certifier not legible)
- Haiku 5.5, medium, prompt 2: GLUTEN FREE mark (no certifier shown)
- Sonnet 5.5, medium, prompt 2: Gluten Free mark; Kosher mark (circled U with D, indicating dairy)

**04-protein-bar.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**05-dried-strawberries.** Checked: Certified organic by Kiwa BCS Öko-Garantie GmbH; The front of the pouch (seen in photos 04 and 06) has the store's own 'Vegan friendly' and gluten-free marks

- Haiku 5.5, medium, prompt 1: Certified Organic By Kiwa BCS OKO-Garantie GmbH (organic certification statement naming certifier Kiwa BCS OKO-Garantie GmbH)
- Sonnet 5.5, medium, prompt 1: Certified Organic by Kiwa BCS ÖKO-Garantie GmbH
- Haiku 5.5, medium, prompt 2: Organic: 'Certified Organic By Kiwa BCS OKO-Garantie GmbH' statement printed on package
- Sonnet 5.5, medium, prompt 2: Certified Organic By Kiwa BCS ÖKO-Garantie GmbH (printed statement)

**06-olives.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**07-protein-powder.** Checked: USDA Organic; Certified organic by QAI; Certified Plant Based; Kosher (circled U); Certified B Corporation

- Haiku 5.5, medium, prompt 1: USDA Organic seal; Certified Organic by QAI (certifier named in printed statement, QAI US-ORG-050); Certified Organic seal with globe logo (QAI); If it's Organic it's Non GMO mark; Certified B Corporation mark; Certified Plant Based mark
- Sonnet 5.5, medium, prompt 1: USDA Organic seal; Certified Organic, Quality Assurance International (QAI) seal; Certified organic by QAI US-ORG-050; If it's organic it's non GMO mark; Certified B Corporation; Certified Plant Based seal; Kosher U in a circle (OU) mark
- Haiku 5.5, medium, prompt 2: USDA Organic seal; Certified Organic seal (QAI); Certified Organic by QAI US-ORG-050 (printed statement naming certifier QAI); If it's Organic it's Non GMO seal (Non-GMO Project); Certified B Corporation mark; Certified Plant Based mark; Kosher mark (U in circle)
- Sonnet 5.5, medium, prompt 2: USDA Organic seal; Certified Organic seal (Quality Assurance International); Certified organic by QAI US-ORG-050; If It's Organic It's Non GMO mark; Certified B Corporation mark; Certified Plant Based seal; Kosher U (OU) symbol

**08-enchilada-sauce.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**09-herb-crackers.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**10-dried-cranberries.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none

**11-kala-khatta-syrup.** Checked: none

- Haiku 5.5, medium, prompt 1: none
- Sonnet 5.5, medium, prompt 1: none
- Haiku 5.5, medium, prompt 2: none
- Sonnet 5.5, medium, prompt 2: none
