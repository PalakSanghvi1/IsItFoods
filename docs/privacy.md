# Privacy: what goes where, and what to do about it

For the owner, and for anyone changing what the app sends. It goes with the [privacy policy](privacy-policy.md), which is what shoppers read. Traced from the code on 2026-12-17 (build plan steps 6.1 and 7.2).

**When you change what's sent, stored or kept,** change this page and the policy in the same pull request. If Claude gets something new, or someone new gets something, also raise `AI_NOTICE_VERSION` in `apps/mobile/src/privacy/ai-permission.ts`, so the app asks every shopper again.

## What leaves the phone

| When | What goes | To | What's kept |
|---|---|---|---|
| The app opens | An anonymous sign-in | Supabase | A random user ID, with the last IP address and the app's network software (`auth.users`, `auth.sessions`). No expiry |
| A scan, a name search, a check for newer rules | The barcode, the words, or the version the phone has | Supabase | Nothing in our tables. The `scans` table exists, but the app doesn't write to it |
| A label photo, after a yes | The photo, as a 1,600-pixel JPEG without its metadata, and the barcode if there is one | Supabase, then **Claude** (the photo only) | A row of `label_reads` for every read: ID, barcode, outcome, models, cost, time. For a trusted read with a barcode, also the list, its fingerprint, and the photo with its SHA-256. Rows have no expiry; photos go by the times in [architecture.md](architecture.md), "How long label photos are kept" |
| "This matches the package" | The read's ID | Supabase | When it was confirmed, and the published list, which has no shopper on it |
| A suggestion, after a yes if it has evidence | The product, ingredient, claim, scope, note, link and photo | Supabase | `submissions`, `evidence` and the `evidence-photos` bucket, with Claude's reading. No expiry |
| A suggestion's check, only with evidence | The photo, note and link; the claim and its scope; the product's name, brand and ingredient list, with the places an ingredient on it could come from | **Claude**, whose web fetch tool opens the link | Anthropic: deleted within 30 days, up to 2 years if flagged |
| The owner checks a suggestion again | The same again | **Claude** | The same |
| Each label read and each suggestion | That a limit was used | Supabase | `ai_usage`, for a day, cleared the next time that shopper uses the feature. `ai_spend` has costs only, for two days |
| A result or search with a package photo | A request for the photo, straight from the phone | Open Food Facts | Its logs: the IP address and which photo, for 3 years by its policy |
| "Draft an email to" a brand | Nothing to us. The draft, which names the diet, opens in the shopper's own mail app | The brand, if they send it | |

**Only on the phone:** the diets, settings and overrides, the last 20 scans, the downloaded rules, typed lists (never saved), the answer about Claude, and temporary copies of photos. The diets matter most here: a Jain diet can say something about someone's religion. The app never sends them to us, so keep it that way.

**What other services log.** Supabase's gateway logs have each request's IP address, path and software, never its body. We see a day of them on the free plan, and Supabase may keep its own for longer. Supabase Auth's own log table (`auth.audit_log_entries`) was empty in the hosted project on 2026-12-17. If "Audit Logs" is ever turned on to write to the database, it keeps user IDs, and the steps below need to clear it. The free plan has no automatic backups. The project is in Oregon (us-west-2).

**Nothing goes to Expo** from the built app: it has no updates, notifications or insights package. That's from reading the packages and Expo's docs, not from watching a build's traffic.

## Asking before Claude reads anything

App Review Guideline 5.1.2(i) wants the app to say where personal data goes, "including with third-party AI", and to get explicit permission first. 5.1.1(ii) wants an easy way to take that back.

- One question covers label photos and evidence. It shows the first time either would be sent, in place of sending it, and names Claude and Anthropic, what they get and why, with a yes and a no.
- `readLabel` and `submitCorrection` need an `AiPermission`, which only a yes to the current notice gives. Without one they throw before anything is sent.
- The answer is kept on the phone with the notice's version. An answer to another version counts as none.
- **After a no,** a label photo stays on the phone and the shopper types the list. A suggestion can still go without evidence, when it can only make a verdict stricter. Anything else works as before. Trying again shows the question again, with nothing sent.
- **Changing it:** My diets, then Privacy.
- **What a no can't do:** reach a check that has started on the server, or stop the owner's "check again" on a suggestion sent earlier. The notice and the policy say so.

## When someone asks to see or delete their data

Until the app has a button for it (below), they send you the ID from the Privacy screen. Do it within 30 days, as the policy promises, and write back when it's done. In the Supabase dashboard, put their ID where it says `ID`:

