/**
 * What a package's widget files load and reach, read the way the node's frame would follow them.
 *
 * A frame gets the package's own files and nothing else: scripts, styles, images and fonts come from the package (the
 * policy has no network source for them), a `fetch` or socket reaches only the origins the manifest declares, and a
 * bare module name resolves to nothing. A file the package does not hold is a widget that draws nothing once installed,
 * so the conformance suite reads every widget file for both.
 *
 * HTML, CSS and SVG are read with patterns over their markup; JavaScript is parsed, so a comment is never an address
 * and an address split across a concatenation is still one. A refusal that should not have happened costs more than a
 * missed warning, since the frame's policy blocks an undeclared request anyway: only what the frame certainly reaches
 * for is certain, and an address built from a value known only at run time is left to the policy.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";

import { parseSync } from "vite";

/** How an address is used: loaded by the frame, requested by code, linked to, or only written down. */
export type NetworkUse = "load" | "request" | "link" | "text";

export interface NetworkAddress {
  file: string;
  line: number;
  url: string;
  origin: string;
  use: NetworkUse;
  /**
   * The frame certainly reaches for it: written where the page loads it, or a literal handed straight to a request, in a
   * file the entry loads. Anything less is a warning, because the frame's policy blocks an undeclared request anyway.
   */
  certain: boolean;
}

export interface BrokenReference {
  file: string;
  line: number;
  reference: string;
  reason: string;
}

/** A script or event handler written into a page, which a frame's policy never runs. */
export interface InlineCode {
  file: string;
  line: number;
  what: string;
}

export interface WidgetFileInspection {
  missingEntries: string[];
  brokenReferences: BrokenReference[];
  network: NetworkAddress[];
  inlineCode: InlineCode[];
}

/** An address found in a file, before it is sorted into the network or the package. */
interface Found {
  value: string;
  line: number;
  use: NetworkUse;
  certain: boolean;
  /** `module` specifiers are not URLs: a bare name resolves to nothing in a frame. */
  kind: "url" | "module";
  /** A worker's address is read against the page that runs the code, not against the file it is written in. */
  againstPage?: boolean;
}

const SCANNED = /\.(?:html?|m?js|cjs|css|svg)$/i;
/** The runtime the node serves at its own root; the one root path a widget may import. */
const RUNTIME_PATH = "/widget-runtime.js";
const NETWORK = /^\s*(?:https?|wss?):\/\/[^\s/?#"'<>`\\]/i;
const PROTOCOL_RELATIVE = /^\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]|$)/i;

/** Hosts that name a document format rather than a server: XML namespaces and schema identifiers. */
const NAMING_HOSTS = new Set([
  "www.w3.org",
  "w3.org",
  "xml.org",
  "schemas.openxmlformats.org",
  "schemas.microsoft.com",
  "purl.org",
  "purl.oclc.org",
  "ns.adobe.com",
  "www.inkscape.org",
  "sodipodi.sourceforge.net",
  "xmlns.com",
  "schemas.android.com",
  "json-schema.org",
  "www.xfa.org",
  "docs.oasis-open.org",
]);

/** The addresses bundled libraries put in their error messages. They are text, never requested. */
const LIBRARY_MESSAGES = [
  "https://react.dev/",
  "https://reactjs.org/docs/error-decoder",
  "https://vuejs.org/error-reference/",
  "https://svelte.dev/e/",
  "https://lit.dev/msg/",
  "https://angular.dev/errors/",
  "https://angular.io/errors/",
  "https://g.co/ng/",
  "https://redux.js.org/Errors",
  "https://redux-toolkit.js.org/Errors",
  "https://mui.com/production-error",
  "https://motion.dev/troubleshooting/",
];

const lineAt = (text: string, index: number): number => {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) line += 1;
  return line;
};

/** The same length with only the line breaks kept, so what is removed does not move the lines after it. */
const blank = (text: string): string => text.replace(/[^\n]/g, " ");

