/**
 * The format a project's documents are written in: Jx Notation (`.jxn`, the default) or JSON
 * (`--format json`).
 *
 * The pipeline builds every document as a JSON value under its `.json` path, and only the sink
 * spells it. This module is that step: it normalises a value, renders it, reads the text back and
 * compares it in order, and names the references between documents as the files are named. A
 * document whose text does not read back as the value it came from is written as JSON instead,
 * because a `.jxn` that reads to something else would change the site without saying so.
 */
import { posix } from "node:path";
import { parseJxn, parseProject, serializeJxn, serializeProject } from "@jxsuite/schema/jxn";
import type { JxDocument, ProjectConfig } from "@jxsuite/schema/types";

/** Which format the documents are written in. */
export type DocumentFormat = "jxn" | "json";

/** The project file, or one of the documents (a page, a layout or a component). */
export type DocumentKind = "document" | "project";

/** A document as the pipeline holds it: plain JSON. */
export type JsonDoc = Record<string, unknown>;

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The format a run writes when it is not told otherwise: Jx Notation. Messages that name a file default from it. */
export const DEFAULT_FORMAT: DocumentFormat = "jxn";

/** The project file's name in a format: the one `project.jxn` or `project.json` a project has. */
export function projectFileName(format: DocumentFormat): "project.jxn" | "project.json" {
  return format === "jxn" ? "project.jxn" : "project.json";
}

/**
 * Whether a file the pipeline makes is a Jx document: a page, a layout or a component, or the project
 * file, which the pipeline calls `project.json` whatever it is written as. A schema or a class file
 * under those folders is not a document, and it is written as it is.
 */
export function isDocumentPath(path: string): boolean {
  if (path === "project.json") return true;
  if (!path.endsWith(".json") || /\.(?:schema|class)\.json$/.test(path)) return false;
  return /^(?:pages|layouts|components)\//.test(path);
}

/** Whether a document is the project file or one of the documents. */
export const kindOf = (path: string): DocumentKind =>
  path === "project.json" ? "project" : "document";

/**
 * The name a document is written under in a format. The pipeline's name is always `.json`, so this is
 * the only place a `.jxn` name comes from, and a file that is not a document keeps its name.
 */
export function outputNameOf(path: string, format: DocumentFormat): string {
  if (format === "json" || !isDocumentPath(path)) return path;
  return path === "project.json" ? projectFileName("jxn") : `${path.slice(0, -".json".length)}.jxn`;
}

/**
 * The other spelling of a document's output: `pages/a.jxn` for `pages/a.json`, and back. Two spellings
 * of one document in one folder are two pages with one route, or two components with one tag, so
 * the sink never has both. Undefined for anything that is not a document.
 */
export function twinOf(output: string): string | undefined {
  if (output.endsWith(".jxn")) {
    const json = `${output.slice(0, -".jxn".length)}.json`;
    return isDocumentPath(json) ? json : undefined;
  }
  if (output.endsWith(".json") && isDocumentPath(output)) {
    return `${output.slice(0, -".json".length)}.jxn`;
  }
  return undefined;
}

/** Every string in Unicode NFC, keys too, which is the form the Jx Notation reader gives back. */
function nfc(value: unknown): unknown {
  if (typeof value === "string") return value.normalize("NFC");
  if (Array.isArray(value)) return value.map(nfc);
  if (value === null || typeof value !== "object") return value;
  const names = new Set<string>();
  const entries: [string, unknown][] = [];
  for (const [key, inner] of Object.entries(value)) {
    const name = key.normalize("NFC");
    // Two keys that are one in NFC would lose a value, so the caller keeps this document as it was.
    if (names.has(name)) throw new Error(`two keys are ${JSON.stringify(name)} in Unicode NFC`);
    names.add(name);
    entries.push([name, nfc(inner)]);
  }
  return Object.fromEntries(entries);
}

/**
 * The document as the `.json` file holds it: what `JSON.stringify` makes of the value (so a value JSON
 * cannot hold, such as `undefined` or NaN, is what the JSON file holds), with every string in NFC.
 * Both formats are written from this, so they say the same thing.
 *
 * @throws {Error} When two keys are the same in NFC.
 */
export function normalise(value: unknown): JsonDoc {
  return nfc(JSON.parse(JSON.stringify(value))) as JsonDoc;
}

const brief = (value: unknown): string => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

/**
 * The members whose order is the order Jx applies them in: the declarations of a `style` (the cascade),
 * the media queries (`$media`, which the CSS is written in) and the project's redirects (the order they
 * are matched in). Everywhere else an object's members are a set. The reader keeps an object's members
 * in order, but the writer puts a document's `$` members first and an element's `attributes` ahead of its
 * `style`, and Jx reads neither order, so a strict comparison would reject nearly every page for nothing.
 */
const ORDERED = new Set(["style", "$media", "redirects"]);

/**
 * The first place two JSON values differ, as a path into them and what is there, or null when they are
 * the same. Arrays are compared in order. An object's members are compared in order below a key of
 * {@link ORDERED}, and as a set elsewhere, so a reordered style declaration is a difference and a
 * reordered attribute is not.
 */
