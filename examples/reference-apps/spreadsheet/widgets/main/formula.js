/*
 * Formulas: a closed set, read by a parser and evaluated by walking what it built.
 *
 * Arithmetic (`+ - * / ^`, unary minus, parentheses), cell references (`B2`, `$B$2`), references to another sheet
 * (`Prices!B2`, `'My prices'!B2:B9`), ranges as function arguments (`B2:D9`) and six functions: SUM, AVERAGE, MIN, MAX,
 * COUNT, ROUND. Nothing else is recognised, and the text of a formula is
 * never handed to the JavaScript engine: no `eval`, no `Function`, no string-to-code path of any kind. A file someone
 * sent can hold formulas, and the most one can do here is compute a number or an error.
 *
 * Errors are values, as in other spreadsheets, and pass through whatever uses them:
 * `#DIV/0!` dividing by zero, `#VALUE!` arithmetic on text, `#REF!` a cell outside the sheet, `#NAME?` an unknown
 * function, `#PARSE!` a formula that cannot be read, `#NUM!` a result too large to hold, `#CIRC!` a cell that depends on
 * itself, and `#LIMIT!` a sheet whose formulas reach more cells than the widget will walk.
 */

import { MAX_COLUMNS, MAX_ROWS, cellName, classifyInput, columnIndex } from "./sheet.js";

export const ERRORS = Object.freeze({
  div0: "#DIV/0!",
  value: "#VALUE!",
  ref: "#REF!",
  name: "#NAME?",
  parse: "#PARSE!",
  num: "#NUM!",
  circ: "#CIRC!",
  limit: "#LIMIT!",
});

export const FUNCTIONS = Object.freeze(["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "ROUND"]);

/** A sheet named before a reference: a bare word, or anything in quotes (a quote inside is written twice). */
const SHEET_PREFIX = /^(?:'((?:[^']|''){1,40})'|([\p{L}_][\p{L}\p{N}_]{0,39}))!/u;

const MAX_FORMULA_CHARS = 1_000;
const MAX_DEPTH = 64;
const MAX_ARGUMENTS = 64;
/**
 * Formula-to-formula links looked at while finding which formulas depend on which. A formula whose links do not fit in
 * what is left is `#LIMIT!` on its own; the rest of the sheet is still evaluated.
 */
const DEPENDENCY_BUDGET = 2_000_000;
/** Cells read while evaluating every formula once. */
const EVALUATION_BUDGET = 5_000_000;

export function errorValue(code) {
  return { error: code };
}

export function isError(value) {
  return typeof value === "object" && value !== null && typeof value.error === "string";
}

/* ------------------------------------------------------------------ reading */