const decodeEntities = (value: string): string =>
  value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (match, decimal: string, hex: string, name: string) => {
    if (name !== undefined) return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()] ?? match;
    const code = Number.parseInt(decimal ?? hex, decimal === undefined ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

/* ------------------------------------------------------------------ CSS */

/** `url()` and `@import`, the two ways a style sheet loads something. */
function inCss(css: string, firstLine: number): Found[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  const found: Found[] = [];
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
  for (const match of text.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
    found.push({ value, line: firstLine + lineAt(text, match.index) - 1, use: "load", certain: true, kind: "url" });
  }
  return found;
}

/* ------------------------------------------------------------------ HTML and SVG */

const TAG = /<([a-zA-Z][\w:-]*)((?:(?:\s+|(?<=["']))[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`]+))?)*)\s*\/?>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g;
/** Link relations whose file the page fetches to draw itself. */
const DRAWING_LINKS = new Set(["stylesheet", "preload", "modulepreload"]);
/** Relations that name a file the frame may fetch, or never does: an icon of a frame is not shown. */
const OTHER_LOADING_LINKS = new Set(["icon", "apple-touch-icon", "prefetch", "manifest", "preconnect", "dns-prefetch"]);
const LOADING_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  script: ["src"],
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  iframe: ["src"],
  embed: ["src"],
  input: ["src"],
  object: ["data"],
  image: ["href", "xlink:href"],
  use: ["href", "xlink:href"],
  feimage: ["href", "xlink:href"],
  body: ["background"],
};
/** Attributes a person reads, or a form checks: nothing ever fetches them. */
const READ_ATTRIBUTES = /^(?:placeholder|title|alt|pattern|aria-.*)$/;

/** The addresses of a `srcset`, split the way HTML splits it, so the commas inside a `data:` URL stay in it. */
function srcsetAddresses(value: string): string[] {
  const addresses: string[] = [];
  for (let rest = value.replace(/^[\s,]+/, ""); rest !== ""; rest = rest.replace(/^[^,]*,?[\s,]*/, "")) {
    const address = /^\S+/.exec(rest)?.[0] ?? "";
    rest = rest.slice(address.length);
    addresses.push(address.replace(/,+$/, ""));
    if (address.endsWith(",")) rest = `,${rest}`;
  }
  return addresses;
}

function attributeUses(tag: string, name: string, value: string, rel: string): { use: NetworkUse; certain: boolean } | undefined {
  if (name === "srcset" || name === "imagesrcset" || LOADING_ATTRIBUTES[tag]?.includes(name) === true) return { use: "load", certain: true };
  if (tag === "link" && name === "href") {
    const relations = rel.split(/\s+/);
    if (relations.some((item) => DRAWING_LINKS.has(item))) return { use: "load", certain: true };
    // `canonical`, `author` and the like describe the page; nothing fetches them.
    return relations.some((item) => OTHER_LOADING_LINKS.has(item)) ? { use: "load", certain: false } : undefined;
  }
  if (((tag === "a" || tag === "area") && (name === "href" || name === "xlink:href")) || name === "action" || name === "formaction") {
    return { use: "link", certain: false };
  }
  if (READ_ATTRIBUTES.test(name) || (tag === "meta" && name === "content")) return undefined;
  return NETWORK.test(value) || PROTOCOL_RELATIVE.test(value) ? { use: "text", certain: false } : undefined;
}

/**
 * The code a page carries that the frame never runs: its policy allows script files of the package only, so a
 * `<script>` with a body and an `on…` attribute do nothing once installed, and the dev host applies the same policy.
 */
function inlineCodeIn(tag: string, attributes: ReadonlyMap<string, string>): string[] {
  return [...attributes]
    .filter(([name, value]) => /^on[a-z]+$/.test(name) && value !== "")
    .map(([name]) => `<${tag} ${name}="…">`);
}

function inMarkup(markup: string, file: string, inline: InlineCode[]): Found[] {
  const found: Found[] = [];
  const page = /\.html?$/i.test(file);
  let text = markup.replace(/<!--[\s\S]*?-->/g, blank);
  // Script and style bodies are read as code and styles, not as markup.
  text = text.replace(
    /(<(script|style)\b(?:"[^"]*"|'[^']*'|[^"'>])*>)([\s\S]*?)(<\/\2\s*>)/gi,
    (_match, open: string, element: string, body: string, close: string, offset: number) => {
      const firstLine = lineAt(text, offset + open.length);
      if (element.toLowerCase() === "style") found.push(...inCss(body, firstLine));
      else {
        const type = /\stype\s*=\s*["']?([^"'\s>]+)/i.exec(open)?.[1]?.toLowerCase();
        const script = type === undefined || type === "module" || type.endsWith("javascript");
        const code = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        if (page && (script || type === "importmap") && !/\ssrc\s*=/i.test(open) && code.trim() !== "") {
          inline.push({ file, line: lineAt(text, offset), what: type === undefined ? "<script>" : `<script type="${type}">` });
        }
        // What the code names is read for the files it loads; it never runs, so it reaches for nothing.
        if (script) found.push(...inScript(body, file, firstLine).map((item) => ({ ...item, certain: false })));
      }
      return `${open}${blank(body)}${close}`;
    },
  );
  for (const tagMatch of text.matchAll(TAG)) {
    const tag = (tagMatch[1] ?? "").toLowerCase();
    const attributes = new Map<string, string>();
    for (const attribute of (tagMatch[2] ?? "").matchAll(ATTRIBUTE)) {
      attributes.set((attribute[1] ?? "").toLowerCase(), decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? "").trim());
    }
    const line = lineAt(text, tagMatch.index);
    const add = (value: string, use: NetworkUse, certain: boolean): void => {
      found.push({ value, line, use, certain, kind: "url" });
    };
    if (page) for (const what of inlineCodeIn(tag, attributes)) inline.push({ file, line, what });
    const rel = (attributes.get("rel") ?? "").toLowerCase();
    for (const [name, value] of attributes) {
      if (name === "style") {
        found.push(...inCss(value, line));
        continue;
      }
      // Namespace names look like addresses and are never fetched.
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      if (tag === "meta" && name === "content" && attributes.get("http-equiv")?.toLowerCase() === "refresh") {
        const target = /url\s*=\s*['"]?([^'"]+)/i.exec(value)?.[1];
        if (target !== undefined) add(target, "link", false);
        continue;
      }
      const uses = attributeUses(tag, name, value, rel);
      if (uses === undefined) continue;
      // The metadata a drawing tool writes into an SVG names licences and types; nothing fetches them.
      if (uses.use === "text" && (tag.includes(":") || name.startsWith("rdf:"))) continue;
      // A link to another of the package's pages is navigation, not something the frame loads.
      if (uses.use === "link" && !NETWORK.test(value) && !PROTOCOL_RELATIVE.test(value)) continue;
      for (const address of name === "srcset" || name === "imagesrcset" ? srcsetAddresses(value) : [value]) add(address, uses.use, uses.certain);
    }
  }
  return found;
}

/* ------------------------------------------------------------------ JavaScript */

type Node = Record<string, unknown> & { type: string; start: number };

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

/**
 * Visits every node in source order with the node that holds it, under which key, and at which position of a list.
 * A list of work rather than recursion, so a long generated expression cannot exhaust the stack.
 */
function walk(program: Node, visit: (node: Node, parent: Node | undefined, key: string, index: number) => void): void {
  const pending: [Node, Node | undefined, string, number][] = [[program, undefined, "", 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, parent, key, index] = next;
    visit(node, parent, key, index);
    const children: [Node, Node, string, number][] = [];
    for (const [childKey, child] of Object.entries(node)) {
      if (Array.isArray(child)) {
        child.forEach((item, position) => {
          if (isNode(item)) children.push([item, node, childKey, position]);
        });
      } else if (isNode(child)) children.push([child, node, childKey, 0]);
    }
    for (let position = children.length - 1; position >= 0; position -= 1) pending.push(children[position] as [Node, Node, string, number]);
  }
}

/** The name a call or a member is made by: `fetch`, `openExternal` in `api.host.openExternal`. */
function calledName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Identifier") return node["name"] as string;
  if (node.type === "MemberExpression") {
    const property = node["property"] as Node;
    if (node["computed"] !== true) return property["name"] as string;
    return typeof property["value"] === "string" ? property["value"] : undefined;
  }
  if (node.type === "ChainExpression") return calledName(node["expression"]);
  return undefined;
}

const literalText = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Literal" && typeof node["value"] === "string" ? node["value"] : undefined;

/* ---------------------------------------------------- the names in reach */

/**
 * A lexical scope. Minified code gives the same one-letter name to unrelated things, so a name is read only where the
 * language binds it: what is declared nearer hides what is declared further out, whatever either holds.
 */
interface Scope {
  parent: Scope | undefined;
  /** A `const` keeps the value it was declared with; every other binding holds what is only known at run time. */
  names: Map<string, { init: Node; scope: Scope } | null>;
  /** Where a `var` declared here lands. */
  functionScope: Scope;
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BLOCKS = new Set(["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "CatchClause", "SwitchStatement", "StaticBlock", "ClassExpression"]);

function scopeWithin(parent: Scope | undefined, isFunction: boolean): Scope {
  const scope = { parent, names: new Map() } as unknown as Scope;
  scope.functionScope = isFunction || parent === undefined ? scope : parent.functionScope;
  return scope;
}

/** The names a parameter or a declared pattern binds. */
function boundNames(pattern: unknown): string[] {
  const names: string[] = [];
  const pending: unknown[] = [pattern];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isNode(node)) continue;
    if (node.type === "Identifier") names.push(node["name"] as string);
    else if (node.type === "AssignmentPattern") pending.push(node["left"]);
    else if (node.type === "RestElement") pending.push(node["argument"]);
    else if (node.type === "Property") pending.push(node["value"]);
    else if (node.type === "ObjectPattern") pending.push(...(node["properties"] as unknown[]));
    else if (node.type === "ArrayPattern") pending.push(...(node["elements"] as unknown[]));
  }
  return names;
}

/** The scope each node is read in, with every name it declares. `visit` sees each node too, so one pass serves both. */
function scopesOf(program: Node, visit: (node: Node, parent: Node | undefined, key: string, index: number) => void): Map<Node, Scope> {
  const scopes = new Map<Node, Scope>();
  walk(program, (node, parent, key, index) => {
    visit(node, parent, key, index);
    const outer = parent === undefined ? undefined : scopes.get(parent);
    const scope = outer === undefined || FUNCTIONS.has(node.type) || BLOCKS.has(node.type) ? scopeWithin(outer, FUNCTIONS.has(node.type)) : outer;
    scopes.set(node, scope);
    const unknown = (target: Scope, pattern: unknown): void => {
      for (const name of boundNames(pattern)) target.names.set(name, null);
    };
    if (FUNCTIONS.has(node.type)) {
      // A declaration's name belongs to the scope around it; an expression's name only to itself.
      unknown(node.type === "FunctionDeclaration" && outer !== undefined ? outer : scope, node["id"]);
      for (const parameter of node["params"] as Node[]) unknown(scope, parameter);
    } else if (node.type === "ClassDeclaration" || node.type === "ClassExpression") unknown(scope, node["id"]);
    else if (node.type === "CatchClause") unknown(scope, node["param"]);
    else if (/^Import(?:Default|Namespace)?Specifier$/.test(node.type)) unknown(scope, node["local"]);
    else if (node.type === "VariableDeclarator") {
      const kind = parent?.["kind"];
      const target = kind === "var" ? scope.functionScope : scope;
      const id = node["id"] as Node;
      if (kind === "const" && id.type === "Identifier" && isNode(node["init"])) {
        target.names.set(id["name"] as string, { init: node["init"], scope });
      } else unknown(target, id);
    }
  });
  return scopes;
}

function bindingOf(name: string, scope: Scope | undefined): { init: Node; scope: Scope } | null | undefined {
  for (let current = scope; current !== undefined; current = current.parent) {
    const binding = current.names.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** The global of this name, not something the code declared under the same one. */
const isGlobal = (name: string, scope: Scope | undefined): boolean => bindingOf(name, scope) === undefined;

/** `name`, or `window.name`, `self.name`, `globalThis.name`, where neither has been declared over. */
function isGlobalNamed(node: unknown, names: ReadonlySet<string>, scope: Scope | undefined): boolean {
  if (!isNode(node)) return false;
  if (node.type === "ChainExpression") return isGlobalNamed(node["expression"], names, scope);
  if (node.type === "Identifier") return names.has(node["name"] as string) && isGlobal(node["name"] as string, scope);
  if (node.type !== "MemberExpression" || !names.has(calledName(node) ?? "")) return false;
  const object = node["object"] as Node;
  return object.type === "Identifier" && /^(?:window|self|globalThis)$/.test(object["name"] as string) && isGlobal(object["name"] as string, scope);
}

/**
 * The leading text an expression is known to have, and whether that is all of it. Constants are followed to the value
 * declared in their own scope, and only so deep, so a generated file cannot make reading it go on without end.
 */
function constantText(node: Node, scope: Scope | undefined, depth = 0): { text: string; whole: boolean } {
  const literal = literalText(node);
  if (literal !== undefined) return { text: literal, whole: true };
  if (node.type === "Identifier") {
    const binding = depth < 8 ? bindingOf(node["name"] as string, scope) : null;
    return binding ? constantText(binding.init, binding.scope, depth + 1) : { text: "", whole: false };
  }
  if (node.type === "ParenthesizedExpression") return constantText(node["expression"] as Node, scope, depth);
  if (node.type === "BinaryExpression" && node["operator"] === "+") {
    // Down the left side in a loop: `a + b + c + …` nests one level per term.
    const rights: Node[] = [];
    let first = node;
    while (first.type === "BinaryExpression" && first["operator"] === "+") {
      rights.push(first["right"] as Node);
      first = first["left"] as Node;
    }
    let { text, whole } = constantText(first, scope, depth);
    for (let position = rights.length - 1; whole && position >= 0; position -= 1) {
      const right = constantText(rights[position] as Node, scope, depth);
      text += right.text;
      whole = right.whole;
    }
    return { text, whole };
  }
  if (node.type === "TemplateLiteral") {
    const quasis = node["quasis"] as Node[];
    const expressions = node["expressions"] as Node[];
    let text = "";
    for (const [position, quasi] of quasis.entries()) {
      text += (quasi["value"] as { cooked?: string }).cooked ?? "";
      const expression = expressions[position];
      if (expression === undefined) break;
      const value = constantText(expression, scope, depth);
      text += value.text;
      if (!value.whole) return { text, whole: false };
    }
    return { text, whole: true };
  }
  return { text: "", whole: false };
}

/* ---------------------------------------------------- what code does with an address */

/** Properties whose value a person reads: assigned to an element, or given to a component. */
const DISPLAY_PROPERTIES = new Set(["placeholder", "textContent", "innerText", "title", "alt", "ariaLabel", "aria-label", "label", "children"]);
const TEXT_TESTS = new Set(["startsWith", "endsWith", "includes", "indexOf", "replace", "replaceAll", "split"]);
const COMPARISONS = new Set(["===", "==", "!==", "!="]);
const WORKERS = new Set(["Worker", "SharedWorker"]);
const SOCKETS = new Set(["WebSocket", "EventSource"]);

type Use = { use: NetworkUse; certain: boolean } | "ignored";

const certainly = (use: NetworkUse): Use => ({ use, certain: true });
const possibly = (use: NetworkUse): Use => ({ use, certain: false });

interface Place {
  node: Node;
  parent: Node | undefined;
  key: string;
  index: number;
}

/**
 * What the code around an expression does with it: an address it certainly loads or requests, one it may, or one it only
 * writes down. `around` finds the place a `new URL(…)` or `new Request(…)` is itself used.
 */
function usedAs(place: Place, scope: Scope | undefined, around: (node: Node) => Place | undefined): Use {
  const { node, parent, key, index } = place;
  if (parent === undefined) return possibly("text");
  if (key === "source" && (parent.type === "ImportExpression" || parent.type.startsWith("Import") || parent.type.startsWith("Export"))) return certainly("load");
  if (parent.type === "ThrowStatement" || (parent.type === "SwitchCase" && key === "test")) return "ignored";
  if (parent.type === "CallExpression" || parent.type === "NewExpression") {
    if (key !== "arguments") return possibly("text");
    const callee = parent["callee"] as Node;
    const name = calledName(callee);
    const args = parent["arguments"] as Node[];
    // Handed to the host to open, written to the console, or put in an error's message: none of it is fetched here.
    if (name === "openExternal" || /Error$/.test(name ?? "") || (callee.type === "MemberExpression" && calledName(callee["object"]) === "console")) {
      return "ignored";
    }
    if (parent.type === "NewExpression") {
      if (index === 0 && isGlobalNamed(callee, WORKERS, scope)) return certainly("load");
      if (index === 0 && isGlobalNamed(callee, SOCKETS, scope)) return certainly("request");
      // `new URL(address)` and `new Request(address)` are as certain as what they are handed to.
      if (name === "URL" || name === "Request") {
        const holder = around(parent);
        const outer = holder === undefined ? undefined : usedAs(holder, scope, around);
        const requested = outer !== undefined && outer !== "ignored" && outer.certain;
        if (name === "Request" && index === 0) return requested ? certainly("request") : possibly("request");
        const relative = literalText(args[0]);
        if (index === 0) return requested ? certainly("request") : possibly("text");
        // A base only counts when the address beside it is written out and relative: otherwise it may never be used.
        if (requested && relative !== undefined && !NETWORK.test(relative) && !PROTOCOL_RELATIVE.test(relative)) return certainly("request");
        return isMadeUpBase(constantText(node, scope).text) ? "ignored" : possibly("text");
      }
      return possibly("text");
    }
    if (isGlobalNamed(callee, new Set(["importScripts"]), scope)) return certainly("load");
    if (index === 0 && isGlobalNamed(callee, new Set(["fetch"]), scope)) return certainly("request");
    if (index === 0 && name === "sendBeacon") {
      const object = callee.type === "MemberExpression" ? calledName(callee["object"]) : undefined;
      return object === "navigator" && isGlobal("navigator", scope) ? certainly("request") : possibly("request");
    }
    if (index === 0 && name === "fetch") return possibly("request");
    // `XMLHttpRequest.open(method, address)`: the method beside it says which `open` this is.
    if (name === "open" && index === 1 && /^(?:get|post|put|patch|delete|head|options)$/i.test(literalText(args[0]) ?? "")) return certainly("request");
    if (name === "setAttribute" && index === 1) {
      const attribute = literalText(args[0]) ?? "";
      if (/^(?:src|srcset|poster)$/i.test(attribute)) return certainly("load");
      if (/^(?:href|action|xlink:href)$/i.test(attribute)) return possibly("link");
      if (/^(?:placeholder|title|alt|aria-label)$/i.test(attribute)) return "ignored";
    }
    return name !== undefined && TEXT_TESTS.has(name) ? "ignored" : possibly("text");
  }
  if (parent.type === "BinaryExpression" && COMPARISONS.has(parent["operator"] as string)) return "ignored";
  if ((parent.type === "AssignmentExpression" && key === "right") || (parent.type === "Property" && key === "value")) {
    const target = parent.type === "Property" ? parent["key"] : parent["left"];
    const property = calledName(target) ?? literalText(target) ?? "";
    // Set on an element (`image.src = …`) it loads; kept in an object or a variable it may only be data.
    const onAnElement = isNode(target) && parent.type === "AssignmentExpression" && target.type === "MemberExpression";
    if (property === "src" || property === "srcset" || property === "poster") return onAnElement ? certainly("load") : possibly("load");
    if (property === "href" || property === "action") return possibly("link");
    if (DISPLAY_PROPERTIES.has(property)) return "ignored";
  }
  return possibly("text");
}

/** A base a parser borrows and nothing answers: a single label, this machine, or a name reserved for examples. */
function isMadeUpBase(value: string): boolean {
  try {
    const { hostname } = new URL(value);
    return (
      !hostname.includes(".") ||
      hostname === "127.0.0.1" ||
      /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test|localhost)$/.test(hostname)
    );
  } catch {
    return false;
  }
}

/** Where a string goes into the page as markup or as a style sheet, so what it names is loaded. */
function sinkOf({ parent, key, index }: Place): { markup: boolean; style: boolean } {
  let markup = false;
  let style = false;
  if (parent?.type === "AssignmentExpression" && key === "right" && isNode(parent["left"]) && parent["left"].type === "MemberExpression") {
    const property = calledName(parent["left"]) ?? "";
    const object = calledName(parent["left"]["object"]) ?? "";
    markup = property === "innerHTML" || property === "outerHTML";
    style = property === "cssText" || object === "style" || (property === "textContent" && /style|css|sheet/i.test(object));
  } else if (parent?.type === "CallExpression" && key === "arguments") {
    const name = calledName(parent["callee"]) ?? "";
    const object = isNode(parent["callee"]) && parent["callee"].type === "MemberExpression" ? calledName(parent["callee"]["object"]) ?? "" : "";
    markup = (name === "insertAdjacentHTML" && index === 1) || (object === "document" && (name === "write" || name === "writeln"));
    style = name === "insertRule" || name === "replaceSync" || (object === "style" && name === "setProperty" && index === 1);
  }
  return { markup, style: style || markup };
}

/** The name a value is kept under, where a later `openExternal(name)` would take it from. */
function keptAs(parent: Node | undefined, key: string): string | undefined {
  if (parent?.type === "VariableDeclarator" && key === "init") return calledName(parent["id"]);
  if (parent?.type === "Property" && key === "value") return calledName(parent["key"]) ?? literalText(parent["key"]);
  if (parent?.type === "AssignmentExpression" && key === "right") return calledName(parent["left"]);
  return undefined;
}

/**
 * The names a load or a request takes its address from, such as `url` in `fetch(config.url)`, and in turn the names that
 * went into those: through a declaration, an assignment, a property or a parameter of a function the file declares.
 * Names are matched as written, whatever their scope, so this errs toward naming an address.
 */
function requestedNames(program: Node, scopes: Map<Node, Scope>, places: Map<Node, Place>): Set<string> {
  const given = new Map<string, unknown[]>();
  const parameters = new Map<string, unknown[]>();
  const calls: Node[] = [];
  const read: unknown[] = [];
  const give = (target: unknown, value: unknown): void => {
    if (!isNode(target) || !isNode(value)) return;
    if (target.type === "AssignmentPattern") give(target["left"], value);
    else if (target.type === "ObjectPattern") {
      for (const property of target["properties"] as Node[]) if (property.type === "Property") give(property["value"], property["key"]);
    } else {
      const name = calledName(target) ?? literalText(target);
      if (name !== undefined) given.set(name, [...(given.get(name) ?? []), value]);
    }
  };
  const declare = (name: unknown, value: unknown): void => {
    const called = calledName(name);
    if (called !== undefined && isNode(value) && FUNCTIONS.has(value.type)) parameters.set(called, value["params"] as unknown[]);
  };

  walk(program, (node, parent, key, index) => {
    const uses = usedAs({ node, parent, key, index }, scopes.get(node), (inner) => places.get(inner));
    if (uses !== "ignored" && (uses.use === "load" || uses.use === "request")) read.push(node);
    if (node.type === "VariableDeclarator") {
      give(node["id"], node["init"]);
      declare(node["id"], node["init"]);
    } else if (node.type === "AssignmentExpression") {
      give(node["left"], node["right"]);
      declare(node["left"], node["right"]);
    } else if (node.type === "Property" && parent?.type === "ObjectExpression") {
      give(node["key"], node["value"]);
      declare(node["key"], node["value"]);
    } else if (node.type === "FunctionDeclaration") declare(node["id"], node);
    else if (node.type === "CallExpression") calls.push(node);
  });
  for (const call of calls) {
    const params = parameters.get(calledName(call["callee"]) ?? "");
    if (params !== undefined) (call["arguments"] as unknown[]).forEach((argument, position) => give(params[position], argument));
  }

  const names = new Set<string>();
  for (let next = read.pop(); next !== undefined; next = read.pop()) {
    if (!isNode(next)) continue;
    walk(next, (node) => {
      if (node.type !== "Identifier" && node.type !== "MemberExpression") return;
      const name = calledName(node);
      if (name === undefined || names.has(name)) return;
      names.add(name);
      read.push(...(given.get(name) ?? []));
    });
  }
  return names;
}

/** Markup and styles written inside a string: what they would load once the string is put into the page. */
function inText(text: string, line: number, sink: { markup: boolean; style: boolean }): Found[] {
  const found: Found[] = [];
  if (/<[a-z]/i.test(text)) {
    for (const match of text.matchAll(/\s(src|srcset|poster|action|formaction|data|href)\s*=\s*["']?((?:(?:https?|wss?):)?\/\/[^\s"'<>\\]+)/gi)) {
      const attribute = (match[1] ?? "").toLowerCase();
      const link = attribute === "href" || attribute.endsWith("action");
      found.push({ value: match[2] ?? "", line, use: link ? "link" : "load", certain: !link && sink.markup, kind: "url" });
    }
  }
  for (const match of text.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^\s"')\\]+)/gi)) {
    found.push({ value: match[1] ?? "", line, use: "load", certain: sink.style, kind: "url" });
  }
  return found;
}

function parse(file: string, code: string) {
  const asModule = parseSync(file, code, { sourceType: "module" });
  if (asModule.errors.length === 0) return asModule;
  const asScript = parseSync(file, code, { sourceType: "script" });
  return asScript.errors.length === 0 ? asScript : undefined;
}

/** A host that is all written: the whole address is known, or what follows the host is. */
const hostIsWritten = (text: string, whole: boolean): boolean => whole || /^\s*(?:(?:https?|wss?):)?\/\/[^/?#]+[/?#]/i.test(text);

function inScript(code: string, file: string, firstLine: number): Found[] {
  const found: Found[] = [];
  const at = (index: number): number => firstLine + lineAt(code, index) - 1;
  const parsed = parse("widget.js", code);
  if (parsed === undefined) {
    // Code that does not parse cannot run either; its addresses are still named rather than passed over.
    const bare = code.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:\\])\/\/.*$/gm, "$1");
    for (const match of bare.matchAll(/(?:https?|wss?):\/\/[^\s"'`<>)\\]+/gi)) {
      found.push({ value: match[0], line: firstLine + lineAt(bare, match.index) - 1, use: "text", certain: false, kind: "url" });
    }
    return found;
  }
  const program = parsed.program as unknown as Node;
  const places = new Map<Node, Place>();
  const opened = new Set<string>();
  const scopes = scopesOf(program, (node, parent, key, index) => {
    if (node.type === "NewExpression") places.set(node, { node, parent, key, index });
    if (node.type === "CallExpression" && calledName(node["callee"]) === "openExternal") {
      const name = calledName((node["arguments"] as Node[])[0]);
      if (name !== undefined) opened.add(name);
    }
  });
  const requested = opened.size === 0 ? new Set<string>() : requestedNames(program, scopes, places);

  walk(program, (node, parent, key, index) => {
    const scope = scopes.get(node);
    if (node.type === "NewExpression" && calledName(node["callee"]) === "URL") {
      const [first, base] = node["arguments"] as Node[];
      const relative = literalText(first);
      // `new URL("./file", import.meta.url)` names a file beside the module.
      if (relative !== undefined && isNode(base) && calledName(base) === "url" && (base["object"] as Node | undefined)?.type === "MetaProperty") {
        found.push({ value: relative, line: at(node.start), use: "load", certain: true, kind: "url" });
      }
    }
    if ((node.type === "NewExpression" && WORKERS.has(calledName(node["callee"]) ?? "")) || (node.type === "CallExpression" && calledName(node["callee"]) === "importScripts")) {
      for (const argument of node.type === "NewExpression" ? (node["arguments"] as Node[]).slice(0, 1) : (node["arguments"] as Node[])) {
        const value = literalText(argument);
        if (value !== undefined && !NETWORK.test(value) && !PROTOCOL_RELATIVE.test(value)) {
          found.push({ value, line: at(node.start), use: "load", certain: true, kind: "url", againstPage: node.type === "NewExpression" });
        }
      }
    }

    const isText = literalText(node) !== undefined || node.type === "TemplateLiteral" || (node.type === "BinaryExpression" && node["operator"] === "+");
    const isName = node.type === "Identifier" && Boolean(bindingOf(node["name"] as string, scope));
    if (!isText && !isName) return;
    // A concatenation is read once, from its outermost expression.
    if (parent?.type === "BinaryExpression" && parent["operator"] === "+") return;
    const place = { node, parent, key, index };
    const uses = usedAs(place, scope, (inner) => places.get(inner));
    const specifier = key === "source" && uses !== "ignored" && uses.use === "load" && parent !== undefined && parent.type !== "CallExpression";
    // A name is followed only where its value is loaded or requested; its declaration is read on its own.
    if (isName && (uses === "ignored" || (uses.use !== "load" && uses.use !== "request"))) return;
    const { text, whole } = constantText(node, scope);
    if (specifier) {
      if (whole && text !== "") found.push({ value: text, line: at(node.start), use: "load", certain: true, kind: "module" });
      return;
    }
    const reaches = uses !== "ignored" && (uses.use === "load" || uses.use === "request");
    if (!NETWORK.test(text) && !(PROTOCOL_RELATIVE.test(text) && reaches)) {
      found.push(...inText(text, at(node.start), sinkOf(place)));
      return;
    }
    if (uses === "ignored") return;
    if (uses.use === "text") {
      // Left alone only when the host is all that takes it: a name a request also reads says nothing either way.
      const kept = keptAs(parent, key);
      if (kept !== undefined && opened.has(kept) && !requested.has(kept)) return;
      if (isDocumentationText(text)) return;
    }
    found.push({ value: text.trim(), line: at(node.start), use: uses.use, certain: uses.certain && hostIsWritten(text, whole), kind: "url" });
  });
  return found;
}

/** An address code carries without ever fetching it: a namespace, a library's error page, or a parser's dummy base. */
function isDocumentationText(value: string): boolean {
  if (LIBRARY_MESSAGES.some((prefix) => value.startsWith(prefix))) return true;
  try {
    const { hostname } = new URL(value);
    return NAMING_HOSTS.has(hostname) || (!hostname.includes(".") && hostname !== "localhost" && !hostname.startsWith("["));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ the package */

/** Whether the package holds this path, matching each name's case as a node on any system must. */
function holds(root: string, path: string, directory: boolean): boolean {
  let current = root;
  for (const segment of path.split("/").filter((part) => part !== "" && part !== ".")) {
    try {
      if (!readdirSync(current).includes(segment)) return false;
    } catch {
      return false;
    }
    current = `${current}/${segment}`;
  }
  const found = statSync(current, { throwIfNoEntry: false });
  return found !== undefined && (directory ? found.isDirectory() : found.isFile());
}

type Resolved = { network: string } | { path: string; directory: boolean } | { reason: string } | undefined;

function resolveFound(found: Found, from: string): Resolved {
  const value = found.value.trim();
  if (value === "" || value.startsWith("#") || /^(?:data|blob|about|javascript|mailto|tel):/i.test(value)) return undefined;
  if (NETWORK.test(value)) return { network: value };
  if (PROTOCOL_RELATIVE.test(value)) return { network: `https:${value}` };
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return { reason: "a frame cannot load this kind of address" };
  if (value === RUNTIME_PATH) return undefined;
  // A placeholder the widget's code fills in before the address is used.
  if (/\{\{|\$\{|<%/.test(value)) return undefined;
  if (found.kind === "module" && !value.startsWith(".") && !value.startsWith("/")) {
    return { reason: "a frame resolves no package names; import the file by its path, or bundle it" };
  }
  if (value.startsWith("/")) return { reason: "a path from the root does not reach the package once installed; write it relative to the file" };
  let relative = value.replace(/[?#].*$/s, "");
  try {
    relative = decodeURIComponent(relative);
  } catch {
    // Kept as written: a lone `%` is part of the name.
  }
  if (relative === "") return undefined;
  const path = posix.join(posix.dirname(from), relative);
  if (path === ".." || path.startsWith("../")) return { reason: "it points outside the package" };
  return { path, directory: relative.endsWith("/") || relative === "." || relative === ".." };
}

function filesUnder(root: string, directory: string): string[] {
  const files: string[] = [];
  for (const item of readdirSync(`${root}/${directory}`, { withFileTypes: true })) {
    const path = posix.join(directory, item.name);
    if (item.isDirectory() && item.name !== "node_modules") files.push(...filesUnder(root, path));
    else if (item.isFile() && SCANNED.test(item.name)) files.push(path);
  }
  return files;
}

/**
 * Reads each widget's files. What the entry loads, to any depth, must be in the package. Every other file in the entry's
 * folder is read for network addresses only, and none of those is certain: nothing shows it is loaded, so a build input
 * or a test file is no fault. An entry at the package root has no folder of its own, so only what it loads is read.
 */
export function inspectWidgetFiles(root: string, entries: readonly string[]): WidgetFileInspection {
  const missingEntries: string[] = [];
  const brokenReferences: BrokenReference[] = [];
  const network: NetworkAddress[] = [];
  const inlineCode: InlineCode[] = [];
  /** Each loaded file, with the entry page whose address a worker's relative path is read against. */
  const loaded = new Map<string, string>();
  const beside = new Map<string, string>();

  for (const entry of entries) {
    const path = posix.normalize(entry);
    if (!holds(root, path, false)) missingEntries.push(entry);
    else loaded.set(path, path);
    const directory = posix.dirname(path);
    if (directory !== "." && holds(root, directory, true)) {
      for (const file of filesUnder(root, directory)) if (!beside.has(file)) beside.set(file, path);
    }
  }

  const read = (file: string, page: string, isLoaded: boolean): void => {
    const text = readFileSync(`${root}/${file}`, "utf8");
    const inline: InlineCode[] = [];
    const found = /\.(?:html?|svg)$/i.test(file) ? inMarkup(text, file, inline) : /\.css$/i.test(file) ? inCss(text, 1) : inScript(text, file, 1);
    if (isLoaded) inlineCode.push(...inline);
    for (const item of found) {
      const resolved = resolveFound(item, item.againstPage === true ? page : file);
      if (resolved === undefined) continue;
      if ("network" in resolved) {
        let origin: string;
        try {
          origin = new URL(resolved.network).origin;
        } catch {
          continue;
        }
        const certain = item.certain && isLoaded;
        const seen = network.find((other) => other.file === file && other.url === resolved.network && other.use === item.use);
        if (seen === undefined) network.push({ file, line: item.line, url: resolved.network, origin, use: item.use, certain });
        else if (certain && !seen.certain) Object.assign(seen, { certain, line: item.line });
      } else if (!isLoaded) {
        continue;
      } else if ("reason" in resolved) {
        brokenReferences.push({ file, line: item.line, reference: item.value, reason: resolved.reason });
      } else if (!holds(root, resolved.path, resolved.directory)) {
        brokenReferences.push({ file, line: item.line, reference: item.value, reason: "the package has no such file" });
      } else if (!resolved.directory && SCANNED.test(resolved.path) && !loaded.has(resolved.path)) {
        loaded.set(resolved.path, page);
      }
    }
  };

  // A Map visits what is added while it is walked, so this follows references to any depth, each file once.
  for (const [file, page] of loaded) read(file, page, true);
  for (const [file, page] of beside) if (!loaded.has(file)) read(file, page, false);
  return { missingEntries, brokenReferences, network, inlineCode };
}
