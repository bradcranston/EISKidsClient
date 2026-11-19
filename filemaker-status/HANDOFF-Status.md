# Client / service Active–Inactive status (10/21/26)

## What it does

- **Child inactive:** only admins can see the child. Nothing is deleted, and session notes stay put.
- **Service inactive** (e.g. OT ends, PT continues): the OT interventionist stops seeing the child, and PT carries on as before. When the last active service goes inactive, the child goes inactive too.
- **Who can change it:** admins can mark anything inactive or reactivate it. Interventionists, CF and COTA staff, and supervisors can only mark **their own** service inactive, and only an admin can undo that. Reactivating a service also reactivates the child.
- **Session notes:** interventionists still see their own past notes. SessionNote access is by the note's `staffId`, not by the child.

## How it works

Every non-admin privilege set limits Client records with `FilterValues ( xuserIds ; UserAccount::gLoggedIn )`. The change only alters what goes into `Client::xuserIds`:

- an inactive child gets no staff IDs;
- an inactive service's staff ID is left out.

The statuses live on **Client** (`status`, `inactiveServices`, `statusLog`), not on ClientUser. That's because **rClient Syncing** and **Manage: Client `save`** both delete and recreate every ClientUser row for a client, so a flag on ClientUser would be wiped on every sync. A service is identified as `<staffId>|<method>`, for example `D1863|OT`. If `method` is empty, `methodAbbr` is used instead.

All changes go through the new **Client: Set Status** script. It runs with full access, checks the rules itself, writes `statusLog`, and rebuilds that child's `xuserIds` straight away.

## Install, in this order (EISKids_Sandbox)

Regenerate the snippets with `python3 gen_status_snippets.py`. Copy a snippet onto the FileMaker clipboard the usual way (ProofKit `clipboard_write`, or your clip tool).

| # | Where | What |
|---|---|---|
| 1 | Manage Database → **Client** → Fields | Paste `01-Client-status-fields`. If that fails, create three Text fields by hand: `status`, `inactiveServices`, `statusLog` |
| 2 | **Client::asJSON**, **Client::asJSONSearch**, **ClientUser::asJSON** | Make the calculation edits A, B and C in `04-hand-edits.txt` |
| 3 | New script **`Client: Set Status`** | Paste `02`, then tick **Run script with full access privileges**. Without that, an interventionist can't save the change that takes them off the child |
| 4 | **Update Records For Security** | Select `Set Variable [ $ids; Value:List ( Client.ClientUser::userId ) ]` and paste `03` below it. Then delete the old `Set Variable [ $ids … ]` |
| 5 | **Manage: Client**, `save` branch | Hand edit D in `04-hand-edits.txt`. It stops a page save from overwriting the status fields |
| 6 | Layout **sync_Client** (MirrorSync) | Nothing to do: sync_Client has no fields on it, and MirrorSync then syncs every field, so the new ones go to offline iPads automatically |
| 7 | Web viewer | `dist/index.html` is already built with the page changes. Run `npm run upload` from `EISKidsClient` with the sandbox open |

After each paste, check for `<Field Missing>` or `<unknown>`. Those mean a field or script name didn't match.

Build note: `npm run build` reported success but left an old `dist` in place (stale Parcel cache). Use `npx parcel build index.html --no-cache`, or `npm run clear-cache` first.

## Page changes (src/index.js, index.html, src/style.css)

- **Client Information header:**
  - an **Inactive** badge when the child is inactive;
  - **Mark Client Inactive** / **Reactivate Client** (admins only).
- **Service Providers:** a new **Status** column.
  - Active row: **Mark Inactive**, for admins and for the interventionist on their own row.
  - Inactive row: dimmed, with **Reactivate** (admins) or an **Inactive** label (others). An interventionist's **Add Note** is hidden on an inactive row.
- Each change asks for confirmation first. It's refused while there are unsaved edits, because the page reloads the child afterwards.
- When interventionists take themselves off a child, the page returns to the dashboard and reloads their list.
- The admin dashboard roster tags inactive children **Inactive**.
- `showConfirmModal` takes an optional OK label (default is still "Delete").

