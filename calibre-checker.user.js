// ==UserScript==
// @name         Calibre Checker
// @namespace    calibre-checker
// @version      0.13.0
// @description  Shows whether books on the current page are already in your calibre library (via the calibre content server).
// @match        https://www.smashwords.com/books/*
// @match        https://www.smashwords.com/profile/view/*
// @match        https://www.smashwords.com/shelves/*
// @match        https://a1adultebooks.com/*
// @match        https://www.a1adultebooks.com/*
// @match        https://www.goodreads.com/*
// @match        https://www.amazon.ca/*
// @match        https://www.amazon.com/*
// @match        https://www.amazon.co.uk/*
// @match        https://www.amazon.com.au/*
// @match        https://storiesonline.net/*
// @match        https://www.storiesonline.net/*
// @match        https://alltheseroadworks.com/*
// @match        https://www.alltheseroadworks.com/*
// @match        https://mcstories.com/*
// @match        https://www.mcstories.com/*
// @match        https://readonlymind.com/*
// @match        https://www.literotica.com/*
// @match        https://literotica.com/*
// @match        https://german.literotica.com/*
// @match        https://tags.literotica.com/*
// @match        https://*.tags.literotica.com/*
// @match        https://search.literotica.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @connect      desktop
// @connect      *
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/smith113-p/calibre-checker/main/calibre-checker.user.js
// @downloadURL  https://raw.githubusercontent.com/smith113-p/calibre-checker/main/calibre-checker.user.js
// ==/UserScript==

