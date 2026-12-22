# Goose Metrics setup

About 15 minutes, once. Part 1 and 2 are on the Mac; part 3 is on each iPhone.

## 1. The Google Sheet (Max)

1. Go to [sheets.new](https://sheets.new) and name the spreadsheet **Goose Metrics**.
2. **File → Settings → Time zone**: check it matches where you live. Save.
3. **Extensions → Apps Script**. Delete what's in `Code.gs`, paste in all of [`apps-script/Code.gs`](apps-script/Code.gs), and click the save icon.
4. Make up a secret key: a long random string. This prints a good one (run it in Terminal):

   ```bash
   openssl rand -hex 24
   ```

   Keep it handy (a password manager is ideal). Never put it in a file in this folder.
5. In Apps Script, click the gear (**Project Settings**) → **Script properties** → **Add script property**. Property: `KEY`. Value: your secret key. Save.
6. Back in the editor (`< >` icon), choose `setup` in the function menu and click **Run**.
   - Google asks you to authorize. Pick your account. On "Google hasn't verified this app", click **Advanced → Go to (project name)**. This is normal for a script you pasted yourself. Click **Allow**.
   - The spreadsheet now has an **Events** tab with column headings.
7. **Deploy → New deployment**. Click the gear next to "Select type" → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone** (the key is what keeps others out)
8. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.
9. In the spreadsheet, click **Share** and add Kara as an **Editor**.

Quick check: open the Web app URL in a browser. You should see `{"ok":true,"service":"goose-metrics"}`.

## 2. The app's address (already done)

The app is at **https://maximumpwr.github.io/goose-metrics/**, served by GitHub Pages from the public repository [MaximumPwr/goose-metrics](https://github.com/MaximumPwr/goose-metrics). The repository holds no URL, key or log data. To publish a change, commit it and push to `main`; the site updates in a minute or two.

## 3. Each iPhone

1. Send yourselves the **Web app URL** and **key** (iMessage is fine; delete the message afterwards if you like).
2. Open the app's address in **Safari**.
3. Tap **Share** → **Add to Home Screen** → **Add**.
4. Open **Goose** from the home screen. Do the setup **there**, not in Safari: iOS gives the home-screen app its own storage.
5. Pick "I'm Max" or "I'm Kara", paste the URL and key, tap **Connect to the Sheet**.

Check: log a pee on one phone, then open the app on the other. It should appear within a few seconds (or tap the "Updated…" line under the name).

## Everyday notes

- **No signal:** keep logging. The line under the name says how many entries are waiting; they send when the app is open and back online.
- **Old numbers?** If that line turns red, the dashboard may be behind. Check before skipping a potty trip.
- **Fixing an entry:** tap it in the app. You can also edit the Sheet: change `date` (2026-12-07), `time` (14:05 or 2:05 PM), `detail`, `notes` and so on. The app picks it up on its next refresh.
- **Who, on accidents:** for a pee or poop inside, `who` means who was watching him, not who logged it. Trends keeps the score.
- **Adding a row by hand:** fill in `date`, `time`, `type` and `who`. The id and timestamp fill themselves in.
- **Deleted entries** stay in the Sheet with `deleted` = TRUE. Set it to FALSE to bring one back.
- **CSV:** **File → Download → CSV** in the Sheet (includes deleted rows), or **Export CSV** at the bottom of the app (leaves them out).

## Changing things as Goose grows

- **Sleep, awake times, pee and meal warnings, meal count, exercise:** these change with his age. Edit the age table (`ageGuide`) in [`config.js`](config.js); each row covers the weeks up to `untilWeeks`. Everything else there (choices, the poop warning) is edited the same way. Publish again and phones pick it up the second time the app is opened.
- **A new event type** (meds, vet): add a line to `types` in `config.js`. No Sheet or script change needed.
- **Changing `Code.gs`:** paste the new version, then **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. This keeps the same URL; "New deployment" would give you a new one.

## If something's wrong

| What you see | Likely cause |
|---|---|
| "Wrong key" | The key typed in the app doesn't match the `KEY` script property. |
| "Can't reach the Sheet" during setup | No signal, URL typo, or web app access isn't "Anyone". |
| "Sheet error: the KEY script property is not set" | Step 1.5 was skipped. |
| Changed `Code.gs`, nothing happens | Deploy a **new version** (see above). |

To change the key, edit the script property, then enter the new key on both phones (the Settings tab in the app).
