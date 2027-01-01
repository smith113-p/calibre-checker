# Calibre Checker

Userscript that shows whether the book on the current page is already in your
calibre library, by querying the calibre content server (default
`http://desktop:9090`). It checks every library listed by the server.

## Supported sites

**Smashwords**

- Book pages (`/books/<id>`, `/books/view/<id>`): a badge next to the title.
- Listings (search results, tag pages, author profiles, category shelves): a small badge
  after each title.

**A1AdultEbooks**

- Book pages (`/ebooks/b<id>-….htm`): a badge in the title heading.
- Cover cards on the home page, category, author and search pages, and the
  "Title (Author)" / "Title - Author" text links in the sidebars: a small
  badge after each title. Every book on the site is published by Fiction4All,
  so a calibre book with the same title and publisher Fiction4All also counts
  as a match.

**Goodreads**

- Book pages (`/book/show/<id>`): a badge in the title heading. Matches the
  ISBN and a `goodreads:<id>` identifier too.
- Search results (the newer layout) and classic lists such as author book
  lists (`/author/list/…`), Listopia and shelves: a small badge after each
  title. Series suffixes like "(Talistaun, #1)" are dropped before matching.

**Amazon** (.ca, .com, .co.uk, .com.au)

- Product pages (`/dp/<ASIN>`): a badge in the title heading.
- Search results: a small badge under each title.
- Matches the ASIN as calibre stores it: `mobi-asin` from Kindle files, or
  `amazon` / `amazon_ca` / `amazon_uk` / `amazon_au` from calibre's Amazon
  metadata source. Amazon titles include subtitles and series, for example
  "The Master's Maid: A Billionaire, BDSM, Erotic Romance (Bought by the
  Billionaire Book 1)". So the title without the trailing "(…)" and the part
  before the first ":" or dash are tried as well.
- Author store pages (`/stores/…/author/…`) are not supported yet.

**Storiesonline** (storiesonline.net)

- Story pages (`/s/<id>/…` and `/n/<id>/…`, preview and chapters): a badge
  after the story title in the breadcrumb bar. The page's own title heading is
  hidden under the cover image.
- Listings with "Title by Author" entries: the home page, quick search
  results, new stories and updated serials, author pages. A small badge after
  each title.
- Matches the `url` identifier as FanFicFare stores it, by story id: links
  use `/s/<id>/<slug>` or `/n/<id>/<slug>`, and the slug changes with the
  title, so `https://storiesonline.net/s/23445/anything` and
  `…/n/23445/…` both count. FanFicFare sets the publisher to
  `storiesonline.net`, so a title match with that publisher is green too.
  All ids in a batch go into a single regex clause, which keeps it fast.

**All These Roadworks** (alltheseroadworks.com)

- Product pages (`/product/<slug>/`): a badge in the title heading.
- Product cards on the shop, category and tag pages, and related products: a
  small badge under each title.
- Product names look like "Title (Author – E-book)". The site's own releases
  have no author ("Title (E-book)"), so their author is All These Roadworks.
  "Apophenia as Sastri Vera" counts as both names. Products that are not
  e-books, like subscriptions, get no badge.
- The publisher is All These Roadworks. The `url` identifier is matched with
  and without the trailing slash.
- Title spellings tried, for example for "Born To Breed – Stories of
  Impregnation": the title as shown, with " - " for the dash ("Born To Breed
  - Stories of Impregnation"), and without the subtitle ("Born To Breed").
  "Lessons In Lust and Other Stories of …" is also tried as "Lessons In Lust
  - Stories of …" and "Lessons In Lust".
- The main title also matches calibre titles that add a subtitle after a
  dash or colon: the shop's "Sir" finds "Sir - An Erotic Novella of A.I.
  Enslavement", "Tomboy" finds "Tomboy: ATR Edition", and "Pleasure Toy –
  Isobel's Collar" finds "Pleasure Toy: Isobel's Collar". These go into one
  regex clause per batch (`prefixTitles`), which is cheap.

**MCStories** (mcstories.com)

- Story pages (`/<Story>/index.html`) and chapter pages: a badge in the title
  heading.
- Listings: titles, categories, author pages, What's New, readers' picks. A
  small badge after each title.
