# wp2jx

Migrate a [Cwicly](https://cwicly.com) WordPress site to a [Jx](https://github.com/jxsuite/jx) project.

wp2jx reads a WordPress database (MySQL/MariaDB or SQLite), the stylesheets Cwicly generated for each page, and the plugin's own CSS, and writes a Jx project that builds with `jx build`:

- WordPress **pages** become Jx pages (`pages/**.jxn`); **posts and every custom post type** become Markdown content collections (`content/<type>/*.md`) with frontmatter and a schema generated from the ACF field groups.
- Cwicly **blocks** are converted from their attributes (the saved HTML holds unresolved tokens): styles come from Cwicly's own generated CSS, dynamic data (ACF fields, post fields, links, visibility conditions) becomes Jx bindings, **components** become Jx components, templates and template parts become layouts, archives and entry pages.
- Global styles, fonts, breakpoints, redirects (Rank Math), SEO metadata, menus and media are carried over; one original per image-size family is downloaded.
- Everything that cannot be carried over (JavaScript widgets, forms, WooCommerce, conditions a static site cannot decide) is listed in `migration-report.md` with a location and a URL. Nothing is dropped silently.
- `wp2jx verify` compares the built site with the live one URL by URL (screenshots, text, links, images, computed styles).

## Use

Needs [Bun](https://bun.sh).

```sh
bun install
bun src/cli.ts --help
bun src/cli.ts inventory --db mysql://user@host:3306/wordpress
bun src/cli.ts convert --db mysql://user@host:3306/wordpress --out ../my-site-jx --install --validate --build
bun src/cli.ts verify --out ../my-site-jx --live https://example.com
```

### Output format

The pages, layouts and components, and the project file, are written as [Jx Notation](https://github.com/jxsuite/jx/blob/main/docs/framework/concepts/jxn-files.md) (`.jxn`, `project.jxn`) by default. It is shorter than JSON, keeps comments, and reads to the same document, so a site built from either is the same. `--format json` writes `.json` files (`pages/**.json`, `project.json`), as earlier versions did. The content under `content/`, the media and the other files are the same in both formats; only `package.json` differs, in the version it asks for.

A document that Jx Notation would not read back exactly, such as a style with two values for one property, stays `.json`, and `migration-report.md` names it. A folder holds one spelling of each document: when a run changes the format, the other spelling that this tool wrote is removed, and a file of that name that the tool did not write blocks the document, with an error.

Jx Notation needs the Jx compiler 8.4.0 or later, the first release that reads `project.jxn`. The project's `package.json` asks for a caret range on the compiler that is installed when the site is converted, and never below that minimum. `--format json` sets the minimum of earlier releases instead (8.1.0, or 8.2.0 for a project that holds entries back), so its project builds with an older Jx.

`scripts/dev-db.sh` starts a throwaway MariaDB (via Nix) and loads a `mysqldump` into it, which is the easiest way to work from a database dump.

## Status

Working end to end on real sites; fidelity work against live sites is ongoing (see `docs/fidelity-log.md`). Design and the facts it rests on are in `docs/design.md` and `docs/bindings.md`; module contracts are in `src/types.ts`.

## Tests

`bun test --isolate` (the only supported mode). The tests run against fixtures cut from real WordPress databases and live pages (`tests/fixtures/`, produced by `scripts/make-fixtures.ts`). Those fixtures contain real site data and are **not** published; generate your own with `bun scripts/make-fixtures.ts --db <url> --url <site url> --out tests/fixtures/<name>`. Tests that need a fixture you have not generated will fail.