export function firstDifference(a: unknown, b: unknown, at = "", ordered = false): string | null {
  const here = at === "" ? "/" : at;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return a === b ? null : `${here}: ${brief(a)} is not ${brief(b)}`;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return `${here}: ${brief(a)} is not ${brief(b)}`;
    if (a.length !== b.length) return `${here}: ${a.length} items, not ${b.length}`;
    for (const [index, item] of a.entries()) {
      const found = firstDifference(item, b[index], `${at}/${index}`, ordered);
      if (found !== null) return found;
    }
    return null;
  }
  const left = Object.keys(a);
  const right = Object.keys(b);
  if (left.length !== right.length) {
    return `${here}: keys ${left.join(", ")} are not ${right.join(", ")}`;
  }
  if (ordered && left.some((key, index) => key !== right[index])) {
    return `${here}: keys ${left.join(", ")} are not in the order ${right.join(", ")}`;
  }
  for (const key of left) {
    if (!Object.hasOwn(b, key)) return `${here}: key ${key} is missing`;
    const found = firstDifference(
      (a as JsonDoc)[key],
      (b as JsonDoc)[key],
      `${at}/${key}`,
      ordered || ORDERED.has(key),
    );
    if (found !== null) return found;
  }
  return null;
}

/**
 * The text a document is written as. JSON is `JSON.stringify` with two spaces, as it always was;
 * Jx Notation is the serializer's canonical spelling, with no previous text to keep.
 */
export function render(value: JsonDoc, format: DocumentFormat, kind: DocumentKind): string {
  if (format === "json") return `${JSON.stringify(value, null, 2)}\n`;
  return kind === "project"
    ? serializeProject(value as unknown as ProjectConfig)
    : serializeJxn(value as unknown as JxDocument);
}

/**
 * Why a rendered Jx Notation text does not read back as the value it was rendered from, or null when it
 * does. This is checked on the text that would be written, so a `.jxn` file is never written unverified.
 */
export function readBackProblem(text: string, value: JsonDoc, kind: DocumentKind): string | null {
  let back: unknown;
  try {
    back = kind === "project" ? parseProject(text) : parseJxn(text);
  } catch (error) {
    return message(error).split("\n")[0] ?? "the text does not read";
  }
  return firstDifference(back, value);
}

/**
 * Where a reference's path starts. A `$layout`, and the project's `defaults.layout`, name a layout from the
 * project's root, whatever folder the document is in (the layout resolver resolves them there). A `$ref`
 * is resolved from the referencing document's folder, as the compiler reads a document's `$elements`, and
 * the project file sits at the root, so for it the two agree.
 */
type Base = "root" | "folder";

/**
 * How a string under this chain of member keys is read. A `$layout` is a layout from the root, a `$ref` a
 * document from the folder, and a `$src` is data (a class or a data file), which is never a reference to a
 * document. Any other string is a path the document makes: it is renamed when it names a written document
 * from the folder, and it is reported when it would name one only from the root, since the reader might
 * follow it there.
 */
type Use = "layout" | "ref" | "data" | "other";

function useOf(chain: readonly string[], kind: DocumentKind): Use {
  const last = chain[chain.length - 1];
  if (last === "$layout") return "layout";
  if (kind === "project" && chain.length === 2 && chain[0] === "defaults" && last === "layout") {
    return "layout";
  }
  if (last === "$ref") return "ref";
  if (last === "$src") return "data";
  return "other";
}

/**
 * The `.json` path a string names when it is resolved from `base`, or undefined when it names no local
 * `.json` file: a pointer (`#/state/x`), a package (`@jxsuite/...`), an address or an absolute path.
 */
function targetOf(ref: string, base: Base, path: string): string | undefined {
  // A sentence that mentions a file is text, not a path: a path has no white space in the sites this writes.
  if (!ref.endsWith(".json") || /\s/.test(ref) || /^(?:[#@/]|[a-z][a-z0-9+.-]*:)/i.test(ref)) {
    return undefined;
  }
  return posix.normalize(base === "root" ? ref : posix.join(posix.dirname(path), ref));
}

/**
 * The document with every string replaced by what `visit` returns for it. Object members and array items
 * are both visited, at any depth, and `visit` gets the member keys above the string (an array item has the
 * key of its array). The shape and the key order are kept.
 */
function mapStrings(
  value: unknown,
  visit: (text: string, chain: readonly string[]) => string,
  chain: readonly string[] = [],
): unknown {
  if (typeof value === "string") return visit(value, chain);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, visit, chain));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, mapStrings(inner, visit, [...chain, key])]),
  );
}

/** The result of {@link renameReferences}: the document, and the references its rename did not change. */
export interface RenamedReferences {
  value: JsonDoc;
  /** Each string that names a written document but was left as it is, with the key it sits under. */
  unrenamed: string[];
}

/**
 * The document with each reference to a document written as Jx Notation renamed to its `.jxn` name. A
 * `$layout` is read from the root and a `$ref` from the folder; a string under any other key is a reference
 * from the folder when it names a written document there. A `$src`, a class, a pointer, a package and a
 * `.json` data file are not documents and stay as they are.
 *
 * A string under another key that names a written document only from the root is not renamed, and it is
 * returned in `unrenamed`: the rename would leave a reference to a `.json` name that is not written, so the
 * writer keeps the document as JSON and says so.
 */