- Matches the `url` identifier as FanFicFare stores it,
  `https://mcstories.com/<Story>/index.html`, also with `http://` or `www.`.
  FanFicFare sets the publisher to `mcstories.com`, but since every story
  from there has it, it does not count as a match. Titles that mcstories
  suffixes with the author, like "Oblivious (All These Roadworks)", are also
  tried without it. Category pages list no authors, so title matches there
  are only orange.

**Read Only Mind** (readonlymind.com)

- Story pages (`/@<user>/<Story>/`) and chapter pages: a badge in the title
  heading.
- Story cards: home page, stories, search, tags, author pages. A small badge
  after each title.
- Matches the `url` identifier as FanFicFare stores it,
  `https://readonlymind.com/@<user>/<Story>/`. The publisher
  (`readonlymind.com`) does not count, as on MCStories. Authors count by
  display name or by username, since calibre may have either ("Nadia
  Nightside" or "nadia_nightside").

**Literotica** (www., german., tags. and search.literotica.com)

- Story pages (`/s/<slug>`) and series pages (`/series/se/<id>`): a badge in
  the title heading.
- Every other story or series link with text, for example on author works
  pages (`/authors/<name>/works/stories`), search results (`search.literotica.com`) and tag
  pages (`tags.literotica.com/<tag>/`): a small
  badge after it. The site's markup uses generated class names, so this goes
  by link URLs only. The author is the page's on author pages, otherwise the
  single author link next to the story link, if there is one. A series gets
  one badge per page (its "View Full N Part Series" link gets none).
- Matches the `url` identifier as FanFicFare stores it,
  `https://www.literotica.com/s/<slug>` or `…/series/se/<id>`, also on
  `german.literotica.com`. Series parts like "Title Ch. 01" (or German
  "Teil", "Kapitel", "Folge", "Sequenz") are also tried
  as "Title", and "Title 2 Ch. 01" or "Title II Ch. 01" also as "Title",
  for series downloaded as one book. On a story page, the series the page
  names as its own is also matched by its URL. The publisher
  (`literotica.com`) does not count.
- Literotica changes pages without reloading them; a story page reached that
  way gets its badge only after a reload. Listings are picked up either way.

Listing lookups are batched, with one calibre query per library for up to 25
books, run a few at a time. Batches are also kept under 6000 characters,
because calibre's server rejects request lines over 8 KB. Entries added after
the page loads (for example by infinite scroll) are picked up too, and badges
that a page re-render removes are put back without a new lookup.

To add a site, add an object to `SITES` with `matches()`, `bookPage()` and
`listings(root)` (see the comment above the site definitions).

## Install

With Tampermonkey or Violentmonkey installed, open
<https://raw.githubusercontent.com/smith113-p/calibre-checker/main/calibre-checker.user.js>
and confirm the install. Allow the cross-origin request to your calibre host
when asked.

The script updates itself from that URL: the userscript manager checks it
periodically and installs a new version when `@version` goes up. So bump
`@version` with every change pushed to `main`.

Server URL and an optional login (if the server runs with `--enable-auth`) are
set from the userscript manager's menu.

## Matching

1. Identifier: `isbn:<isbn>` or `url:<the book's URL on the site>` (on
   Storiesonline, any URL with the story's id). Green.
2. Exact title (case-insensitive, whitespace collapsed, straight and curly
   quotes treated as the same, see below), and an author **or** the publisher matches one
   of the book's calibre authors or its publisher. Green. The publisher counts
   because Smashwords books are often filed under the publisher name.
3. Exact title only. Orange, meaning "probably".

calibre's exact title search is strict about quote characters, so a title with
quotes is searched with a regex that accepts any kind of quotes (straight, curly
or `) in each place. This needs a calibre version with the regex performance
fix; on older versions regex searches are several times slower.

A sequel number at the end of a title, or before a subtitle, is also tried
with Roman numerals swapped for digits and back (1–20), so "School for
Torture II" also finds "School for Torture 2".

Any title also matches a calibre title that adds a subtitle after a dash or
colon, so "School for Torture II" finds "School for Torture 2: Return to Hell".
With an author or publisher match this is green, otherwise orange. Short
titles can match unrelated books this way ("Slave" finds "Slave: …").

Otherwise the badge is red (✗). On listings the badges are compact: ✓ / ? / ✗.
Listing entries have no ISBN, so they match by URL or title only. Hover a
badge to see the matches. Click it to open the book in the calibre web UI.

On Smashwords book pages, which are rendered by JavaScript, the badge floats
in the top right corner until the title heading appears.