## Test plan

Use one child with two services from different interventionists, e.g. D1863 OT and D5260 PT.

1. **As the OT interventionist:** open the child and click **Mark Inactive** on OT. You should land back on the dashboard with the child gone from the list. Your old OT session notes should still be on your dashboard.
2. **As the PT interventionist:** the child is still listed. The OT row isn't visible to you, since ClientUser rows are limited to your own.
3. **As admin:** OT is dimmed with **Reactivate**, and `Client::statusLog` has one line for the change.
4. **As PT:** **Mark Inactive** on PT. The child now goes Inactive automatically, and admin sees the badge and roster tag.
5. **As admin:** **Reactivate Client**. A message should say every service is still inactive. Reactivate PT, and PT sees the child again.
6. **As admin:** **Mark Client Inactive** on a child with active services. No interventionist sees the child; admin still does.
7. **As an interventionist:** call `Client: Set Status` with `status: "Active"` or with someone else's `serviceKey` (e.g. from the Data Viewer). It should be refused.
8. **Run rClient Syncing, then Update Records For Security:** inactive services and children should stay inactive.
9. **Offline iPad:** sync, mark a service inactive, sync again, and check the server copy.

## Known limits

- If rClient later sends the same staff member and service again (e.g. re-authorised), it stays inactive until an admin reactivates it.
- If a service row's interventionist or service type is edited on the page, its key changes. That row then counts as a new, active service.

---

# Deleted clients stay deleted (10/22/26)

## The problem

`rClient Syncing` looks up each rClient client by `Client::rClientId` and creates any it can't find. So a client deleted in FileMaker came back on the next hourly sync, as a new, active record, and without anything that had been entered only in FileMaker.

## The fix

- **Manage: Client `delete`** now logs the client in a new **DeletedClient** table before deleting the record. Only clients that came from rClient (with an `rClientId`) are logged; clients made by hand never come back anyway.
- **rClient Syncing** skips any rClient record whose `NCLISID` is listed in DeletedClient.
- **Undo:** an admin deletes the DeletedClient row, and the next sync recreates the client as a new record. FileMaker-only data from before the delete stays gone.

The delete rules don't change: admins only, and only clients with no session notes.

## Install, in this order (sandbox first, then live)

| # | Where | What |
|---|---|---|
| D1 | Manage Database → Tables | Create a table named **`DeletedClient`**. FileMaker also creates a layout and table occurrence named `DeletedClient`; keep those names |
| D2 | Manage Database → **DeletedClient** → Fields | Paste `05-DeletedClient-table-fields`, which adds 7 fields: `rClientId`, `clientId`, `firstName`, `lastName`, `client_Id`, `deletedTS` (Timestamp) and `deletedBy` |
| D3 | **Manage: Client**, `delete` branch | Select `Perform Find [ … Client::__ID: "$id" ]` and paste `06` below it. Then delete the old three steps under the pasted block: `If [ not Get ( LastError ) ]`, `Delete Record/Request [ No dialog ]` and `End If`. `Close Window` should come straight after `# END delete + log` |
| D4 | **rClient Syncing** | Select the first `Loop [ Flush: Always ]` (right after `Go to Record/Request/Page [ First ]`) and paste `07`. It becomes the first steps inside the loop, above `Set Variable [ $city … ]` |

No security changes are needed: the Admin privilege set can create records in every table, and only admins can delete clients.

## Test

1. **As admin:** delete a client that came from rClient and has no notes. One DeletedClient row should appear with that client's `rClientId`.
2. **Run `rClient Syncing`:** the client is not recreated, and other clients still sync, including ones after it in the list.
3. **Delete the DeletedClient row, then run the sync again:** the client comes back as a new record.
4. **Delete a client made by hand** (empty `rClientId`): the client is deleted, and no DeletedClient row is created.

---

# Test Client is never touched by rClient Syncing (10/26/26)

## What it does

