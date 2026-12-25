export type CompOp = "=" | "<" | ">" | "<=" | ">=";
export type RerollCondition = { op: CompOp; value: number };
export type CritCondition = { op: CompOp; value: number };
export type ExplodeMode = "normal" | "compound" | "penetrating";

export type MatchSpec = {
  /** "show": visual highlight only, total unchanged. "tally": total = number of matched groups (mt). */
  kind: "show" | "tally";
  /** Minimum number of dice with the same face value required to count as a match. Default 2. */
  minMatches: number;
  /** Optional condition the matched value must satisfy (e.g. mt3>4). */
  targetCondition?: { op: CompOp; value: number };
};

export type DiceTerm =
  | { type: "standard"; count: number; sides: number; computedCount?: DiceNode; computedSides?: DiceNode; keep?: { mode: "h" | "l"; count: number }; reroll?: { conditions: RerollCondition[]; once: boolean }; critSuccess?: CritCondition[]; critFail?: CritCondition[]; explode?: { mode: ExplodeMode; condition?: RerollCondition }; successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number }; failureThreshold?: { op: CompOp; value: number }; sort?: "asc" | "desc"; matches?: MatchSpec }
  | { type: "fate"; count: number; computedCount?: DiceNode }
  | { type: "pool"; count: number; faces: number[] }
  | { type: "table"; count: number; entries: string[] }
  | { type: "constant"; value: number };

export type Operator = "+" | "-" | "*" | "/" | "%" | "**";
export type MathFn = "floor" | "round" | "ceil" | "abs";

export type DiceNode =
  | { type: "term"; term: DiceTerm; inlineLabel?: string }
  | { type: "binary"; op: Operator; left: DiceNode; right: DiceNode }
  | { type: "fn"; fn: MathFn; arg: DiceNode }
  | { type: "negate"; arg: DiceNode }
  | { type: "group"; members: DiceNode[]; keep?: { mode: "h" | "l"; count: number }; drop?: { mode: "h" | "l"; count: number }; successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number }; failureThreshold?: { op: CompOp; value: number } };

export interface DiceExpression {
  root: DiceNode;
  /** Expression-level success threshold: compare the total to this value using `op`. */
  successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number };
}

export interface TermResult {
  rolls: (number | string)[];
  kept: (number | string)[];
  total: number;
  label: string;
  inlineLabel?: string;
  /** Lowest possible face value; null for constants/tables (no highlighting). */
  minFace: number | null;
  /** Highest possible face value; null for constants/tables (no highlighting). */
  maxFace: number | null;
  /** For rerolled dice, the original value before rerolling, parallel to rolls[]. */
  rerolledFrom?: (number | undefined)[];
  /** Per-roll crit status parallel to rolls[]. Defined only when cs/cf conditions exist. */
  critStatus?: ("success" | "fail" | null)[];
  /** True if any kept die satisfied a critSuccess condition. */
  anyCritSuccess?: boolean;
  /** True if any kept die satisfied a critFail condition. */
  anyCritFail?: boolean;
  /** Operator connecting this term to the previous one in the expression (e.g. "/" for a divisor). */
  operatorPrefix?: Operator;
  /**
   * For exploding dice: the roll chain for each die in rolls[], parallel to rolls[].
   * Each entry is an array of individual rolls that were summed to produce rolls[i],
   * or undefined if that die did not explode. Present only when term.explode is set.
   */
  explosionChains?: (number[] | undefined)[];
  /** When set, total is the count of kept dice meeting the threshold. */
  successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number };
  /** Which rolls met the success threshold. Parallel to rolls[]. */
  successMet?: boolean[];
  /** Raw count of successes before subtracting failures. Only set when failureThreshold is also present. */
  successCount?: number;
  /** Failure threshold (subtracts matching dice from successThreshold count). */
  failureThreshold?: { op: CompOp; value: number };
  /** Which rolls met the failure threshold. Parallel to rolls[]. */
  failureMet?: boolean[];
  /** Count of kept dice meeting the failure threshold. */
  failureCount?: number;
  /** Match spec copied from the term (when m/mt was used). */
  matches?: MatchSpec;
  /** Distinct kept face values that satisfied the match spec, sorted ascending. */
  matchedValues?: number[];
  /** Number of matched groups (== matchedValues.length). For mt this is also the term total. */
  matchCount?: number;
}

export interface GroupMember {
  terms: TermResult[];
  total: number;
  kept: boolean;
}

export interface GroupResult {
  /**
   * "individual": no-comma syntax - keep picks from individual dice values across one expression.
   * "sum": comma syntax - keep picks from per-member sums.
   */
  keepMode: "individual" | "sum";
  keep?: { mode: "h" | "l"; count: number };
  drop?: { mode: "h" | "l"; count: number };
  /** When set, total is the count of dice/members meeting this threshold rather than a sum. */
  successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number };
  successCount?: number;
  /** Failure threshold (subtracts matching dice/members from successCount). */
  failureThreshold?: { op: CompOp; value: number };
  failureCount?: number;
  members: GroupMember[];
  /** individual mode only: the actual selected dice values after keeping */
  keptValues?: number[];
  total: number;
}

export interface RollResult {
  terms: TermResult[];
  groups?: GroupResult[];
  total: number;
  /** Maximum possible total for this expression; null for table-only rolls or complex expressions. */
  maxTotal: number | null;
  /** Minimum possible total for this expression; null for table-only rolls or complex expressions. */
  minTotal: number | null;
  /** Overall roll label, e.g. "Roll for Initiative". */
  label?: string;
  /** Rounding annotations from floor/ceil/round in the expression (e.g. "rounded down: 4.5 → 4"). */
  annotations?: string[];
  /** Expression-level success threshold (e.g. from "1d20+13>21"). total is the raw sum; successCount is 0 or 1. */
  successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number };
  successCount?: number;
}

