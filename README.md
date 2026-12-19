# Wortschatz

German–Czech vocabulary practice for phone, tablet and PC. It is a plain website: no build step, no server code, no accounts.

## Put it on GitHub Pages

1. On GitHub, create a new repository, for example `wortschatz`. With a free account it must be **public** for Pages to work.
2. Choose **uploading an existing file**, drag in everything inside this folder (including the `icons` folder), and commit.
3. Open **Settings → Pages**. Under *Build and deployment* choose **Deploy from a branch**, then **main** and **/ (root)**, and save.
4. After a minute or two the app is at `https://YOUR-NAME.github.io/wortschatz/`.

## Install it on your devices

- **iPhone, iPad:** open the address in Safari, then Share → **Add to Home Screen**. Do this rather than using a Safari tab: Safari can delete a website's saved data after a week without a visit.
- **Android:** open it in Chrome, then menu → **Add to Home screen** or **Install app**.
- **PC:** open it in Chrome or Edge and use the install icon in the address bar.

After the first visit it also works offline.

## Change or add words

The app reads `words.csv` directly. Edit it and upload it again (no other step is needed for GitHub); the change appears the next time the app is opened online. Excel is fine as long as you save as CSV.

| Column | Meaning |
| --- | --- |
| `poradi` | Frequency rank. Leave empty for topic words. |
| `sekce` | Topic. A new name here creates a new topic in the app. |
| `clen` | `der`, `die`, `das`, or empty |
| `nemcina` | German word |
| `mnozne_cislo` | Plural, `–` for none, `(pl.)` for plural-only |
| `cesky` | Czech meaning |

Progress is stored per word (article + German word), so correcting a translation or plural keeps it.

## Move progress between devices

Progress stays on each device. In **Settings**, use *Save progress file* on one device and *Load progress file* on the other. Loading combines the two and keeps the latest answer for each word.

## Use it on this PC without GitHub

Double-click `index.html`. Opened this way the browser will not let the page read `words.csv`, so it reads `words-offline.js`, a copy of the list. After editing `words.csv`, refresh that copy with:

    python update-offline-copy.py

The GitHub version always reads `words.csv` directly, so this step only matters for the double-click version. Progress made in the double-click version stays there; use *Save progress file* to take it to the GitHub version.