`rClient Syncing` now skips any rClient row that could reach a **Test Client** (first name `Test`, last name `Client`, any case). For a skipped row the sync doesn't find, create or edit the Client record, and doesn't delete or rebuild its ClientUser rows. Deleted clients are still skipped, as before.

A row is skipped when any of these is true:

- `NCLISID` is blank. Without this, the find `Client::rClientId: "==$matchId"` becomes `==`, which matches every client with an empty `rClientId`. That includes all the Test Clients, so the sync would rename the first one and wipe its service rows;
- the rClient record itself is named Test Client;
- its `NCLISID` is the `rClientId` of a Test Client in FileMaker, in case someone ever links one;
- it's listed in DeletedClient (the 10/22 rule).

## Install (sandbox first, then live)

| # | Where | What |
|---|---|---|
| T1 | **rClient Syncing** | Delete the 9 steps of the `07` block: from `# 10/22/26: Skip clients an admin deleted…` through `# END skip deleted clients` |
| T2 | **rClient Syncing** | Select the first `Loop [ Flush: Always ]` (right after `Go to Record/Request/Page [ First ]`) and paste `08-Steps-rClientSyncing-skip-deleted-and-test`. It ends with `# END skip deleted and Test Client`, directly above `Set Variable [ $city … ]` |

`08` replaces `07`. Don't install both.

## Test

1. Note how many ClientUser rows a Test Client has, and its `zzModificationTimestamp`.
2. Run `rClient Syncing`. The Test Client's ClientUser rows and its name, address and `clientId` are unchanged. Real clients still sync, and deleted clients still stay deleted.

## Not changed

- **Update Records For Security** still sets `Client::xuserIds` on every client, Test Clients included. It rebuilds that field from the client's own ClientUser rows, so it removes nothing, and interventionists need it to see the Test Client.
- **Why hand-entered providers "disappear" from a Test Client:** the sync isn't the cause. On 10/26 the ClientUser rows created alongside the new Test Clients (11:23:17, 11:42:30 and 11:42:53, by lisaacs) were saved with a blank `client_Id`, `userId` and `method`, so they never linked to the client. That's a page or `Manage: Client` save problem, not a sync problem.

---

# Test Client is never exported (10/26/26)

## What it does

Session notes for a Test Client never go out in an export. Test Client means first name `Test` and last name `Client`, matched either on the note's own copy of the name or on the linked Client record.

| Export | Script | How |
|---|---|---|
| Billing (`sessionNotes.xlsx`) | Manage: Export, `sessionNotes` | Find omits Test Client notes, so they aren't exported or marked `exported` |
| Payroll, New Only | Manage: Export, `payroll` | Same, and they aren't marked `payrollExported` |
| Payroll, All | Manage: Export, `payroll` | Same |
| Voided Notes Report (range) | Export: Revision Report | Find omits them |
| Revisions report (batch, after billing) | Export: Revision Report | Find omits them, and they aren't marked `voidReported` |
| K: drive queue | Server - Process K Drive Queue | Find omits them, so their PDF is never rebuilt or archived |
| K: drive, any route | Server – Export Session Note PDF to K Drive | Refuses a Test Client note with code `TEST_CLIENT`. This covers the client wrapper and One Time Kelly Export too. Callers only set `savedToKDrive` on `OK` |

Not changed: **SessionNote: Email Sealed PDF (Server)**, the family email. That isn't an export, and a Test Client's family email is whoever tests it.

## Install (sandbox first, then live)

For 09–14, paste the snippet directly below the old `Perform Find`, check it, then delete the old one. Each snippet is a comment plus a `Perform Find` that keeps the original requests and adds two omit requests at the end.

