# Test information for TestFlight

What App Store Connect asks for before people outside your team can test the app (build plan step 6.1). Copy each part into App Store Connect, under TestFlight, Test Information. Fill in what's in [SQUARE BRACKETS] there, not here: nothing private goes in this repo.

Apple reviews the first build you give an external group. Before sending one:

- [x] The privacy policy is published, and its address is in `apps/mobile/privacy-policy.json`
- [ ] Your name and a public contact email are filled in on that page (see "Publishing the policy" in [privacy.md](privacy.md))
- [ ] The build was made after the address was added, so the app links to the policy (filling in the page's blanks doesn't need a new build)
- [ ] You've tried the build yourself, including the question about Claude, both yes and no
- [ ] The admin page's Label changes doesn't warn about overdue photos, so the daily clean-up the policy promises is running

## Beta App Description (required)

> Scan a packaged food to see whether it fits a vegetarian, vegan or Jain diet. The app looks the product up, checks every ingredient, and answers Yes, No, Can't confirm or Incomplete, with the reason. It says Can't confirm when an ingredient could come from a plant or an animal and nothing settles it, instead of guessing.
>
> If we don't have a product, photograph its ingredient list, or type it in. If you know something we don't, such as a reply from the maker, suggest a correction.
>
> This is an early test. Some answers will be wrong or missing, so always check the package.

## Feedback email

[A CONTACT EMAIL YOU'RE HAPPY FOR TESTERS TO SEE: it's also the reply-to address on their invitations]

## Privacy policy URL

[THE ADDRESS IN apps/mobile/privacy-policy.json]

## Beta App Review information

- First and last name: [YOUR NAME]
- Phone, with + and the country code: [YOUR PHONE NUMBER]
- Email: [YOUR EMAIL]
- Sign-in required: **No**

Only Apple sees these.

## Review notes

> There's no sign-in. The app signs in by itself with a random ID, and needs an internet connection.
>
> To try it without a package to hand:
> 1. On the welcome screen, tick a diet and tap Start scanning.
> 2. Tap "Type a name instead", search for "crackers", and open a product to see its verdict and the reasons.
> 3. Back on the scan screen, tap Ingredients, then "Type the list instead", then "Try a sample", then "Check it".
>
> To try label reading, tap Ingredients and photograph the ingredient list on any packaged food. The first time, the app asks whether Claude may read it. The photo isn't sent before a yes. After a no, the photo stays on the phone and you can type the list. Change the answer with the button at the top right of the scan screen (My diets), then Open Privacy.
>
> Services the app uses: Supabase (our server and database), Anthropic's Claude (reads label photos and the evidence in suggestions, through our server), and Open Food Facts (package photos). Product data is from USDA FoodData Central and Open Food Facts, and each result names its source.
>
> Claude only reads text. Fixed rules decide every verdict. The app gives no medical or allergy advice.

## What to Test (for each build)

> Thanks for testing. Please try:
>
> - Scanning 10 foods you already know well. Is each answer right for your diet? A wrong Yes matters most, so please report every one.
> - A product we don't have: photograph its ingredient list, and compare what the app read with the package.
> - An answer of Can't confirm: does the app explain why clearly enough?
> - Suggesting a correction, if you know where an ingredient really comes from.
>
> To report something, take a screenshot and share it as beta feedback, with the product's name and what you expected.
>
> Please always check the package yourself. This is a test, and some answers will be wrong.
