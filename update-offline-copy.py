"""Copies words.csv into words-offline.js.

Only needed for opening index.html straight from this folder (double-click). Browsers
do not let a page opened that way read words.csv, so it reads this copy instead.
The GitHub version always reads words.csv itself, so run this only after editing
words.csv if you also use the double-click version.

    python update-offline-copy.py
"""
import json
import pathlib

here = pathlib.Path(__file__).parent
raw = (here / "words.csv").read_bytes()
try:
    text = raw.decode("utf-8-sig")
except UnicodeDecodeError:          # saved by Excel on a Czech PC
    text = raw.decode("cp1250")
(here / "words-offline.js").write_text(
    "// Generated from words.csv by update-offline-copy.py. Edit words.csv, not this file.\n"
    "window.WORDS_CSV = " + json.dumps(text, ensure_ascii=False) + ";\n",
    encoding="utf-8",
)
print("words-offline.js updated:", text.count("\n"), "lines")
