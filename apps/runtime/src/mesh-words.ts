/**
 * What a person's own words say about where work may run: which machine they mean, whether their files may leave this
 * one, and whether a request carries source code in its text.
 *
 * Read by fixed rules rather than by a model, because each answer is a limit on what leaves the machine. Vietnamese is
 * matched without its marks, so words typed on a keyboard that has none mean the same.
 */

/** A text as these rules compare it: lower case, no marks, and single spaces where anything but a letter or digit was. */
export function foldWords(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Words that say "a machine" and nothing about which. */
const ANY_MACHINE = new Set(
  "may tinh tram con cai cua toi ban minh tren o ben kia khac do nay machine computer node box the my our your on at that this other one a pc".split(" "),
);

/** The parts of a name that tell one machine from another. */
function tellingWords(name: string): string[] {
  return [...new Set(foldWords(name).split(" ").filter((word) => word !== "" && !ANY_MACHINE.has(word)))];
}

const MINE = /^(?:(?:tren |o )?(?:may|may tinh|laptop|pc) (?:cua toi|minh)|(?:on )?my (?:machine|computer|laptop|pc|mac|device))$/u;
const THIS_MACHINE = /^(?:(?:tren |o )?(?:may|may tinh|laptop|pc) (?:nay|cua toi|minh)|(?:o|tai) day|(?:on )?(?:this|my) (?:machine|computer|laptop|pc|mac|device)|here|local|locally)$/u;
const THE_OTHER = /^(?:(?:tren |o )?may (?:kia|khac|con lai)|(?:on )?the other (?:machine|computer|laptop|pc|one))$/u;

export interface NamedMachine {
  nodeId: string;
  label: string;
  /** The name it goes by, when another machine goes by it too and `label` tells them apart. */
  called?: string;
  /** The machine the person is at. */
  here: boolean;
}

export type MachineMatch = { kind: "one"; machine: NamedMachine } | { kind: "none" } | { kind: "several"; machines: NamedMachine[] };

/**
 * The machine a name means. Its id or its whole name first; otherwise the one whose name holds every telling word of
 * what was said, so "máy GPU" finds "gpu-tram-2". Never a guess: two that fit come back as two.
 */
export function machineNamed(name: string, machines: readonly NamedMachine[]): MachineMatch {
  const said = foldWords(name);
  const answer = (found: readonly NamedMachine[]): MachineMatch =>
    found.length === 0 ? { kind: "none" } : found.length === 1 ? { kind: "one", machine: found[0]! } : { kind: "several", machines: [...found] };
  const byId = machines.filter((machine) => machine.nodeId === name.trim());
  if (byId.length > 0) return answer(byId);
  for (const nameOf of [(machine: NamedMachine) => machine.called ?? machine.label, (machine: NamedMachine) => machine.label]) {
    const exact = machines.filter((machine) => said !== "" && foldWords(nameOf(machine)) === said);
    if (exact.length > 0) return answer(exact);
  }
  const telling = tellingWords(name);
  const holding = telling.length === 0 ? [] : machines.filter((machine) => {
    const words = foldWords(machine.label).split(" ");
    return telling.every((word) => words.includes(word));
  });
  // "My laptop" is the machine called that, and only without one the machine they are at.
  if (THIS_MACHINE.test(said) && !(MINE.test(said) && holding.length > 0)) return answer(machines.filter((machine) => machine.here));
  if (THE_OTHER.test(said)) return answer(machines.filter((machine) => !machine.here));
  return answer(holding);
}

/**
 * Whether a text the person wrote names this machine rather than another of `machines`: its id, or words of its name.
 * Words two machines share name neither, so "gpu-tram-2" does not name "gpu-tram-1", and "the other machine" names one
 * only when there is one other.
 */
export function namesMachine(text: string, machine: NamedMachine, machines: readonly NamedMachine[]): boolean {
  const said = ` ${foldWords(text)} `;
  if (said.includes(` ${foldWords(machine.nodeId)} `)) return true;
  if (machine.here && /\s(?:may|may tinh|laptop|pc) nay\s|\sthis (?:machine|computer|laptop|pc|mac)\s/u.test(said)) return true;
  if (!machine.here && machines.filter((one) => !one.here).length === 1 && /\smay (?:kia|khac|con lai)\s|\sthe other (?:machine|computer|laptop|pc|one)\s/u.test(said)) return true;
  const telling = tellingWords(machine.label);
  if (telling.length === 0) return said.includes(` ${foldWords(machine.label)} `);
  const heardOf = (one: NamedMachine): string[] => tellingWords(one.label).filter((word) => said.includes(` ${word} `));
  const heard = heardOf(machine);
  if (heard.length === 0) return false;
  return !machines.some((other) => {
    if (other.nodeId === machine.nodeId) return false;
    const theirs = heardOf(other);
    return heard.every((word) => theirs.includes(word)) && (theirs.length > heard.length || heard.length < telling.length);
  });
}

const PLACE = /(?<= )(?:tren|o|sang|qua|bang|dung|on|onto|at|using) (?=\S)/gu;
const NOUN = "(?:may tinh|may|laptop|pc|mac|machine|computer|server|box)";
/** "Machine learning" and "máy học" are a subject, and not a machine. */
const MACHINE = `${NOUN}(?! (?:learning|translation|vision|hoc)(?: |$))`;
const MACHINE_FIRST = new RegExp(`^(?:(?:cai|con|chiec|the|my|our|this|other) )*${MACHINE} `, "u");
/** "The studio machine": up to four words that say which, and then the word for a machine. */
const MACHINE_LAST = new RegExp(`^(?:the |my |our |this )?(?:(?!(?:the|on|onto|at|in|of|for|from|to|with|and|or) )\\S+ ){1,4}${MACHINE}(?= |$)`, "u");
/** "Máy ở studio", "the computer in the studio": where it stands is what it goes by. */
const STANDS_IN = new RegExp(`^((?:\\S+ ){0,2}${MACHINE}) (?:dat |nam )?(?:o|tai|trong|ben|tren|in|at) (?:the |my |our )?`, "u");
const MACHINE_BEFORE = new RegExp(` ${NOUN} $`, "u");
/** Nothing after it, or nothing that is more of its name or a part of it: not "the Atlas server page". */
const NO_MORE_OF_IT = "(?: (?:and|then|please|now|for me|instead|so|but|nhe|nha|di|a|giup|gium|cho|roi|va|de|luon|ngay|thoi)(?: |$)|$)";
/**
 * The machines a place names as a server, always by the whole name: "the Atlas server", "máy chủ Atlas". That may also be
 * a part of a project called Atlas, and then it names none.
 */
const namedAsServer = (place: string, machines: readonly NamedMachine[], projects: readonly string[]): NamedMachine[] =>
  machines.filter((machine) => [machine.label, machine.called ?? machine.label].map(foldWords).some((name) => {
    const names = [`${name} server`, `server ${name}`, `may chu ${name}`];
    return name !== "" && new RegExp(`^(?:(?:the|my|our|con|cai) )*(?:${names.join("|")})${NO_MORE_OF_IT}`, "u").test(place) &&
      !projects.some((project) => [name, ...names].includes(foldWords(project)));
  }));
/** Folding leaves the "s" of "Duy's laptop" and "the studio's machine" as a word of its own. */
const withoutOwner = (folded: string): string => folded.replace(/(?<=\S) s(?= |$)/gu, "");
const NOT_THERE = / (?:dung|khong|don t|do not|not|never|except|tru)(?: \S+){0,3} $/u;

/**
 * The machines a text gives as the place to work: "chạy trên máy GPU", "on Studio". A place it rules out ("đừng chạy
 * trên Studio") is not one. Read from the whole name, or from part of it beside a word for a machine ("máy studio", "the
 * studio machine", "máy ở studio"), so an ordinary "on the logs" or "on the machine learning project" names none.
 * `projects` are the names of the person's projects, which may have a server of their own.
 */
export function machinesGivenAsPlace(text: string, machines: readonly NamedMachine[], projects: readonly string[]): NamedMachine[] {
  const given = new Set<NamedMachine>();
  for (const clause of text.split(/[,;:!?\n]+|\.\s/u)) {
    const said = ` ${foldWords(clause)} `;
    // Without its marks "dùng" (use) reads as "đừng" (do not).
    const marked = clause.normalize("NFC").toLowerCase();
    const uses = marked.includes("dùng") && !marked.includes("đừng");
    for (const place of said.matchAll(PLACE)) {
      const before = NOT_THERE.exec(said.slice(0, place.index))?.[0].trimStart();
      if (before !== undefined && !(uses && before.startsWith("dung "))) continue;
      const after = withoutOwner(said.slice(place.index + place[0].length).trimEnd()).replace(STANDS_IN, "$1 ");
      const words = after.split(" ");
      const noun = MACHINE_FIRST.test(`${after} `) || (/^(?:o|tren|at) $/u.test(place[0]) && MACHINE_BEFORE.test(said.slice(0, place.index)));
      const named = MACHINE_LAST.exec(after)?.[0].split(" ").length;
      let match: NamedMachine[] = [];
      for (let length = Math.min(words.length, 8); length > 0 && match.length === 0; length -= 1) {
        const name = words.slice(0, length).join(" ");
        const whole = machines.filter((machine) => [machine.label, machine.called ?? machine.label].map((label) => withoutOwner(foldWords(label))).some((label) => label === name || tellingWords(label).join(" ") === name));
        match = whole.length > 0 || !(noun || length === named) ? whole : found(machineNamed(name, machines));
      }
      for (const machine of match.length > 0 ? match : namedAsServer(after, machines, projects)) given.add(machine);
    }
  }
  return [...given];
}

const found = (match: MachineMatch): NamedMachine[] => (match.kind === "one" ? [match.machine] : match.kind === "several" ? match.machines : []);

/** Whether a text asks for something to be stopped. "dừng" typed without its mark is "dùng" (use) unless what follows says so. */
export function asksToStop(text: string): boolean {
  const said = ` ${text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return / (?:dừng|ngừng|ngưng|hủy|huỷ|stop|cancel|abort|kill) | (?:dung|ngung|huy) (?:viec|lai|no|cai|het|lenh) /u.test(said);
}

const SEND_VI = "(?:gui|dua|chuyen|day|copy|sao chep|chep|up|upload|tai|dang|chia se|mang)";
const SEND_EN = "(?:send|sending|upload|uploading|copy|copying|move|moving|push|pushing|share|sharing|let|transfer|transferring)";
const AWAY_VI = "(?:ra khoi|ra ngoai|ra may|khoi may|khoi laptop|sang may|len may|len cloud|len mang|di dau|di noi khac|cho may khac)";
const AWAY_EN = "(?:off|outside|out of|away|anywhere|elsewhere|to (?:another|other|any other|the other|any) (?:machine|machines|computer|laptop|server|device|node)|to the cloud|to a cloud)";
const HERE_VI = "(?:tren|o|lai|trong) (?:may|laptop|may tinh|pc) nay";
const HERE_EN = "(?:on|in) (?:this|my) (?:machine|laptop|computer|mac|pc|device)";

/** "Đừng gửi mã nguồn ra khỏi máy này", "don't send source off this laptop", "giữ mọi thứ trên máy này". */
const KEEP = [
  new RegExp(`\\b(?:dung|khong|cam|cho|chua)\\b(?: \\w+){0,4} ${SEND_VI}\\b(?: \\w+){0,8} ${AWAY_VI}\\b`, "u"),
  new RegExp(`\\bgiu\\b(?: \\w+){0,8} ${HERE_VI}\\b`, "u"),
  /\bkhong (?:duoc )?(?:roi|ra) khoi (?:may|laptop|may tinh|pc) nay\b/u,
  new RegExp(`\\b(?:don t|dont|do not|never|without|not|no)\\b(?: \\w+){0,4} ${SEND_EN}\\b(?: \\w+){0,8} ${AWAY_EN}\\b`, "u"),
  new RegExp(`\\bkeep\\b(?: \\w+){0,8} ${HERE_EN}\\b`, "u"),
  /\b(?:must not|mustn t|may not|can t|cannot|should not|shouldn t|don t let \w+(?: \w+){0,4}|never|nothing|not) (?:\w+ )?leaves? (?:this|my) (?:machine|laptop|computer|mac|pc|device)\b/u,
];

/** Taking it back: "giờ gửi được rồi", "you can send it now". */
const RELEASE = [
  new RegExp(`\\b(?:co the|duoc phep|cho phep|cu)\\b(?: \\w+){0,2} ${SEND_VI}\\b`, "u"),
  new RegExp(`\\b${SEND_VI}\\b(?: \\w+){0,6} (?:duoc roi|cung duoc|thoai mai)\\b`, "u"),
  /\b(?:you (?:can|may)(?: now)?|it s (?:ok|okay|fine) to|go ahead and|feel free to) (?:send|upload|copy|share|move|push)\b/u,
];

/**
 * Whether the person asked that their files stay on this machine, as their words stand now: what they said last about
 * it counts. `messages` are theirs, oldest first. A sentence that both allows and forbids forbids.
 */
export function keepsFilesHere(messages: readonly string[]): boolean {
  let kept = false;
  for (const sentence of messages.flatMap((message) => message.split(/[.!?;\n]+/u))) {
    const said = foldWords(sentence);
    if (KEEP.some((rule) => rule.test(said))) kept = true;
    else if (RELEASE.some((rule) => rule.test(said))) kept = false;
  }
  return kept;
}

const CODE_LINE = /^\s*(?:import |from \S+ import |export |const |let |var |def |class |function |func |fn |pub |package |#include|using |public |private |return\b|if \(|for \(|while \(|\}|<\/?[a-z][^>]*>$)|[;{}]\s*$/u;

/** Whether a request carries source code in its own text, which leaves this machine with it. */
export function carriesSource(text: string): boolean {
  if (/```|~~~/u.test(text)) return true;
  return text.split("\n").filter((line) => CODE_LINE.test(line)).length >= 3;
}
