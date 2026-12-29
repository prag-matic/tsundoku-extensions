# Tsundoku Extensions

Custom LNReader v3-compatible extensions with Tsundoku-specific capabilities (direct EPUB/ebook downloads, rich metadata, per-book language, and chapter comments).

## Add Repository in Tsundoku
In Tsundoku, go to **Extensions → Repositories → Add** and paste:

```text
https://raw.githubusercontent.com/prag-matic/tsundoku-extensions/main/manifest.json
```

## Included Extensions
- **Project Gutenberg** (`gutenberg`, v1.0.2) — OPDS 1.2 catalog & search, bookshelf/language/sort filters, RDF metadata, direct EPUB3/EPUB2/TXT downloads, and inline HTML/TXT chapter reading.
- **Novel Phoenix (Comments)** (`novelphoenix`, v1.1.2-tsundoku.1) — upstream NovelPhoenix/NovelFire wrapped with `parseChapterComments`, `metadata` (`Views`, `Bookmarks`, `Rank`, `Updated`, `Rating`), and `language`.
