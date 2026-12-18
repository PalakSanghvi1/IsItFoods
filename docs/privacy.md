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

**Only on the phone:** the diets, settings and overrides, the last 20 scans, the downloaded rules, typed lists (never saved), the answer about Claude, copies of package photos it has shown (expo-image's cache), and temporary copies of photos. The diets matter most here: a Jain diet can say something about someone's religion. The app never sends them to us, so keep it that way.

**What other services log.** Supabase's gateway logs have each request's IP address, path and software, never its body. We see a day of them on the free plan, and Supabase may keep its own for longer. Supabase Auth's own log table (`auth.audit_log_entries`) was empty in the hosted project on 2026-12-17. If "Audit Logs" is ever turned on to write to the database, it keeps user IDs, and "Delete my data" clears a shopper's entries there too. The free plan has no automatic backups. The project is in Oregon (us-west-2).

**Nothing goes to Expo** from the built app: it has no updates, notifications or insights package. That's from reading the packages and Expo's docs, not from watching a build's traffic.

## Asking before Claude reads anything

App Review Guideline 5.1.2(i) wants the app to say where personal data goes, "including with third-party AI", and to get explicit permission first. 5.1.1(ii) wants an easy way to take that back.

- One question covers label photos and evidence. It shows the first time either would be sent, in place of sending it, and names Claude and Anthropic, what they get and why, with a yes and a no.
- `readLabel` and `submitCorrection` need an `AiPermission`, which only a yes to the current notice gives. Without one they throw before anything is sent.
- The answer is kept on the phone with the notice's version. An answer to another version counts as none, and "Delete my data" clears it, so the app asks again.
- **After a no,** a label photo stays on the phone and the shopper types the list. A suggestion can still go without evidence, when it can only make a verdict stricter. Anything else works as before. Trying again shows the question again, with nothing sent.
- **Changing it:** My diets, then Privacy.
- **What a no can't do:** reach a check that has started on the server, or stop the owner's "check again" on a suggestion sent earlier. The notice and the policy say so.

## When someone asks to see or delete their data

**Deleting** is in the app: My diets, then Privacy, then "Delete my data". If someone writes to ask, tell them that. Do it for them only if the button doesn't work, within 30 days, as the policy promises, and write back when it's done. They send you the ID from the Privacy screen. In the Supabase dashboard, put it where it says `ID`:

1. In the SQL editor, run `select public.delete_shopper('ID');`, which is what the button runs.
2. If it answers `{"deleted": true}`, it's done. (An ID we don't have answers the same, so check it with the list below first.)
3. If it lists photos, nothing is deleted yet. In Storage, delete each one it lists, then run step 1 again.

**Seeing** takes the same ID. In the SQL editor:

```sql
select 'sign-in' as what, created_at::text as "when", null as barcode, null as photo, null as says from auth.users where id = 'ID'
union all select 'label', created_at::text, barcode, photo_path, raw_text from public.label_reads where user_id = 'ID'
union all select 'suggestion', created_at::text, barcode, null, claim from public.submissions where submitted_by = 'ID'
union all select 'evidence', created_at::text, null, file_path, concat_ws(' ', link, note) from public.evidence where submitted_by = 'ID';
```

Nothing listed at all means the ID is wrong, or its data is deleted already. Send them the list with the photos in it, which are in Storage.

Someone who deletes the app first has lost their ID, and we can't find their data. Installing it again makes a new one, and so does a sign-in that the server no longer accepts.

## What "Delete my data" does

Apple counts our automatic sign-in as a "guest" account, which people must be able to delete **in the app**, without having to send an email ([App Review help, 5.1.1(v)](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)). How it's built is in [architecture.md](architecture.md), "Deleting a shopper's data".

**What goes:** their ID with its sign-ins and IP address, every photo in both buckets (published lists' photos of theirs included), their label reads, suggestions, notes, links, Claude's reading of them, and their uses of the limits. The copy of their evidence in the log of what you approved goes too.

**What stays, and why:**

- **Published ingredient lists,** without the photo, and the words of the list in your log. Neither says who sent it.
- **The rules you approved.** They keep the kind of evidence and its date, such as "a statement from the maker, Mar 2026", but the evidence itself is gone. If you'd want to look at the maker's words again later, write them in your own evidence when you approve, without anyone's name.
- **Evidence you used again,** for more products or a brand rule. That stored a copy of the link and note under you, and those rules rest on it: a brand rule can't go without it. The app and the policy say we may keep a maker's words or a link. Only a maker's statement or a certification can be used again, never a shopper's own word. If a copy has anything personal in it, such as a name, ask Claude to take that out.
- **What Claude has read.** Anthropic deletes it within 30 days, or later if it's flagged. If a check of their suggestion is running at that moment, Claude finishes reading, and the answer is thrown away.
- **The connection logs,** which go at Supabase's own times.

**On the phone,** once the server has said it's done (and only then), the app clears the diets, settings, overrides, recent scans, the answer about Claude and its copies of package photos, and opens the first-run screen as after a fresh install, with nothing to go back to. They pick their diets again, and the app asks about Claude again before the next label photo or evidence. It keeps the downloaded rules, which are the same for everyone, and leaves temporary copies of photos to iOS. If the phone can't clear something, the first-run screen says so, since it could come back the next time the app opens. ([`start-over.ts`](../apps/mobile/src/privacy/start-over.ts) lists every key the app saves, and what starting over does with it.)

**Clearing only the phone.** When the server no longer accepts the ID (an earlier deletion whose answer got lost looks like that, but so can other things), the app leaves the phone alone, says so, and offers "Clear this phone too", with the ID still on screen to copy and send us. A phone without an ID offers "Clear this phone" in place of "Delete my data". Either does the same on the phone, and the first-run screen says the phone has started over, not that our data is deleted.

**Then** the phone gets a new ID the next time it connects: at launch, when it checks for newer rules (when the app comes back to the front, and every half hour while it's open), or at the first scan. The old sign-in token works for up to an hour, but only to look products up: it can't send, store or read anything of theirs.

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

GitHub Pages doesn't work from a private repo on GitHub's free plan, but does from a public one ([GitHub's docs](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)). So the policy lives in a small public repo of its own, [isitfoods-app](https://github.com/PalakSanghvi1/isitfoods-app), with a short README (published on 2026-12-17). It stays public if this repo becomes private.

- **Its address** is in `apps/mobile/privacy-policy.json`, the one place the app and its build read it from. A build on EAS stops without one.
- **Still blank there: the owner's name and the contact email.** Until they're filled in, nobody can ask to see their data, or get help if "Delete my data" doesn't work, so fill them in **before inviting outside testers**. Use an address you're happy to have public, not your own private one. They go only in the public repo's `privacy-policy.md`, not here.
- **Then put the address in App Store Connect:** under App Privacy, and in TestFlight's test information.

**When the policy changes here,** copy [privacy-policy.md](privacy-policy.md) to `privacy-policy.md` in the public repo again, with the app's name, the owner's name and the email filled in, and a new date at the top. Nothing does that by itself.