| # | Script | Select (paste lands below it) | Then delete |
|---|---|---|---|
| 09 | Manage: Export | `Perform Find [ Omit … exported: "1" … status: "Void" ]` (the enabled one, under `#Void added 9/16/26`) | that old find |
| 10 | Manage: Export | the `Perform Find` under `If [ $newOnly ]` (has `payrollExported`) | that old find |
| 11 | Manage: Export | the `Perform Find` under `Else` in payroll (no `payrollExported`) | that old find |
| 12 | Export: Revision Report | `Perform Find [ … ==Void AND voidedTS: "$range" ]` | that old find |
| 13 | Export: Revision Report | `Perform Find [ … ==Void AND exported: "1" Omit voidReported ]` | that old find |
| 14 | Server - Process K Drive Queue | `Perform Find [ ==Final, ==Void, Omit savedToKDrive, Omit awaitingSupervisor ]` | that old find |
| 15 | Server – Export Session Note PDF to K Drive | the `End If` right after `Perform Find [ SessionNote::__ID: "$id" ]` | nothing |

After each paste, open the new `Perform Find` and check that the last two requests read `Omit` with `clientFirstName ==Test AND clientLastName ==Client`, and `SessionNote.Client::firstName ==Test AND …lastName ==Client`. If they show `<Field Missing>`, tell me which one.

## Test

1. Make one billable note on a Test Client (Final, Held, not exported) and one on a real client.
2. **Billing export:** only the real note appears in `sessionNotes.xlsx`, and the Test Client note still has `exported` empty.
3. **Payroll, both options:** the Test Client note isn't in the file, and `payrollExported` stays empty.
4. **Run the K: drive queue:** the Test Client note isn't queued, and nothing appears under the Test Client's K: drive folder.
5. Run `Server – Export Session Note PDF to K Drive` on the Test Client note by hand. It returns `"code":"TEST_CLIENT"`.

## Already out

Two Final/Held Test Client notes were sent to billing before this change (`exported = 1`): `8182F611-EA05-473D-8FEC-6591CC2C8AAB` and `532A1C70-194D-4631-B7DA-028151378743`. Billing may want to drop them on their side.

---

# rClient Syncing updates auths in place (10/26/26)

## The problem

Every sync deleted all of a child's ClientUser rows (auths) and recreated them from rClient. If a staff member had one of those rows on an offline iPad and edited it, MirrorSync brought the deleted row back on their next sync. The child then had the old row plus the sync's new copy. Six children have a duplicate this way: Sloan Baum, Willa Tomer, I'cere Baltimore, Concetta Legge, Blake Hummer, and one auth whose Client record is gone (`client_Id` A57E3956…). Marking a child Inactive has nothing to do with it: the sync never reads `Client::status`.

## The fix

Snippet `16-Steps-rClientSyncing-upsert-ClientUser` replaces the ClientUser block of **rClient Syncing**:

- Each rClient auth is matched to an existing row for the child on **staffId + service (methodId) + start date**. A matching row is kept, and only fields that changed are written, so offline iPads don't get pointless edits. An auth with no match gets a new row.
- At the end, rows rClient no longer lists are deleted, along with any extra copy of an auth that was already matched. So a child's existing duplicates clean themselves up the next time the child is in the feed.
- A renewed auth has a new start date, so it counts as a new row and the old one is deleted. That's the same result as before, just without churning the auths that didn't change.

## Install (sandbox first, then live)

1. In **rClient Syncing**, find `Go to Layout [ "ClientUser" (ClientUser) ]`. It comes right after `Set Variable [ $clientIdFM; Value:Client::__ID ]`.
2. Select everything from the next step, `Perform Find [ ClientUser::client_Id: "$clientIdFM" ]`, down to and including the **inner** `End Loop`. That's the one directly above `Go to Layout [ "dbo.ClientDemographics" ]`. Delete it.
3. Select `Go to Layout [ "ClientUser" ]` and paste `16` below it.
4. Check that the two `Perform Find` steps read `ClientUser::__ID: "==$cuId"` and `"==$dropId"`, and that no step shows `<Field Missing>`.

The rest of the script stays as it is: the `08` skip block, the Client updates, and the `Go to Record [ Next; Exit after last ]` / `End Loop` at the bottom.

## Test

