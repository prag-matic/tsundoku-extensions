const { fetchApi } = require("@libs/fetch");
const { load: parseHTML } = require("cheerio");
const { NovelStatus } = require("@libs/novelStatus");
const { FilterTypes } = require("@libs/filterInputs");
const { storage } = require("@libs/storage");

const BASE_SITE = "https://www.gutenberg.org/";
const USER_AGENT = "Tsundoku-Gutenberg/1.0";
const OPDS_PAGE_SIZE = 25;
const MAX_INLINE_HTML_BYTES = 2_500_000;
const MAX_STORAGE_ENTRY_CHARS = 1_500_000;
const CHUNK_TARGET_CHARS = 35_000;

class GutenbergPlugin {
  constructor() {
    this.id = "gutenberg";
    this.name = "Project Gutenberg";
    this.version = "1.0.2";
    this.site = BASE_SITE;
    this.lang = "Multi";
    this.icon = "https://www.gutenberg.org/gutenberg/favicon.ico";

    this.filters = {
      sort: {
        label: "Sort By",
        type: FilterTypes.Picker,
        value: "downloads",
        options: [
          { label: "Most Popular (Downloads)", value: "downloads" },
          { label: "Latest Releases", value: "release_date" },
          { label: "Title (A-Z)", value: "title" },
          { label: "Random", value: "random" },
        ],
      },
      bookshelf: {
        label: "Bookshelf / Category",
        type: FilterTypes.Picker,
        value: "",
        options: [
          { label: "All Books", value: "" },
          { label: "Best Books Ever", value: "13" },
          { label: "Harvard Classics", value: "40" },
          { label: "Science Fiction", value: "68" },
          { label: "Fantasy", value: "67" },
          { label: "Adventure", value: "82" },
          { label: "Mystery Fiction", value: "29" },
          { label: "Horror", value: "42" },
          { label: "Romance", value: "639" },
          { label: "Historical Fiction", value: "39" },
          { label: "Philosophy", value: "57" },
          { label: "Children's Literature", value: "19" },
          { label: "Poetry", value: "61" },
          { label: "Biographies", value: "14" },
          { label: "Short Stories", value: "70" },
        ],
      },
      language: {
        label: "Language",
        type: FilterTypes.Picker,
        value: "",
        options: [
          { label: "All Languages", value: "" },
          { label: "English", value: "en" },
          { label: "French", value: "fr" },
          { label: "German", value: "de" },
          { label: "Spanish", value: "es" },
          { label: "Italian", value: "it" },
          { label: "Portuguese", value: "pt" },
          { label: "Dutch", value: "nl" },
          { label: "Finnish", value: "fi" },
          { label: "Chinese", value: "zh" },
          { label: "Japanese", value: "ja" },
          { label: "Latin", value: "la" },
          { label: "Greek", value: "el" },
          { label: "Esperanto", value: "eo" },
        ],
      },
      subject: {
        label: "Subject / Author Keyword",
        type: FilterTypes.TextInput,
        value: "",
      },
    };
  }