function tokenize(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      index += 1;
      continue;
    }
    const rest = source.slice(index);
    const qualified = SHEET_PREFIX.exec(rest);
    if (qualified !== null) {
      // A sheet name is only ever read before a cell reference.
      const after = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?![A-Za-z0-9_(])/u.exec(rest.slice(qualified[0].length));
      if (after === null) return undefined;
      const sheet = qualified[1] === undefined ? qualified[2] : qualified[1].replaceAll("''", "'");
      tokens.push({ type: "ref", sheet, column: columnIndex(after[1] ?? ""), row: Number(after[2]) - 1 });
      index += qualified[0].length + after[0].length;
      continue;
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/u.exec(rest);
    if (number !== null) {
      tokens.push({ type: "number", value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const reference = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?![A-Za-z0-9_(])/u.exec(rest);
    if (reference !== null) {
      tokens.push({ type: "ref", column: columnIndex(reference[1] ?? ""), row: Number(reference[2]) - 1 });
      index += reference[0].length;
      continue;
    }
    const name = /^[A-Za-z][A-Za-z0-9_.]{0,31}/u.exec(rest);
    if (name !== null) {
      tokens.push({ type: "name", value: name[0].toUpperCase() });
      index += name[0].length;
      continue;
    }
    if ("+-*/^(),:".includes(char)) {
      tokens.push({ type: char });
      index += 1;
      continue;
    }
    return undefined;
  }
  tokens.push({ type: "end" });
  return tokens;
}

function failure() {
  return { type: "error", code: ERRORS.parse };
}

/**
 * The tree for a formula's text (without its leading `=`), or a node that evaluates to `#PARSE!`.
 */
export function parseFormula(source) {
  if (typeof source !== "string" || source.length === 0 || source.length > MAX_FORMULA_CHARS) return failure();
  const tokens = tokenize(source);
  if (tokens === undefined) return failure();
  let position = 0;
  let depth = 0;
  const peek = () => tokens[position] ?? { type: "end" };
  const take = () => tokens[position++] ?? { type: "end" };
  const fail = () => {
    throw new SyntaxError("formula");
  };
  const deeper = () => {
    depth += 1;
    if (depth > MAX_DEPTH) fail();
  };

  const reference = (token) =>
    token.row >= MAX_ROWS || token.column < 0 || token.column >= MAX_COLUMNS || token.row < 0
      ? { type: "error", code: ERRORS.ref }
      : { type: "ref", row: token.row, column: token.column, ...(token.sheet === undefined ? {} : { sheet: token.sheet }) };

  const primary = () => {
    const token = take();
    switch (token.type) {
      case "number":
        return { type: "number", value: token.value };
      case "ref": {
        if (peek().type !== ":") return reference(token);
        take();
        const end = take();
        // `Prices!A1:B2` names the sheet once; a second sheet in the same range is not a range.
        if (end.type !== "ref" || (end.sheet !== undefined && end.sheet !== token.sheet)) fail();
        const a = reference(token);
        const b = reference(end);
        if (a.type === "error" || b.type === "error") return { type: "error", code: ERRORS.ref };
        return {
          type: "range",
          top: Math.min(a.row, b.row),
          left: Math.min(a.column, b.column),
          bottom: Math.max(a.row, b.row),
          right: Math.max(a.column, b.column),
          ...(a.sheet === undefined ? {} : { sheet: a.sheet }),
        };
      }
      case "name": {
        if (take().type !== "(") fail();
        const args = [];
        if (peek().type === ")") fail();
        for (;;) {
          args.push(expression());
          if (args.length > MAX_ARGUMENTS) fail();
          const next = take();
          if (next.type === ")") break;
          if (next.type !== ",") fail();
        }
        return { type: "call", name: token.value, args };
      }
      case "(": {
        const inner = expression();
        if (take().type !== ")") fail();
        return { type: "group", inner };
      }
      default:
        return fail();
    }
  };

  const unary = () => {
    const token = peek();
    if (token.type === "-" || token.type === "+") {
      take();
      deeper();
      const operand = unary();
      depth -= 1;
      return token.type === "-" ? { type: "negate", operand } : { type: "plus", operand };
    }
    return primary();
  };

  const binary = (next, operators) => () => {
    deeper();
    let left = next();
    while (operators.includes(peek().type)) {
      const operator = take().type;
      left = { type: "binary", operator, left, right: next() };
    }
    depth -= 1;
    return left;
  };

  const power = binary(unary, ["^"]);
  const term = binary(power, ["*", "/"]);
  const expression = binary(term, ["+", "-"]);

  try {
    const tree = expression();
    if (peek().type !== "end") return failure();
    return tree;
  } catch {
    return failure();
  }
}

/** The cells and ranges a tree reads, for ordering the evaluation. */
export function references(tree) {
  const cells = [];
  const ranges = [];
  const visit = (node) => {
    switch (node.type) {
      case "ref":
        cells.push(node);
        break;
      case "range":
        ranges.push(node);
        break;
      case "negate":
      case "plus":
        visit(node.operand);
        break;
      case "group":
        visit(node.inner);
        break;
      case "binary":
        visit(node.left);
        visit(node.right);
        break;
      case "call":
        for (const arg of node.args) visit(arg);
        break;
      default:
        break;
    }
  };
  visit(tree);
  return { cells, ranges };
}

/* --------------------------------------------------------------- evaluating */

/**
 * Evaluate one tree. `read(row, column, sheet)` gives a cell's value: a number, text, `null` when empty, or an error;
 * `sheet` is the name the formula wrote, or undefined for its own. `walkRange(range, visit)` visits the non-empty cells of a range and returns false when the budget ran out.
 */
function evaluateTree(tree, read, walkRange) {
  const arithmetic = (value) => {
    if (isError(value)) return value;
    if (value === null) return 0;
    if (typeof value === "number") return value;
    return errorValue(ERRORS.value);
  };
  const finite = (value) => (Number.isFinite(value) ? value : errorValue(ERRORS.num));

  const round = (args) => {
    if (args.length !== 2 || args[0].type === "range" || args[1].type === "range") return errorValue(ERRORS.value);
    const value = arithmetic(evaluate(args[0]));
    if (isError(value)) return value;
    const digits = arithmetic(evaluate(args[1]));
    if (isError(digits)) return digits;
    if (!Number.isInteger(digits) || Math.abs(digits) > 12) return errorValue(ERRORS.num);
    // Half away from zero, as other spreadsheets round; the nudge keeps 1.005 from reading as 1.00499999999999.
    const factor = 10 ** digits;
    const scaled = Math.abs(value) * factor;
    return finite((Math.sign(value) * Math.round(scaled * (1 + Number.EPSILON))) / factor);
  };

  const call = (node) => {
    if (!FUNCTIONS.includes(node.name)) return errorValue(ERRORS.name);
    if (node.name === "ROUND") return round(node.args);
    const numbers = [];
    let firstError;
    const counting = node.name === "COUNT";
    const take = (value, fromCell) => {
      if (isError(value)) {
        if (firstError === undefined) firstError = value;
        return;
      }
      if (typeof value === "number") numbers.push(value);
      else if (value === null && !fromCell) numbers.push(0);
      else if (typeof value === "string" && !fromCell && !counting) firstError ??= errorValue(ERRORS.value);
    };
    for (const arg of node.args) {
      if (arg.type === "range") {
        const complete = walkRange(arg, (value) => take(value, true));
        if (!complete) return errorValue(ERRORS.limit);
      } else if (arg.type === "ref") {
        take(read(arg.row, arg.column, arg.sheet), true);
      } else {
        take(evaluate(arg), false);
      }
    }
    if (counting) return numbers.length;
    if (firstError !== undefined) return firstError;
    switch (node.name) {
      case "SUM":
        return finite(numbers.reduce((sum, value) => sum + value, 0));
      case "AVERAGE":
        return numbers.length === 0 ? errorValue(ERRORS.div0) : finite(numbers.reduce((sum, value) => sum + value, 0) / numbers.length);
      case "MIN":
        return numbers.length === 0 ? 0 : numbers.reduce((least, value) => Math.min(least, value));
      case "MAX":
        return numbers.length === 0 ? 0 : numbers.reduce((most, value) => Math.max(most, value));
      default:
        return errorValue(ERRORS.name);
    }
  };

  const evaluate = (node) => {
    switch (node.type) {
      case "number":
        return node.value;
      case "error":
        return errorValue(node.code);
      case "ref": {
        const value = read(node.row, node.column, node.sheet);
        return value === null ? 0 : value;
      }
      case "range":
        // A range is a list of cells; only a function can take one.
        return errorValue(ERRORS.value);
      case "group":
        return evaluate(node.inner);
      case "plus":
        return arithmetic(evaluate(node.operand));
      case "negate": {
        const value = arithmetic(evaluate(node.operand));
        return isError(value) ? value : -value;
      }
      case "binary": {
        const left = arithmetic(evaluate(node.left));
        if (isError(left)) return left;
        const right = arithmetic(evaluate(node.right));
        if (isError(right)) return right;
        switch (node.operator) {
          case "+":
            return finite(left + right);
          case "-":
            return finite(left - right);
          case "*":
            return finite(left * right);
          case "/":
            return right === 0 ? errorValue(ERRORS.div0) : finite(left / right);
          case "^":
            return finite(left ** right);
          default:
            return errorValue(ERRORS.parse);
        }
      }
      case "call":
        return call(node);
      default:
        return errorValue(ERRORS.parse);
    }
  };

  return evaluate(tree);
}

/**
 * One formula against a fixed lookup, for tests and for previews.
 *
 * @param {string} source
 * @param {(row: number, column: number) => unknown} [lookup]
 */
export function evaluateFormula(source, lookup = () => null) {
  const tree = parseFormula(source);
  const walk = (range, visit) => {
    for (let row = range.top; row <= range.bottom; row += 1) {
      for (let column = range.left; column <= range.right; column += 1) {
        const value = lookup(row, column);
        if (value !== null) visit(value);
      }
    }
    return true;
  };
  return evaluateTree(tree, lookup, walk);
}

/* --------------------------------------------------------------- the sheet */

/** Cells a sheet can name, so a cell's key also says which sheet it is on. */
const SHEET_SPAN = MAX_ROWS * MAX_COLUMNS;
const keyOf = (sheet, row, column) => sheet * SHEET_SPAN + row * MAX_COLUMNS + column;

/** One sheet's values with its formulas evaluated; `get(row, column)` reads a cell. See `evaluateWorkbook`. */
export function evaluateSheet(sheet, parsed = new Map()) {
  const result = evaluateWorkbook([{ name: "", sheet }], parsed);
  return { ...result, get: (row, column) => result.get(0, row, column) };
}

/**
 * Every cell's value across the sheets, with the formulas evaluated in dependency order.
 *
 * `sheets` is a list of `{ name, sheet }`; a formula names another sheet by its name, in any case, and a name no sheet has
 * is `#REF!`. The order comes from the formulas' references, not from recursion, so a long chain (`A2=A1+1`, `A3=A2+1`,
 * …) cannot exhaust the call stack. Cells left over once everything else is ordered sit on or behind a cycle; the cycles
 * themselves are found as strongly connected components and reported by cell name, and every cell that reads one shows
 * `#CIRC!`.
 *
 * `parsed` is a cache of trees by formula text from the previous pass; the result's `parsed` holds only the formulas on
 * the sheets now, so the cache never outgrows them.
 */
export function evaluateWorkbook(sheets, parsed = new Map()) {
  const byName = new Map(sheets.map((entry, index) => [entry.name.toLocaleLowerCase("vi"), index]));
  const sheetOf = (own, name) => (name === undefined ? own : byName.get(name.toLocaleLowerCase("vi")));
  const inputs = new Map();
  const formulas = new Map();
  const nextParsed = new Map();
  sheets.forEach(({ sheet }, index) => {
    sheet.forEach((row, column, raw) => {
      const input = classifyInput(raw);
      const key = keyOf(index, row, column);
      if (input.kind === "formula") {
        let tree = nextParsed.get(input.source) ?? parsed.get(input.source);
        if (tree === undefined) tree = parseFormula(input.source);
        nextParsed.set(input.source, tree);
        formulas.set(key, { tree, deps: new Set(), sheet: index });
      } else if (input.kind !== "empty") {
        inputs.set(key, input.value);
      }
    });
  });

  const sizes = sheets.map(({ sheet }) => sheet.used());
  const values = new Map();
  const result = { values, cycles: [], limited: false, errors: 0, parsed: nextParsed };
  const read = (sheet, row, column) => {
    const size = sizes[sheet];
    if (size === undefined || row >= size.rows || column >= size.columns) return null;
    const key = keyOf(sheet, row, column);
    if (formulas.has(key)) return values.get(key) ?? null;
    return inputs.has(key) ? inputs.get(key) : null;
  };

  let evaluationSpent = 0;
  const walkRange = (sheet, range, visit) => {
    const size = sizes[sheet];
    const bottom = Math.min(range.bottom, size.rows - 1);
    const right = Math.min(range.right, size.columns - 1);
    for (let row = range.top; row <= bottom; row += 1) {
      for (let column = range.left; column <= right; column += 1) {
        evaluationSpent += 1;
        if (evaluationSpent > EVALUATION_BUDGET) return false;
        const value = read(sheet, row, column);
        if (value !== null) visit(value);
      }
    }
    return true;
  };

  // The rows that hold a formula, by sheet and column, in order: a range finds the formulas inside it by searching these,
  // so a range over plain numbers costs nothing however large it is.
  const formulaKeys = [...formulas.keys()];
  const formulaRows = new Map();
  for (const key of formulaKeys) {
    const column = key % MAX_COLUMNS;
    const list = formulaRows.get(`${String(formulas.get(key).sheet)}:${String(column)}`);
    const row = Math.floor((key % SHEET_SPAN) / MAX_COLUMNS);
    if (list === undefined) formulaRows.set(`${String(formulas.get(key).sheet)}:${String(column)}`, [row]);
    else list.push(row);
  }
  for (const list of formulaRows.values()) list.sort((a, b) => a - b);
  const firstAtOrBelow = (list, top) => {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((list[middle] ?? 0) < top) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  // Which formulas each formula reads, directly or through a range. A formula whose links run past the budget is
  // `#LIMIT!` by itself, and only the formulas that read it see that error.
  const limitedKeys = new Set();
  let dependencySpent = 0;
  for (const [key, formula] of formulas) {
    const { cells, ranges } = references(formula.tree);
    for (const cell of cells) {
      const sheet = sheetOf(formula.sheet, cell.sheet);
      if (sheet === undefined) continue;
      const target = keyOf(sheet, cell.row, cell.column);
      if (formulas.has(target)) formula.deps.add(target);
    }
    let fits = true;
    for (const range of ranges) {
      const sheet = sheetOf(formula.sheet, range.sheet);
      if (sheet === undefined) continue;
      const bottom = Math.min(range.bottom, sizes[sheet].rows - 1);
      const right = Math.min(range.right, sizes[sheet].columns - 1);
      for (let column = range.left; fits && column <= right; column += 1) {
        dependencySpent += 1;
        const list = formulaRows.get(`${String(sheet)}:${String(column)}`) ?? [];
        for (let index = firstAtOrBelow(list, range.top); index < list.length; index += 1) {
          const row = list[index] ?? 0;
          if (row > bottom) break;
          dependencySpent += 1;
          if (dependencySpent > DEPENDENCY_BUDGET) {
            fits = false;
            break;
          }
          formula.deps.add(keyOf(sheet, row, column));
        }
        if (dependencySpent > DEPENDENCY_BUDGET) fits = false;
      }
      if (!fits) break;
    }
    if (!fits) {
      formula.deps.clear();
      limitedKeys.add(key);
    }
  }
  result.limited = limitedKeys.size > 0;

  // Kahn's ordering: a formula is evaluated once every formula it reads has been.
  const waiting = new Map();
  const dependents = new Map();
  for (const [key, formula] of formulas) {
    waiting.set(key, formula.deps.size);
    for (const dep of formula.deps) {
      const list = dependents.get(dep);
      if (list === undefined) dependents.set(dep, [key]);
      else list.push(key);
    }
  }
  const done = new Set();
  const queue = [];
  let head = 0;
  for (const [key, count] of waiting) if (count === 0 && !limitedKeys.has(key)) queue.push(key);

  const settle = (key) => {
    done.add(key);
    for (const next of dependents.get(key) ?? []) {
      if (done.has(next)) continue;
      const count = (waiting.get(next) ?? 0) - 1;
      waiting.set(next, count);
      if (count === 0) queue.push(next);
    }
  };
  const drain = () => {
    while (head < queue.length) {
      const key = queue[head];
      head += 1;
      if (key === undefined || done.has(key)) continue;
      const formula = formulas.get(key);
      const own = formula.sheet;
      // Past the budget a range reads as `#LIMIT!` (see `walkRange`); a formula that reads no range is still worked out.
      const value = evaluateTree(
        formula.tree,
        (row, column, name) => {
          const sheet = sheetOf(own, name);
          return sheet === undefined ? errorValue(ERRORS.ref) : read(sheet, row, column);
        },
        (range, visit) => {
          const sheet = sheetOf(own, range.sheet);
          if (sheet !== undefined) return walkRange(sheet, range, visit);
          visit(errorValue(ERRORS.ref));
          return true;
        },
      );
      values.set(key, value);
      if (isError(value) && value.error === ERRORS.limit) result.limited = true;
      settle(key);
    }
  };
  for (const key of limitedKeys) {
    values.set(key, errorValue(ERRORS.limit));
    settle(key);
  }
  drain();

  if (done.size < formulas.size) {
    const leftover = formulaKeys.filter((key) => !done.has(key));
    const members = cycleMembers(leftover, (key) => [...(formulas.get(key)?.deps ?? [])].filter((dep) => !done.has(dep)));
    const nameOfKey = (key) => {
      const sheet = Math.floor(key / SHEET_SPAN);
      const inside = key - sheet * SHEET_SPAN;
      const name = cellName(Math.floor(inside / MAX_COLUMNS), inside % MAX_COLUMNS);
      return sheet === 0 ? name : `${sheets[sheet].name}!${name}`;
    };
    result.cycles = [...members].sort((a, b) => a - b).map(nameOfKey);
    for (const key of members) values.set(key, errorValue(ERRORS.circ));
    for (const key of members) settle(key);
    drain();
    // Anything still waiting reads a cycle through a path the pass above could not order; it is part of the same fault.
    for (const key of formulaKeys) if (!done.has(key)) values.set(key, errorValue(ERRORS.circ));
  }

  result.errors = [...values.values()].filter(isError).length;
  return finish(result, inputs);
}

function finish(result, inputs) {
  for (const [key, value] of inputs) result.values.set(key, value);
  return {
    ...result,
    get: (sheet, row, column) => {
      const value = result.values.get(keyOf(sheet, row, column));
      return value === undefined ? null : value;
    },
  };
}

/**
 * The cells that sit on a cycle: members of a strongly connected component of more than one cell, or a cell that reads
 * itself. Tarjan's algorithm, written with an explicit stack so a long chain cannot overflow the call stack.
 */
function cycleMembers(nodes, edgesOf) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const members = new Set();
  let counter = 0;

  for (const start of nodes) {
    if (index.has(start)) continue;
    const work = [{ node: start, edges: edgesOf(start), next: 0 }];
    index.set(start, counter);
    low.set(start, counter);
    counter += 1;
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (frame === undefined) break;
      if (frame.next < frame.edges.length) {
        const target = frame.edges[frame.next];
        frame.next += 1;
        if (target === undefined) continue;
        if (!index.has(target)) {
          index.set(target, counter);
          low.set(target, counter);
          counter += 1;
          stack.push(target);
          onStack.add(target);
          work.push({ node: target, edges: edgesOf(target), next: 0 });
        } else if (onStack.has(target)) {
          low.set(frame.node, Math.min(low.get(frame.node) ?? 0, index.get(target) ?? 0));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) low.set(parent.node, Math.min(low.get(parent.node) ?? 0, low.get(frame.node) ?? 0));
      if (low.get(frame.node) === index.get(frame.node)) {
        const component = [];
        for (;;) {
          const member = stack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          component.push(member);
          if (member === frame.node) break;
        }
        const selfLoop = component.length === 1 && frame.edges.includes(frame.node);
        if (component.length > 1 || selfLoop) for (const member of component) members.add(member);
      }
    }
  }
  return members;
}