1. Pick a child in the feed with two or more auths. Note their ClientUser `__ID`s and `zzModificationTimestamp`s, then run the sync. The `__ID`s are the same, and if nothing changed in rClient, the timestamps are too.
2. Change a row's `frequency` by hand and run the sync. The same row comes back to rClient's value, with the same `__ID`.
3. Duplicate one of that child's ClientUser rows and run the sync. The copy is deleted and the original is kept.
4. **Offline iPad:** sync the iPad, run the server sync, edit the child on the iPad, then sync again. No duplicate auth appears.

## Not covered

- **Manage: Client `save`** still deletes and recreates every ClientUser row when the page saves, so the same offline duplicate can still happen from there.
- An auth that rClient really does remove, while an offline iPad has edited it, can still come back. That's now rare, since it only happens when the auth ends.
- The six existing duplicates are on children who aren't in the feed right now, so the sync won't reach them. Delete the extra copies by hand: `A723A93D…` (Baum), `3F5D337A…` (Tomer), `875659A4…` (Legge), `F9B5E4AF…` (Baltimore), `0E133AB6…` (Hummer), and one of `D0963589…` / `A8D9079E…` (orphan A57E3956…).

---

# Providers added on the page stay on the child, and the interventionist sees the child at once (10/26/26)

## The problem

When an admin clicks **Add Provider**, picks an interventionist (e.g. Lauren Isaacs on Test Client) and saves, the row is gone when they reopen the child, and the interventionist never sees the child in her list. There are two causes, both in **Manage: Client `save`**:

1. Save rebuilds every ClientUser row from the keys the page sends. A row loaded from FileMaker carries `client_Id`, because `ClientUser::asJSON` includes it. A new row from Add Provider doesn't, so it was saved with a blank `client_Id`, linked to no child. This is where the blank ClientUser rows from 10/26 at 11:23, 11:42 and 11:42 came from. `user_Id` and the interventionist's name were never set either.
2. Save never updated `Client::xuserIds`, the field every non-admin privilege set filters Client on. Only **Update Records For Security** writes it. So even a correctly linked provider wouldn't see the child until that script ran.

This affects every child, not just Test Client. It's just most visible on children whose providers come only from the page.

## The fix

| # | Where | What |
|---|---|---|
| 17 | **Manage: Client**, `save`, inside the ClientUser loop | After a row's fields are set: set `client_Id = $data`, then look up the interventionist in UserAccount by `staffId` (the value the dropdown stores) and set `user_Id`, `userFirstName` and `userLastName` |
| 18 | **Manage: Client**, `save`, after the ClientUser loop | Commit, go back to `Client - Processing`, and rebuild this child's `xuserIds` with the same rule as Update Records For Security (Inactive child → none; inactive services left out) |

## Install (sandbox first, then live)

| # | Select (paste lands below it) |
|---|---|
| 17 | The **inner** `End Loop` of the ClientUser block. That's the one right after `Set Field By Name [ "ClientUser::" & $input ; $value ]` / `End If`, and just above `Set Variable [ $ii ; $ii+1 ]` |
| 18 | The `End If` that closes `If [ not IsEmpty ( $clientUser ) and $clientUser ≠ "[]" ]`, just above `Close Window [ Current Window ]` |

Nothing to delete. Check for `<Field Missing>` after each paste.

## Test

1. **As admin:** open Test Client, use **Add Provider** to add Lauren Isaacs with a code and dates, and save. Reopen the child: Lauren's row is still there.
2. Her ClientUser row has `client_Id` = Test Client's `__ID`, and `user_Id`, `userFirstName` and `userLastName` are filled in. `Client::xuserIds` for Test Client now lists her staff ID.
3. **As Lauren:** reload the dashboard. Test Client is in her list straight away, without Update Records For Security running.
4. Remove her row and save. `xuserIds` no longer lists her, and she loses the child on reload.

## Left as is

- The orphaned blank-`client_Id` ClientUser rows saved before this fix are still in the table. They can't be traced back to a child. Re-add those providers on the page.
- Save still deletes and recreates rows (see the note under snippet 16). That's unchanged here.