1. **Look first.** In the SQL editor:

   ```sql
   select 'sign-in' as what, created_at::text as "when", null as barcode, null as photo, null as says from auth.users where id = 'ID'
   union all select 'label', created_at::text, barcode, photo_path, raw_text from public.label_reads where user_id = 'ID'
   union all select 'suggestion', created_at::text, barcode, null, claim from public.submissions where submitted_by = 'ID'
   union all select 'evidence', created_at::text, null, file_path, concat_ws(' ', link, note) from public.evidence where submitted_by = 'ID';
   ```

   Nothing listed at all means the ID is wrong. To answer someone who wants to *see* their data, send them this list with the photos in it, which are in Storage, and stop here.
2. **Delete the photos.** In Storage, delete the folder named after the ID in `evidence-photos`, and each `label` photo from the list above in `label-photos`. Do this before step 3, which loses the list.
3. **Delete the rest.** In the SQL editor:

   ```sql
   begin;
   delete from public.evidence where submitted_by = 'ID';
   delete from auth.users where id = 'ID';
   commit;
   ```

   Deleting the user deletes its sign-ins, label reads, suggestions and uses. What stays: published ingredient lists, the rules you approved, which lose their link to the evidence, and the log of what you did in the admin page.
4. **If you used their evidence again,** for more products or a brand rule, a copy of their link and note is stored under you, and a brand rule can't go without it. The policy says we may keep a maker's words or a link that a fact rests on. If the copy has anything personal in it, such as a name, ask Claude to take that out.

Someone who deletes the app first has lost their ID, and we can't find their data. Installing it again makes a new one, and so does a sign-in that the server no longer accepts.

## Still missing: a delete button

Apple counts our automatic sign-in as a "guest" account, which people must be able to delete **in the app**, without having to send an email ([App Review help, 5.1.1(v)](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)). The steps above are honest, but they're a stopgap for a small test, not enough for the App Store.

**Proposed, as its own pull request:** "Delete my data" on the Privacy screen, after a confirmation. It calls a new Edge Function, which takes the ID from the shopper's checked session, never from the request, and:

1. deletes the photos in both buckets, published lists' photos of theirs included
2. deletes their evidence, and then the user, which takes the rest with it (a migration adds the database function)
3. answers only once it's done, so the app can say so, clear the phone's sign-in and start fresh. If it stops partway, running it again finishes it.

It needs a migration and a function deployed to the hosted project. The policy's "Deleting your data" then becomes one sentence.

## App Store Connect's privacy questions

Needed to submit to the App Store (step 7.4). Apple doesn't ask for them for TestFlight. Draft answers, from Apple's [definitions](https://developer.apple.com/app-store/app-privacy-details/): "collect" means kept for longer than it takes to answer the request, and data stored with an ID, even a random one, is "linked".

**Do you or your third-party partners collect data from this app?** Yes.

| Data type | Why | Purpose | Linked | Tracking |
|---|---|---|---|---|
| Photos or Videos | Label photos and evidence photos | App Functionality | Yes | No |
| Other User Content | Suggestions, with their notes and links | App Functionality | Yes | No |
| User ID | The random sign-in ID | App Functionality | Yes | No |
| Product Interaction | The record of each label photo read | App Functionality, Analytics | Yes | No |
| Device ID | The last IP address, which Supabase keeps with the sign-in. Apple says to declare a stored IP address by how it's used, and this is the closest: it isn't used for location | App Functionality | Yes | No |

**Not collected:** everything else. The likely doubts:

- *Search History:* searches and barcodes are answered and not kept.
- *Health, Sensitive Info:* the diets stay on the phone.
- *Email Address, Name:* never asked for in the app.
- *Location:* not used, and photos lose theirs before they're sent.
- *Crash Data:* not yet. Adding crash reporting (step 6.2) changes this.

## Publishing the policy

GitHub Pages doesn't work from a private repo on GitHub's free plan, but does from a public one ([GitHub's docs](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)). So the policy can live in a small public repo of its own:

1. Make a public repo on GitHub. Its name becomes part of the address: `https://<your GitHub name>.github.io/<repo>/`. Both are public.
2. Copy [privacy-policy.md](privacy-policy.md) into a file called `index.md` there, and fill in the blanks in square brackets: the app's name, your name, a contact address, the date. Use an address you're happy to have public, not your own private one.
3. In the repo's Settings, under Pages, pick "Deploy from a branch", then `main` and `/ (root)`, and save. After a few minutes, open the address on your phone to check it.
4. Give Claude the address, to put in `apps/mobile/privacy-policy.json` in a pull request. That's the one place it's written: the app links to it from there, and a build on EAS stops until it's set.
5. Put the same address in App Store Connect: under App Privacy, and in TestFlight's test information.

**When the policy changes here,** copy it to the public repo again, with a new date at the top. Nothing does that by itself.