// --- Tokenizer ---

type Token =
  | { kind: "atom"; value: string }
  | { kind: "op"; value: Operator }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "lbrace" }
  | { kind: "rbrace" }
  | { kind: "comma" }
  | { kind: "cmp"; value: "<" | ">" | "<=" | ">=" };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === " " || ch === "\t") { i++; continue; }
    if (ch === "(") { tokens.push({ kind: "lparen" }); i++; continue; }
    if (ch === ")") { tokens.push({ kind: "rparen" }); i++; continue; }
    if (ch === "{") { tokens.push({ kind: "lbrace" }); i++; continue; }
    if (ch === "}") { tokens.push({ kind: "rbrace" }); i++; continue; }
    if (ch === ",") { tokens.push({ kind: "comma" }); i++; continue; }
    if (ch === "+") { tokens.push({ kind: "op", value: "+" }); i++; continue; }
    if (ch === "-") { tokens.push({ kind: "op", value: "-" }); i++; continue; }
    if (ch === "%") { tokens.push({ kind: "op", value: "%" }); i++; continue; }
    if (ch === "/") { tokens.push({ kind: "op", value: "/" }); i++; continue; }
    if (ch === "*") {
      if (input[i + 1] === "*") { tokens.push({ kind: "op", value: "**" }); i += 2; }
      else { tokens.push({ kind: "op", value: "*" }); i++; }
      continue;
    }
    // < and > are only part of an atom when the atom already contains a 'd' (dice notation).
    // Standalone < and > (and <= >= ≤ ≥) become cmp tokens for expression-level / group success thresholds.
    if (ch === "<" || ch === ">" || ch === "≤" || ch === "≥") {
      if (ch === "≤") { tokens.push({ kind: "cmp", value: "<=" }); i++; }
      else if (ch === "≥") { tokens.push({ kind: "cmp", value: ">=" }); i++; }
      else if (i + 1 < input.length && input[i + 1] === "=") { tokens.push({ kind: "cmp", value: (ch + "=") as "<=" | ">=" }); i += 2; }
      else { tokens.push({ kind: "cmp", value: ch as "<" | ">" }); i++; }
      continue;
    }
    if (/[a-zA-Z0-9.!]/.test(ch)) {
      let atom = "";
      while (i < input.length) {
        const c = input[i];
        if (/[a-zA-Z0-9.!]/.test(c)) { atom += c; i++; }
        // Allow < > <= >= ≤ ≥ within the atom only after a 'd' has appeared (e.g. r>3, cs<=5, !>=4)
        else if ((c === "<" || c === ">" || c === "≤" || c === "≥") && /d/i.test(atom)) {
          if (c === "≤") { atom += "<="; i++; }
          else if (c === "≥") { atom += ">="; i++; }
          else { atom += c; i++; if (i < input.length && input[i] === "=") { atom += "="; i++; } }
        }
        // Absorb a balanced (...) group into the atom when it directly follows the
        // 'd' of a dice prefix - this is computed-sides notation, e.g. 2d(3+3).
        // Restricted to atoms matching `\d*d$` so function names like `round` (also
        // ending in d) and other letter-prefixed atoms are not affected.
        else if (c === "(" && /^\d*d$/i.test(atom)) {
          let depth = 0;
          while (i < input.length) {
            if (input[i] === "(") depth++;
            else if (input[i] === ")") depth--;
            atom += input[i++];
            if (depth === 0) break;
          }
        }
        else break;
      }
      // Consume bracket groups: pool/table dice (1d[fire,ice]) and inline labels (2d6[Fire])
      while (i < input.length && input[i] === "[") {
        let depth = 0;
        while (i < input.length) {
          if (input[i] === "[") depth++;
          else if (input[i] === "]") depth--;
          atom += input[i++];
          if (depth === 0) break;
        }
      }
      tokens.push({ kind: "atom", value: atom });
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in dice expression`);
  }
  return tokens;
}

// --- Parser ---

/**
 * Split notation into formula and optional overall label.
 *
 * Explicit separator: `1d20+5 \ +5 for initiative`
 * Implicit:          `1d20+5 Roll for Initiative`
 *   - first top-level space where the following text doesn't look like a
 *     formula continuation (operator, digit, parenthesis, or function name).
 */
export function splitFormulaLabel(notation: string): { formula: string; label?: string } {
  const bsIdx = notation.indexOf("\\");
  if (bsIdx !== -1) {
    return {
      formula: notation.slice(0, bsIdx).trim(),
      label: notation.slice(bsIdx + 1).trim() || undefined,
    };
  }

  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < notation.length; i++) {
    const ch = notation[i];
    if (ch === "[") { bracketDepth++; continue; }
    if (ch === "]") { bracketDepth--; continue; }
    if (ch === "{") { braceDepth++; continue; }
    if (ch === "}") { braceDepth--; continue; }
    if (bracketDepth > 0 || braceDepth > 0 || ch !== " ") continue;

    const after = notation.slice(i).trimStart();
    if (!after) break;
    if (
      /^[+\-*\/%(\d{]/.test(after) ||
      /^d(\d|[fF]|\[)/i.test(after) ||
      /^(floor|round|ceil|abs)\s*\(/i.test(after)
    ) {
      i = notation.length - after.length - 1; // past the rest of these spaces
      continue;
    }

    return { formula: notation.slice(0, i).trim(), label: after };
  }

  return { formula: notation.trim() };
}

/**
 * Extract a trailing `[inline label]` from a token, but only when the
 * character before `[` is NOT `d`/`D` (which would make it a pool/table).
 *
 * `2d10[Fire Damage]`  → termStr="2d10",        inlineLabel="Fire Damage"
 * `1d[fire,ice]`       → termStr="1d[fire,ice]", inlineLabel=undefined
 * `4d6kh3[Stat Roll]`  → termStr="4d6kh3",       inlineLabel="Stat Roll"
 */
function extractInlineLabel(s: string): { termStr: string; inlineLabel?: string } {
  if (!s.endsWith("]")) return { termStr: s };
  const end = s.length - 1;
  const previousClose = s.lastIndexOf("]", end - 1);
  const newline = s.search(/[\n\r\u2028\u2029]/);
  for (let open = s.lastIndexOf("[", end - 2); open > 0 && open > previousClose; open = s.lastIndexOf("[", open - 1)) {
    if (/[dD]/.test(s[open - 1])) continue;
    if (newline !== -1 && newline < open - 1) continue;
    return { termStr: s.slice(0, open), inlineLabel: s.slice(open + 1, end).trim() || undefined };
  }
  return { termStr: s };
}

const FATE_RE = /^(\d*)d[Ff]$/;
const BRACKET_RE = /^(\d*)d\[([^\]]+)\]$/i;
const CONST_RE = /^-?\d+(\.\d+)?$/;

const EXPLODE_MODES: Record<string, ExplodeMode> = { "!!": "compound", "!p": "penetrating", "!": "normal" };

/** A modifier's comparison; a missing operator means an exact match. */
function condition(op: string | undefined, value: string): { op: CompOp; value: number } {
  return { op: (op || "=") as CompOp, value: parseInt(value, 10) };
}

function parseDiceTerm(s: string): DiceTerm {
  let m: RegExpMatchArray | null;

  if ((m = FATE_RE.exec(s))) {
    const count = m[1] ? parseInt(m[1], 10) : 1;
    return { type: "fate", count };
  }

  if ((m = BRACKET_RE.exec(s))) {
    const count = m[1] ? parseInt(m[1], 10) : 1;
    const raw = m[2].split(",").map((e) => e.trim()).filter((e) => e.length > 0);
    if (raw.length === 0) throw new Error(`Empty bracket expression in: "${s}"`);
    const numeric = raw.map((e) => parseFloat(e));
    if (numeric.every((n) => !isNaN(n))) {
      return { type: "pool", count, faces: numeric };
    }
    return { type: "table", count, entries: raw };
  }

  if ((m = /^(\d*)d/i.exec(s))) {
    const count = m[1] ? parseInt(m[1], 10) : 1;
    let pos = m[0].length;

    // Sides may be (a) a balanced (...) group already absorbed into the atom by
    // the tokenizer (computed sides, e.g. 2d(3+3)), or (b) the usual digit run.
    let sides = 0;
    let computedSides: DiceNode | undefined;
    if (s[pos] === "(") {
      let depth = 0;
      const start = pos;
      while (pos < s.length) {
        if (s[pos] === "(") depth++;
        else if (s[pos] === ")") depth--;
        pos++;
        if (depth === 0) break;
      }
      if (depth !== 0) throw new Error(`Unbalanced parens in: "${s}"`);
      computedSides = parseDice(s.slice(start + 1, pos - 1)).root;
    } else {
      const sidesMatch = /^(\d+)/.exec(s.slice(pos));
      if (!sidesMatch) throw new Error(`Cannot parse dice term: "${s}"`);
      sides = parseInt(sidesMatch[1], 10);
      pos += sidesMatch[0].length;
    }

    let rest = s.slice(pos);
    let keep: { mode: "h" | "l"; count: number } | undefined;
    const rerollConditions: RerollCondition[] = [];
    let rerollOnce = false;
    const critSuccessConditions: CritCondition[] = [];
    const critFailConditions: CritCondition[] = [];
    let explode: { mode: ExplodeMode; condition?: RerollCondition } | undefined;
    let successThreshold: { op: "<" | ">" | "<=" | ">="; value: number } | undefined;
    let failureThreshold: { op: CompOp; value: number } | undefined;
    let sort: "asc" | "desc" | undefined;
    let matches: MatchSpec | undefined;
    let mod: RegExpMatchArray | null;
    while (rest.length > 0) {
      if ((mod = /^k([hl])(\d+)/i.exec(rest))) {
        keep = { mode: mod[1].toLowerCase() as "h" | "l", count: parseInt(mod[2], 10) };
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^d([hl]?)(\d+)/i.exec(rest))) {
        // drop lowest (dl/d) = keep highest; drop highest (dh) = keep lowest
        const dropDir = mod[1].toLowerCase();
        const dropCount = parseInt(mod[2], 10);
        keep = { mode: dropDir === "h" ? "l" : "h", count: count - dropCount };
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^r(o?)([<>]=?)?(\d+)/i.exec(rest))) {
        if (mod[1]) rerollOnce = true;
        rerollConditions.push(condition(mod[2], mod[3]));
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^cs([<>]=?)?(\d+)/i.exec(rest))) {
        critSuccessConditions.push(condition(mod[1], mod[2]));
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^cf([<>]=?)?(\d+)/i.exec(rest))) {
        critFailConditions.push(condition(mod[1], mod[2]));
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^(!!|!p|!)([<>]=?)?(\d*)/.exec(rest))) {
        explode = { mode: EXPLODE_MODES[mod[1]], ...(mod[3] ? { condition: condition(mod[2], mod[3]) } : {}) };
        rest = rest.slice(mod[0].length);
      } else if (/^sd/i.test(rest)) {
        sort = "desc";
        rest = rest.slice(2);
      } else if (/^s/i.test(rest)) {
        sort = "asc";
        rest = rest.slice(1);
      } else if ((mod = /^m(t?)(\d+)?(?:([<>]=?)(\d+))?/i.exec(rest))) {
        // m = match-show, mt = match tally: total becomes count of matched groups.
        // Optional minMatches digit, optional comparator+value target.
        // Must be tested before the success-threshold branch so `mt3>4` consumes
        // the full modifier rather than splitting on `>4`.
        matches = {
          kind: mod[1] ? "tally" : "show",
          minMatches: mod[2] ? parseInt(mod[2], 10) : 2,
          ...(mod[4] !== undefined ? { targetCondition: condition(mod[3], mod[4]) } : {}),
        };
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^([<>]=?)(\d+)/.exec(rest))) {
        successThreshold = { op: mod[1] as "<" | ">", value: parseInt(mod[2], 10) };
        rest = rest.slice(mod[0].length);
      } else if ((mod = /^f([<>]=?)?(\d+)/i.exec(rest))) {
        failureThreshold = condition(mod[1], mod[2]);
        rest = rest.slice(mod[0].length);
      } else {
        throw new Error(`Cannot parse dice term: "${s}"`);
      }
    }
    return {
      type: "standard",
      count,
      sides,
      ...(computedSides ? { computedSides } : {}),
      ...(keep ? { keep } : {}),
      ...(rerollConditions.length > 0 ? { reroll: { conditions: rerollConditions, once: rerollOnce } } : {}),
      ...(critSuccessConditions.length > 0 ? { critSuccess: critSuccessConditions } : {}),
      ...(critFailConditions.length > 0 ? { critFail: critFailConditions } : {}),
      ...(explode ? { explode } : {}),
      ...(successThreshold ? { successThreshold } : {}),
      ...(failureThreshold ? { failureThreshold } : {}),
      ...(sort ? { sort } : {}),
      ...(matches ? { matches } : {}),
    };
  }

  if (CONST_RE.test(s)) {
    return { type: "constant", value: parseFloat(s) };
  }

  throw new Error(`Cannot parse dice term: "${s}"`);
}

const MATH_FN_NAMES: readonly string[] = ["floor", "round", "ceil", "abs"];
const KEEP_RE = /^k([hl])(\d+)$/i;
const DROP_RE = /^d([hl]?)(\d+)$/i;

class DiceParser {
  private pos = 0;
  successThreshold?: { op: "<" | ">" | "<=" | ">="; value: number };
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined { return this.tokens[this.pos]; }
  private advance(): Token { return this.tokens[this.pos++]; }
  private expectRparen(): void {
    const t = this.advance();
    if (!t || t.kind !== "rparen") throw new Error("Expected ')'");
  }
  private expectRbrace(): void {
    const t = this.advance();
    if (!t || t.kind !== "rbrace") throw new Error("Expected '}'");
  }

  parse(): DiceNode {
    const node = this.parseExpr();
    // Check for expression-level success threshold (e.g. "1d20+13>21")
    if (this.peek()?.kind === "cmp") {
      const cmpTok = this.advance() as { kind: "cmp"; value: "<" | ">" | "<=" | ">=" };
      const numTok = this.peek();
      if (!numTok || numTok.kind !== "atom" || !/^\d+$/.test(numTok.value)) {
        throw new Error(`Expected number after "${cmpTok.value}" in success threshold`);
      }
      this.advance();
      this.successThreshold = { op: cmpTok.value, value: parseInt(numTok.value, 10) };
    }
    if (this.pos < this.tokens.length) throw new Error("Unexpected token after expression");
    return node;
  }

  // Addition and subtraction (lowest precedence)
  private parseExpr(): DiceNode {
    let left = this.parseProduct();
    for (;;) {
      const t = this.peek();
      if (!t || t.kind !== "op" || (t.value !== "+" && t.value !== "-")) break;
      this.advance();
      left = { type: "binary", op: t.value, left, right: this.parseProduct() };
    }
    return left;
  }

  // Multiplication, division, modulus
  private parseProduct(): DiceNode {
    let left = this.parseExponent();
    for (;;) {
      const t = this.peek();
      if (!t || t.kind !== "op" || !["*", "/", "%"].includes(t.value)) break;
      this.advance();
      left = { type: "binary", op: t.value as Operator, left, right: this.parseExponent() };
    }
    return left;
  }

  // Exponentiation (right-associative)
  private parseExponent(): DiceNode {
    const base = this.parseUnary();
    const t = this.peek();
    if (t && t.kind === "op" && t.value === "**") {
      this.advance();
      return { type: "binary", op: "**", left: base, right: this.parseExponent() };
    }
    return base;
  }

  // Unary minus
  private parseUnary(): DiceNode {
    const t = this.peek();
    if (t && t.kind === "op" && t.value === "-") {
      this.advance();
      return { type: "negate", arg: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  // Parentheses, function calls, groups, atoms
  private parsePrimary(): DiceNode {
    const t = this.peek();
    if (!t) throw new Error("Unexpected end of expression");

    if (t.kind === "lbrace") {
      this.advance();
      const members: DiceNode[] = [this.parseExpr()];
      while (this.peek()?.kind === "comma") {
        this.advance();
        members.push(this.parseExpr());
      }
      this.expectRbrace();

      // Optional keep / drop / success-threshold modifier immediately after }
      let keep: { mode: "h" | "l"; count: number } | undefined;
      let drop: { mode: "h" | "l"; count: number } | undefined;
      let successThreshold: { op: "<" | ">" | "<=" | ">="; value: number } | undefined;
      let groupFailureThreshold: { op: CompOp; value: number } | undefined;
      const next = this.peek();
      if (next?.kind === "atom") {
        const km = KEEP_RE.exec(next.value);
        if (km) {
          this.advance();
          keep = { mode: km[1].toLowerCase() as "h" | "l", count: parseInt(km[2], 10) };
        } else {
          const dm = DROP_RE.exec(next.value);
          if (dm) {
            this.advance();
            // dl/d → drop lowest; dh → drop highest
            const dropDir = (dm[1] || "l").toLowerCase() as "h" | "l";
            drop = { mode: dropDir, count: parseInt(dm[2], 10) };
          }
        }
      } else if (next?.kind === "cmp") {
        // e.g. {5d6!!}>8 or {3d20+5}>21f<10
        const numTok = this.tokens[this.pos + 1];
        if (numTok?.kind === "atom") {
          // Number token may carry embedded failure: "21f1", "21f", or plain "21"
          const fullFail = /^(\d+)f([<>]=?)?(\d+)$/.exec(numTok.value);
          const partialFail = /^(\d+)f$/.exec(numTok.value);
          const simple = /^(\d+)$/.exec(numTok.value);
          if (fullFail) {
            this.advance(); // consume cmp
            this.advance(); // consume number atom
            successThreshold = { op: next.value, value: parseInt(fullFail[1], 10) };
            groupFailureThreshold = { op: (fullFail[2] || "=") as CompOp, value: parseInt(fullFail[3], 10) };
          } else if (partialFail) {
            this.advance(); // consume cmp
            this.advance(); // consume number+f atom
            successThreshold = { op: next.value, value: parseInt(partialFail[1], 10) };
            // Failure condition is in the next tokens: optional cmp + number
            const failNext = this.peek();
            if (failNext?.kind === "cmp") {
              const failNum = this.tokens[this.pos + 1];
              if (failNum?.kind === "atom" && /^\d+$/.test(failNum.value)) {
                this.advance(); // consume fail cmp
                this.advance(); // consume fail number
                groupFailureThreshold = { op: failNext.value, value: parseInt(failNum.value, 10) };
              }
            } else if (failNext?.kind === "atom" && /^\d+$/.test(failNext.value)) {
              this.advance();
              groupFailureThreshold = { op: "=", value: parseInt(failNext.value, 10) };
            }
          } else if (simple) {
            this.advance(); // consume cmp
            this.advance(); // consume number
            successThreshold = { op: next.value, value: parseInt(simple[1], 10) };
          }
        }
      }
      return {
        type: "group",
        members,
        keep,
        ...(drop ? { drop } : {}),
        ...(successThreshold ? { successThreshold } : {}),
        ...(groupFailureThreshold ? { failureThreshold: groupFailureThreshold } : {}),
      };
    }

    if (t.kind === "lparen") {
      this.advance();
      const inner = this.parseExpr();
      this.expectRparen();

      // Computed-count dice: (expr)dX or (expr)d(...) or (expr)dF.
      // The `(expr)` becomes the count, evaluated and rounded at roll time.
      const next = this.peek();
      if (next?.kind === "atom" && /^d(\d|[fF]|\()/.test(next.value)) {
        this.advance();
        const { termStr, inlineLabel } = extractInlineLabel(next.value);
        const term = parseDiceTerm("1" + termStr);
        if (term.type !== "standard" && term.type !== "fate") {
          throw new Error(`Computed dice count requires standard or fate dice: "(...)d${termStr.slice(1)}"`);
        }
        return { type: "term", term: { ...term, computedCount: inner }, ...(inlineLabel ? { inlineLabel } : {}) };
      }

      return inner;
    }

    if (t.kind === "atom") {
      const lower = t.value.toLowerCase();
      if (MATH_FN_NAMES.includes(lower) && this.tokens[this.pos + 1]?.kind === "lparen") {
        this.advance(); // fn name
        this.advance(); // (
        const arg = this.parseExpr();
        this.expectRparen();
        return { type: "fn", fn: lower as MathFn, arg };
      }
      this.advance();
      const { termStr, inlineLabel } = extractInlineLabel(t.value);
      return { type: "term", term: parseDiceTerm(termStr), inlineLabel };
    }

    throw new Error(`Unexpected token: ${t.kind}`);
  }
}

export function parseDice(formula: string): DiceExpression {
  const tokens = tokenize(formula);
  if (tokens.length === 0) throw new Error("Empty dice expression");
  const parser = new DiceParser(tokens);
  const root = parser.parse();
  return { root, ...(parser.successThreshold ? { successThreshold: parser.successThreshold } : {}) };
}

// --- Roller ---

/** Most dice one roll may throw, counting the extra throws of exploding dice. */
export const MAX_DICE = 10_000;

// Rules (reroll, crit) checked in one roll. A reroll rule every face matches is
// tried 1,000 times per die, so this leaves room for MAX_DICE of those twice over.
const MAX_CHECKS = 20_000_000;

/** The formula is valid, but rolling it would freeze the page. */
export class RollTooBigError extends Error {}

class RollBudget {
  private dice = 0;
  private checks = 0;

  addDice(count: number): void {
    if (count > 0) this.dice += count;
    if (this.dice > MAX_DICE) throw new RollTooBigError(`More than ${MAX_DICE} dice`);
  }

  addChecks(count: number): void {
    this.checks += count;
    if (this.checks > MAX_CHECKS) throw new RollTooBigError("Too many rules to check");
  }
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function cmpMatch(op: CompOp, v: number, threshold: number): boolean {
  switch (op) {
    case "=":  return v === threshold;
    case "<":  return v <   threshold;
    case ">":  return v >   threshold;
    case "<=": return v <=  threshold;
    case ">=": return v >=  threshold;
  }
}

function rollDiceTerm(term: DiceTerm, budget: RollBudget): Omit<TermResult, "inlineLabel"> {
  switch (term.type) {
    case "standard": {
      // Resolve computed count/sides at roll time. Roll20 spec: round to nearest whole number.
      const count = term.computedCount ? Math.round(evalNode(term.computedCount, budget).total) : term.count;
      const sides = term.computedSides ? Math.round(evalNode(term.computedSides, budget).total) : term.sides;
      budget.addDice(count);
      budget.addChecks(Math.max(count, 0) * ((term.critSuccess?.length ?? 0) + (term.critFail?.length ?? 0)) || 0);

      const rerollConditions = term.reroll?.conditions ?? [];
      const matchesReroll = (v: number): boolean => {
        budget.addChecks(rerollConditions.length);
        return rerollConditions.some((c) => cmpMatch(c.op, v, c.value));
      };

      const matchesExplode = (v: number): boolean => {
        if (!term.explode) return false;
        const cond = term.explode.condition;
        if (!cond) return v === sides;
        return cmpMatch(cond.op, v, cond.value);
      };

      const rolls: number[] = [];
      const rerolledFrom: (number | undefined)[] = [];
      const explosionChainsArr: (number[] | undefined)[] = [];

      for (let i = 0; i < count; i++) {
        let v = randInt(1, sides);
        let original: number | undefined;
        if (term.reroll && matchesReroll(v)) {
          original = v;
          if (term.reroll.once) {
            v = randInt(1, sides);
          } else {
            let guard = 0;
            while (matchesReroll(v) && guard++ < 1000) v = randInt(1, sides);
          }
        }

        if (term.explode) {
          const { mode } = term.explode;
          // chain[0] is the base roll; subsequent entries are explosion rolls (adjusted for penetrating)
          const chain: number[] = [v];
          let lastRaw = v; // raw value used to check explosion condition
          let guard = 0;
          while (matchesExplode(lastRaw) && guard++ < 100) {
            budget.addDice(1);
            lastRaw = randInt(1, sides);
            chain.push(mode === "penetrating" ? lastRaw - 1 : lastRaw);
          }
          const dieTotal = chain.reduce((s, x) => s + x, 0);
          rolls.push(dieTotal);
          rerolledFrom.push(original);
          explosionChainsArr.push(chain.length > 1 ? chain : undefined);
        } else {
          rolls.push(v);
          rerolledFrom.push(original);
          explosionChainsArr.push(undefined);
        }
      }

      let kept: number[];
      if (term.keep) {
        const sorted = [...rolls].sort((a, b) => a - b);
        kept =
          term.keep.mode === "h"
            ? sorted.slice(-term.keep.count)
            : sorted.slice(0, term.keep.count);
      } else {
        kept = rolls;
      }
      const keepSuffix = term.keep ? `k${term.keep.mode}${term.keep.count}` : "";
      const rerollSuffix = term.reroll
        ? term.reroll.conditions
            .map((c) => `r${term.reroll!.once ? "o" : ""}${c.op === "=" ? "" : c.op}${c.value}`)
            .join("")
        : "";
      const explodeSuffix = term.explode
        ? (term.explode.mode === "compound" ? "!!" : term.explode.mode === "penetrating" ? "!p" : "!") +
          (term.explode.condition
            ? (term.explode.condition.op === "=" ? "" : term.explode.condition.op) + term.explode.condition.value
            : "")
        : "";

      const csConditions = term.critSuccess ?? [];
      const cfConditions = term.critFail ?? [];
      const hasCritConds = csConditions.length > 0 || cfConditions.length > 0;
      const matchCrit = (v: number, conds: CritCondition[]) =>
        conds.some((c) => cmpMatch(c.op, v, c.value));
      const critStatus: ("success" | "fail" | null)[] | undefined = hasCritConds
        ? rolls.map((v) => {
            if (matchCrit(v, csConditions)) return "success";
            if (matchCrit(v, cfConditions)) return "fail";
            return null;
          })
        : undefined;
      const anyCritSuccess = hasCritConds ? kept.some((v) => matchCrit(v, csConditions)) : undefined;
      const anyCritFail = hasCritConds ? kept.some((v) => matchCrit(v, cfConditions)) : undefined;
      const csSuffix = csConditions.map((c) => `cs${c.op === "=" ? "" : c.op}${c.value}`).join("");
      const cfSuffix = cfConditions.map((c) => `cf${c.op === "=" ? "" : c.op}${c.value}`).join("");

      const st = term.successThreshold;
      const ft = term.failureThreshold;
      const matchST = st ? (v: number) => cmpMatch(st.op, v, st.value) : null;
      const matchFT = ft ? (v: number) => cmpMatch(ft.op, v, ft.value) : null;
      // successMet and failureMet are parallel to rolls[] (for per-die display colouring)
      const successMet = matchST ? rolls.map(matchST) : undefined;
      const failureMet = matchFT ? rolls.map(matchFT) : undefined;
      const rawSuccessCount = matchST ? kept.filter(matchST).length : undefined;
      const rawFailureCount = matchFT ? kept.filter(matchFT).length : undefined;
      // Matching: scan kept dice for face values appearing minMatches+ times,
      // optionally satisfying targetCondition. With kind="tally" (mt), the
      // term total becomes the count of matched groups; with "show" (m) the
      // total is unchanged and the result only carries matchedValues.
      let matchedValues: number[] | undefined;
      let matchCount: number | undefined;
      if (term.matches) {
        const counts = new Map<number, number>();
        for (const v of kept) {
          counts.set(v, (counts.get(v) ?? 0) + 1);
        }
        const cond = term.matches.targetCondition;
        const matched: number[] = [];
        for (const [val, cnt] of counts) {
          if (cnt < term.matches.minMatches) continue;
          if (cond && !cmpMatch(cond.op, val, cond.value)) continue;
          matched.push(val);
        }
        matched.sort((a, b) => a - b);
        matchedValues = matched;
        matchCount = matched.length;
      }

      const total = term.matches?.kind === "tally"
        ? matchCount ?? 0
        : matchST
          ? rawSuccessCount! - (rawFailureCount ?? 0)
          : kept.reduce((s, v) => s + v, 0);
      const stSuffix = st ? `${st.op}${st.value}` : "";
      const ftSuffix = ft ? `f${ft.op === "=" ? "" : ft.op}${ft.value}` : "";
      const sortSuffix = term.sort === "asc" ? "s" : term.sort === "desc" ? "sd" : "";
      const matchSuffix = term.matches
        ? `${term.matches.kind === "tally" ? "mt" : "m"}` +
          `${term.matches.minMatches !== 2 ? term.matches.minMatches : ""}` +
          `${term.matches.targetCondition
              ? `${term.matches.targetCondition.op === "=" ? "" : term.matches.targetCondition.op}${term.matches.targetCondition.value}`
              : ""}`
        : "";

      let outRolls: number[] = rolls;
      let outRerolledFrom: (number | undefined)[] = rerolledFrom;
      let outExplosionChains: (number[] | undefined)[] = explosionChainsArr;
      let outCritStatus = critStatus;
      let outSuccessMet = successMet;
      let outFailureMet = failureMet;
      let outKept = kept;
      if (term.sort) {
        const dir = term.sort === "asc" ? 1 : -1;
        const idx = rolls.map((_, i) => i).sort((a, b) => dir * (rolls[a] - rolls[b]));
        outRolls = idx.map((i) => rolls[i]);
        outRerolledFrom = idx.map((i) => rerolledFrom[i]);
        outExplosionChains = idx.map((i) => explosionChainsArr[i]);
        if (critStatus) outCritStatus = idx.map((i) => critStatus[i]);
        if (successMet) outSuccessMet = idx.map((i) => successMet[i]);
        if (failureMet) outFailureMet = idx.map((i) => failureMet[i]);
        outKept = [...kept].sort((a, b) => dir * (a - b));
      }

      const outHasRerolls = outRerolledFrom.some((v) => v !== undefined);
      const outHasExplosions = outExplosionChains.some((c) => c !== undefined);

      return {
        rolls: outRolls,
        kept: outKept,
        total,
        label: `${count}d${sides}${explodeSuffix}${keepSuffix}${rerollSuffix}${csSuffix}${cfSuffix}${stSuffix}${ftSuffix}${sortSuffix}${matchSuffix}`,
        minFace: 1,
        maxFace: sides,
        ...(outHasRerolls ? { rerolledFrom: outRerolledFrom } : {}),
        ...(outHasExplosions || term.explode ? { explosionChains: outExplosionChains } : {}),
        ...(outCritStatus ? { critStatus: outCritStatus } : {}),
        ...(anyCritSuccess !== undefined ? { anyCritSuccess } : {}),
        ...(anyCritFail !== undefined ? { anyCritFail } : {}),
        ...(st ? { successThreshold: st } : {}),
        ...(outSuccessMet ? { successMet: outSuccessMet } : {}),
        ...(ft ? { failureThreshold: ft } : {}),
        ...(outFailureMet ? { failureMet: outFailureMet } : {}),
        ...(rawFailureCount !== undefined ? { failureCount: rawFailureCount, successCount: rawSuccessCount } : {}),
        ...(term.matches ? { matches: term.matches, matchedValues, matchCount } : {}),
      };
    }

    case "fate": {
      const count = term.computedCount ? Math.round(evalNode(term.computedCount, budget).total) : term.count;
      budget.addDice(count);
      const rolls = Array.from({ length: count }, () => randInt(-1, 1));
      return {
        rolls,
        kept: rolls,
        total: rolls.reduce((s, v) => s + v, 0),
        label: `${count}dF`,
        minFace: -1,
        maxFace: 1,
      };
    }

    case "pool": {
      budget.addDice(term.count);
      const rolls = Array.from(
        { length: term.count },
        () => term.faces[randInt(0, term.faces.length - 1)],
      );
      return {
        rolls,
        kept: rolls,
        total: rolls.reduce((s, v) => s + v, 0),
        label: `${term.count}d[${term.faces.join(",")}]`,
        minFace: Math.min(...term.faces),
        maxFace: Math.max(...term.faces),
      };
    }

    case "table": {
      budget.addDice(term.count);
      const rolls = Array.from(
        { length: term.count },
        () => term.entries[randInt(0, term.entries.length - 1)],
      );
      return {
        rolls,
        kept: rolls,
        total: 0,
        label: `${term.count}d[${term.entries.join(",")}]`,
        minFace: null,
        maxFace: null,
      };
    }

    case "constant": {
      return {
        rolls: [term.value],
        kept: [term.value],
        total: term.value,
        label: String(term.value),
        minFace: null,
        maxFace: null,
      };
    }
  }
}

type EvalResult = { total: number; terms: TermResult[]; groups: GroupResult[]; annotations: string[] };

const FN_ANNOTATION: Partial<Record<MathFn, (raw: number, result: number) => string>> = {
  floor: (raw, res) => `rounded down: ${raw} → ${res}`,
  ceil:  (raw, res) => `rounded up: ${raw} → ${res}`,
  round: (raw, res) => `rounded: ${raw} → ${res}`,
};

function evalNode(node: DiceNode, budget: RollBudget): EvalResult {
  switch (node.type) {
    case "term": {
      const r = rollDiceTerm(node.term, budget);
      return { total: r.total, terms: [{ ...r, inlineLabel: node.inlineLabel }], groups: [], annotations: [] };
    }
    case "negate": {
      const { total, terms, groups, annotations } = evalNode(node.arg, budget);
      return { total: -total, terms, groups, annotations };
    }
    case "fn": {
      const inner = evalNode(node.arg, budget);
      const total = Math[node.fn](inner.total);
      const annotations = [...inner.annotations];
      const annotate = FN_ANNOTATION[node.fn];
      if (annotate && total !== inner.total) annotations.push(annotate(inner.total, total));
      return { total, terms: inner.terms, groups: inner.groups, annotations };
    }
    case "binary": {
      const l = evalNode(node.left, budget);
      const r = evalNode(node.right, budget);
      const rTerms = r.terms.length > 0
        ? [{ ...r.terms[0], operatorPrefix: node.op }, ...r.terms.slice(1)]
        : r.terms;
      let total: number;
      switch (node.op) {
        case "+": total = l.total + r.total; break;
        case "-": total = l.total - r.total; break;
        case "*": total = l.total * r.total; break;
        case "/": total = l.total / r.total; break;
        case "%": total = l.total % r.total; break;
        case "**": total = l.total ** r.total; break;
        default: { const _: never = node.op; throw new Error(`Unknown op: ${_}`); }
      }
      return { total, terms: [...l.terms, ...rTerms], groups: [...l.groups, ...r.groups], annotations: [...l.annotations, ...r.annotations] };
    }
    case "group": {
      const memberResults = node.members.map((m) => evalNode(m, budget));
      const terms = memberResults.flatMap((r) => r.terms);
      const groups = memberResults.flatMap((r) => r.groups);
      const annotations = memberResults.flatMap((r) => r.annotations);

      if (!node.keep && !node.drop && !node.successThreshold) {
        return { total: memberResults.reduce((s, r) => s + r.total, 0), terms, groups, annotations };
      }

      // A single member works on its individual kept dice, several members on
      // each member's sum. Drops, keeps and thresholds all apply to `values`.
      const individual = node.members.length === 1;
      const values = individual
        ? terms.flatMap((t) => t.kept.filter((v): v is number => typeof v === "number"))
        : memberResults.map((r) => r.total);
      const members: GroupMember[] = memberResults.map((r) => ({ terms: r.terms, total: r.total, kept: true }));
      const keepMode = individual ? "individual" : "sum";
      let group: GroupResult;

      if (node.successThreshold) {
        const { op, value } = node.successThreshold;
        const ft = node.failureThreshold;
        const successCount = values.filter((v) => cmpMatch(op, v, value)).length;
        const failureCount = ft ? values.filter((v) => cmpMatch(ft.op, v, ft.value)).length : undefined;
        group = {
          keepMode,
          successThreshold: node.successThreshold,
          successCount,
          ...(ft ? { failureThreshold: ft, failureCount } : {}),
          members,
          total: successCount - (failureCount ?? 0),
        };
      } else {
        // Dropping the lowest N is keeping the highest (all - N), and vice versa.
        const { mode, count } = node.keep ?? {
          mode: node.drop!.mode === "l" ? "h" : "l",
          count: Math.max(0, values.length - node.drop!.count),
        };
        const sorted = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
        const picked = mode === "h" ? sorted.slice(-count) : sorted.slice(0, count);
        if (!individual) {
          const pickedIndices = new Set(picked.map((p) => p.i));
          members.forEach((m, i) => { m.kept = pickedIndices.has(i); });
        }
        const keptValues = individual ? picked.map((p) => p.v) : members.filter((m) => m.kept).map((m) => m.total);
        group = {
          keepMode,
          ...(node.keep ? { keep: node.keep } : {}),
          ...(node.drop ? { drop: node.drop } : {}),
          members,
          ...(individual ? { keptValues } : {}),
          total: keptValues.reduce((s, v) => s + v, 0),
        };
      }

      return { total: group.total, terms: [], groups: [...groups, group], annotations };
    }
  }
}

/** Highest (`hi`) or lowest possible total of a term; null when unbounded or not numeric. */
function termBound(term: DiceTerm, hi: boolean): number | null {
  switch (term.type) {
    case "standard":
      if (term.explode || term.successThreshold || term.computedCount || term.computedSides || term.matches?.kind === "tally") return null;
      return (term.keep ? term.keep.count : term.count) * (hi ? term.sides : 1);
    case "fate":
      if (term.computedCount) return null;
      return hi ? term.count : -term.count;
    case "pool": return term.count * (hi ? Math.max(...term.faces) : Math.min(...term.faces));
    case "table": return null;
    case "constant": return term.value;
  }
}

function nodeBound(node: DiceNode, hi: boolean): number | null {
  switch (node.type) {
    case "term": return termBound(node.term, hi);
    case "negate": {
      const m = nodeBound(node.arg, !hi);
      return m === null ? null : -m;
    }
    case "fn": {
      const m = nodeBound(node.arg, hi);
      if (m === null) return null;
      if (node.fn !== "abs") return Math[node.fn](m);
      const other = nodeBound(node.arg, !hi);
      if (other === null) return null;
      if (hi) return Math.max(Math.abs(m), Math.abs(other));
      if (m <= 0 && other >= 0) return 0;
      return Math.min(Math.abs(m), Math.abs(other));
    }
    case "binary": {
      const l = nodeBound(node.left, hi);
      // Subtracting or dividing by the smallest right side gives the largest result.
      const r = nodeBound(node.right, node.op === "-" || node.op === "/" ? !hi : hi);
      if (l === null || r === null) return null;
      switch (node.op) {
        case "+": return l + r;
        case "-": return l - r;
        case "*": return l * r;
        case "/": return r === 0 ? null : l / r;
        case "%": return null;
        case "**": return null;
        default: { const _: never = node.op; throw new Error(`Unknown op: ${_}`); }
      }
    }
    case "group": {
      if (node.keep || node.drop || node.successThreshold) return null;
      let sum = 0;
      for (const m of node.members) {
        const b = nodeBound(m, hi);
        if (b === null) return null;
        sum += b;
      }
      return sum;
    }
  }
}

export function rollExpression(expr: DiceExpression): RollResult {
  const { total, terms, groups, annotations } = evalNode(expr.root, new RollBudget());
  const st = expr.successThreshold;
  const successCount = st ? (cmpMatch(st.op, total, st.value) ? 1 : 0) : undefined;
  return {
    terms,
    ...(groups.length > 0 ? { groups } : {}),
    total,
    maxTotal: nodeBound(expr.root, true),
    minTotal: nodeBound(expr.root, false),
    ...(annotations.length > 0 ? { annotations } : {}),
    ...(st ? { successThreshold: st, successCount } : {}),
  };
}

export function roll(notation: string): RollResult {
  const { formula, label } = splitFormulaLabel(notation.trim());
  return { ...rollExpression(parseDice(formula)), label };
}