  async _fetchText(url) {
    const res = await fetchApi(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/atom+xml, application/rdf+xml, text/html, text/plain;q=0.9, */*;q=0.8",
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return res.text();
  }

  _extractBookId(raw) {
    const match = String(raw || "").match(/(?:ebooks\/|^)(\d+)(?:\.opds|\.rdf|$|#)/i);
    return match ? match[1] : null;
  }

  _filterValue(filters, key, fallback = "") {
    if (!filters || typeof filters !== "object") return fallback;
    const entry = filters[key];
    if (entry && typeof entry === "object" && entry.value !== undefined && entry.value !== null) {
      return String(entry.value).trim();
    }
    return fallback;
  }

  _parseOpdsFeed(xml) {
    const $ = parseHTML(xml, { xmlMode: true });
    const items = [];
    const seen = new Set();

    $("entry").each((_, el) => {
      const entry = $(el);
      const idText = entry.children("id").text().trim();
      const subHref = entry.children('link[rel="subsection"]').attr("href") || "";
      const bookIdMatch =
        idText.match(/^https?:\/\/www\.gutenberg\.org\/ebooks\/(\d+)\.opds$/i) ||
        subHref.match(/^\/?ebooks\/(\d+)\.opds$/i);
      if (!bookIdMatch) return;

      const bookId = bookIdMatch[1];
      const path = `ebooks/${bookId}`;
      if (seen.has(path)) return;
      seen.add(path);

      const title = entry.children("title").text().replace(/\s+/g, " ").trim() || `eBook #${bookId}`;
      const author =
        entry.children("content").text().replace(/\s+/g, " ").trim() ||
        entry.children("author").children("name").text().replace(/\s+/g, " ").trim();

      let cover = entry.children('link[rel="http://opds-spec.org/image"]').attr("href") || "";
      if (!cover || /^data:/i.test(cover)) {
        const thumb = entry.children('link[rel="http://opds-spec.org/image/thumbnail"]').attr("href") || "";
        cover = thumb && !/^data:/i.test(thumb) ? thumb : "";
      }
      if (!cover) {
        cover = `https://www.gutenberg.org/cache/epub/${bookId}/pg${bookId}.cover.medium.jpg`;
      } else if (!/^https?:\/\//i.test(cover)) {
        cover = `${BASE_SITE}${cover.replace(/^\/+/, "")}`;
      }

      items.push({ name: title, author: author || undefined, path, cover });
    });

    return items;
  }

  _buildOpdsUrl(pageNo, { showLatestNovels, filters, searchTerm }) {
    const startIndex = (Math.max(1, Number(pageNo) || 1) - 1) * OPDS_PAGE_SIZE + 1;
    const bookshelf = this._filterValue(filters, "bookshelf");
    const language = this._filterValue(filters, "language");
    const subject = this._filterValue(filters, "subject");
    const sort = showLatestNovels ? "release_date" : this._filterValue(filters, "sort", "downloads");

    const term = String(searchTerm || "").trim();
    const queryParts = [];
    if (term) queryParts.push(term);
    if (subject) queryParts.push(subject);
    if (language) queryParts.push(`l.${language}`);

    if (bookshelf && queryParts.length === 0 && !showLatestNovels) {
      return `${BASE_SITE}ebooks/bookshelf/${encodeURIComponent(bookshelf)}.opds?start_index=${startIndex}`;
    }

    const params = [];
    if (queryParts.length > 0) {
      params.push(`query=${encodeURIComponent(queryParts.join(" "))}`);
    }
    if (sort) {
      params.push(`sort_order=${encodeURIComponent(sort)}`);
    }
    params.push(`start_index=${startIndex}`);
    return `${BASE_SITE}ebooks/search.opds/?${params.join("&")}`;
  }

  async popularNovels(pageNo, options = {}) {
    const url = this._buildOpdsUrl(pageNo, {
      showLatestNovels: Boolean(options && options.showLatestNovels),
      filters: options ? options.filters : undefined,
      searchTerm: "",
    });
    const xml = await this._fetchText(url);
    return this._parseOpdsFeed(xml);
  }

  async searchNovels(searchTerm, pageNo, filters) {
    const url = this._buildOpdsUrl(pageNo, {
      showLatestNovels: false,
      filters,
      searchTerm,
    });
    const xml = await this._fetchText(url);
    return this._parseOpdsFeed(xml);
  }

  _parseRdfMetadata(bookId, rdfXml) {
    const $ = parseHTML(rdfXml, { xmlMode: true });
    const ebook = $("pgterms\\:ebook, ebook").first();

    const title = ebook.children("dcterms\\:title, title").first().text().trim() || `eBook #${bookId}`;
    const issued = ebook.children("dcterms\\:issued, issued").first().text().trim();
    const rights = ebook.children("dcterms\\:rights, rights").first().text().trim();
    const downloads = ebook.children("pgterms\\:downloads, downloads").first().text().trim();
    const readingEase = ebook.children("pgterms\\:marc908, marc908").first().text().trim();
    const credits = ebook.children("pgterms\\:marc508, marc508").first().text().trim();
    const marc520 = ebook.children("pgterms\\:marc520, marc520").first().text().trim();

    const langCode = ebook
      .find("dcterms\\:language rdf\\:value, language value")
      .first()
      .text()
      .trim();

    const authors = [];
    ebook.find("dcterms\\:creator pgterms\\:agent, creator agent").each((_, el) => {
      const agent = $(el);
      const name = agent.children("pgterms\\:name, name").first().text().trim();
      if (!name) return;
      const birth = agent.children("pgterms\\:birthdate, birthdate").first().text().trim();
      const death = agent.children("pgterms\\:deathdate, deathdate").first().text().trim();
      if (birth || death) {
        authors.push(`${name} (${birth || "?"}-${death || "?"})`);
      } else {
        authors.push(name);
      }
    });

    const tags = [];
    const seenTags = new Set();
    const locClasses = [];
    ebook.find("pgterms\\:bookshelf rdf\\:value, bookshelf value").each((_, el) => {
      const t = $(el).text().trim();
      if (t && !seenTags.has(t)) {
        seenTags.add(t);
        tags.push(t);
      }
    });
    ebook.find("dcterms\\:subject").each((_, el) => {
      const subj = $(el);
      const memberOf = subj.find("dcterms\\:memberOf").attr("rdf:resource") || "";
      const val = subj.find("rdf\\:value, value").first().text().trim();
      if (!val) return;
      if (memberOf.endsWith("/LCC")) {
        locClasses.push(val);
      } else if (!seenTags.has(val)) {
        seenTags.add(val);
        tags.push(val);
      }
    });

    const formats = {
      epub3Images: null,
      epubImages: null,
      epubNoImages: null,
      htmlImages: null,
      txtUtf8: null,
      coverMedium: null,
    };

    ebook.find("dcterms\\:hasFormat pgterms\\:file, hasFormat file").each((_, el) => {
      const fileEl = $(el);
      const about = fileEl.attr("rdf:about") || "";
      if (!about) return;
      if (about.endsWith(".epub3.images")) formats.epub3Images = about;
      else if (about.endsWith(".epub.images")) formats.epubImages = about;
      else if (about.endsWith(".epub.noimages")) formats.epubNoImages = about;
      else if (about.endsWith("-images.html") || about.endsWith(".html.images")) {
        if (!formats.htmlImages || about.endsWith("-images.html")) formats.htmlImages = about;
      } else if (about.endsWith(".txt.utf-8") || about.endsWith("-0.txt")) {
        if (!formats.txtUtf8 || about.endsWith(".txt.utf-8")) formats.txtUtf8 = about;
      } else if (about.endsWith(".cover.medium.jpg")) {
        formats.coverMedium = about;
      }
    });

    const downloadFormats = [];
    if (formats.epub3Images) {
      downloadFormats.push({
        label: "EPUB3 (with images)",
        url: formats.epub3Images,
        format: "epub3",
        mimeType: "application/epub+zip",
      });
    }
    if (formats.epubImages) {
      downloadFormats.push({
        label: "EPUB (with images)",
        url: formats.epubImages,
        format: "epub",
        mimeType: "application/epub+zip",
      });
    }
    if (formats.epubNoImages) {
      downloadFormats.push({
        label: "EPUB (no images)",
        url: formats.epubNoImages,
        format: "epub",
        mimeType: "application/epub+zip",
      });
    }
    if (formats.txtUtf8) {
      downloadFormats.push({
        label: "Plain Text (UTF-8)",
        url: formats.txtUtf8,
        format: "txt",
        mimeType: "text/plain; charset=utf-8",
      });
    }

    const metadata = { "EBook #": bookId };
    if (downloads) metadata["Downloads"] = downloads;
    if (issued) metadata["Released"] = issued;
    if (readingEase) metadata["Reading Ease"] = readingEase;
    if (locClasses.length > 0) metadata["LoC Class"] = locClasses.join(", ");
    if (rights) metadata["Rights"] = rights;
    if (credits) metadata["Credits"] = credits;

    const summaryParts = [];
    if (marc520) summaryParts.push(marc520);
    else summaryParts.push(`Project Gutenberg eBook #${bookId}.`);
    if (readingEase) summaryParts.push(`Reading Ease: ${readingEase}`);
    if (rights) summaryParts.push(`Rights: ${rights}`);

    return {
      title,
      author: authors.join(", "),
      language: langCode || undefined,
      summary: summaryParts.join("\n\n"),
      genres: tags.join(", "),
      cover: formats.coverMedium || `https://www.gutenberg.org/cache/epub/${bookId}/pg${bookId}.cover.medium.jpg`,
      metadata,
      downloadFormats,
      htmlUrl: formats.htmlImages || `https://www.gutenberg.org/cache/epub/${bookId}/pg${bookId}-images.html`,
      txtUrl: formats.txtUtf8 || `https://www.gutenberg.org/ebooks/${bookId}.txt.utf-8`,
    };
  }

  _resolveRelativeImages(html, bookId) {
    const cacheBase = `https://www.gutenberg.org/cache/epub/${bookId}/`;
    return html.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
      (full, prefix, quote, src) => {
        if (/^(?:https?:|data:|\/\/)/i.test(src)) return full;
        const clean = src.replace(/^\.\//, "").replace(/^\/+/, "");
        return `${prefix}${quote}${cacheBase}${clean}${quote}`;
      }
    );
  }

  _splitHtmlIntoChapters(bookId, rawHtml) {
    if (rawHtml.length > MAX_INLINE_HTML_BYTES) {
      return [
        {
          name: "Large Book — Download EPUB Recommended",
          html: `<div class="pg-notice"><h2>Large Book (${(rawHtml.length / (1024 * 1024)).toFixed(1)} MB HTML)</h2><p>This book is too large for fast inline HTML splitting. Use the <strong>Download EPUB</strong> button on the book detail screen to import it directly into your Tsundoku library for instant, full-featured reading.</p></div>`,
        },
      ];
    }

    const $ = parseHTML(rawHtml);
    $("#pg-header, #pg-footer, script, style").remove();
    const body = $("body");
    const container = body.length ? body : $.root();

    // Strategy 1: Heading / chapter elements inside body.
    const headings = container.find("div.chapter > h2, h2, h1").toArray();
    const chapters = [];

    if (headings.length >= 2) {
      // Split raw body HTML by heading outerHTML offsets for speed & low memory.
      const bodyHtml = container.html() || "";
      const markers = [];
      let searchFrom = 0;
      for (let i = 0; i < headings.length; i++) {
        const hEl = $(headings[i]);
        const title = hEl.text().replace(/\s+/g, " ").trim();
        if (!title || /^project gutenberg/i.test(title)) continue;
        const outer = $.html(headings[i]);
        if (!outer) continue;
        const pos = bodyHtml.indexOf(outer, searchFrom);
        if (pos !== -1) {
          markers.push({ title, pos });
          searchFrom = pos + outer.length;
        }
      }

      if (markers.length >= 2) {
        if (markers[0].pos > 400) {
          const front = bodyHtml.slice(0, markers[0].pos).trim();
          if (front.length > 100) {
            chapters.push({
              name: "Front Matter",
              html: this._resolveRelativeImages(front, bookId),
            });
          }
        }
        for (let i = 0; i < markers.length; i++) {
          const start = markers[i].pos;
          const end = i + 1 < markers.length ? markers[i + 1].pos : bodyHtml.length;
          const slice = bodyHtml.slice(start, end).trim();
          if (slice) {
            chapters.push({
              name: markers[i].title.slice(0, 120),
              html: this._resolveRelativeImages(slice, bookId),
            });
          }
        }
        if (chapters.length > 0) return chapters;
      }
    }

    // Strategy 2: Monolithic fallback — chunk by paragraphs around CHUNK_TARGET_CHARS.
    const fullHtml = this._resolveRelativeImages((container.html() || rawHtml).trim(), bookId);
    if (fullHtml.length <= CHUNK_TARGET_CHARS) {
      return [{ name: "Full Text", html: fullHtml }];
    }
    const chunks = [];
    let offset = 0;
    let part = 1;
    while (offset < fullHtml.length) {
      let end = Math.min(offset + CHUNK_TARGET_CHARS, fullHtml.length);
      if (end < fullHtml.length) {
        const closeP = fullHtml.indexOf("</p>", end);
        if (closeP !== -1 && closeP - end < 4000) {
          end = closeP + 4;
        }
      }
      chunks.push({
        name: `Part ${part}`,
        html: fullHtml.slice(offset, end),
      });
      offset = end;
      part++;
    }
    return chunks;
  }

  _splitPlainTextIntoChapters(rawTxt) {
    let text = String(rawTxt || "").replace(/\r\n?/g, "\n");
    const startIdx = text.search(/\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG/i);
    if (startIdx !== -1) {
      const lineEnd = text.indexOf("\n", startIdx);
      if (lineEnd !== -1) text = text.slice(lineEnd + 1);
    }
    const endIdx = text.search(/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG/i);
    if (endIdx !== -1) {
      text = text.slice(0, endIdx);
    }
    text = text.trim();

    const paragraphs = text.split(/\n{2,}/);
    const chapters = [];
    let buf = [];
    let len = 0;
    let part = 1;

    const escapeHtml = (s) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    for (const p of paragraphs) {
      const clean = p.trim();
      if (!clean) continue;
      buf.push(`<p>${escapeHtml(clean).replace(/\n/g, "<br/>")}</p>`);
      len += clean.length;
      if (len >= CHUNK_TARGET_CHARS) {
        chapters.push({ name: `Part ${part}`, html: buf.join("\n") });
        buf = [];
        len = 0;
        part++;
      }
    }
    if (buf.length > 0) {
      chapters.push({ name: chapters.length === 0 ? "Full Text" : `Part ${part}`, html: buf.join("\n") });
    }
    return chapters.length > 0 ? chapters : [{ name: "Full Text", html: "<p>Empty text.</p>" }];
  }

  async _loadAndSplitChapters(bookId, htmlUrl, txtUrl) {
    let split = null;
    if (htmlUrl) {
      try {
        const rawHtml = await this._fetchText(htmlUrl);
        split = this._splitHtmlIntoChapters(bookId, rawHtml);
      } catch (_) {
        split = null;
      }
    }
    if (!split && txtUrl) {
      const rawTxt = await this._fetchText(txtUrl);
      split = this._splitPlainTextIntoChapters(rawTxt);
    }
    if (!split) {
      split = [{ name: "Unavailable", html: "<p>No readable HTML or TXT edition found. Try Download EPUB.</p>" }];
    }

    const cachePayload = JSON.stringify({ htmlUrl, txtUrl, chapters: split });
    if (cachePayload.length <= MAX_STORAGE_ENTRY_CHARS) {
      storage.set(`book:${bookId}:chapters`, cachePayload);
    }
    return split;
  }

  async parseNovel(novelPath) {
    const bookId = this._extractBookId(novelPath);
    if (!bookId) {
      throw new Error(`Invalid Gutenberg book path: ${novelPath}`);
    }
    const rdfXml = await this._fetchText(`${BASE_SITE}ebooks/${bookId}.rdf`);
    const meta = this._parseRdfMetadata(bookId, rdfXml);

    storage.set(`book:${bookId}:urls`, JSON.stringify({ htmlUrl: meta.htmlUrl, txtUrl: meta.txtUrl }));
    const split = await this._loadAndSplitChapters(bookId, meta.htmlUrl, meta.txtUrl);

    const chapters = split.map((ch, idx) => ({
      name: ch.name,
      path: `ebooks/${bookId}#ch=${idx}`,
      chapterNumber: idx + 1,
    }));

    return {
      path: `ebooks/${bookId}`,
      name: meta.title,
      cover: meta.cover,
      summary: meta.summary,
      author: meta.author,
      status: NovelStatus.Completed,
      genres: meta.genres,
      language: meta.language,
      downloadFormats: meta.downloadFormats,
      metadata: meta.metadata,
      chapters,
    };
  }

  async parseChapter(chapterPath) {
    const match = String(chapterPath || "").match(/ebooks\/(\d+)#ch=(\d+)/i);
    if (!match) {
      throw new Error(`Invalid Gutenberg chapter path: ${chapterPath}`);
    }
    const bookId = match[1];
    const chIdx = parseInt(match[2], 10);

    const cachedRaw = storage.get(`book:${bookId}:chapters`);
    if (cachedRaw) {
      try {
        const parsed = typeof cachedRaw === "string" ? JSON.parse(cachedRaw) : cachedRaw;
        if (parsed && Array.isArray(parsed.chapters) && parsed.chapters[chIdx]) {
          return parsed.chapters[chIdx].html;
        }
      } catch (_) {}
    }

    let urls = null;
    const cachedUrls = storage.get(`book:${bookId}:urls`);
    if (cachedUrls) {
      try {
        urls = typeof cachedUrls === "string" ? JSON.parse(cachedUrls) : cachedUrls;
      } catch (_) {}
    }
    if (!urls) {
      const rdfXml = await this._fetchText(`${BASE_SITE}ebooks/${bookId}.rdf`);
      const meta = this._parseRdfMetadata(bookId, rdfXml);
      urls = { htmlUrl: meta.htmlUrl, txtUrl: meta.txtUrl };
    }

    const split = await this._loadAndSplitChapters(bookId, urls.htmlUrl, urls.txtUrl);
    if (!split[chIdx]) {
      throw new Error(`Chapter index ${chIdx} not found for eBook #${bookId}`);
    }
    return split[chIdx].html;
  }
}

exports.default = new GutenbergPlugin();