export function renameReferences(
  value: JsonDoc,
  path: string,
  kind: DocumentKind,
  written: ReadonlySet<string>,
): RenamedReferences {
  const unrenamed: string[] = [];
  const names = (base: Base, ref: string): boolean => {
    const target = targetOf(ref, base, path);
    return target !== undefined && written.has(target);
  };
  const out = mapStrings(value, (ref, chain) => {
    const use = useOf(chain, kind);
    if (use === "data") return ref;
    const base: Base = use === "layout" ? "root" : "folder";
    if (names(base, ref)) return `${ref.slice(0, -".json".length)}.jxn`;
    if (use === "other" && names("root", ref)) {
      unrenamed.push(`${chain.join("/")} is ${JSON.stringify(ref)}`);
    }
    return ref;
  });
  return { value: out as JsonDoc, unrenamed };
}

/** A document the planner is given: its normalised value, or why it must stay JSON. */
export interface PlanInput {
  value: JsonDoc;
  kind: DocumentKind;
  /** Set when the document cannot be written as Jx Notation whatever its text says (its keys collide in NFC). */
  pinned?: string;
}

/** One document's text, under the name it is written at. */
export interface PlannedDocument {
  /** The pipeline's path, which is `.json`. */
  path: string;
  /** The path it is written at: `.jxn` for a document written as Jx Notation. */
  output: string;
  format: DocumentFormat;
  text: string;
}

/** A document kept as JSON although Jx Notation was asked for, with the diagnostic that says why. */
export interface KeptDocument {
  path: string;
  code: "jxn.kept-json" | "jxn.reference-unrenamed";
  reason: string;
}

export interface DocumentPlan {
  documents: PlannedDocument[];
  /** Documents that stay JSON although Jx Notation was asked for, sorted by path. */
  kept: KeptDocument[];
}

/**
 * Decide every document's format and render it. A document is written as Jx Notation when its text reads
 * back to its value and every reference in it can be renamed, and as JSON otherwise. A reference names the
 * documents written as Jx Notation, so the references depend on the decisions and the decisions on the
 * references: the planner repeats until no document is kept as Jx Notation that cannot be written so. Each
 * round only moves documents from Jx Notation to JSON, so it ends.
 */
export function planDocuments(
  inputs: ReadonlyMap<string, PlanInput>,
  format: DocumentFormat,
): DocumentPlan {
  const kept = new Map<string, Omit<KeptDocument, "path">>();
  const written = new Set<string>();
  if (format === "jxn") {
    for (const [path, input] of inputs) {
      if (input.pinned === undefined) written.add(path);
      else kept.set(path, { code: "jxn.kept-json", reason: input.pinned });
    }
  }
  // The texts of the last round, in which every document still written as Jx Notation has read back.
  let jxnText = new Map<string, string>();
  for (;;) {
    const failed = new Map<string, Omit<KeptDocument, "path">>();
    const texts = new Map<string, string>();
    for (const path of written) {
      const input = inputs.get(path);
      if (input === undefined) continue;
      try {
        const { value, unrenamed } = renameReferences(input.value, path, input.kind, written);
        if (unrenamed.length > 0) {
          failed.set(path, {
            code: "jxn.reference-unrenamed",
            reason: `a reference would stay on a .json name, as the rename does not change it: ${unrenamed.join("; ")}`,
          });
          continue;
        }
        const text = render(value, "jxn", input.kind);
        const problem = readBackProblem(text, value, input.kind);
        if (problem === null) texts.set(path, text);
        else failed.set(path, { code: "jxn.kept-json", reason: problem });
      } catch (error) {
        failed.set(path, {
          code: "jxn.kept-json",
          reason: message(error).split("\n")[0] ?? "the document does not write",
        });
      }
    }
    if (failed.size === 0) {
      jxnText = texts;
      break;
    }
    for (const [path, why] of failed) {
      written.delete(path);
      kept.set(path, why);
    }
  }

  const documents: PlannedDocument[] = [];
  for (const [path, input] of inputs) {
    const { value, unrenamed } = renameReferences(input.value, path, input.kind, written);
    // A document kept as JSON whose references still name a written document from the root is reported too:
    // its text is correct for the names it has, and the report says which reference is not.
    if (unrenamed.length > 0) {
      kept.set(path, {
        code: "jxn.reference-unrenamed",
        reason: `a reference would stay on a .json name, as the rename does not change it: ${unrenamed.join("; ")}`,
      });
    }
    const asJxn = written.has(path);
    const text = jxnText.get(path);
    documents.push(
      asJxn && text !== undefined
        ? { path, output: outputNameOf(path, "jxn"), format: "jxn", text }
        : { path, output: path, format: "json", text: render(value, "json", input.kind) },
    );
  }
  const keptList = [...kept].map(([path, why]) => ({ path, ...why }));
  keptList.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { documents, kept: keptList };
}
