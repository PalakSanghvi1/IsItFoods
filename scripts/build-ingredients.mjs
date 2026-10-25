// Builds ingredients-starter.csv from the source categories, diet definitions and ingredient rows below.
// Per-diet columns are computed, not hand-written, so they stay consistent with the definitions.
import { writeFileSync } from 'node:fs';

const OUT = process.argv[2];

const CATS = {
  slaughter: 'Meat, fish & slaughter by-products',
  egg: 'Eggs',
  dairy: 'Milk & dairy',
  butter: 'Butter',
  rennet_byproduct: 'Whey/lactose from animal-rennet cheese',
  insect: 'Insects killed in production',
  bee: 'Bee products',
  wool: 'Lanolin (sheep wool)',
  processing_aid: 'Animal-derived processing aids',
  anantkay: 'Roots, bulbs, tubers & sprouts',
  anantkay_dried: 'Dried ginger, turmeric & other dried root spices',
  beet_sugar: 'Sugar refined from beets',
  fungi: 'Mushrooms & other fungi',
  yeast: 'Yeast & yeast extracts',
  fermented: 'Fermented foods',
  fermentation_additive: 'Purified additives made by fermentation',
  alcohol: 'Alcohol',
  alcohol_trace: 'Trace alcohol from flavor extracts',
  many_seeded: 'Many-seeded foods (eggplant, figs)',
  plant: 'Other plants',
  synthetic: 'Synthetic or mineral',
};

// excluded: always off-limits. toggles: user settings; `on` means "avoid", with defaults per preset.
const DIETS = {
  vegetarian: {
    excluded: ['slaughter', 'insect'],
    toggles: {
      veg_avoid_eggs: { label: 'Avoid eggs', cats: ['egg'], presets: { default: true } },
      veg_avoid_rennet_byproducts: { label: 'Avoid whey/lactose from animal-rennet cheese', cats: ['rennet_byproduct'], presets: { default: true } },
      veg_avoid_processing_aids: { label: 'Avoid animal processing aids (bone-char sugar)', cats: ['processing_aid'], presets: { default: false } },
    },
  },
  vegan: {
    excluded: ['slaughter', 'egg', 'dairy', 'butter', 'rennet_byproduct', 'insect', 'bee'],
    toggles: {
      vegan_avoid_processing_aids: { label: 'Avoid animal processing aids (bone-char sugar, fining)', cats: ['processing_aid'], presets: { default: true } },
      vegan_avoid_lanolin: { label: 'Avoid lanolin', cats: ['wool'], presets: { default: true } },
    },
  },
  jain: {
    excluded: ['slaughter', 'egg', 'insect', 'bee', 'anantkay', 'fungi', 'alcohol'],
    toggles: {
      jain_avoid_rennet_byproducts: { label: 'Avoid whey/lactose from animal-rennet cheese', cats: ['rennet_byproduct'], presets: { standard: true, strict: true } },
      jain_avoid_beet_sugar: { label: 'Avoid sugar refined from beets', cats: ['beet_sugar'], presets: { standard: false, strict: true } },
      jain_avoid_trace_alcohol: { label: 'Avoid trace alcohol from flavor extracts', cats: ['alcohol_trace'], presets: { standard: false, strict: true } },
      jain_avoid_lanolin: { label: 'Avoid lanolin', cats: ['wool'], presets: { standard: false, strict: true } },
      jain_avoid_processing_aids: { label: 'Avoid animal processing aids (bone-char sugar)', cats: ['processing_aid'], presets: { standard: true, strict: true } },
      jain_avoid_dried_roots: { label: 'Avoid dried ginger, turmeric & dried root spices', cats: ['anantkay_dried'], presets: { standard: true, strict: true } },
      jain_avoid_yeast_fermented: { label: 'Avoid yeast & fermented foods', cats: ['yeast', 'fermented'], presets: { standard: false, strict: true } },
      jain_avoid_butter: { label: 'Avoid butter', cats: ['butter'], presets: { standard: false, strict: true } },
      jain_avoid_many_seeded: { label: 'Avoid many-seeded foods (eggplant, figs)', cats: ['many_seeded'], presets: { standard: false, strict: true } },
      jain_avoid_fermentation_additives: { label: 'Avoid purified fermentation-made additives', cats: ['fermentation_additive'], presets: { standard: false, strict: false } },
    },
  },
};

// always: categories the ingredient definitely involves.
// may: possible origins, at least one of which applies (the label doesn't say which).
const G = {
  emul: 'Emulsifiers & fats',
  enz: 'Enzymes & cheese',
  dairy: 'Dairy derivatives',
  flav: 'Flavors & seasonings',
  color: 'Colors & glazes',
  sugar: 'Sugars & starches',
  prot: 'Proteins & other additives',
  vit: 'Vitamins & nutrients',
  root: 'Roots, bulbs & tubers',
  ferm: 'Fungi, yeast & fermentation',
  seed: 'Many-seeded foods',
  fine: 'Sounds animal, isn\'t',
};