(function () {
  "use strict";

  // ---------- Settings ----------

  const DEFAULT_SERVER = "http://desktop:9090";
  const settings = {
    get server() { return GM_getValue("server", DEFAULT_SERVER).replace(/\/+$/, ""); },
    get user() { return GM_getValue("user", ""); },
    get password() { return GM_getValue("password", ""); },
  };

  GM_registerMenuCommand("Set calibre server URL", () => {
    const value = prompt("Calibre content server URL", settings.server);
    if (value) GM_setValue("server", value.trim());
  });
  GM_registerMenuCommand("Set calibre login (blank = none)", () => {
    const user = prompt("Username (leave blank if the server has no authentication)", settings.user);
    if (user === null) return;
    GM_setValue("user", user.trim());
    const password = user.trim() ? prompt("Password", "") : "";
    if (password !== null) GM_setValue("password", password);
  });

  // ---------- Calibre content server API ----------

  function getJson(path, params = {}) {
    const url = new URL(settings.server + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return new Promise((resolve, reject) => {
      const request = {
        method: "GET",
        url: url.toString(),
        responseType: "json",
        timeout: 30000,
        onload: (r) => {
          if (r.status < 200 || r.status >= 300) {
            reject(new Error(`HTTP ${r.status} from ${url}`));
            return;
          }
          resolve(r.response ?? JSON.parse(r.responseText));
        },
        onerror: () => reject(new Error(`Could not reach ${settings.server}`)),
        ontimeout: () => reject(new Error(`Timed out reaching ${settings.server}`)),
      };
      if (settings.user) {
        request.user = settings.user;
        request.password = settings.password;
      }
      GM_xmlhttpRequest(request);
    });
  }

  let librariesPromise;
  function libraries() {
    librariesPromise ??= getJson("/ajax/library-info").then((info) =>
      Object.entries(info.library_map).map(([id, name]) => ({ id, name })));
    return librariesPromise;
  }

  async function search(libraryId, query) {
    const result = await getJson(`/ajax/search/${encodeURIComponent(libraryId)}`, { query, num: 1000 });
    return result.book_ids;
  }

  async function bookMetadata(libraryId, ids) {
    if (!ids.length) return [];
    const data = await getJson(`/ajax/books/${encodeURIComponent(libraryId)}`, { ids: ids.join(",") });
    return ids.map((id) => data[id] && { id, ...data[id] }).filter(Boolean);
  }

  function bookUrl(libraryId, bookId) {
    return `${settings.server}/#book_id=${bookId}&library_id=${encodeURIComponent(libraryId)}&panel=book_details`;
  }

  // ---------- Matching ----------

  /** Quote a value for calibre's search language. */
  function quote(s) {
    return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  /** Normalize names/titles for loose comparison. */
  function norm(s) {
    return (s ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[\u2018\u2019`]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function cleanTitle(s) {
    return (s ?? "").replace(/\s+/g, " ").trim();
  }

  const QUOTE_CHARS = /['\u2018\u2019`"\u201c\u201d]/;

  /** Regex source for a title: any kind of quotes, any whitespace. */
  function titleRegexSource(title) {
    let rx = "";
    for (const ch of cleanTitle(title)) {
      if (/['\u2018\u2019`]/.test(ch)) rx += "['\u2018\u2019`]";
      else if (/["\u201c\u201d]/.test(ch)) rx += '["\u201c\u201d]';
      else if (ch === " ") rx += "\\s+";
      else rx += ch.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");
    }
    return rx;
  }

  /** Regex clause for an exact title: any kind of quotes, any whitespace. */
  function titleRegexClause(title) {
    return `title:${quote("~^" + titleRegexSource(title) + "$")}`;
  }

  /** What may follow a prefix title in calibre: a subtitle after a dash or colon. */
  const SUBTITLE_SOURCE = "\\s*(?:[-\u2013\u2014]|:)\\s";
  const SUBTITLE = new RegExp("^" + SUBTITLE_SOURCE);

  /** Regex clause for titles starting with one of `prefixes` followed by a subtitle. */
  function prefixClause(prefixes) {
    return `title:${quote("~^(?:" + prefixes.map(titleRegexSource).join("|") + ")" + SUBTITLE_SOURCE)}`;
  }

  /** Whether a calibre title is one of `prefixes` (normalized) followed by a subtitle. */
  function prefixMatch(prefixes, bookTitle) {
    const t = norm(bookTitle);
    return prefixes.some((p) => t.startsWith(p) && SUBTITLE.test(t.slice(p.length)));
  }

  /**
   * Calibre search clause for an exact, case-insensitive title match.
   * calibre's "=" match is exact about quote characters, so titles with quotes use the regex match,
   * which accepts any kind of quotes. It used to be several times slower than "=", but since the
   * regex performance fix in calibre it costs about the same (~280 vs ~230 ms for 25 titles).
   */
  function titleClauses(title) {
    title = cleanTitle(title);
    // "=" queries starting with "." are hierarchical matches in calibre (db/search.py), so use the regex.
    if (title.startsWith(".") || QUOTE_CHARS.test(title)) return [titleRegexClause(title)];
    return [`title:${quote("=" + title)}`];
  }

  const CHUNK = 25; // at most this many books per calibre query
  const MAX_QUERY = 6000; // max URL-encoded query length; calibre rejects request lines over ~8 KB
  const PARALLEL = 4; // concurrent calibre queries

  async function runLimited(tasks, limit) {
    const results = [];
    let next = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
  }

  /** All title candidates of an info: its title plus any `altTitles`. */
  function titles(info) {
    return withNumeralVariants([info.title, ...(info.altTitles ?? [])]);
  }

  /** Titles that calibre may extend with a subtitle: every title, plus the site's extra prefixTitles. */
  function prefixTitles(info) {
    return withNumeralVariants([info.title, ...(info.altTitles ?? []), ...(info.prefixTitles ?? [])]);
  }

  function withNumeralVariants(list) {
    list = list.filter(Boolean);
    return [...new Set([...list, ...list.map(numeralVariant).filter(Boolean)])];
  }

  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X",
    "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];

  /**
   * The title with a sequel number swapped between Roman numerals and digits (1–20), e.g.
   * "School for Torture II" <-> "School for Torture 2", or null. Only a number at the end of the
   * title or before a subtitle (":" or a dash) counts, so "XXX Stories" or "2 Girls" stay as they are.
   */
  function numeralVariant(title) {
    let changed = false;
    const out = cleanTitle(title).replace(/(?<=\s)([IVX]+|\d+)(?=\s*(?:$|:|\s[-\u2013\u2014]\s))/g, (m) => {
      const n = /\d/.test(m) ? Number(m) : ROMAN.indexOf(m) + 1;
      if (n < 1 || n > ROMAN.length || String(n) !== m && ROMAN[n - 1] !== m) return m;
      changed = true;
      return /\d/.test(m) ? ROMAN[n - 1] : String(n);
    });
    return changed ? out : null;
  }

  function identifierMatch(info, book) {
    const ids = book.identifiers ?? {};
    if (info.isbn && ids.isbn && ids.isbn.replace(/-/g, "") === info.isbn) return true;
    for (const [type, value] of Object.entries(info.ids ?? {})) {
      if (ids[type] === value) return true;
    }
    if (!ids.url) return false;
    return info.urls.includes(ids.url) || Boolean(info.urlId && urlIdRegex(info.urlId).test(ids.url));
  }

  /** Regex source for a urlId ({ pattern, id }), or for several ids sharing the pattern. */
  function urlIdSource(pattern, ids) {
    const alternatives = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&"));
    return "^" + pattern.replace("{id}", `(?:${alternatives.join("|")})`);
  }

  function urlIdRegex({ pattern, id }) {
    return new RegExp(urlIdSource(pattern, [id]), "i");
  }

  /**
   * Find books in all calibre libraries, batched: one search per library and chunk.
   * Returns a Map from each info to a list of { library, book, how, confident }.
   *  - identifier (ISBN / URL) matches are confident.
   *  - exact title matches are confident if an author or the publisher also matches,
   *    otherwise they are reported as "title only".
   */
  function clausesFor(info) {
    const clauses = [];
    if (info.isbn) clauses.push(`identifiers:${quote("=isbn:" + info.isbn)}`);
    for (const url of info.urls) clauses.push(`identifiers:${quote("=url:" + url)}`);
    for (const [type, value] of Object.entries(info.ids ?? {})) {
      clauses.push(`identifiers:${quote(`=${type}:${value}`)}`);
    }
    for (const title of titles(info)) clauses.push(...titleClauses(title));
    return clauses;
  }

  /**
   * Split infos into chunks whose combined query stays under CHUNK books and MAX_QUERY characters.
   * The prefixTitles of a chunk become one regex clause (see prefixClause), cheap like the urlIds one.
   * The urlIds of a chunk become one regex clause per pattern, e.g.
   * identifiers:"=url:~^https?://storiesonline\.net/[sn]/(?:1|2|3)(?:[/?#]|$)": one regex clause per
   * batch is cheap (~80 ms on 7,700 books).
   */
  function chunkQueries(infos) {
    const chunks = [];
    let current;
    for (const info of infos) {
      const clauses = clausesFor(info);
      let length = clauses.reduce((n, c) => n + encodeURIComponent(c + " or ").length, 0);
      if (info.urlId) {
        // The id, plus the pattern the first time this chunk sees it.
        length += encodeURIComponent(info.urlId.id + "|").length;
        if (!current?.urlIds.has(info.urlId.pattern)) {
          length += encodeURIComponent(`identifiers:"=url:~^${info.urlId.pattern}" or `).length + 20;
        }
      }
      for (const p of prefixTitles(info)) length += encodeURIComponent(titleRegexSource(p) + "|").length;
      if (prefixTitles(info).length) length += 60; // the rest of the prefix clause, if it is the first
      if (!current || current.infos.length >= CHUNK || current.length + length > MAX_QUERY) {
        current = { infos: [], clauses: new Set(), urlIds: new Map(), prefixes: new Set(), length: 0 };
        chunks.push(current);
      }
      current.infos.push(info);
      for (const c of clauses) current.clauses.add(c);
      if (info.urlId) {
        const { pattern, id } = info.urlId;
        if (!current.urlIds.has(pattern)) current.urlIds.set(pattern, new Set());
        current.urlIds.get(pattern).add(id);
      }
      for (const p of prefixTitles(info)) current.prefixes.add(p);
      current.length += length;
    }
    for (const chunk of chunks) {
      if (chunk.prefixes.size) chunk.clauses.add(prefixClause([...chunk.prefixes]));
      for (const [pattern, ids] of chunk.urlIds) {
        chunk.clauses.add(`identifiers:${quote("=url:~" + urlIdSource(pattern, [...ids]))}`);
      }
    }
    return chunks;
  }

  async function findBooks(infos) {
    const results = new Map(infos.map((info) => [info, []]));
    const chunks = chunkQueries(infos);
    const tasks = [];
    for (const library of await libraries()) {
      for (const { infos: chunk, clauses } of chunks) {
        tasks.push(async () => {
          const ids = await search(library.id, [...clauses].join(" or "));
          return { library, chunk, books: await bookMetadata(library.id, ids) };
        });
      }
    }

    for (const { library, chunk, books } of await runLimited(tasks, PARALLEL)) {
      for (const info of chunk) {
        const wanted = new Set(titles(info).map(norm));
        const prefixes = prefixTitles(info).map(norm);
        const people = new Set([...info.authors, info.publisher].filter(Boolean).map(norm));
        for (const book of books) {
          if (identifierMatch(info, book)) {
            results.get(info).push({ library, book, how: "identifier", confident: true });
            continue;
          }
          const how = wanted.has(norm(book.title)) ? "title"
            : prefixMatch(prefixes, book.title) ? "title + subtitle" : null;
          if (how) {
            const bookPeople = [...(book.authors ?? []), book.publisher].filter(Boolean).map(norm);
            const personMatch = bookPeople.some((p) => people.has(p));
            results.get(info).push({
              library, book, how: personMatch ? `${how} + author` : `${how} only`, confident: personMatch,
            });
          }
        }
      }
    }
    return results;
  }

  // ---------- Sites ----------
  //
  // Each site has:
  //   matches()      -> whether the site handles the current page
  //   bookPage()     -> { info, heading?, after? } for a single-book page, or null. The badge goes
  //                     into `heading`, or right after `after`; without either it floats until
  //                     a matching h1/h2 appears.
  //   listings(root) -> [{ info, anchor }] for listing entries; the badge goes after `anchor`.
  //                     Called repeatedly; anchors already badged are skipped by the caller.
  // An info is { title, authors: [], publisher, isbn, urls: [], ids?: { type: value } };
  // `ids` are extra calibre identifiers to match, e.g. { goodreads: "123" }.
  // `altTitles` are further titles to accept, e.g. without subtitle or series.
  // Every title may be followed in calibre by a subtitle, after " - ", " – " or ":".
  // `prefixTitles` are further titles that only match that way, e.g. a main title alone.
  // `urlId` is { pattern, id }: a URL identifier matching the regex `pattern` with "{id}" replaced
  // by `id`, for sites whose URLs end in a slug that can change, e.g. storiesonline.net.
  // The pattern must be valid in both JavaScript and calibre (Python regex module) syntax.

  const smashwords = {
    matches: () => location.hostname === "www.smashwords.com",

    urls(id) {
      // URL identifiers as stored by e.g. FanFicFare or manual entry.
      return id ? [
        `https://www.smashwords.com/books/view/${id}`,
        `https://www.smashwords.com/books/${id}`,
        `http://www.smashwords.com/books/view/${id}`,
      ] : [];
    },

    /** Book page: read info from the JSON-LD / OpenGraph data (the visible page is rendered by React). */
    bookPage() {
      let book;
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const data = JSON.parse(script.textContent);
          const entity = data.mainEntity ?? data;
          const types = [].concat(entity["@type"] ?? []);
          if (types.includes("Book")) { book = entity; break; }
        } catch { /* ignore malformed blocks */ }
      }
      const meta = (p) => document.querySelector(`meta[property="${p}"]`)?.content;

      const title = book?.name ?? (meta("og:type") === "books.book" ? meta("og:title") : null);
      if (!title) return null;

      const authors = [].concat(book?.author ?? []).map((a) => (typeof a === "string" ? a : a.name)).filter(Boolean);
      const publisher = typeof book?.publisher === "string" ? book.publisher : book?.publisher?.name;
      const isbn = book?.isbn ?? meta("books:isbn");
      const id = location.pathname.match(/\/books\/(?:view\/)?(\d+)/)?.[1];

      return { info: { title, authors, publisher, isbn, urls: this.urls(id) } };
    },

    /** Search results, author profiles, shelves: `.library-book` blocks. */
    listings(root) {
      const entries = [];
      for (const entry of root.querySelectorAll(".library-book")) {
        // Search results etc. have <a class="library-title">; tag pages have <span class="library-title"><a>.
        const titleEl = entry.querySelector(".library-title");
        const titleLink = titleEl?.matches("a") ? titleEl : titleEl?.querySelector('a[href*="/books/"]');
        const title = titleLink?.textContent.trim();
        if (!title) continue;
        const authors = [...entry.querySelectorAll('.library-by-line a[href*="/profile/view/"]')]
          .map((a) => a.textContent.trim()).filter(Boolean);
        // The publisher is the profile link in the subnote ("Originally Published: ... by <a>GNP</a>").
        const publisher = entry.querySelector('.subnote a[href*="/profile/view/"]')?.textContent.trim();
        const id = titleLink.href.match(/\/books\/(?:view\/)?(\d+)/)?.[1];
        entries.push({ info: { title, authors, publisher, isbn: null, urls: this.urls(id) }, anchor: titleLink });
      }
      return entries;
    },
  };

  const a1adultebooks = {
    matches: () => /(^|\.)a1adultebooks\.com$/.test(location.hostname),
    PUBLISHER: "Fiction4All", // everything on the site is published by Fiction4All

    bookId(href) {
      try {
        return new URL(href, location.href).pathname.match(/^\/ebooks\/b(\d+)/)?.[1] ?? null;
      } catch {
        return null;
      }
    },

    urls(href) {
      const path = new URL(href, location.href).pathname;
      return [`https://a1adultebooks.com${path}`, `https://www.a1adultebooks.com${path}`];
    },

    info(title, author, href) {
      return {
        title: title.trim(),
        authors: author ? [author.trim()] : [],
        publisher: this.PUBLISHER,
        isbn: null,
        urls: this.urls(href),
      };
    },

    /** Book page (/ebooks/b<id>-<slug>.htm): <h1>Title</h1><h2>by Author</h2>. */
    bookPage() {
      if (!this.bookId(location.href)) return null;
      const heading = document.querySelector("h1");
      const title = heading?.textContent.trim();
      if (!title) return null;
      const byLine = [...document.querySelectorAll("h2")].map((h) => h.textContent.trim()).find((t) => /^by\s/i.test(t));
      const author = byLine?.replace(/^by\s+/i, "");
      return { info: this.info(title, author, location.href), heading };
    },

    listings(root) {
      const entries = [];
      for (const link of root.querySelectorAll('a[href*="/ebooks/b"]')) {
        if (!this.bookId(link.getAttribute("href"))) continue;

        if (link.querySelector("img")) {
          // Cover card: <td> <b>Title</b> <b>(Author)</b> <a href=book><img></a> ...
          const card = link.closest("td");
          if (!card) continue;
          const bolds = [...card.querySelectorAll("b")]
            .filter((b) => b.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
          const authorIndex = bolds.findLastIndex((b) => /^\(.*\)$/.test(b.textContent.trim()));
          const titleEl = bolds[authorIndex - 1];
          if (authorIndex < 1 || !titleEl.textContent.trim()) continue;
          const author = bolds[authorIndex].textContent.trim().slice(1, -1);
          entries.push({ info: this.info(titleEl.textContent, author, link.href), anchor: titleEl });
        } else {
          // Text link: "Title (Author)" or "Title - Author".
          const text = link.textContent.replace(/\s+/g, " ").trim();
          const m = text.match(/^(.+?)\s*\(([^()]+)\)$/) ?? text.match(/^(.+) - (.+)$/);
          if (!m) continue;
          entries.push({ info: this.info(m[1], m[2], link.href), anchor: link });
        }
      }
      return entries;
    },
  };

  const goodreads = {
    matches: () => location.hostname === "www.goodreads.com",

    bookId(href) {
      try {
        return new URL(href, location.href).pathname.match(/^\/book\/show\/(\d+)/)?.[1] ?? null;
      } catch {
        return null;
      }
    },

    info(title, authors, id, isbn = null) {
      return {
        // Lists append the series, e.g. "Title (Talistaun, #1)"; calibre keeps that in the series field.
        title: title.replace(/\s+/g, " ").trim().replace(/\s*\([^()]*#\s*[\d.]+(?:\s*[-–]\s*[\d.]+)?\)$/, ""),
        authors,
        publisher: null,
        isbn,
        urls: id ? [`https://www.goodreads.com/book/show/${id}`] : [],
        ids: id ? { goodreads: id } : {},
      };
    },

    /** Book page: JSON-LD has title, authors and ISBN; <h1 data-testid="bookTitle"> takes the badge. */
    bookPage() {
      const id = this.bookId(location.href);
      if (!id) return null;
      let book;
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const data = JSON.parse(script.textContent);
          if ([].concat(data["@type"] ?? []).includes("Book")) { book = data; break; }
        } catch { /* ignore malformed blocks */ }
      }
      const heading = document.querySelector('h1[data-testid="bookTitle"]');
      const title = book?.name ?? heading?.textContent;
      if (!title) return null;
      const authors = [].concat(book?.author ?? []).map((a) => (typeof a === "string" ? a : a.name)).filter(Boolean);
      const info = this.info(title, authors, id, book?.isbn ?? null);
      return heading ? { info, heading } : { info };
    },

    listings(root) {
      const entries = [];

      // Newer React pages (e.g. search): book-item-title / book-item-contributors; the series is separate.
      for (const link of root.querySelectorAll('[data-testid="book-item-title"] a[href*="/book/show/"]')) {
        const id = this.bookId(link.getAttribute("href"));
        const title = link.textContent.trim();
        if (!id || !title) continue;
        const item = link.closest('[data-testid="book-item-content"]') ?? link.parentElement.parentElement;
        const authors = [...item.querySelectorAll('[data-testid="book-item-contributors"] [data-testid="name"]')]
          .map((a) => a.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
        entries.push({ info: this.info(title, authors, id), anchor: link });
      }

      // Classic pages (author book lists, lists, shelves): rows with a.bookTitle and a.authorName links.
      for (const link of root.querySelectorAll("a.bookTitle")) {
        const id = this.bookId(link.getAttribute("href"));
        const title = link.textContent.trim();
        if (!id || !title) continue;
        const row = link.closest("tr, .elementList, .bookalike") ?? link.parentElement;
        const authors = [...row.querySelectorAll("a.authorName")]
          .map((a) => a.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
        entries.push({ info: this.info(title, authors, id), anchor: link });
      }
      return entries;
    },
  };

  const amazon = {
    matches: () => /^www\.amazon\.(ca|com|co\.uk|com\.au)$/.test(location.hostname),

    asin(href) {
      try {
        return new URL(href, location.href).pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?]|$)/)?.[1] ?? null;
      } catch {
        return null;
      }
    },

    /**
     * Amazon titles carry subtitles and series, e.g.
     * "The Master's Maid: A Billionaire, BDSM, Erotic Romance (Bought by the Billionaire Book 1)".
     * Calibre usually has only part of that, so also accept the title without trailing "(...)"
     * groups and the main title before ":" or a dash.
     */
    info(fullTitle, authors, asin) {
      const full = fullTitle.replace(/\s+/g, " ").trim().replace(/^Sponsored Ad\s*[–—-]\s*/i, "");
      let bare = full;
      for (let prev; prev !== bare;) {
        prev = bare;
        bare = bare.replace(/\s*\((?:[^()]|\([^()]*\))*\)$/, "").trim();
      }
      const main = bare.split(/\s*(?::|\s[—–]\s)\s*/)[0].trim();
      const trim = (t) => t.replace(/[\s:;,.–—-]+$/, "");
      return {
        title: full,
        altTitles: [...new Set([trim(bare), trim(main)])].filter((t) => t && t !== full),
        authors,
        publisher: null,
        isbn: null,
        urls: [],
        // ASIN as stored from Kindle files (mobi-asin) or by calibre's Amazon metadata source.
        // calibre's Amazon source uses "amazon" for amazon.com and "amazon_<ca|uk|au>" for the others.
        ids: asin ? { "mobi-asin": asin, [this.identifierType()]: asin } : {},
      };
    },

    identifierType() {
      const tld = location.hostname.split(".").pop();
      return tld === "com" ? "amazon" : `amazon_${tld}`;
    },

    /** "A and B" / "A , B , et al." -> ["A", "B"] */
    splitAuthors(text) {
      return text.split(/\s*,\s*|\s+and\s+|\s+&\s+/).map((a) => a.trim())
        .filter((a) => a && !/^et al\.?$/i.test(a));
    },

    /** Product page: #productTitle, byline authors, ASIN from the URL. */
    bookPage() {
      const asin = this.asin(location.href) ?? document.querySelector("input#ASIN")?.value;
      const heading = document.querySelector("#productTitle");
      const title = heading?.textContent.trim();
      if (!asin || !title) return null;
      const authors = [...document.querySelectorAll("#bylineInfo .author a")]
        .map((a) => a.textContent.trim()).filter((a) => a && !/^(follow|visit)/i.test(a));
      return { info: this.info(title, authors, asin), heading: heading.closest("h1") ?? heading };
    },

    /** Search results: s-search-result cards with an h2 title link and a "by ..." row. */
    listings(root) {
      const entries = [];
      for (const card of root.querySelectorAll('[data-component-type="s-search-result"][data-asin]')) {
        const asin = card.dataset.asin;
        const h2 = card.querySelector("h2");
        const title = h2?.getAttribute("aria-label") ?? h2?.textContent.trim();
        if (!asin || !title) continue;
        const by = [...card.querySelectorAll("span")].find((el) => el.textContent.trim() === "by");
        const byText = by ? by.parentElement.textContent.split("|")[0].trim().replace(/^by\s+/, "") : "";
        entries.push({ info: this.info(title, this.splitAuthors(byText), asin), anchor: h2.closest("a") ?? h2 });
      }
      return entries;
    },
  };

  const storiesonline = {
    matches: () => /^(www\.)?storiesonline\.net$/.test(location.hostname),
    PUBLISHER: "storiesonline.net", // as set by FanFicFare
    // FanFicFare stores the URL it was given: /s/<id>/<slug> or /n/<id>/<slug>, and the slug changes
    // when the title does, so match by story id.
    URL_PATTERN: "https?://(?:www\\.)?storiesonline\\.net/[sn]/{id}(?:[/?#]|$)",

    /** Story id of a story link (/s/<id>/<slug>, /n/<id>/<slug>), not of a chapter link. */
    storyId(href) {
      try {
        return new URL(href, location.href).pathname.match(/^\/[sn]\/(\d+)(?:\/[^/]*)?\/?$/)?.[1] ?? null;
      } catch {
        return null;
      }
    },

    info(title, authors, id) {
      return {
        title: title.replace(/\s+/g, " ").trim(),
        authors,
        publisher: this.PUBLISHER,
        isbn: null,
        urls: [],
        urlId: { pattern: this.URL_PATTERN, id },
      };
    },

    /**
     * Story preview and chapter pages (/s/<id>/<slug>[/<chapter>]). The <h1> is visually hidden
     * under the cover, so the badge goes after the story link in the breadcrumb, which is visible.
     */
    bookPage() {
      const id = location.pathname.match(/^\/[sn]\/(\d+)(?:\/|$)/)?.[1];
      const link = document.querySelector('.bread a[rel="bookmark"]');
      if (!id || !link) return null;
      const authors = [...document.querySelectorAll('.bread a[rel="author"]')]
        .map((a) => a.textContent.trim()).filter(Boolean);
      return { info: this.info(link.textContent, authors, id), after: link };
    },

    /**
     * Home page, search results, new stories, author pages, ...: "<a story>Title</a> by <a author>",
     * in h3.sname or .res-item blocks.
     */
    listings(root) {
      const entries = [];
      for (const link of root.querySelectorAll('a[href^="/s/"], a[href^="/n/"]')) {
        const id = this.storyId(link.getAttribute("href"));
        const title = link.textContent.trim();
        if (!id || !title || link.closest("nav, .bread, #index-list")) continue;

        const authors = [];
        const next = (node) => {
          do node = node.nextSibling; while (node?.classList?.contains("calibre-checker"));
          return node;
        };
        const by = next(link);
        const authorLink = by && next(by);
        if (by?.nodeType === Node.TEXT_NODE && /^\s*by\s*$/.test(by.textContent)
            && authorLink?.matches?.('a[href^="/a/"]')) {
          authors.push(authorLink.textContent.trim());
        } else if (!link.closest("h3.sname, .res-item")) {
          continue; // some other link to a story, e.g. in a blog post
        }
        entries.push({ info: this.info(title, authors, id), anchor: link });
      }
      return entries;
    },
  };

  const alltheseroadworks = {
    matches: () => /^(www\.)?alltheseroadworks\.com$/.test(location.hostname),
    PUBLISHER: "All These Roadworks",

    /**
     * Product names: "Title (Author – E-book)", "Title (E-book)" for the site's own releases,
     * "Title (Author – E-books)" for bundles. Anything else (subscriptions, donations) is not a book.
     * Titles often carry a subtitle after a dash, e.g. "Born To Breed – Stories of Impregnation";
     * the part before it is tried too, as for "Poster Girls and Other Stories of Hypnotic Bimbofication".
     * calibre copies of these books often spell the dash as " - " ("Born to Breed - Stories of
     * Impregnation", "Lessons in Lust - Stories of Classroom Erotica"), so that is tried as well.
     * Some have a subtitle the shop leaves out ("Sir" is "Sir - An Erotic Novella of A.I. Enslavement"),
     * or a colon instead of the dash ("Pleasure Toy: Isobel's Collar"): the main title is a prefix title.
     */
    info(name, href) {
      const m = name.replace(/\s+/g, " ").trim().match(/^(.+?)\s*\((?:(.+?)\s*[–—-]\s*)?E-books?\)$/i);
      if (!m) return null;
      const title = m[1];
      // "Apophenia as Sastri Vera": a pen name; accept both.
      const authors = m[2] ? m[2].split(/\s+as\s+/).reverse() : [this.PUBLISHER];
      const main = title.split(/\s+[–—-]\s+|\s+and Other Stories\b/i)[0];
      const hyphenated = title.replace(/\s+[–—]\s+/g, " - ").replace(/\s+and Other Stories\b/i, " - Stories");
      let url;
      try {
        url = new URL(href, location.href);
      } catch {
        return null;
      }
      const path = url.pathname.replace(/\/?$/, "/");
      if (!path.startsWith("/product/")) return null;
      return {
        title,
        altTitles: [...new Set([hyphenated, main])].filter((t) => t !== title),
        prefixTitles: [main],
        authors,
        publisher: this.PUBLISHER,
        isbn: null,
        urls: [`https://alltheseroadworks.com${path}`, `https://alltheseroadworks.com${path.slice(0, -1)}`],
      };
    },

    /** Product page (/product/<slug>/): <h1 class="entry-title">. */
    bookPage() {
      if (!document.body.classList.contains("single-product")) return null;
      const heading = document.querySelector("h1.entry-title, h1.product_title");
      const info = heading && this.info(heading.textContent, location.href);
      return info ? { info, heading } : null;
    },

    /** Shop, category and tag pages, related products: WooCommerce product cards. */
    listings(root) {
      const entries = [];
      for (const title of root.querySelectorAll("li.product .woocommerce-loop-product__title")) {
        const link = title.closest("a") ?? title.closest("li.product").querySelector('a[href*="/product/"]');
        const info = link && this.info(title.textContent, link.href);
        if (info) entries.push({ info, anchor: title });
      }
      return entries;
    },
  };

  const mcstories = {
    matches: () => /^(www\.)?mcstories\.com$/.test(location.hostname),
    NOT_STORIES: new Set(["Authors", "Titles", "Tags", "ReadersPicks", "cdn-cgi"]),

    /** Story directory of a story or chapter link (/<Dir>/index.html, /<Dir>/<Dir>2.html). */
    storyDir(href) {
      try {
        const url = new URL(href, location.href);
        if (url.hostname !== location.hostname) return null;
        const dir = url.pathname.match(/^\/([^/]+)\/[^/]*\.html$/)?.[1];
        return dir && !this.NOT_STORIES.has(dir) ? dir : null;
      } catch {
        return null;
      }
    },

    info(title, authors, dir) {
      title = title.replace(/\s+/g, " ").trim();
      // Titles shared by several stories get the author appended: "Oblivious (All These Roadworks)".
      const bare = title.replace(/\s*\(([^()]+)\)$/, (m, name) => (authors.includes(name) ? "" : m));
      return {
        title,
        altTitles: bare !== title ? [bare] : [],
        authors,
        // FanFicFare sets the publisher to mcstories.com, but every story there has it: no evidence.
        publisher: null,
        isbn: null,
        // FanFicFare stores the story index; older downloads used http and www.
        urls: ["https://mcstories.com", "http://mcstories.com", "https://www.mcstories.com", "http://www.mcstories.com"]
          .map((origin) => `${origin}/${dir}/index.html`),
      };
    },

    /**
     * Story index (/<Dir>/index.html) and chapter pages (/<Dir>/<Dir>2.html). Chapter pages show the
     * title in capitals with the chapter, so the title comes from <title>: "Title (2 of 15)".
     */
    bookPage() {
      const dir = this.storyDir(location.href);
      const heading = document.querySelector("article#mcstories h3.title");
      const title = document.title.replace(/\s*\(\d+ of \d+\)\s*$/, "").trim();
      if (!dir || !heading || !title) return null;
      const authors = [...document.querySelectorAll('meta[name="dcterms.creator"]')]
        .map((m) => m.content.trim()).filter(Boolean);
      return { info: this.info(title, authors, dir), heading };
    },

    /**
     * Titles, categories, author pages, What's New, readers' picks: <a href="…/<Dir>/index.html">
     * <cite>Title</cite></a>, with the author link in the same entry, or the author page's heading.
     */
    listings(root) {
      const pageAuthor = document.querySelector("article#mcstories h3.title")?.textContent
        .match(/^\s*Author:\s*(.+?)\s*$/)?.[1];
      const entries = [];
      for (const link of root.querySelectorAll('a[href$="index.html"]')) {
        const cite = link.querySelector("cite");
        const dir = cite && this.storyDir(link.getAttribute("href"));
        if (!dir) continue;
        const entry = link.closest("div.story, section.pick, tr, li, p");
        const authors = [...(entry?.querySelectorAll('a[href*="Authors/"]') ?? [])]
          .map((a) => a.textContent.trim()).filter(Boolean);
        if (!authors.length && pageAuthor) authors.push(pageAuthor);
        entries.push({ info: this.info(cite.textContent, authors, dir), anchor: link });
      }
      return entries;
    },
  };

  const readonlymind = {
    matches: () => /^(www\.)?readonlymind\.com$/.test(location.hostname),

    /** { user, slug } of a story link (/@user/Slug/) or, with `chapters`, a chapter link (/@user/Slug/2/). */
    story(href, chapters = false) {
      try {
        const url = new URL(href, location.href);
        if (url.hostname !== location.hostname) return null;
        const m = url.pathname.match(chapters ? /^\/@([^/]+)\/([^/]+)\/(?:\d+\/?)?$/ : /^\/@([^/]+)\/([^/]+)\/?$/);
        return m && { user: m[1], slug: m[2] };
      } catch {
        return null;
      }
    },

    /** Authors as display names plus usernames, since calibre has either ("Nadia Nightside", "nadia_nightside"). */
    authors(links) {
      const names = [];
      for (const a of links) {
        names.push(a.textContent.trim());
        const user = a.getAttribute("href").match(/^\/@([^/]+)\/?$/)?.[1];
        if (user) names.push(decodeURIComponent(user));
      }
      return [...new Set(names.filter(Boolean))];
    },

    info(title, authors, { user, slug }) {
      const path = `/@${user}/${slug}/`;
      return {
        title: title.replace(/\s+/g, " ").trim(),
        authors,
        publisher: null, // readonlymind.com in FanFicFare downloads, shared by all of them
        isbn: null,
        urls: [`https://readonlymind.com${path}`, `https://readonlymind.com${path.slice(0, -1)}`],
      };
    },

    /** Story index and chapter pages: <h1>Title</h1> and <h3>by <a href="/@user/">Author</a></h3>. */
    bookPage() {
      const story = this.story(location.href, true);
      const header = document.querySelector("#main-content article header");
      const heading = header?.querySelector("h1");
      if (!story || !heading?.textContent.trim()) return null;
      const authors = this.authors(header.querySelectorAll('h3 a[href^="/@"]'));
      return { info: this.info(heading.textContent, authors, story), heading };
    },

    /** Story cards: home page, stories, search, tags, author pages, what's new. */
    listings(root) {
      const entries = [];
      for (const link of root.querySelectorAll('.story-card-title a[href^="/@"]')) {
        const story = this.story(link.getAttribute("href"));
        if (!story || !link.textContent.trim()) continue; // chapter cards on a story page
        const card = link.closest(".story-card, .story-card-large") ?? link.parentElement.parentElement;
        const authors = this.authors(card.querySelectorAll('.story-card-authors a[href^="/@"]'));
        entries.push({ info: this.info(link.textContent, authors, story), anchor: link });
      }
      return entries;
    },
  };

  /**
   * Literotica renders its pages with React and generated class names, so this goes by link URLs:
   * stories are /s/<slug>, series /series/se/<id>, authors /authors/<name>.
   */
  const literotica = {
    matches: () => /^((www|german|search)\.|([a-z-]+\.)?tags\.)?literotica\.com$/.test(location.hostname),
    /** "/s/<slug>" or "/series/se/<id>" for a story or series link, else null. */
    storyPath(href) {
      try {
        const url = new URL(href, location.href);
        if (!/(^|\.)literotica\.com$/.test(url.hostname) || url.searchParams.has("page") || url.searchParams.has("dialog")) return null;
        return url.pathname.match(/^\/(?:s\/[^/]+|series\/se\/[^/]+)(?=\/?$)/)?.[0] ?? null;
      } catch {
        return null;
      }
    },

    /** Author whose pages these are (/authors/<name>/...), or null. */
    pageAuthor() {
      const name = location.pathname.match(/^\/authors\/([^/]+)/)?.[1];
      return name ? decodeURIComponent(name) : null;
    },

    authorName(link) {
      // Search results put "by" in the link: "by\u00a0Name".
      return link.textContent.trim().replace(/^by\s+/i, "")
        || decodeURIComponent(link.pathname.match(/^\/authors\/([^/]+)/)?.[1] ?? "");
    },

    info(title, authors, path) {
      title = title.replace(/\s+/g, " ").trim();
      // Series parts are "Title Ch. 01", "Title Pt. 02" (German: "Teil 02", "Kapitel 3", "Sequenz 8 bis 13");
      // calibre may have the whole series as "Title".
      const series = title.replace(/\s*[-–:,]?\s*\b(?:Ch|Pt|Chapter|Part|Teil|Kap|Kapitel|Folge|Sequenz)\.?\s*\d+\b.*$/i, "");
      // ...and "Title 2 Ch. 01", "Title II Ch. 03" are books of a series calibre may have as "Title".
      const saga = series !== title ? series.replace(/\s+(?:\d+|[IVX]+)$/, "") : series;
      return {
        title,
        altTitles: [...new Set([series, saga])].filter((t) => t && t !== title),
        authors,
        publisher: null, // literotica.com in FanFicFare downloads, shared by all of them
        isbn: null,
        // FanFicFare stores the URL it was given; German stories are on german.literotica.com.
        urls: ["https://www.literotica.com", "https://german.literotica.com", "https://literotica.com"]
          .map((origin) => origin + path),
      };
    },

    /** Story pages (/s/<slug>, also ?page=N) and series pages (/series/se/<id>): the badge goes into the <h1>. */
    bookPage() {
      const path = location.pathname.match(/^\/(?:s\/[^/]+|series\/se\/[^/]+)(?=\/?$)/)?.[0];
      const heading = document.querySelector("h1");
      if (!path || !heading?.textContent.trim()) return null;
      // The author link closest after the heading, e.g. in the byline under it.
      const author = [...document.querySelectorAll('a[href*="/authors/"]')]
        .find((a) => heading.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
      const authors = author ? [this.authorName(author)].filter(Boolean) : [];
      const info = this.info(heading.textContent, authors, path);
      // A series part names its series in the page's JSON-LD; calibre may have the whole series by its URL.
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const series = this.storyPath(JSON.parse(script.textContent)?.isPartOf?.url ?? "");
          if (series) info.urls.push(...this.info("", [], series).urls);
        } catch { /* not JSON */ }
      }
      return { info, heading };
    },

    /**
     * Any story or series link with text: author works pages, search, tags, top lists, series parts.
     * The author is the page's on author pages, else the one author link in the entry around the link.
     */
    listings(root) {
      const pageAuthor = this.pageAuthor();
      const current = location.pathname.replace(/\/$/, "");
      const entries = [];
      const seriesSeen = new Set();
      for (const link of root.querySelectorAll('a[href*="/s/"], a[href*="/series/se/"]')) {
        const path = this.storyPath(link.href);
        const title = link.textContent.trim();
        if (!path || !title || path === current || link.closest("h1, nav, .print-only, .calibre-checker")) continue;
        // A series is linked again by "View Full 31 Part Series" under its parts; badge its title only.
        // (A story may appear in several series lists, and each of those gets its badge.)
        if (path.startsWith("/series/")) {
          if (seriesSeen.has(path)) continue;
          seriesSeen.add(path);
        }
        let authors = pageAuthor ? [pageAuthor] : [];
        if (!pageAuthor) {
          // Walk up a few levels to the smallest container with exactly one author.
          for (let el = link.parentElement, i = 0; el && i < 5; el = el.parentElement, i++) {
            const names = new Set([...el.querySelectorAll('a[href*="/authors/"]')].map((a) => this.authorName(a)));
            if (names.size === 1) { authors = [...names].filter(Boolean); break; }
            if (names.size > 1 || el.querySelectorAll('a[href*="/s/"], a[href*="/series/se/"]').length > 3) break;
          }
        }
        entries.push({ info: this.info(title, authors, path), anchor: link });
      }
      return entries;
    },
  };

  const SITES = [smashwords, a1adultebooks, goodreads, amazon, storiesonline, alltheseroadworks, mcstories, readonlymind, literotica];

  // ---------- UI ----------

  GM_addStyle(`
    .calibre-checker {
      display: inline-flex; align-items: center; gap: .35em;
      font: 600 14px/1.4 system-ui, sans-serif; vertical-align: middle;
      margin-left: .5em; padding: .15em .6em; border-radius: 1em;
      color: #fff !important; background: #777; text-decoration: none !important;
      white-space: nowrap;
    }
    .calibre-checker.compact { font-size: 12px; padding: 0 .5em; }
    .calibre-checker[data-state="found"] { background: #2e7d32; }
    .calibre-checker[data-state="maybe"] { background: #ef6c00; }
    .calibre-checker[data-state="missing"] { background: #c62828; }
    .calibre-checker[data-state="error"] { background: #555; }
    .calibre-checker.floating {
      position: fixed; top: 12px; right: 12px; z-index: 2147483647;
      box-shadow: 0 2px 8px rgba(0,0,0,.3);
    }
  `);

  function makeBadge(compact = false) {
    const badge = document.createElement("a");
    badge.className = "calibre-checker" + (compact ? " compact" : "");
    badge.target = "_blank";
    badge.rel = "noopener";
    badge.textContent = compact ? "…" : "calibre: checking…";
    return badge;
  }

  /** Float the badge until a heading with the book's title appears (for pages rendered by JavaScript). */
  function placeBadgeWhenRendered(badge, title) {
    const wanted = norm(title);
    const findHeading = () => [...document.querySelectorAll("h1, h2")]
      .find((h) => !h.closest(".calibre-checker") && norm(h.textContent).startsWith(wanted.slice(0, 30)));

    const heading = findHeading();
    if (heading) { heading.append(badge); return; }

    badge.classList.add("floating");
    document.body.append(badge);
    const observer = new MutationObserver(() => {
      const h = findHeading();
      if (h) {
        badge.classList.remove("floating");
        h.append(badge);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);
  }

  function showResults(badge, results) {
    const compact = badge.classList.contains("compact");
    const describe = (r) => {
      const authors = (r.book.authors ?? []).join(" & ");
      const formats = (r.book.formats ?? []).join(", ").toUpperCase();
      return `${r.book.title} — ${authors} [${formats}] (${r.library.name}; matched by ${r.how})`;
    };
    const confident = results.filter((r) => r.confident);
    const best = confident[0] ?? results[0];

    if (!best) {
      badge.dataset.state = "missing";
      badge.textContent = compact ? "✗" : "✗ not in calibre";
      badge.title = `Not in calibre (${settings.server})`;
      badge.removeAttribute("href");
      return;
    }
    const count = results.length > 1 ? ` (${results.length})` : "";
    badge.dataset.state = confident.length ? "found" : "maybe";
    if (compact) {
      badge.textContent = (confident.length ? "✓" : "?") + count;
    } else {
      badge.textContent = confident.length ? `✓ in calibre${count}` : "? title match in calibre";
    }
    badge.title = results.map(describe).join("\n");
    badge.href = bookUrl(best.library.id, best.book.id);
  }

  function showError(badge, e) {
    badge.dataset.state = "error";
    badge.textContent = badge.classList.contains("compact") ? "!" : "calibre: error";
    badge.title = String(e.message ?? e);
  }

  /** Look up a batch of { info, badge } and update their badges. */
  async function check(items) {
    if (!items.length) return;
    try {
      const results = await findBooks(items.map((item) => item.info));
      for (const { info, badge } of items) showResults(badge, results.get(info));
    } catch (e) {
      console.error("[calibre-checker]", e);
      for (const { badge } of items) showError(badge, e);
    }
  }

  // ---------- Main ----------

  const site = SITES.find((s) => s.matches());
  if (!site) return;

  const page = site.bookPage();
  if (page) {
    const badge = makeBadge();
    if (page.heading) page.heading.append(badge);
    else if (page.after) page.after.after(badge);
    else placeBadgeWhenRendered(badge, page.info.title);
    check([{ info: page.info, badge }]);
  }

  /**
   * Badge every new listing entry; listings may be rendered or extended later, so keep watching.
   * If a page re-render drops a badge but keeps the entry, the same badge is put back (no new lookup).
   */
  const badges = new WeakMap();
  const scan = () => {
    const items = [];
    for (const { info, anchor } of site.listings(document)) {
      if (anchor.closest(".calibre-checker")) continue;
      const existing = badges.get(anchor);
      if (existing) {
        if (!existing.isConnected) anchor.after(existing);
        continue;
      }
      const badge = makeBadge(true);
      badges.set(anchor, badge);
      anchor.after(badge);
      items.push({ info, badge });
    }
    check(items);
  };
  scan();
  let timer;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(scan, 300);
  }).observe(document.body, { childList: true, subtree: true });
})();
