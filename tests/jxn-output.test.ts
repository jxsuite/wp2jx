/**
 * The documents and the project file as Jx Notation (`.jxn`), the default, and as JSON with `--format json`.
 *
 * What is checked: every document of a fixture site reads back to the document its JSON text makes, in
 * order where the order is Jx's; a document Jx Notation cannot hold stays JSON and is said so; the
 * references to documents written as `.jxn` are renamed and the others are not; a document and its other
 * spelling are never both in a project, whichever way the run goes; and the JSON output is the JSON the
 * writer always made, with only the strings in Unicode NFC changed.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { parseJxn, parseNativeDocument, parseProject, serializeJxn } from "@jxsuite/schema/jxn";
import {
  firstDifference,
  isDocumentPath,
  normalise,
  outputNameOf,
  planDocuments,
  renameReferences,
  twinOf,
  type PlanInput,
} from "../src/emit/jxn.ts";
import { posix } from "node:path";
import {
  checkReferences,
  JX_MINIMUM,
  JX_MINIMUM_JSON,
  memorySink,
  mergeReports,
  migrateSite,
  namedAsWritten,
  spellDocuments,
  type MigrateOptions,
} from "../src/emit/project.ts";
import { createReport } from "../src/report.ts";
import { fixtureCssDir } from "./helpers/fixture-css.ts";
import { fixtureDb } from "./helpers/fixture-db.ts";

setDefaultTimeout(280_000);

const NOW = new Date("2026-10-05T12:00:00Z");

async function optionsFor(
  name: "ap" | "fineline",
  extra: Partial<MigrateOptions> = {},
): Promise<MigrateOptions> {
  const { url, prefix } = await fixtureDb(name);
  return {
    db: url,
    prefix,
    cssFrom: { dir: fixtureCssDir(name) },
    // Nothing named is the live site's, and a unit test never asks it.
    pluginFrom: false,
    wpFrom: false,
    componentPrefix: name === "ap" ? "ap" : "fp",
    media: false,
    now: NOW,
    ...extra,
  };
}

/** The JSON text of a document, as the pipeline makes it. */
const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Every value under a key of a document, with the path it was found at. */
function valuesUnder(value: unknown, keys: readonly string[], at = ""): [string, unknown][] {
  if (Array.isArray(value))
    return value.flatMap((item, i) => valuesUnder(item, keys, `${at}/${i}`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    keys.includes(key)
      ? [[`${at}/${key}`, inner] as [string, unknown]]
      : valuesUnder(inner, keys, `${at}/${key}`),
  );
}

/** A small project: a page, a layout, a component, and the project file that names them. */
function sample(): Map<string, string> {
  return new Map<string, string>([
    [
      "pages/index.json",
      jsonText({
        title: "Home",
        $layout: "./layouts/base.json",
        $elements: [{ $ref: "../components/card.json" }, { $ref: "./unknown.json" }],
        state: { child: { $src: "../components/card.json" } },
        children: [
          { tagName: "p", textContent: "see ./components/card.json", attributes: { class: "x" } },
          { $ref: "../components/card.json" },
        ],
      }),
    ],
    [
      "layouts/base.json",
      jsonText({
        tagName: "html",
        children: [{ $ref: "../components/card.json" }, { tagName: "slot" }],
      }),
    ],
    ["components/card.json", jsonText({ tagName: "wp-card", state: { n: 1 }, children: [] })],
    [
      "project.json",
      jsonText({
        name: "Site",
        url: "https://example.org",
        defaults: { layout: "./layouts/base.json", lang: "en" },
        extensions: ["@jxsuite/parser"],
        style: { color: "red", display: "flex", "&:hover": { color: "blue" } },
      }),
    ],
  ]);
}

describe("the fixture sites, written in each format", () => {
  for (const name of ["ap", "fineline"] as const) {
    test(`${name}: every document reads back to the document its JSON text makes, and the project to its configuration`, async () => {
      const jxnSink = memorySink();
      const jsonSink = memorySink();
      const jxn = await migrateSite(await optionsFor(name, { sink: jxnSink }));
      const json = await migrateSite(await optionsFor(name, { sink: jsonSink, format: "json" }));

      // Every document is Jx Notation, and the project file is project.jxn.
      expect(jxn.report.filter((e) => e.code === "jxn.kept-json")).toEqual([]);
      expect(jxn.report.filter((e) => e.code.startsWith("jxn.twin"))).toEqual([]);
      const documents = [...jxnSink.files.keys()].filter((p) => p.endsWith(".jxn"));
      for (const folder of ["pages/", "layouts/", "components/"]) {
        expect(documents.some((p) => p.startsWith(folder))).toBe(true);
      }
      expect(documents).toContain("project.jxn");
      expect(
        [...jxnSink.files.keys()].filter((p) => /^(?:pages|layouts|components)\/.*\.json$/.test(p)),
      ).toEqual([]);
      expect(jxnSink.files.has("project.json")).toBe(false);

      // The same documents, in the JSON run: each one reads back to what its JSON says.
      expect(documents.length).toBe(
        [...jsonSink.files.keys()].filter(
          (p) => p === "project.json" || /^(?:pages|layouts|components)\//.test(p),
        ).length,
      );
      // The documents that are Jx Notation, by their JSON names: a reference to one of them is renamed.
      const written = new Set(
        documents.map((p) => (p === "project.jxn" ? "project.json" : p.replace(/\.jxn$/, ".json"))),
      );
      for (const path of documents) {
        const text = String(jxnSink.files.get(path));
        const jsonPath = path === "project.jxn" ? "project.json" : path.replace(/\.jxn$/, ".json");
        const expected = renameReferences(
          normalise(JSON.parse(String(jsonSink.files.get(jsonPath)))),
          jsonPath,
          jsonPath === "project.json" ? "project" : "document",
          written,
        ).value;
        const back = path === "project.jxn" ? parseProject(text) : parseNativeDocument(text, path);
        expect([path, firstDifference(back, expected)]).toEqual([path, null]);
      }
      expect(json.files.written).toContain("project.json");
      expect(jxn.files.written).toContain("project.jxn");
    });
  }

  test("the project files of the two formats hold the same configuration, and the non-document files are the same bytes", async () => {
    const jxnSink = memorySink();
    const jsonSink = memorySink();
    await migrateSite(await optionsFor("fineline", { sink: jxnSink }));
    await migrateSite(await optionsFor("fineline", { sink: jsonSink, format: "json" }));
    const fromJxn = parseProject(String(jxnSink.files.get("project.jxn")));
    const fromJson = JSON.parse(String(jsonSink.files.get("project.json")));
    // The project's references to documents are renamed in the Jx Notation file, as they are for each document.
    const written = new Set(
      [...jsonSink.files.keys()].filter((p) => p.endsWith(".json") && isDocumentPath(p)),
    );
    expect(
      firstDifference(
        fromJxn,
        renameReferences(normalise(fromJson), "project.json", "project", written).value,
      ),
    ).toBeNull();
    for (const path of [".gitignore", "package.json", "public/js/wp2jx-current-page.js"]) {
      expect([path, jxnSink.files.get(path)]).toEqual([path, jsonSink.files.get(path)]);
    }
    // Content is data, not a document: the same bytes in both formats.
    const data = [...jsonSink.files.keys()].filter(
      (p) => p.startsWith("content/") && p.endsWith(".json"),
    );
    expect(data.length).toBeGreaterThan(0);
    for (const path of data)
      expect([path, jxnSink.files.get(path)]).toEqual([path, jsonSink.files.get(path)]);
  });
});

describe("references between documents", () => {
  test("a reference to a document written as Jx Notation is renamed; a $src, a pointer, a text and a package path are not", async () => {
    const report = createReport();
    const sink = memorySink();
    const spelled = await spellDocuments(new Map(sample()), {
      format: "jxn",
      sink,
      listed: undefined,
      report,
    });
    const page = parseJxn(String(spelled.outputs.get("pages/index.jxn")));
    expect(page.$layout).toBe("./layouts/base.jxn");
    const elements = (page.$elements as { $ref: string }[]).map((e) => e.$ref);
    expect(elements).toEqual(["../components/card.jxn", "./unknown.json"]);
    expect(valuesUnder(page, ["$src"])).toEqual([["/state/child/$src", "../components/card.json"]]);
    expect((page.children as { textContent?: string }[])[0]?.textContent).toBe(
      "see ./components/card.json",
    );
    expect((page.children as { $ref?: string }[])[1]?.$ref).toBe("../components/card.jxn");
    const layout = parseJxn(String(spelled.outputs.get("layouts/base.jxn")));
    expect((layout.children as { $ref?: string }[])[0]?.$ref).toBe("../components/card.jxn");
    const project = parseProject(String(spelled.outputs.get("project.jxn")));
    expect((project.defaults as { layout?: string }).layout).toBe("./layouts/base.jxn");
    expect([...spelled.outputs.keys()].sort()).toEqual([
      "components/card.jxn",
      "layouts/base.jxn",
      "pages/index.jxn",
      "project.jxn",
    ]);
  });

  test("a $layout is read from the project's root and a $ref from the document's folder, as the compiler reads them", () => {
    const written = new Set(["layouts/base.json", "components/card.json"]);
    const page = {
      $layout: "./layouts/base.json",
      $elements: [{ $ref: "../components/card.json" }],
    };
    expect(renameReferences(page, "pages/deep/index.json", "document", written).value).toEqual({
      $layout: "./layouts/base.jxn",
      $elements: [{ $ref: "../components/card.json" }],
    });
    // From the folder of the page, the component is one level up and three levels is the wrong place.
    expect(renameReferences(page, "pages/index.json", "document", written).value).toEqual({
      $layout: "./layouts/base.jxn",
      $elements: [{ $ref: "../components/card.jxn" }],
    });
    const project = { defaults: { layout: "./layouts/base.json" } };
    expect(renameReferences(project, "project.json", "project", written).value).toEqual({
      defaults: { layout: "./layouts/base.jxn" },
    });
  });

  test("a document Jx Notation cannot hold stays JSON, is said, and the references to it stay JSON", async () => {
    const files = sample();
    files.set(
      "components/bad.json",
      jsonText({ tagName: "wp-bad", style: { color: ["red", "blue"] } }),
    );
    files.set(
      "pages/bad-page.json",
      jsonText({ $elements: [{ $ref: "../components/bad.json" }], children: [] }),
    );
    const report = createReport();
    const spelled = await spellDocuments(files, {
      format: "jxn",
      sink: memorySink(),
      listed: undefined,
      report,
    });
    expect(spelled.outputs.has("components/bad.json")).toBe(true);
    expect(spelled.outputs.has("components/bad.jxn")).toBe(false);
    const kept = report.entries().filter((e) => e.code === "jxn.kept-json");
    expect(kept.map((e) => [e.severity, e.where])).toEqual([["warn", "components/bad.json"]]);
    expect(kept[0]?.message).toContain("components/bad.json");

    const badPage = parseJxn(String(spelled.outputs.get("pages/bad-page.jxn")));
    expect((badPage.$elements as { $ref: string }[])[0]?.$ref).toBe("../components/bad.json");
    // The other documents are Jx Notation as before.
    expect(spelled.outputs.has("pages/index.jxn")).toBe(true);
  });

  test("two keys that are one in NFC keep their document as JSON, with the reason", async () => {
    const files = sample();
    // One key decomposed, one composed: two different keys until they are normalised.
    files.set(
      "components/keys.json",
      jsonText({ tagName: "wp-keys", "cafe\u0301": 1, "caf\u00e9": 2 }),
    );
    const report = createReport();
    const spelled = await spellDocuments(files, {
      format: "jxn",
      sink: memorySink(),
      listed: undefined,
      report,
    });
    expect(spelled.outputs.get("components/keys.json")).toBe(files.get("components/keys.json"));
    const kept = report.entries().filter((e) => e.code === "jxn.kept-json");
    expect(kept.map((e) => e.where)).toEqual(["components/keys.json"]);
    expect(kept[0]?.message).toContain("in Unicode NFC");
  });
});

describe("the planner", () => {
  test("every document of a kind reads back, and an unrefused one is written as Jx Notation", () => {
    const inputs = new Map<string, PlanInput>();
    for (const [path, value] of Object.entries({
      "project.json": { name: "S", url: "https://e.org", style: { color: "red" } },
      "layouts/base.json": { tagName: "html", children: [{ tagName: "slot" }] },
      "pages/index.json": {
        title: "Home",
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Hi" }],
      },
      "components/card.json": { tagName: "wp-card", state: { n: 1 }, children: [] },
    })) {
      inputs.set(path, {
        kind: path === "project.json" ? "project" : "document",
        value: normalise(value),
      });
    }
    const plan = planDocuments(inputs, "jxn");
    expect(plan.kept).toEqual([]);
    expect(plan.documents.map((d) => [d.path, d.output, d.format]).sort()).toEqual([
      ["components/card.json", "components/card.jxn", "jxn"],
      ["layouts/base.json", "layouts/base.jxn", "jxn"],
      ["pages/index.json", "pages/index.jxn", "jxn"],
      ["project.json", "project.jxn", "jxn"],
    ]);
    for (const doc of plan.documents) {
      const input = inputs.get(doc.path)!;
      const back =
        doc.path === "project.json"
          ? parseProject(doc.text)
          : parseNativeDocument(doc.text, doc.output);
      expect([
        doc.path,
        firstDifference(
          back,
          renameReferences(
            input.value,
            doc.path,
            input.kind,
            new Set(plan.documents.map((d) => d.path)),
          ).value,
        ),
      ]).toEqual([doc.path, null]);
    }
    const asJson = planDocuments(inputs, "json");
    expect(asJson.documents.every((d) => d.format === "json" && d.output === d.path)).toBe(true);
    expect(asJson.documents.find((d) => d.path === "pages/index.json")?.text).toBe(
      jsonText({
        title: "Home",
        $layout: "./layouts/base.json",
        children: [{ tagName: "p", textContent: "Hi" }],
      }),
    );
  });

  test("a document whose keys are one in NFC is pinned to JSON and never written as Jx Notation", () => {
    const inputs = new Map<string, PlanInput>([
      [
        "components/keys.json",
        {
          kind: "document",
          value: { tagName: "wp-k" },
          pinned: 'two keys are "café" in Unicode NFC',
        },
      ],
    ]);
    const plan = planDocuments(inputs, "jxn");
    expect(plan.kept).toEqual([
      {
        path: "components/keys.json",
        code: "jxn.kept-json",
        reason: 'two keys are "café" in Unicode NFC',
      },
    ]);
    expect(plan.documents[0]?.format).toBe("json");
  });
});

describe("the order that Jx reads, and what it ignores", () => {
  test("a reordered declaration of a style is a difference; a reordered attribute is not", () => {
    const expected = normalise({
      tagName: "div",
      style: { color: "red", display: "flex" },
      attributes: { a: "1", b: "2" },
    });
    const reorderedStyle = parseJxn(
      serializeJxn({
        tagName: "div",
        style: { display: "flex", color: "red" },
        attributes: { a: "1", b: "2" },
      } as never),
    );
    expect(firstDifference(reorderedStyle, expected)).toContain("/style");
    const reorderedAttributes = parseJxn(
      serializeJxn({
        tagName: "div",
        style: { color: "red", display: "flex" },
        attributes: { b: "2", a: "1" },
      } as never),
    );
    expect(firstDifference(reorderedAttributes, expected)).toBeNull();
    const changed = parseJxn(
      serializeJxn({
        tagName: "div",
        style: { color: "blue", display: "flex" },
        attributes: { a: "1", b: "2" },
      } as never),
    );
    expect(firstDifference(changed, expected)).toContain("/style/color");
  });

  test("a document reads back with its $ members first, which is not a difference", () => {
    const value = normalise({ title: "Home", $layout: "./layouts/base.jxn", tagName: "div" });
    const back = parseJxn(serializeJxn(value as never));
    expect(Object.keys(back)[0]).toBe("$layout");
    expect(firstDifference(back, value)).toBeNull();
  });

  test("the names a document has in each format", () => {
    expect(outputNameOf("pages/index.json", "jxn")).toBe("pages/index.jxn");
    expect(outputNameOf("project.json", "jxn")).toBe("project.jxn");
    expect(outputNameOf("pages/index.json", "json")).toBe("pages/index.json");
    expect(outputNameOf("content/post/a.json", "jxn")).toBe("content/post/a.json");
    expect(twinOf("pages/index.jxn")).toBe("pages/index.json");
    expect(twinOf("project.json")).toBe("project.jxn");
    expect(twinOf("content/author/a.json")).toBeUndefined();
  });
});

describe("two spellings of one document", () => {
  test("a document whose other spelling is a file this tool did not write is not written, and it is an error", async () => {
    const sink = memorySink();
    sink.files.set("pages/index.json", "mine");
    const report = createReport();
    const spelled = await spellDocuments(sample(), {
      format: "jxn",
      sink,
      listed: undefined,
      report,
    });
    expect(spelled.blocked.has("pages/index.json")).toBe(true);
    expect(spelled.outputs.has("pages/index.jxn")).toBe(false);
    expect(report.entries().find((e) => e.code === "jxn.twin-foreign")).toMatchObject({
      severity: "error",
      where: "pages/index.jxn",
      data: { other: "pages/index.json" },
    });
    expect(sink.files.get("pages/index.json")).toBe("mine");
  });

  test("with --format json, a foreign Jx Notation file blocks the JSON document of the same name", async () => {
    const sink = memorySink();
    sink.files.set("components/card.jxn", "mine");
    const report = createReport();
    const spelled = await spellDocuments(sample(), {
      format: "json",
      sink,
      listed: undefined,
      report,
    });
    expect(spelled.blocked.has("components/card.json")).toBe(true);
    expect(spelled.outputs.has("components/card.json")).toBe(false);
    expect(report.entries().find((e) => e.code === "jxn.twin-foreign")).toMatchObject({
      severity: "error",
      where: "components/card.json",
      data: { other: "components/card.jxn" },
    });
  });

  test("a run that changes the format removes the other spelling it wrote, and says so when that was edited", async () => {
    const dir = memorySink();
    const json = await migrateSite(await optionsFor("fineline", { sink: dir, format: "json" }));
    expect(json.files.written).toContain("pages/index.json");
    // Jx Notation now: each .json document the earlier run wrote is replaced by its .jxn, and goes.
    const jxn = await migrateSite(await optionsFor("fineline", { sink: dir }));
    expect(jxn.report.filter((e) => e.code === "jxn.twin-removed")).toEqual([]);
    expect(jxn.files.removed).toContain("pages/index.json");
    expect(jxn.files.removed).toContain("project.json");
    expect(
      [...dir.files.keys()].filter((p) => /^(?:pages|layouts|components)\/.*\.json$/.test(p)),
    ).toEqual([]);
    expect(dir.files.has("project.json")).toBe(false);
    expect(dir.files.has("pages/index.jxn")).toBe(true);
    // And back: the JSON run replaces the Jx Notation documents.
    const back = await migrateSite(await optionsFor("fineline", { sink: dir, format: "json" }));
    expect(back.files.removed).toContain("pages/index.jxn");
    expect(dir.files.has("pages/index.jxn")).toBe(false);
    expect(dir.files.has("pages/index.json")).toBe(true);
  });

  test("an edited document of the earlier format is replaced, and the edit is said", async () => {
    const dir = memorySink();
    await migrateSite(await optionsFor("fineline", { sink: dir, format: "json" }));
    dir.files.set("pages/index.json", '{"edited": true}\n');
    const jxn = await migrateSite(await optionsFor("fineline", { sink: dir }));
    expect(jxn.report.find((e) => e.code === "jxn.twin-removed")).toMatchObject({
      severity: "warn",
      where: "pages/index.json",
    });
    expect(dir.files.has("pages/index.json")).toBe(false);
    expect(dir.files.has("pages/index.jxn")).toBe(true);
  });

  test("a folder whose document was written by no run of this tool is not touched by a run that would replace it", async () => {
    const dir = memorySink();
    dir.files.set("project.json", '{"name": "somebody else"}\n');
    const result = await migrateSite(await optionsFor("fineline", { sink: dir }));
    expect(result.report.find((e) => e.code === "jxn.twin-foreign")).toMatchObject({
      severity: "error",
      where: "project.jxn",
      data: { other: "project.json" },
    });
    expect(dir.files.get("project.json")).toBe('{"name": "somebody else"}\n');
    expect(dir.files.has("project.jxn")).toBe(false);
  });
});

describe("the JSON format", () => {
  test("its documents are the JSON the writer always made, with only the strings in NFC changed", async () => {
    const files = sample();
    // A decomposed e-acute in a text, and in a key: both come out in the composed form, nothing else changes.
    files.set(
      "components/card.json",
      jsonText({ tagName: "wp-card", textContent: "cafe\u0301", "e\u0301": 1, children: [] }),
    );
    const spelled = await spellDocuments(files, {
      format: "json",
      sink: memorySink(),
      listed: undefined,
      report: createReport(),
    });
    const card = String(spelled.outputs.get("components/card.json"));
    expect(card).toBe(
      jsonText({ tagName: "wp-card", textContent: "caf\u00e9", "\u00e9": 1, children: [] }),
    );
    expect(spelled.outputs.get("pages/index.json")).toBe(sample().get("pages/index.json"));
  });

  test("the fixture site's JSON documents are the canonical JSON of themselves, two spaces and a newline", async () => {
    const sink = memorySink();
    await migrateSite(await optionsFor("ap", { sink, format: "json" }));
    const documents = [...sink.files].filter(
      ([p, t]) =>
        typeof t === "string" &&
        (p === "project.json" || /^(?:pages|layouts|components)\/.*\.json$/.test(p)),
    );
    expect(documents.length).toBeGreaterThan(0);
    for (const [path, text] of documents) {
      expect([path, text]).toEqual([path, jsonText(JSON.parse(String(text)))]);
    }
  });
});

describe("the project file's version floor", () => {
  test("Jx Notation asks for the compiler that reads project.jxn; JSON keeps the older floor", () => {
    expect(JX_MINIMUM["@jxsuite/compiler"]).toBe("8.4.0");
    expect(JX_MINIMUM_JSON["@jxsuite/compiler"]).toBe("8.1.0");
  });
});

describe("a file this tool did not write is never overwritten, nor left beside a twin", () => {
  test("an unlisted file at the planned .jxn name blocks the document, is kept, and is an error", async () => {
    const sink = memorySink();
    sink.files.set("pages/index.jxn", "// the user's own file\n");
    const report = createReport();
    const spelled = await spellDocuments(sample(), {
      format: "jxn",
      sink,
      listed: undefined,
      report,
    });
    expect([...spelled.blocked]).toEqual(["pages/index.json"]);
    expect(spelled.outputs.has("pages/index.jxn")).toBe(false);
    expect(spelled.outputs.has("pages/index.json")).toBe(false);
    expect(sink.files.get("pages/index.jxn")).toBe("// the user's own file\n");
    expect(spelled.outputs.has("layouts/base.jxn")).toBe(true);
    const errors = report.entries().filter((e) => e.code === "jxn.twin-foreign");
    expect(errors.map((e) => [e.severity, e.where])).toEqual([["error", "pages/index.jxn"]]);
    expect(errors[0]?.message).toContain("so it was not overwritten");
  });

  test("a document kept as JSON does not go beside an unlisted .jxn of its name, and the two names are both named", async () => {
    const files = sample();
    // Two keys that are one in NFC: the document is kept as JSON, and its JSON name is the one it is written at.
    files.set("pages/k.json", jsonText({ title: "k", ["cafe\u0301"]: 1, ["caf\u00e9"]: 2 }));
    const sink = memorySink();
    sink.files.set("pages/k.jxn", "// foreign\n");
    const report = createReport();
    const spelled = await spellDocuments(files, { format: "jxn", sink, listed: undefined, report });
    expect(spelled.outputs.has("pages/k.json")).toBe(false);
    expect(spelled.outputs.has("pages/k.jxn")).toBe(false);
    expect(sink.files.get("pages/k.jxn")).toBe("// foreign\n");
    const errors = report.entries().filter((e) => e.code === "jxn.twin-foreign");
    expect(errors.map((e) => e.where)).toEqual(["pages/k.json"]);
    expect(errors[0]?.message).toContain("pages/k.jxn");
    expect(errors[0]?.message).toContain("pages/k.json");
  });

  test("with --format json, an unlisted .jxn of the same name blocks the JSON document, and an unlisted .json blocks the Jx Notation one", async () => {
    const jsonRun = memorySink();
    jsonRun.files.set("pages/index.jxn", "// foreign\n");
    const json = await spellDocuments(sample(), {
      format: "json",
      sink: jsonRun,
      listed: undefined,
      report: createReport(),
    });
    expect(json.blocked.has("pages/index.json")).toBe(true);
    expect(json.outputs.has("pages/index.json")).toBe(false);

    const jxnRun = memorySink();
    jxnRun.files.set("pages/index.json", '{"title":"user"}\n');
    const jxn = await spellDocuments(sample(), {
      format: "jxn",
      sink: jxnRun,
      listed: undefined,
      report: createReport(),
    });
    expect(jxn.blocked.has("pages/index.json")).toBe(true);
    expect(jxnRun.files.get("pages/index.json")).toBe('{"title":"user"}\n');
  });

  test("when the manifest could not be read, the error says so and what to do", async () => {
    const sink = memorySink();
    sink.files.set("project.jxn", 'project "x"\n');
    const report = createReport();
    await spellDocuments(sample(), {
      format: "jxn",
      sink,
      listed: undefined,
      manifestUnreadable: true,
      report,
    });
    const error = report.entries().find((e) => e.where === "project.jxn");
    expect(error?.code).toBe("jxn.twin-foreign");
    expect(error?.message).toContain("could not be read");
    expect(error?.message).toContain("delete it and convert again");
  });

  test("a document that a foreign file of its other spelling blocks keeps its earlier output, and the next run does not remove it", async () => {
    const sink = memorySink();
    await migrateSite(await optionsFor("fineline", { sink }));
    const doc = [...sink.files.keys()].find((p) => p.startsWith("pages/") && p.endsWith(".jxn"));
    const project = "project.jxn";
    expect(doc).toBeDefined();
    const earlier = {
      doc: sink.files.get(doc!),
      project: sink.files.get(project),
    };
    // Someone else's files, beside the tool's own: the twins of a document and of the project file.
    sink.files.set(doc!.replace(/\.jxn$/, ".json"), '{"title":"user"}\n');
    sink.files.set("project.json", '{"name":"user"}\n');

    const again = await migrateSite(await optionsFor("fineline", { sink }));
    expect(again.files.removed).not.toContain(doc);
    expect(again.files.removed).not.toContain(project);
    expect(sink.files.get(doc!)).toBe(earlier.doc);
    expect(sink.files.get(project)).toBe(earlier.project);
    expect(sink.files.get(doc!.replace(/\.jxn$/, ".json"))).toBe('{"title":"user"}\n');
    expect(sink.files.get("project.json")).toBe('{"name":"user"}\n');
    const blocked = again.report
      .filter((e) => e.code === "jxn.twin-foreign")
      .map((e) => e.where)
      .sort();
    expect(blocked).toEqual([doc, project].sort());
    // The manifest keeps the earlier outputs listed, so the run after this one still knows them.
    const manifest = JSON.parse(String(sink.files.get(".wp2jx-manifest.json"))) as {
      files: Record<string, string>;
    };
    expect(manifest.files[doc!]).toBeDefined();
    expect(manifest.files[project]).toBeDefined();
  });

  test("a document whose text is not JSON is written as it is and reported, and the other documents are written", async () => {
    const files = sample();
    files.set("pages/bad.json", "{nope");
    const report = createReport();
    const spelled = await spellDocuments(files, {
      format: "jxn",
      sink: memorySink(),
      listed: undefined,
      report,
    });
    expect(spelled.outputs.get("pages/bad.json")).toBe("{nope");
    expect(spelled.outputs.has("pages/index.jxn")).toBe(true);
    const errors = report.entries().filter((e) => e.severity === "error");
    expect(errors.map((e) => [e.code, e.where])).toEqual([
      ["project.json-invalid", "pages/bad.json"],
    ]);
    // The reference check of the whole run says the same about the file, and the merged report holds it once.
    const references = createReport();
    checkReferences(files, references, (path) => spelled.names.get(path.normalize("NFC")) ?? path);
    const merged = mergeReports([report, references]).filter(
      (e) => e.code === "project.json-invalid",
    );
    expect(merged.map((e) => e.where)).toEqual(["pages/bad.json"]);
  });
});

describe("the report names the files a run writes", () => {
  test("a message or location that names a document names the file it is written at", () => {
    const names = new Map([
      ["pages/a.json", "pages/a.jxn"],
      ["project.json", "project.jxn"],
    ]);
    const [page, blocked, project] = namedAsWritten(
      [
        {
          severity: "info",
          code: "paging.paged",
          message: "built as (pages/a.json); not old-pages/a.json, nor project.json-invalid",
          where: "file:pages/a.json",
          data: { file: ["pages/a.json", "pages/a.json.bak"] },
        },
        {
          severity: "error",
          code: "jxn.twin-foreign",
          message: "pages/a.jxn was not written, because pages/a.json is in the project",
          where: "pages/a.jxn",
          data: { other: "pages/a.json" },
        },
        {
          severity: "info",
          code: "project.note",
          message: "see project.json",
          where: "project.json",
        },
      ],
      names,
    );
    expect(page?.message).toBe(
      "built as (pages/a.jxn); not old-pages/a.json, nor project.json-invalid",
    );
    expect(page?.where).toBe("file:pages/a.jxn");
    expect(page?.data).toEqual({ file: ["pages/a.jxn", "pages/a.json.bak"] });
    // A twin that is refused names the file on disk, so it is left as it is.
    expect(blocked?.message).toBe(
      "pages/a.jxn was not written, because pages/a.json is in the project",
    );
    expect(project?.message).toBe("see project.jxn");
    expect(project?.where).toBe("project.jxn");
  });

  test("a fixture run names no pipeline .json name of a document it writes as Jx Notation", async () => {
    const sink = memorySink();
    const result = await migrateSite(await optionsFor("fineline", { sink }));
    const stale = [
      ...JSON.stringify(result.report).matchAll(
        /(?<![\w./-])((?:pages|layouts|components)\/[^\s"'\\`]*?\.json)(?![\w/-])/g,
      ),
    ].map((m) => m[1]);
    expect(stale).toEqual([]);
    expect(result.report.filter((e) => e.code.startsWith("jxn.")).map((e) => e.code)).toEqual([]);
  });
});

describe("references: the self-check, the names, and what is left alone", () => {
  test("a reference the rename does not change is reported; the normal forms are not", () => {
    const written = new Set(["layouts/base.json"]);
    expect(
      renameReferences({ $layout: "./layouts/base.json" }, "pages/a.json", "document", written)
        .unrenamed,
    ).toEqual([]);
    const other = renameReferences(
      { tagName: "main", layoutFrom: { path: "./layouts/base.json" } },
      "pages/a.json",
      "document",
      written,
    );
    expect(other.unrenamed).toEqual(['layoutFrom/path is "./layouts/base.json"']);
    expect(other.value).toEqual({ tagName: "main", layoutFrom: { path: "./layouts/base.json" } });
  });

  test("a document with such a reference is kept as JSON, as an error, and the layout it names is still Jx Notation", () => {
    const inputs = new Map<string, PlanInput>([
      [
        "pages/a.json",
        {
          kind: "document",
          value: normalise({ tagName: "main", layoutFrom: { path: "./layouts/base.json" } }),
        },
      ],
      ["layouts/base.json", { kind: "document", value: normalise({ tagName: "html" }) }],
    ]);
    const plan = planDocuments(inputs, "jxn");
    expect(plan.kept.map((k) => [k.path, k.code])).toEqual([
      ["pages/a.json", "jxn.reference-unrenamed"],
    ]);
    expect(plan.documents.find((d) => d.path === "pages/a.json")?.format).toBe("json");
    expect(plan.documents.find((d) => d.path === "layouts/base.json")?.output).toBe(
      "layouts/base.jxn",
    );
  });

  test("a decomposed document name is written under its NFC name, and its reference resolves to it, in both formats", async () => {
    const decomposed = "caf\u0065\u0301";
    const files = new Map<string, string>([
      [`components/${decomposed}.json`, jsonText({ tagName: "x-cafe", children: [] })],
      [
        "pages/a.json",
        jsonText({
          tagName: "main",
          $elements: [{ $ref: `../components/${decomposed}.json` }],
          children: [],
        }),
      ],
    ]);
    for (const format of ["jxn", "json"] as const) {
      const spelled = await spellDocuments(files, {
        format,
        sink: memorySink(),
        listed: undefined,
        report: createReport(),
      });
      const component = `components/caf\u00e9.${format === "jxn" ? "jxn" : "json"}`;
      expect(spelled.outputs.has(component)).toBe(true);
      const text = String(spelled.outputs.get(format === "jxn" ? "pages/a.jxn" : "pages/a.json"));
      const ref = (format === "jxn" ? parseJxn(text) : JSON.parse(text)) as {
        $elements: { $ref: string }[];
      };
      expect(posix.normalize(posix.join("pages", ref.$elements[0]!.$ref))).toBe(component);
    }
  });

  test("a $src that names a class is unchanged in both formats", async () => {
    const files = new Map<string, string>([
      [
        "pages/a.json",
        jsonText({
          tagName: "main",
          state: { entry: { $src: "@jxsuite/parser/ContentEntry.class.json" } },
          children: [],
        }),
      ],
    ]);
    for (const format of ["jxn", "json"] as const) {
      const spelled = await spellDocuments(files, {
        format,
        sink: memorySink(),
        listed: undefined,
        report: createReport(),
      });
      const text = String(spelled.outputs.get(format === "jxn" ? "pages/a.jxn" : "pages/a.json"));
      const doc = (format === "jxn" ? parseJxn(text) : JSON.parse(text)) as {
        state: { entry: { $src: string } };
      };
      expect(doc.state.entry.$src).toBe("@jxsuite/parser/ContentEntry.class.json");
    }
  });
});