const ROWS = [
  // Emulsifiers & fats
  { id: 'mono_diglycerides', name: 'Mono- and diglycerides', group: G.emul,
    aliases: ['mono and diglycerides', 'mono- and diglycerides', 'mono & diglycerides', 'monoglycerides', 'diglycerides', 'mono- and diglycerides of fatty acids', 'glyceryl monostearate', 'E471'],
    may: ['plant', 'slaughter'], typical: 'Usually soy or palm oil in the US, but animal fat is legal and never has to be disclosed', concern: 'Medium',
    resolves: 'Label says vegetable/plant-based; manufacturer statement; vegan certification', common: 'Bread, buns, cakes, ice cream, peanut butter, margarine' },
  { id: 'mono_diglyceride_esters', name: 'Esters of mono- and diglycerides (incl. DATEM)', group: G.emul,
    aliases: ['DATEM', 'diacetyl tartaric acid esters of mono- and diglycerides', 'acetylated monoglycerides', 'lactylated mono- and diglycerides', 'citric acid esters of mono- and diglycerides', 'E472a', 'E472b', 'E472c', 'E472e'],
    may: ['plant', 'slaughter'], typical: 'Usually plant oils', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Bread, dough conditioners, whipped toppings, frostings' },
  { id: 'stearoyl_lactylates', name: 'Sodium / calcium stearoyl lactylate', group: G.emul,
    aliases: ['sodium stearoyl lactylate', 'sodium stearoyl-2-lactylate', 'SSL', 'calcium stearoyl lactylate', 'CSL', 'E481', 'E482'],
    may: ['plant', 'slaughter'], typical: 'Usually plant-derived stearic acid', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Bread, tortillas, baked goods, coffee creamers' },
  { id: 'polysorbates', name: 'Polysorbates', group: G.emul,
    aliases: ['polysorbate 60', 'polysorbate 65', 'polysorbate 80', 'E433', 'E435', 'E436'],
    may: ['plant', 'slaughter'], typical: 'Usually plant fatty acids', concern: 'Low',
    resolves: 'Manufacturer statement; vegan certification', common: 'Ice cream, frostings, whipped toppings, pickles' },
  { id: 'sorbitan_esters', name: 'Sorbitan esters', group: G.emul,
    aliases: ['sorbitan monostearate', 'sorbitan tristearate', 'sorbitan monolaurate', 'E491', 'E492', 'E493', 'E494', 'E495'],
    may: ['plant', 'slaughter'], typical: 'Usually plant fatty acids', concern: 'Low',
    resolves: 'Manufacturer statement; vegan certification', common: 'Active dry yeast, cake mixes, frostings' },
  { id: 'stearic_acid', name: 'Stearic acid / fatty acids', group: G.emul,
    aliases: ['stearic acid', 'octadecanoic acid', 'fatty acids', 'E570'],
    may: ['plant', 'slaughter'], typical: 'Usually palm or other plant oils in food; tallow is common industrially', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Candy, chewing gum, supplements' },
  { id: 'stearates', name: 'Magnesium / calcium stearate', group: G.emul,
    aliases: ['magnesium stearate', 'calcium stearate', 'salts of fatty acids', 'E470a', 'E470b'],
    may: ['plant', 'slaughter'], typical: 'Usually plant-derived, but tallow-derived is common', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Supplements, pressed candy and mints, anti-caking in spice blends' },
  { id: 'glycerin', name: 'Glycerin', group: G.emul,
    aliases: ['glycerin', 'glycerine', 'glycerol', 'E422'],
    may: ['plant', 'slaughter', 'synthetic'], typical: 'Usually plant oils or synthetic', concern: 'Low',
    resolves: '"Vegetable glycerin" on the label; manufacturer statement', common: 'Protein bars, frosting, dried fruit, chewy candy' },
  { id: 'lecithin', name: 'Lecithin (source not stated)', group: G.emul,
    aliases: ['lecithin', 'E322'],
    may: ['plant', 'egg'], typical: 'Usually soy or sunflower; the label normally says which', concern: 'Low',
    resolves: '"Soy lecithin" or "sunflower lecithin" on the label', common: 'Chocolate, baked goods, spreads, cooking spray' },
  { id: 'shortening', name: 'Shortening (type not stated)', group: G.emul,
    aliases: ['shortening', 'animal and/or vegetable shortening'],
    may: ['plant', 'slaughter'], typical: 'Usually vegetable in modern US products, but lard or tallow is possible', concern: 'Medium',
    resolves: '"Vegetable shortening" on the label', common: 'Pie crusts, biscuits, crackers, frosting' },
  { id: 'animal_fats', name: 'Animal fats', group: G.emul,
    aliases: ['lard', 'tallow', 'beef tallow', 'beef fat', 'suet', 'chicken fat', 'schmaltz', 'pork fat', 'bacon fat', 'dripping', 'animal fat', 'animal shortening'],
    always: ['slaughter'], common: 'Crackers, pie crusts, refried beans, tortillas, fried snacks' },
  { id: 'omega3', name: 'Omega-3 / DHA / EPA (source not stated)', group: G.emul,
    aliases: ['DHA', 'EPA', 'omega-3', 'omega-3 fatty acids', 'omega 3'],
    may: ['slaughter', 'fermentation_additive'], typical: 'Fish oil or algal oil; both are common', concern: 'High',
    resolves: '"Algal oil" or "from algae" on the label', common: 'Milk, juice, infant formula, bread, nutrition bars' },

  // Enzymes & cheese
  { id: 'enzymes', name: 'Enzymes (source not stated)', group: G.enz,
    aliases: ['enzymes', 'enzyme', 'enzyme preparation'],
    may: ['slaughter', 'fermentation_additive', 'plant'], typical: 'Usually microbial in US bread and snacks; often animal in cheese', concern: 'Medium',
    resolves: 'Label says microbial / non-animal / vegetable enzymes; manufacturer statement', common: 'Bread, cheese, cheese seasonings, juices, baked goods' },
  { id: 'microbial_enzymes', name: 'Microbial enzymes / microbial rennet', group: G.enz,
    aliases: ['microbial enzymes', 'microbial enzyme', 'microbial rennet', 'non-animal enzymes', 'non-animal rennet', 'fermentation-produced chymosin', 'FPC'],
    always: ['fermentation_additive'], typical: 'Made by microorganisms',
    common: 'Cheese, bread', notes: 'Settles the question for vegetarian and vegan. Only flagged for Jain users who avoid fermentation-made additives.' },
  { id: 'vegetable_rennet', name: 'Vegetable rennet', group: G.enz,
    aliases: ['vegetable rennet', 'plant rennet', 'thistle rennet'],
    always: ['plant'], common: 'Some traditional cheeses' },
  { id: 'rennet', name: 'Rennet (type not stated)', group: G.enz,
    aliases: ['rennet', 'rennin', 'chymosin'],
    may: ['slaughter', 'fermentation_additive', 'plant'], typical: 'Plain "rennet" usually means animal (calf) rennet', concern: 'High',
    resolves: 'Label says microbial/vegetable rennet; manufacturer statement', common: 'Cheese' },
  { id: 'animal_enzymes', name: 'Animal enzymes', group: G.enz,
    aliases: ['animal rennet', 'calf rennet', 'lamb rennet', 'kid rennet', 'pepsin', 'pancreatin', 'trypsin', 'pregastric esterase', 'animal lipase'],
    always: ['slaughter'], common: 'Cheese, cheese flavors' },
  { id: 'lipase', name: 'Lipase (source not stated)', group: G.enz,
    aliases: ['lipase', 'lipases'],
    may: ['slaughter', 'fermentation_additive'], typical: 'Animal lipase is common in sharp, Italian-style and blue cheese flavors', concern: 'High',
    resolves: 'Manufacturer statement', common: 'Cheese, cheese powders, butter flavors' },
  { id: 'lysozyme', name: 'Lysozyme', group: G.enz,
    aliases: ['lysozyme', 'egg lysozyme', 'E1105'],
    always: ['egg'], typical: 'Made from egg white', common: 'Some aged cheeses (e.g. many Grana Padano), wine' },
  { id: 'cheese', name: 'Cheese (rennet not stated)', group: G.enz,
    aliases: ['cheese', 'cheese powder', 'cheddar cheese', 'mozzarella cheese', 'monterey jack cheese', 'swiss cheese', 'blue cheese', 'romano cheese', 'asiago cheese', 'feta cheese', 'provolone cheese'],
    always: ['dairy'], may: ['slaughter', 'fermentation_additive', 'plant'],
    typical: 'Most US cheese now uses microbial or fermentation-made rennet, but labels rarely say; many European cheeses use animal rennet', concern: 'Medium',
    resolves: 'Sub-ingredients list microbial enzymes; "vegetarian" on the label; manufacturer statement', common: 'Chips, crackers, frozen meals, pizza, pasta',
    notes: 'Sub-ingredients in parentheses override this row, e.g. "cheese (milk, cultures, salt, microbial enzymes)".' },
  { id: 'parmigiano_reggiano', name: 'Parmigiano Reggiano', group: G.enz,
    aliases: ['parmigiano reggiano', 'parmigiano-reggiano'],
    always: ['dairy', 'slaughter'], typical: 'Its official production rules require calf rennet', common: 'Pasta sauces, pesto, crackers, seasonings' },
  { id: 'grana_padano', name: 'Grana Padano', group: G.enz,
    aliases: ['grana padano'],
    always: ['dairy', 'slaughter'], typical: 'Made with animal rennet; many also use lysozyme from egg', common: 'Pasta sauces, pesto, ready meals' },
  { id: 'parmesan_generic', name: 'Parmesan / Pecorino (not PDO)', group: G.enz,
    aliases: ['parmesan', 'parmesan cheese', 'grated parmesan', 'pecorino', 'pecorino romano', 'italian hard cheese'],
    always: ['dairy'], may: ['slaughter', 'fermentation_additive'], typical: 'Traditionally animal rennet; some brands use microbial', concern: 'High',
    resolves: '"Vegetarian" on the label; manufacturer statement', common: 'Pasta sauces, pesto, crackers, seasonings, salad dressings' },

  // Dairy derivatives
  { id: 'whey', name: 'Whey', group: G.dairy,
    aliases: ['whey', 'sweet whey', 'whey powder', 'dried whey', 'whey solids', 'whey protein', 'whey protein concentrate', 'whey protein isolate', 'demineralized whey', 'reduced lactose whey', 'deproteinized whey'],
    always: ['dairy'], may: ['rennet_byproduct', 'fermentation_additive'], typical: 'Depends on the cheese it came from; acid whey (e.g. from Greek yogurt) involves no rennet', concern: 'Medium',
    resolves: 'Manufacturer statement about the rennet; vegetarian certification', common: 'Chips, crackers, bread, chocolate, protein bars, cereal' },
  { id: 'lactose', name: 'Lactose', group: G.dairy,
    aliases: ['lactose', 'milk sugar'],
    always: ['dairy'], may: ['rennet_byproduct', 'dairy'], typical: 'Usually made from whey, so the same rennet question applies, though it is a minor one', concern: 'Low',
    resolves: 'Manufacturer statement; vegetarian certification', common: 'Chips, bread, seasonings, chocolate, medications' },
  { id: 'casein', name: 'Casein / caseinates', group: G.dairy,
    aliases: ['casein', 'caseinate', 'sodium caseinate', 'calcium caseinate', 'potassium caseinate', 'acid casein', 'milk protein concentrate', 'milk protein isolate'],
    always: ['dairy'], may: ['dairy', 'rennet_byproduct'], typical: 'Food caseinates are usually acid-set, with no rennet', concern: 'Low',
    resolves: 'Manufacturer statement', common: 'Non-dairy creamers, processed cheese, protein bars',
    notes: '"Non-dairy" creamers can still contain caseinate, so they are not vegan.' },
  { id: 'milk_derivatives', name: 'Milk derivatives', group: G.dairy,
    aliases: ['milk', 'milk solids', 'nonfat dry milk', 'skim milk powder', 'milk powder', 'whole milk powder', 'butterfat', 'milkfat', 'milk fat', 'anhydrous milk fat', 'butter oil', 'cream', 'buttermilk', 'curds', 'ghee', 'lactalbumin', 'lactoglobulin', 'lactoferrin', 'milk protein', 'sour cream', 'yogurt powder', 'galacto-oligosaccharides'],
    always: ['dairy'], common: 'Everywhere', notes: 'Not ambiguous, but easy to miss for vegans. Ghee is fine for Jain.' },
  { id: 'butter', name: 'Butter', group: G.dairy,
    aliases: ['butter', 'sweet cream butter', 'salted butter', 'cultured butter', 'dehydrated butter', 'butter powder'],
    always: ['dairy', 'butter'], typical: 'Traditionally avoided by strict Jains; ghee is fine', common: 'Cookies, crackers, popcorn, pastries, frozen meals',
    notes: 'Must not match "cocoa butter", "peanut butter" etc. (longest alias wins).' },

  // Flavors & seasonings
  { id: 'natural_flavors', name: 'Natural flavors', group: G.flav,
    aliases: ['natural flavor', 'natural flavors', 'natural flavoring', 'natural flavorings', 'natural flavour', 'natural flavours', 'natural flavouring'],
    may: ['plant', 'anantkay', 'slaughter', 'dairy', 'egg', 'fungi', 'yeast', 'alcohol_trace', 'fermentation_additive'],
    typical: 'Mostly plant-based, but meat, dairy, and onion or garlic extracts are all legal under this name; often carried in alcohol', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification. In the US, no "Contains: Milk/Egg" statement rules out dairy and egg.', common: 'Almost everything' },
  { id: 'spices', name: 'Spices (US label)', group: G.flav,
    aliases: ['spices', 'spice'],
    may: ['plant', 'anantkay_dried'], typical: 'US rules exclude onion and garlic from "spices"; dried ginger, turmeric or horseradish can be included', concern: 'Low',
    resolves: 'Manufacturer statement', common: 'Chips, crackers, sauces, soups',
    notes: 'US-only rule. In other markets treat "spices" as possibly containing onion or garlic.' },
  { id: 'seasoning', name: 'Seasoning (sub-ingredients not listed)', group: G.flav,
    aliases: ['seasoning', 'seasonings', 'seasoning blend', 'spice blend', 'flavoring', 'flavouring'],
    may: ['plant', 'anantkay', 'dairy', 'slaughter', 'egg', 'yeast', 'fungi', 'fermented', 'fermentation_additive'],
    typical: 'Usually followed by sub-ingredients; when it is not, anything is possible', concern: 'High',
    resolves: 'Sub-ingredients on the label; manufacturer statement', common: 'Chips, crackers, instant noodles, frozen meals' },
  { id: 'onion_garlic', name: 'Onion & garlic (all forms)', group: G.root,
    aliases: ['onion', 'onions', 'onion powder', 'dehydrated onion', 'dried onion', 'onion flakes', 'onion extract', 'onion oil', 'onion juice', 'garlic', 'garlic powder', 'dehydrated garlic', 'granulated garlic', 'garlic extract', 'garlic oil', 'shallot', 'shallots', 'scallion', 'scallions', 'green onion', 'green onions'],
    always: ['anantkay'], common: 'Chips, crackers, sauces, soups, frozen meals',
    notes: 'Leeks and chives: households differ, not included.' },
  { id: 'yeast_extract', name: 'Yeast extract', group: G.ferm,
    aliases: ['yeast extract', 'autolyzed yeast', 'autolyzed yeast extract', 'hydrolyzed yeast', 'torula yeast', 'nutritional yeast', 'yeast extractives'],
    always: ['yeast'], common: 'Chips, soups, bouillon, savory snacks' },
  { id: 'ribonucleotides', name: 'Flavor enhancers E627 / E631 / E635', group: G.flav,
    aliases: ['disodium inosinate', 'disodium 5\'-inosinate', 'E631', 'disodium guanylate', 'disodium 5\'-guanylate', 'E627', 'disodium 5\'-ribonucleotides', 'disodium ribonucleotides', 'E635', 'calcium ribonucleotides'],
    may: ['slaughter', 'fermentation_additive', 'yeast'], typical: 'Can come from meat or fish, or from fermentation; big makers say they use fermentation, but labels don\'t say', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Chips, instant noodles, seasoning packets, crackers' },
  { id: 'hydrolyzed_protein', name: 'Hydrolyzed protein (source not stated)', group: G.flav,
    aliases: ['hydrolyzed protein', 'protein hydrolysate'],
    may: ['plant', 'dairy', 'slaughter'], typical: 'US labels normally name the source (e.g. "hydrolyzed soy protein")', concern: 'Medium',
    resolves: 'Source named on the label', common: 'Soups, bouillon, snack seasonings' },
  { id: 'broth', name: 'Broth / stock (type not stated)', group: G.flav,
    aliases: ['broth', 'stock', 'bouillon', 'soup base'],
    may: ['plant', 'anantkay', 'slaughter'], typical: 'Vegetable or meat; vegetable stock usually includes onion', concern: 'Medium',
    resolves: 'Type named on the label', common: 'Soups, rice mixes, frozen meals' },
  { id: 'worcestershire', name: 'Worcestershire sauce', group: G.flav,
    aliases: ['worcestershire sauce', 'worcestershire'],
    always: ['fermented'], may: ['slaughter', 'plant', 'anantkay'], typical: 'Traditionally contains anchovies (and onion/garlic); vegan versions exist', concern: 'High',
    resolves: 'Sub-ingredients on the label', common: 'Chips, dressings, sauces, marinades' },
  { id: 'fish_seafood', name: 'Fish & seafood ingredients', group: G.flav,
    aliases: ['anchovy', 'anchovies', 'fish sauce', 'fish oil', 'cod liver oil', 'oyster sauce', 'oyster extract', 'shrimp paste', 'bonito', 'bonito flakes', 'katsuobushi', 'dashi', 'fish stock', 'crab extract', 'shellfish extract', 'surimi'],
    always: ['slaughter'], common: 'Dressings, sauces, Asian snacks, fortified foods' },
  { id: 'meat_extracts', name: 'Meat extracts & stocks', group: G.flav,
    aliases: ['beef extract', 'beef stock', 'beef broth', 'chicken extract', 'chicken powder', 'chicken stock', 'chicken broth', 'pork extract', 'bone broth'],
    always: ['slaughter'], common: 'Soups, instant noodles, seasonings, frozen meals' },
  { id: 'flavor_extracts', name: 'Vanilla & other flavor extracts', group: G.flav,
    aliases: ['vanilla extract', 'pure vanilla extract', 'vanilla bean extract', 'almond extract', 'pure almond extract', 'lemon extract', 'orange extract', 'peppermint extract', 'mint extract', 'coffee extract'],
    always: ['plant', 'alcohol_trace'], typical: 'US standard vanilla extract is at least 35% alcohol; most other extracts are alcohol-based too', common: 'Cookies, ice cream, baked goods, yogurt, candy' },
  { id: 'alcohol_forms', name: 'Alcohol, wine & spirits', group: G.flav,
    aliases: ['alcohol', 'ethyl alcohol', 'ethanol', 'wine', 'cooking wine', 'beer', 'rum', 'brandy', 'bourbon', 'liqueur', 'sake', 'mirin', 'sherry', 'vodka', 'whiskey'],
    always: ['alcohol'], may: ['plant', 'processing_aid'], typical: 'Wine and beer may be clarified with gelatin, isinglass or egg white, which is never labeled', concern: 'Medium',
    resolves: 'Vegan certification; manufacturer statement', common: 'Sauces, desserts, chocolates, flavorings' },

  // Colors & glazes
  { id: 'carmine', name: 'Carmine / cochineal', group: G.color,
    aliases: ['carmine', 'cochineal', 'cochineal extract', 'carminic acid', 'natural red 4', 'crimson lake', 'E120'],
    always: ['insect'], typical: 'Made from crushed insects', common: 'Yogurt, candy, juices, red velvet, sausages',
    notes: 'US and EU rules require it to be named; it cannot hide under "natural color".' },
  { id: 'shellac', name: 'Shellac / confectioner\'s glaze', group: G.color,
    aliases: ['shellac', 'confectioner\'s glaze', 'confectioners glaze', 'resinous glaze', 'pharmaceutical glaze', 'lac resin', 'E904'],
    always: ['insect'], typical: 'Resin from lac insects, many of which are killed in harvesting', common: 'Jelly beans, candy corn, chocolate-coated nuts, sprinkles, coated pills' },
  { id: 'glaze', name: 'Glaze (type not stated)', group: G.color,
    aliases: ['glaze', 'candy glaze', 'glazing agent'],
    may: ['insect', 'plant', 'bee', 'synthetic'], typical: 'Could be shellac, beeswax, carnauba wax or corn protein (zein)', concern: 'Medium',
    resolves: 'Sub-ingredients on the label; manufacturer statement', common: 'Candy, coated nuts, pastries' },
  { id: 'natural_color', name: 'Natural color (source not stated)', group: G.color,
    aliases: ['natural color', 'natural colors', 'natural colour', 'natural colours', 'colored with natural colors', 'color added'],
    may: ['plant', 'anantkay', 'anantkay_dried', 'synthetic'], typical: 'In the US this is usually fruit or vegetable extracts, which for Jain can mean beet, carrot or sweet potato', concern: 'Medium (Jain)',
    resolves: 'Source named on the label; manufacturer statement', common: 'Candy, cereal, snacks, drinks' },
  { id: 'vegetable_juice_color', name: 'Vegetable juice (for color)', group: G.color,
    aliases: ['vegetable juice', 'vegetable juice (color)', 'vegetable juice concentrate', 'vegetable juice for color', 'fruit and vegetable juice', 'fruit and vegetable juice (color)', 'colored with vegetable juice'],
    may: ['plant', 'anantkay'], typical: 'Often purple sweet potato, black carrot, radish or beet', concern: 'High (Jain)',
    resolves: 'Source named on the label; manufacturer statement', common: 'Candy, gummies, cereal, yogurt, drinks' },
  { id: 'beet', name: 'Beet / beetroot', group: G.root,
    aliases: ['beet', 'beets', 'beet juice', 'beet juice concentrate', 'beetroot', 'beetroot red', 'beet powder', 'beet red', 'betanin', 'E162'],
    always: ['anantkay'], common: 'Colors in candy, yogurt, pasta, chips; veggie chips' },
  { id: 'carrot', name: 'Carrot', group: G.root,
    aliases: ['carrot', 'carrots', 'carrot juice', 'carrot juice concentrate', 'carrot powder', 'black carrot extract', 'carrot extract'],
    always: ['anantkay'], common: 'Colors in candy and cheese, soups, baby food, veggie chips' },
  { id: 'turmeric', name: 'Turmeric (dried)', group: G.root,
    aliases: ['turmeric', 'ground turmeric', 'turmeric extract', 'turmeric oleoresin', 'curcumin', 'E100'],
    always: ['anantkay_dried'], common: 'Colors in mustard, chips, cheese, pasta; curry blends',
    notes: 'Fresh turmeric counts as a root (anantkay).' },
  { id: 'ginger_dried', name: 'Ginger (dried / ground)', group: G.root,
    aliases: ['ground ginger', 'dried ginger', 'dry ginger', 'ginger powder', 'sonth'],
    always: ['anantkay_dried'], common: 'Cookies, chai, spice blends, sauces' },
  { id: 'ginger_unspecified', name: 'Ginger (form not stated)', group: G.root,
    aliases: ['ginger'],
    may: ['anantkay', 'anantkay_dried'], typical: 'In dry products usually ground ginger; sauces and drinks often use fresh', concern: 'Medium (Jain)',
    resolves: 'Form stated on the label; manufacturer statement', common: 'Cookies, sauces, drinks, candy' },
  { id: 'ginger_fresh', name: 'Ginger (fresh)', group: G.root,
    aliases: ['fresh ginger', 'ginger paste', 'ginger juice', 'ginger puree', 'crystallized ginger', 'candied ginger'],
    always: ['anantkay'], common: 'Sauces, marinades, drinks, candy' },

  // Sugars & starches
  { id: 'sugar', name: 'Sugar (cane or beet not stated)', group: G.sugar,
    aliases: ['sugar', 'granulated sugar', 'white sugar', 'powdered sugar', 'confectioners sugar', 'icing sugar', 'brown sugar', 'invert sugar', 'liquid sugar'],
    may: ['plant', 'beet_sugar', 'processing_aid'], typical: 'In the US it is either cane (often filtered with bone char) or beet (never bone char); labels rarely say which', concern: 'Medium',
    resolves: '"Organic", "beet sugar" or "raw cane sugar" on the label; vegan certification; manufacturer statement', common: 'Almost every sweet product' },
  { id: 'cane_sugar', name: 'Cane sugar (refined)', group: G.sugar,
    aliases: ['cane sugar', 'pure cane sugar', 'refined cane sugar'],
    always: ['plant'], may: ['plant', 'processing_aid'], typical: 'Conventional refined cane sugar is often filtered with bone char', concern: 'Medium',
    resolves: '"Organic" on the label; vegan certification; manufacturer statement', common: 'Sweet products' },
  { id: 'beet_sugar', name: 'Beet sugar', group: G.sugar,
    aliases: ['beet sugar', 'sugar beet', 'sugar (beet)'],
    always: ['beet_sugar'], typical: 'Never filtered with bone char', common: 'Sweet products' },
  { id: 'unrefined_cane', name: 'Organic or unrefined cane sugar', group: G.sugar,
    aliases: ['organic cane sugar', 'raw cane sugar', 'turbinado', 'turbinado sugar', 'demerara', 'demerara sugar', 'muscovado', 'evaporated cane juice', 'jaggery', 'panela', 'rapadura', 'coconut sugar', 'date sugar'],
    always: ['plant'], typical: 'USDA organic cane sugar cannot be filtered with bone char; raw sugars are not decolorized', common: 'Sweet products' },
  { id: 'organic_sugar', name: 'Organic sugar (cane or beet not stated)', group: G.sugar,
    aliases: ['organic sugar'],
    may: ['plant', 'beet_sugar'], typical: 'Usually organic cane; organic beet sugar exists', concern: 'Low (Jain)',
    resolves: '"Organic cane sugar" on the label', common: 'Sweet products' },
  { id: 'modified_starch', name: 'Modified food starch / starch (source not stated)', group: G.sugar,
    aliases: ['modified food starch', 'modified starch', 'food starch-modified', 'food starch', 'starch', 'E1404', 'E1410', 'E1412', 'E1414', 'E1420', 'E1422', 'E1440', 'E1442', 'E1450'],
    may: ['plant', 'anantkay'], typical: 'Usually corn in the US (wheat must be declared); potato and tapioca are common too', concern: 'Medium (Jain)',
    resolves: 'Source named on the label (e.g. "modified corn starch")', common: 'Sauces, soups, yogurt, frozen meals, snacks' },
  { id: 'maltodextrin', name: 'Maltodextrin', group: G.sugar,
    aliases: ['maltodextrin'],
    may: ['plant', 'anantkay'], typical: 'Usually corn in the US; potato, tapioca or wheat are possible', concern: 'Low (Jain)',
    resolves: 'Source named on the label', common: 'Chips, seasonings, drinks, sweeteners' },
  { id: 'dextrose', name: 'Dextrose / glucose', group: G.sugar,
    aliases: ['dextrose', 'glucose', 'glucose syrup', 'glucose solids', 'dextrin'],
    may: ['plant', 'anantkay'], typical: 'Usually corn (US) or wheat (EU)', concern: 'Low (Jain)',
    resolves: 'Source named on the label', common: 'Candy, baked goods, seasonings' },
  { id: 'potato', name: 'Potato (all forms)', group: G.root,
    aliases: ['potato', 'potatoes', 'potato starch', 'potato flour', 'potato flakes', 'dehydrated potato', 'dehydrated potatoes', 'dried potato', 'potato protein', 'potato fiber', 'potato dextrin', 'mashed potato'],
    always: ['anantkay'], common: 'Chips and stacked crisps, bread, gluten-free baking, soups' },
  { id: 'tapioca', name: 'Tapioca / cassava', group: G.root,
    aliases: ['tapioca', 'tapioca starch', 'tapioca flour', 'tapioca syrup', 'tapioca maltodextrin', 'tapioca dextrin', 'tapioca pearls', 'cassava', 'cassava flour', 'manioc', 'yuca', 'sabudana'],
    always: ['anantkay'], common: 'Gluten-free products, boba, organic sweeteners (tapioca syrup), dairy-free cheese' },
  { id: 'other_roots', name: 'Other roots & tubers', group: G.root,
    aliases: ['sweet potato', 'sweet potatoes', 'purple sweet potato', 'sweet potato extract', 'yam', 'taro', 'radish', 'daikon', 'turnip', 'parsnip', 'rutabaga', 'jicama', 'lotus root', 'horseradish', 'wasabi', 'celeriac', 'burdock', 'licorice root', 'licorice extract'],
    always: ['anantkay'], common: 'Veggie chips, colors, sauces, candy (licorice)' },
  { id: 'konjac', name: 'Konjac / glucomannan', group: G.root,
    aliases: ['konjac', 'konjac flour', 'konjac gum', 'glucomannan', 'E425'],
    always: ['anantkay'], common: 'Shirataki noodles, gummies, low-carb foods' },
  { id: 'arrowroot', name: 'Arrowroot', group: G.root,
    aliases: ['arrowroot', 'arrowroot starch', 'arrowroot powder', 'arrowroot flour'],
    always: ['anantkay'], common: 'Baby biscuits, gluten-free baking' },
  { id: 'chicory', name: 'Chicory root', group: G.root,
    aliases: ['chicory root', 'chicory root fiber', 'chicory root extract', 'chicory fiber'],
    always: ['anantkay'], common: 'Protein bars, high-fiber cereal, yogurt' },
  { id: 'inulin', name: 'Inulin (source not stated)', group: G.root,
    aliases: ['inulin', 'oligofructose', 'fructooligosaccharides', 'FOS'],
    may: ['anantkay', 'plant'], typical: 'Usually chicory root; sometimes agave', concern: 'High (Jain)',
    resolves: 'Source named on the label (e.g. "agave inulin")', common: 'Protein bars, high-fiber cereal, yogurt, "prebiotic" drinks' },
  { id: 'sprouts', name: 'Sprouted grains & sprouts', group: G.root,
    aliases: ['sprouted wheat', 'sprouted whole wheat', 'sprouted grains', 'sprouted brown rice', 'sprouted lentils', 'bean sprouts', 'alfalfa sprouts', 'sprouts'],
    always: ['anantkay'], common: 'Sprouted-grain bread, cereals', notes: 'Sprouts count as anantkay in Jain practice.' },

  // Proteins & other additives
  { id: 'gelatin', name: 'Gelatin & collagen', group: G.prot,
    aliases: ['gelatin', 'gelatine', 'kosher gelatin', 'fish gelatin', 'beef gelatin', 'pork gelatin', 'hydrolyzed gelatin', 'collagen', 'collagen peptides', 'hydrolyzed collagen'],
    always: ['slaughter'], common: 'Gummies, marshmallows, yogurt, sour cream, frosted cereal, capsules',
    notes: '"Kosher" gelatin is still from animals (fish or kosher-slaughtered beef).' },
  { id: 'l_cysteine', name: 'L-cysteine', group: G.prot,
    aliases: ['L-cysteine', 'cysteine', 'L-cysteine hydrochloride', 'cystine', 'E920'],
    may: ['slaughter', 'fermentation_additive', 'synthetic'], typical: 'Often made from poultry feathers; fermented and synthetic versions exist', concern: 'High',
    resolves: 'Manufacturer statement; vegan certification', common: 'Bagels, pizza dough, buns, crackers' },
  { id: 'dough_conditioner', name: 'Dough conditioner (not itemized)', group: G.prot,
    aliases: ['dough conditioner', 'dough conditioners', 'dough improver', 'dough strengthener', 'flour treatment agent'],
    may: ['plant', 'slaughter', 'fermentation_additive', 'synthetic'], typical: 'A blend name; usually followed by sub-ingredients', concern: 'Medium',
    resolves: 'Sub-ingredients on the label', common: 'Bread, buns, tortillas' },
  { id: 'albumin', name: 'Albumin / albumen (source not stated)', group: G.prot,
    aliases: ['albumin', 'albumen'],
    may: ['egg', 'dairy', 'slaughter'], typical: 'Usually egg white; can be milk or blood serum', concern: 'High',
    resolves: 'Source named on the label', common: 'Baked goods, candy, meringue' },
  { id: 'egg_derivatives', name: 'Egg & egg derivatives', group: G.prot,
    aliases: ['egg', 'eggs', 'whole egg', 'whole eggs', 'egg white', 'egg whites', 'egg yolk', 'egg yolks', 'dried egg', 'egg powder', 'egg solids', 'egg albumen', 'egg lecithin', 'ovalbumin', 'ovomucoid', 'ovotransferrin', 'ovovitellin', 'livetin', 'meringue', 'mayonnaise'],
    always: ['egg'], common: 'Baked goods, pasta, dressings, glazes on bread' },
  { id: 'honey', name: 'Honey', group: G.prot,
    aliases: ['honey', 'honey powder', 'dried honey', 'honey solids', 'raw honey'],
    always: ['bee'], common: 'Cereal, granola, bars, bread, BBQ sauce, honey-roasted nuts' },
  { id: 'bee_products', name: 'Beeswax & other bee products', group: G.prot,
    aliases: ['beeswax', 'bees wax', 'E901', 'cera alba', 'propolis', 'royal jelly', 'bee pollen'],
    always: ['bee'], common: 'Candy coatings, gummies, cheese wax, supplements' },
  { id: 'lanolin', name: 'Lanolin', group: G.prot,
    aliases: ['lanolin', 'wool fat', 'wool grease', 'wool wax', 'E913'],
    always: ['wool'], common: 'Chewing gum base; source of most vitamin D3' },
  { id: 'gum_base', name: 'Gum base', group: G.prot,
    aliases: ['gum base', 'chewing gum base'],
    may: ['synthetic', 'plant', 'wool', 'bee', 'slaughter'], typical: 'Mostly synthetic polymers; can include lanolin, beeswax or animal-derived stearates', concern: 'Medium',
    resolves: 'Manufacturer statement; vegan certification', common: 'Chewing gum' },
  { id: 'bone_phosphate', name: 'Bone phosphate', group: G.prot,
    aliases: ['bone phosphate', 'edible bone phosphate', 'bone meal', 'E542'],
    always: ['slaughter'], common: 'Rare: some supplements and anti-caking agents' },

  // Vitamins & nutrients
  { id: 'vitamin_d3', name: 'Vitamin D3', group: G.vit,
    aliases: ['vitamin D3', 'cholecalciferol'],
    may: ['wool', 'slaughter', 'plant'], typical: 'Usually from lanolin (fine for vegetarians, not vegans); sometimes fish oil; vegan D3 comes from lichen', concern: 'Medium (vegan), low (vegetarian)',
    resolves: '"From lichen" or "vegan D3" on the label; manufacturer statement', common: 'Milk, plant milks, cereal, juice, margarine' },
  { id: 'vitamin_a', name: 'Vitamin A palmitate / acetate', group: G.vit,
    aliases: ['vitamin A palmitate', 'retinyl palmitate', 'vitamin A acetate', 'retinyl acetate'],
    may: ['synthetic', 'slaughter'], typical: 'Usually synthetic, but sometimes stabilized with gelatin or taken from fish liver oil', concern: 'Low',
    resolves: 'Manufacturer statement; vegan certification', common: 'Milk, cereal, fortified snacks' },

  // Fungi, yeast & fermentation
  { id: 'mushrooms', name: 'Mushrooms & fungi', group: G.ferm,
    aliases: ['mushroom', 'mushrooms', 'mushroom extract', 'mushroom powder', 'mushroom concentrate', 'shiitake', 'porcini', 'truffle', 'mycoprotein', 'fungal protein', 'mycelium'],
    always: ['fungi'], common: 'Soups, sauces, plant-based meats, seasonings' },
  { id: 'yeast', name: 'Yeast', group: G.ferm,
    aliases: ['yeast', 'baker\'s yeast', 'active dry yeast', 'instant yeast', 'brewer\'s yeast', 'inactive yeast', 'yeast culture'],
    always: ['yeast'], common: 'Bread, pizza dough, crackers, pretzels' },
  { id: 'vinegar', name: 'Vinegar', group: G.ferm,
    aliases: ['vinegar', 'distilled vinegar', 'white vinegar', 'distilled white vinegar', 'apple cider vinegar', 'cider vinegar', 'malt vinegar', 'rice vinegar', 'wine vinegar', 'red wine vinegar', 'balsamic vinegar', 'vinegar powder'],
    always: ['fermented'], common: 'Salt & vinegar chips, dressings, ketchup, pickles, mustard, mayonnaise' },
  { id: 'soy_sauce_miso', name: 'Soy sauce & miso', group: G.ferm,
    aliases: ['soy sauce', 'shoyu', 'tamari', 'soy sauce powder', 'miso', 'fermented soybean paste', 'tempeh'],
    always: ['fermented'], common: 'Chips, crackers, Asian sauces, marinades' },
  { id: 'cultured_ingredients', name: 'Cultured ingredients', group: G.ferm,
    aliases: ['cultured dextrose', 'cultured sugar', 'cultured corn sugar', 'cultured wheat', 'cultured wheat flour', 'fermented wheat flour'],
    always: ['fermented'], common: '"Clean label" preservatives in bread, salsa, dressings, dips' },
  { id: 'fermentation_additives', name: 'Fermentation-made additives', group: G.ferm,
    aliases: ['citric acid', 'E330', 'sodium citrate', 'xanthan gum', 'E415', 'gellan gum', 'E418', 'monosodium glutamate', 'MSG', 'E621', 'erythritol', 'nisin', 'E234', 'natamycin', 'E235'],
    always: ['fermentation_additive'], common: 'Almost everything',
    notes: 'Fine for everyone by default. A Jain user who avoids fermentation-made additives can switch this on, but it will flag most packaged food.' },

  // Many-seeded foods
  { id: 'eggplant', name: 'Eggplant', group: G.seed,
    aliases: ['eggplant', 'aubergine', 'brinjal', 'baba ganoush'],
    always: ['many_seeded'], common: 'Dips, frozen meals, pasta sauces', notes: 'Not egg, despite the name.' },
  { id: 'figs', name: 'Figs', group: G.seed,
    aliases: ['fig', 'figs', 'fig paste', 'dried figs', 'fig puree'],
    always: ['many_seeded'], common: 'Fig bars, fruit bars, jams' },

  // Sounds animal, isn't
  { id: 'lactic_acid', name: 'Lactic acid & lactates', group: G.fine,
    aliases: ['lactic acid', 'E270', 'sodium lactate', 'calcium lactate', 'potassium lactate', 'E325', 'E326', 'E327'],
    always: ['fermentation_additive'], typical: 'Made by fermenting plant sugars; not dairy', common: 'Olives, pickles, candy, dressings, bread',
    notes: 'Lactate is not lactose.' },
  { id: 'plant_butters', name: 'Cocoa butter & other plant "butters"', group: G.fine,
    aliases: ['cocoa butter', 'cacao butter', 'shea butter', 'mango butter', 'peanut butter', 'almond butter', 'nut butter', 'apple butter', 'coconut butter', 'sunflower seed butter'],
    always: ['plant'], common: 'Chocolate, spreads, bars' },
  { id: 'cream_of_tartar', name: 'Cream of tartar', group: G.fine,
    aliases: ['cream of tartar', 'potassium bitartrate', 'tartaric acid', 'E334'],
    always: ['fermentation_additive'], typical: 'A by-product of winemaking; no dairy', common: 'Baking powder, meringue, candy' },
  { id: 'plant_milks', name: 'Plant milks & coconut cream', group: G.fine,
    aliases: ['coconut milk', 'coconut cream', 'almond milk', 'oat milk', 'soy milk', 'rice milk', 'cashew milk'],
    always: ['plant'], common: 'Dairy-free products, curries, drinks' },
];

// ---- verdict logic ----

function excludedSet(diet, settings) {
  const d = DIETS[diet];
  const ex = new Set(d.excluded);
  for (const [key, t] of Object.entries(d.toggles)) if (settings[key]) t.cats.forEach((c) => ex.add(c));
  return ex;
}

function verdict(row, ex) {
  const always = row.always ?? [];
  const may = row.may ?? [];
  if (always.some((c) => ex.has(c))) return 'No';
  if (may.length === 0) return 'OK';
  const bad = may.filter((c) => ex.has(c));
  if (bad.length === 0) return 'OK';
  if (bad.length === may.length) return 'No';
  return "Can't confirm";
}

function presetSettings(diet, preset) {
  return Object.fromEntries(Object.entries(DIETS[diet].toggles).map(([k, t]) => [k, t.presets[preset]]));
}

const COLUMNS = [
  { name: 'vegetarian', diet: 'vegetarian', preset: 'default' },
  { name: 'vegan', diet: 'vegan', preset: 'default' },
  { name: 'jain_standard', diet: 'jain', preset: 'standard' },
  { name: 'jain_strict', diet: 'jain', preset: 'strict' },
];

// A toggle "matters" for a row if flipping it from the column's preset changes the verdict.
function settingsThatMatter(row) {
  const out = [];
  for (const col of COLUMNS.filter((c) => c.name !== 'jain_strict')) {
    const base = presetSettings(col.diet, col.preset);
    const v0 = verdict(row, excludedSet(col.diet, base));
    for (const [key, t] of Object.entries(DIETS[col.diet].toggles)) {
      const v1 = verdict(row, excludedSet(col.diet, { ...base, [key]: !base[key] }));
      if (v1 !== v0) {
        const label = `${col.diet[0].toUpperCase()}${col.diet.slice(1)}: ${t.label}`;
        if (!out.includes(label)) out.push(label);
      }
    }
  }
  return out;
}

// ---- validation ----

const problems = [];
const seenAlias = new Map();
const seenId = new Set();
for (const r of ROWS) {
  if (seenId.has(r.id)) problems.push(`duplicate id ${r.id}`);
  seenId.add(r.id);
  for (const c of [...(r.always ?? []), ...(r.may ?? [])]) if (!CATS[c]) problems.push(`${r.id}: unknown category ${c}`);
  if (!(r.always?.length) && !(r.may?.length)) problems.push(`${r.id}: no categories`);
  if (r.may?.length === 1) problems.push(`${r.id}: single "may" category should be "always"`);
  if (r.may?.length && !r.concern) problems.push(`${r.id}: ambiguous row without concern`);
  if (r.may?.length && !r.resolves) problems.push(`${r.id}: ambiguous row without resolves`);
  for (const a of r.aliases) {
    const k = a.toLowerCase();
    if (seenAlias.has(k)) problems.push(`alias "${a}" in ${r.id} and ${seenAlias.get(k)}`);
    seenAlias.set(k, r.id);
  }
}
for (const [diet, d] of Object.entries(DIETS)) {
  for (const c of d.excluded) if (!CATS[c]) problems.push(`${diet}: unknown category ${c}`);
  for (const t of Object.values(d.toggles)) for (const c of t.cats) if (!CATS[c]) problems.push(`${diet}: unknown toggle category ${c}`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// ---- output ----

const header = ['id', 'ingredient', 'group', 'aliases', 'always_contains', 'may_come_from', 'typical_source_us', 'concern',
  'how_to_resolve', 'common_in', 'notes', ...COLUMNS.map((c) => c.name), 'changes_with_settings'];

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const lines = [header.join(',')];
const tally = {};
for (const r of ROWS) {
  const verdicts = COLUMNS.map((c) => verdict(r, excludedSet(c.diet, presetSettings(c.diet, c.preset))));
  COLUMNS.forEach((c, i) => {
    tally[c.name] ??= {};
    tally[c.name][verdicts[i]] = (tally[c.name][verdicts[i]] ?? 0) + 1;
  });
  lines.push([
    r.id, r.name, r.group, r.aliases.join('; '), (r.always ?? []).join('; '), (r.may ?? []).join('; '),
    r.typical ?? '', r.concern ?? '', r.resolves ?? '', r.common ?? '', r.notes ?? '',
    ...verdicts, settingsThatMatter(r).join('; '),
  ].map(esc).join(','));
}

// UTF-8 BOM so Excel opens it with the right encoding.
writeFileSync(OUT, '﻿' + lines.join('\r\n') + '\r\n', 'utf8');

const ambiguous = ROWS.filter((r) => r.may?.length).length;
console.log(`rows: ${ROWS.length} (ambiguous: ${ambiguous}, definite: ${ROWS.length - ambiguous}), aliases: ${seenAlias.size}`);
console.log('groups:', Object.entries(ROWS.reduce((a, r) => ((a[r.group] = (a[r.group] ?? 0) + 1), a), {})).map(([g, n]) => `${g}=${n}`).join(', '));
for (const [col, t] of Object.entries(tally)) console.log(col, JSON.stringify(t));
