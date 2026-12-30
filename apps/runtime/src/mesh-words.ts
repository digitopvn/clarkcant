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
  "may tinh tram con cai cua toi ban minh tui tren o ben kia khac do nay machine computer node box station the my our your on at that this other one a pc".split(" "),
);

/** The parts of a name that tell one machine from another. */
function tellingWords(name: string): string[] {
  // "túi" (bag) folds to "tui" (me), so it is set aside as one word before the marks are taken off.
  const bags = /(?<![\p{L}\p{M}])túi(?![\p{L}\p{M}])/giu.test(name.normalize("NFC"));
  return [...new Set(foldWords(name).split(" ").filter((word) => word !== "" && (!ANY_MACHINE.has(word) || (bags && word === "tui"))))];
}

const MINE = /^(?:(?:tren |o )?(?:may|may tinh|laptop|pc) (?:cua (?:toi|minh|tui)|minh|tui)|(?:on )?my (?:machine|computer|laptop|pc|mac|device))$/u;
const THIS_MACHINE = /^(?:(?:tren |o )?(?:may|may tinh|laptop|pc) (?:nay|cua (?:toi|minh|tui)|minh|tui)|(?:o|tai) day|(?:on )?(?:this|my) (?:machine|computer|laptop|pc|mac|device)|here|local|locally)$/u;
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

/** Any machine at all, called by what it is: "máy đã ghép", "my other devices". */
const A_MACHINE = /\s(?:may|may tinh|may chu|thiet bi|laptop|macbook|pc|mac|machines?|computers?|devices?|workstations?|servers?|paired|ghep)\s/u;

/**
 * Whether a text may be about a machine this node is paired with. Said loosely on purpose: it decides what Clark is
 * offered to answer with, never what is done, and a node paired with none has nothing to say about them.
 */
export function speaksOfAMachine(text: string, machines: readonly NamedMachine[]): boolean {
  const others = machines.filter((machine) => !machine.here);
  return others.length > 0 && (A_MACHINE.test(` ${foldWords(text)} `) || others.some((machine) => namesMachine(text, machine, machines)));
}

const PLACE = /(?<= )(?:tren|o|sang|qua|bang|dung|on|onto|at|using) (?=\S)/gu;
const NOUN = "(?:may tinh|may|tram|laptop|macbook|pc|mac|machine|computer|workstation|station|server|box)";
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
/** "Nhờ Studio chạy", "let the GPU box run it", "send this to the Mac Studio": the machine as the one that is given the work. */
const GIVEN_TO = /(?<= )(?:nho|keu|bao|giao|cho|de|dung tam|let|have|ask|get|tell|can|could|use|to) (?=\S)/gu;
/** After "use" or "to" a name must end there: "use the Studio preset" speaks of a preset. */
const NAME_ENDS = new RegExp(`^(?: (?:to|for|as|chay|lam|render|xu ly|build|test)(?: |$)|${NO_MORE_OF_IT})`, "u");
/** "Mac Studio chạy test giùm tôi": its name first, then what it is to do, and not a question about what it does. */
const DOES = /^(?:oi )?(?:chay|lam|xu ly|render|build|giup|lo) (?!xong|toi dau|den dau|sao|the nao|chua|on khong|gi )(?!.* (?:chua|khong|a|ha|sao) $)/u;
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
  const wholly = (name: string): NamedMachine[] =>
    machines.filter((machine) => [machine.label, machine.called ?? machine.label].map((label) => withoutOwner(foldWords(label))).some((label) => label === name || tellingWords(label).join(" ") === name));
  for (const clause of text.split(/[,;:!?\n]+|\.\s/u)) {
    const said = ` ${foldWords(clause)} `;
    // Without its marks "dùng" (use) reads as "đừng" (do not).
    const marked = clause.normalize("NFC").toLowerCase();
    const uses = marked.includes("dùng") && !marked.includes("đừng");
    const ruledOut = (index: number): boolean => {
      const before = NOT_THERE.exec(said.slice(0, index))?.[0].trimStart();
      return before !== undefined && !(uses && before.startsWith("dung "));
    };
    for (const place of said.matchAll(PLACE)) {
      if (ruledOut(place.index)) continue;
      const after = withoutOwner(said.slice(place.index + place[0].length).trimEnd()).replace(STANDS_IN, "$1 ");
      const words = after.split(" ");
      const noun = MACHINE_FIRST.test(`${after} `) || (/^(?:o|tren|at) $/u.test(place[0]) && MACHINE_BEFORE.test(said.slice(0, place.index)));
      const named = MACHINE_LAST.exec(after)?.[0].split(" ").length;
      let match: NamedMachine[] = [];
      for (let length = Math.min(words.length, 8); length > 0 && match.length === 0; length -= 1) {
        const name = words.slice(0, length).join(" ");
        const whole = wholly(name);
        match = whole.length > 0 || !(noun || length === named) ? whole : found(machineNamed(name, machines));
      }
      for (const machine of match.length > 0 ? match : namedAsServer(after, machines, projects)) given.add(machine);
    }
    for (const giving of said.matchAll(GIVEN_TO)) {
      if (ruledOut(giving.index)) continue;
      const words = withoutOwner(said.slice(giving.index + giving[0].length).trimEnd()).replace(STANDS_IN, "$1 ").split(" ");
      const bare = /^(?:the|my|our|this|con|cai|chiec)$/u.test(words[0] ?? "") ? words.slice(1) : words;
      const beside = MACHINE_FIRST.test(`${words.join(" ")} `) ? 8 : (MACHINE_LAST.exec(words.join(" "))?.[0].split(" ").length ?? 0);
      const ends = (rest: readonly string[]): boolean => !/^(?:use|to) $/u.test(giving[0]) || NAME_ENDS.test(rest.length === 0 ? "" : ` ${rest.join(" ")}`);
      let match: NamedMachine[] = [];
      for (let length = Math.min(words.length, 8); length > 0 && match.length === 0; length -= 1) {
        if (length <= bare.length && ends(bare.slice(length))) match = wholly(bare.slice(0, length).join(" "));
        const name = words.slice(0, length).join(" ");
        // By part of a name, only when that part tells it from the others: "let the machine rest" names none.
        if (match.length === 0 && length <= beside && tellingWords(name).length > 0 && ends(words.slice(length))) match = found(machineNamed(name, machines));
      }
      for (const machine of match) given.add(machine);
    }
    for (const machine of machines) {
      const name = foldWords(machine.called ?? machine.label);
      if (name !== "" && (said === ` ${name} oi ` || (said.startsWith(` ${name} `) && DOES.test(said.slice(name.length + 2))))) given.add(machine);
    }
  }
  return [...given];
}

const found = (match: MachineMatch): NamedMachine[] => (match.kind === "one" ? [match.machine] : match.kind === "several" ? match.machines : []);

/** Whether a text asks for something to be stopped. "dừng" typed without its mark is "dùng" (use) unless what follows says so. */
export function asksToStop(text: string): boolean {
  const said = ` ${text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `
    // "Đừng dừng nó", "don't stop it": the opposite.
    .replace(/ (?:đừng|không|khỏi|chưa|don t|dont|do not|never|not)(?: (?:có|cần|phải|nên|được|muốn|have to|need to|want to))* (?:dừng|ngừng|ngưng|hủy|huỷ|tắt|stop|cancel|abort|kill)(?= )/gu, " ");
  return / (?:thôi khỏi|khỏi (?:chạy|làm|render|cần)|tắt (?:việc|nó|cái|hết|lệnh)|call it off|never mind|nevermind) | (?:dừng|ngừng|ngưng|hủy|huỷ|stop|cancel|abort|kill) | (?:dung|ngung|huy) (?:viec|lai|no|cai|het|lenh) /u.test(said);
}

/**
 * A text for the rules below: folded, with the words that only their marks tell apart kept apart. "Dùng" (use) is not
 * "đừng" (do not), "rời" (leave) not "rồi" (already), "ảnh" (picture) not "anh" (you).
 */
const foldApart = (text: string): string => {
  const apart: Record<string, string> = { dùng: "xai", đúng: "phai", chớ: "đừng", chị: "ba", rời: "ra khoi", rồi: "xong", ảnh: "hinh", đang: "hien", tại: "o" };
  return foldWords(text.normalize("NFC").toLowerCase().replace(/\p{L}+/gu, (word) => (Object.hasOwn(apart, word) ? apart[word]! : word)));
};

const COMPUTER = "(?:may tinh|may|laptop|pc)";
const COMPUTER_EN = "(?:machine|laptop|computer|mac|pc|device)";
/** Typed without its mark, "dùng máy GPU" reads as "đừng": what is forbidden is an act, and not a machine. */
const NO_VI = `(?:dung(?! (?:${COMPUTER}|mac|con|cai|server|gpu)\\b)|khong(?! (?:the|biet|hieu|nho|thay|ro)\\b)|khoi|cam|chang|chua)`;
const NO_EN = "(?:don t|dont|do not|never|without|not|no)";
/** "Không gửi được" says that sending failed. */
const SEND_VI = "(?:gui|dua|chuyen|day|copy|sao chep|chep|up|upload|tai|dang|chia se|mang)(?! (?:duoc|nhap|ky|xuat)\\b)";
const SEND_EN = "(?:send|sending|upload|uploading|copy|copying|move|moving|push|pushing|share|sharing|let|transfer|transferring)";
/** What is sent, up to where: a letter or a message to someone is not a file of theirs. */
const SENT = "(?:(?! (?:mail|email|emails|thu|tin|loi|message|messages|text|texts|invite|invites|reply)\\b) \\w+){0,8}";
const CLOUD_VI = "(?:cloud|dam may|(?:len|ra|qua|vao|sang) (?:mang|internet))";
const AWAY_VI = `(?:ra khoi|ra ngoai|ra may|khoi may|khoi laptop|(?:sang|len) may(?! (?:anh|hinh|chieu)\\b)|di dau|len dau|sang dau|di noi khac|cho (?:bat ky |bat cu )?ai|cho nguoi (?:khac|ngoai|la)|cho may khac)`;
const AWAY_EN = "(?:off|outside|out of|away|anywhere|elsewhere|(?:to|with) (?:anyone|anybody|others|other people)|to (?:another|other|any other|the other|any) (?:machine|machines|computer|laptop|server|device|node))";
/** "Máy này", and the ways of saying it is theirs. "Trên máy tối nay" is about tonight. */
const HERE_VI = `(?:tren|o|lai|trong|tai) ${COMPUTER} (?:nay|cua (?:toi|minh|tui)|minh|tui|toi(?! nay\\b))`;
const HERE_EN = `(?:on|in) (?:this|my) ${COMPUTER_EN}`;
const FILES_VI = "(?:(?:cai|may|nhung|cac|tam|buc|doan|bat ky|bat cu|tat ca|toan bo|bo) )*(?:file|tep|tap tin|video|clip|hinh|tai lieu|ma nguon|du lieu|gi)";
const FILES_EN = "(?:(?:the|this|that|these|those|my|our|any|all|of) )*(?:files?|videos?|clips?|footage|photos?|pictures?|images?|documents?|data|source)";
/** Carrying something off. Only what forbids it uses this: "đếm" and "đêm" read as "đem" without their marks. */
const CARRY_VI = `(?:${SEND_VI}|dem(?! duoc\\b))`;
/** A sentence about the files themselves, so "mở file để ở máy này" says nothing about where they may go. */
const THE_FILES_VI = `^(?:(?:cu|con|thi|nhung|va) )*${FILES_VI}(?: (?:nay|do|kia))?(?: (?:thi|cu|chi|phai|se|van|nen))*`;
/** "Không gửi được" says it failed, and "không gửi file đi à" asks. */
const GONE_VI = "di(?=$| (?:dau|noi|cho|nhe|nha|thoi|het|ca|nua(?! thi)|giup|day)\\b)";
/** "Chưa gửi file đi" reports that nothing went yet. It forbids nothing, unlike "chưa được gửi". */
const FORBID_VI = `(?!chua (?!duoc\\b))${NO_VI}`;

/** "Đừng gửi mã nguồn ra khỏi máy này", "don't send source off this laptop", "giữ mọi thứ trên máy này". */
const KEEP = [
  new RegExp(`\\b${NO_VI}(?: \\w+){0,4} ${SEND_VI}${SENT} ${AWAY_VI}\\b`, "u"),
  new RegExp(`\\b(?:dung|cam|khoi|khong (?:duoc|can|nen|cho|cho phep))(?: \\w+){0,2} (?:gui|dua|chia se)(?! duoc\\b) ${FILES_VI}\\b`, "u"),
  /\b(?:khong|dung|cam)(?: \w+){0,2} (?:de|cho) (?:bat ky |bat cu )?ai (?:khac )?(?:xem|coi|doc|thay)\b/u,
  new RegExp(`(?<!\\b(?:khong|dung|khoi|chang)(?: \\w+)? )\\bgiu\\b(?: \\w+){0,8} ${HERE_VI}\\b`, "u"),
  new RegExp(`\\bgiu (?:lai )?${FILES_VI}\\b(?: \\w+){0,3} (?:o|tai|lai) day\\b`, "u"),
  new RegExp(`\\b(?:khong|dung|cam|chang)\\b(?: \\w+){0,5} (?:ra|roi) khoi (?:khoi )?(?:${COMPUTER}|nha|day)\\b`, "u"),
  // "Chỉ xử lý trên máy này", "video này để ở máy này thôi".
  new RegExp(`\\bchi (?:xu ly|chay|lam|luu|giu|de|xai|dung|render|doc|mo|o)\\b(?: \\w+){0,5} (?:${HERE_VI}|noi bo)\\b`, "u"),
  new RegExp(`\\b${HERE_VI} (?:thoi|khong thoi)\\b`, "u"),
  // "Đừng gửi file đi", "đừng đem file qua máy khác", "đừng để ảnh ra ngoài".
  new RegExp(`\\b${FORBID_VI}(?: \\w+){0,2} ${CARRY_VI} (?:${FILES_VI}(?: (?:nay|do|kia))? )${GONE_VI}\\b`, "u"),
  new RegExp(`\\b${FORBID_VI}(?: \\w+){0,4} ${CARRY_VI}${SENT} (?:${AWAY_VI}|qua may(?! (?:anh|hinh|chieu)\\b))\\b`, "u"),
  new RegExp(`\\b(?:dung|khong duoc|cam) de ${FILES_VI}(?: (?:nay|do|kia))? (?:lot )?ra ngoai\\b(?! (?:khung|le|vien|o|hop|man hinh|trang|cot|bang)\\b)`, "u"),
  new RegExp(`\\b(?:khong duoc|dung de|cam)(?: \\w+){0,3} roi (?:khoi )?${COMPUTER} nay\\b`, "u"),
  new RegExp(`\\b${COMPUTER} nay(?: \\w+){0,3} dung ${CARRY_VI} (?:no )?${GONE_VI}\\b`, "u"),
  // "Giữ file tại chỗ", "xử lý tại chỗ thôi".
  /\b(?:giu|xu ly|lam|chay|render)(?: \w+){0,4} (?:o|tai) cho(?: (?:thoi|nhe|nha|di))*$/u,
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,4} ${SEND_EN}\\b${SENT} ${AWAY_EN}\\b`, "u"),
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,2} (?:send|sending|share|sharing|transfer|transferring) ${FILES_EN}\\b`, "u"),
  // "Leave the files here". "Leave it here" alone is how people stop.
  new RegExp(`(?<!\\b(?:don t|dont|do not|never|not|can|may|did|do|does|have|has)(?: \\w+)? )\\bleave (?:${FILES_EN}(?: \\w+){0,2}? (?:${HERE_EN}|here)|(?:it|them|everything) ${HERE_EN})\\b(?! alone\\b)`, "u"),
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,2} (?:take|move|get) (?:${FILES_EN}|it|them) (?:off|out of|away from) (?:this|my|the) ${COMPUTER_EN}\\b(?! learning\\b)`, "u"),
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,2} put (?:${FILES_EN}|it|them) on (?:another|any other|some other) ${COMPUTER_EN}\\b(?! (?:screen|monitor|display))`, "u"),
  new RegExp(`\\b(?:must not|mustn t|may not|can t|cannot|should not|shouldn t|never|not to) be (?:sent|copied|moved|taken|transferred) (?:off|out of|away from|to (?:another|any other))(?: (?:this|my|the))? ${COMPUTER_EN}\\b(?!(?: \\w+)? (?:because|since)\\b)`, "u"),
  new RegExp(`\\b${FILES_EN} (?:does not|doesn t|do not|don t) leave (?:this|my|the) ${COMPUTER_EN}\\b`, "u"),
  new RegExp(`(?<!\\b(?:if|can t|cannot|couldn t|unable to|did|do|does)(?: \\w+)? )\\b(?:process|handle|work on) (?:it|this|them|${FILES_EN}) locally\\b`, "u"),
  new RegExp(`(?<!\\b(?:don t|dont|do not|never|not)(?: \\w+)? )\\bkeep\\b(?: \\w+){0,8} ${HERE_EN}\\b`, "u"),
  new RegExp(`\\bkeep(?: (?:\\w+ ){1,5}(?:local|locally)(?! to\\b)| ${FILES_EN} here)\\b`, "u"),
  new RegExp(`\\b(?:stays?|remains?)(?: \\w+){0,2} (?:local|${HERE_EN})\\b|\\b${FILES_EN} (?:stays?|remains?) here\\b`, "u"),
  new RegExp(`\\bonly (?:(?:run|process|do|keep|render|store|handle)(?: \\w+){0,3} )?(?:locally|${HERE_EN})\\b|\\b(?:locally|local|${HERE_EN}) only\\b`, "u"),
  /\b(?:must not|mustn t|may not|can t|cannot|should not|shouldn t|don t let \w+(?: \w+){0,4}|never|nothing|not) (?:\w+ )?leaves? (?:this|my|the) (?:machine|laptop|computer|mac|pc|device)\b/u,
  new RegExp(`\\b(?:don t|dont|do not|never) (?:let|want)(?: \\w+){1,6} (?:leave|leaving) (?:this|my|our|the) (?:${COMPUTER_EN}|house|home|office|building|network)\\b`, "u"),
];

/** What may follow "máy này" in a request to leave the files there. Anything else makes it talk about them. */
const STAYS_THERE = "(?=$| (?:thoi|nhe|nha|luon|di|a|chu|duoc khong|giup|cho (?:toi|minh|tui)|khong|dung|va|nhe nha)\\b)(?! (?:khong|dung) (?:de|giu) )";
/** "Để file ở máy này", "video này phải ở lại máy này". Said as a question, these ask where the files are. */
const KEEP_STATED = [
  new RegExp(`(?<!\\b(?:khong|dung|khoi|chang)(?: \\w+)? )\\bde (?:(?:nguyen|yen) )?${FILES_VI}(?: \\w+){0,2} ${HERE_VI}${STAYS_THERE}`, "u"),
  new RegExp(`${THE_FILES_VI} (?:de|nam|giu|o yen|o lai|o)(?: (?:yen|lai|nguyen))? ${HERE_VI}${STAYS_THERE}`, "u"),
];
const ASKS_WHERE = /(?:^|\s)(?:à|hả|chưa|nhỉ|đâu rồi)\s*$/u;

/** No cloud service: "đừng gửi lên đám mây", "don't upload it", "không dùng cloud". Their own machines are not one. */
const NO_CLOUD = [
  new RegExp(`\\b${NO_VI}(?: \\w+){0,4} ${SEND_VI}${SENT} ${CLOUD_VI}\\b`, "u"),
  new RegExp(`\\b${NO_VI}(?: \\w+){0,2} (?:up|upload)(?! duoc\\b)\\b`, "u"),
  new RegExp(`\\b(?:khong|dung|khoi|cam|chang)(?: \\w+){0,3} (?:xai|dung|su dung|qua|len|nho|bang) (?:\\w+ ){0,2}(?:cloud|dam may)\\b`, "u"),
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,4} ${SEND_EN}\\b${SENT} (?:to (?:the |a |any )?cloud|online|to the (?:internet|web))\\b`, "u"),
  new RegExp(`\\b${NO_EN}\\b(?: \\w+){0,2} upload(?:ing)?\\b`, "u"),
  /\b(?:don t|dont|do not|never|without|not)(?: \w+){0,2} (?:use|using|through|via) (?:\w+ ){0,2}cloud\b/u,
  new RegExp(`\\b(?:khong|dung|cam)(?: \\w+){0,2} (?:muon|de|duoc|cho)(?: \\w+){1,6} ${CLOUD_VI}\\b`, "u"),
  /\b(?:never|not)(?: \w+){0,2} (?:get|gets|be) (?:uploaded|shared|sent (?:out|online))\b|\bnothing (?:\w+ ){0,3}(?:online|to the (?:cloud|internet|web))\b/u,
  // "Làm offline thôi", "offline only", "keep my files private".
  /\b(?:lam|xu ly|chay|giu|run|work|process|keep|do)(?: \w+){0,3} offline\b|\boffline (?:thoi|only)\b|\bnoi bo thoi\b/u,
  /\bkeep(?: \w+){1,5} (?:private|confidential)\b|\bgiu(?: \w+){0,5} (?:rieng tu|bi mat|kin)\b/u,
  /\bno cloud(?: (?:for|please|services?|uploads?|storage|at all)\b|$)/u,
  /(?<!\b(?:are|is|was|were|see|saw|have|has|had) )\bno uploads?(?: (?:for|please|at all)\b|$)/u,
  // "Đừng tải file lên", "giữ nội bộ", "file riêng tư, đừng gửi".
  new RegExp(`\\b(?:dung|khoi|cam|khong (?:duoc|can|nen|cho))(?: \\w+){0,2} tai (?:${FILES_VI}(?: (?:nay|do|kia))? )?len\\b(?! duoc\\b)`, "u"),
  /\bgiu(?: \w+){0,4} noi bo\b/u,
  /\b(?:rieng tu|bi mat)(?: \w+){0,3} dung (?:gui|dua|chia se)\b/u,
];

/** "Sao không gửi được?", "why didn't you send it?" ask about what happened. */
const ASKS_WHY = /^(?:(?:ma|the|vay) )?(?:sao|tai sao|vi sao|why|how come)\b/u;

/** Taking it back: "giờ gửi được rồi", "you can send it now". */
const RELEASE = [
  new RegExp(`\\b(?:co the|duoc phep|cho phep|cu)\\b(?: \\w+){0,2} ${SEND_VI}\\b`, "u"),
  /\b(?:gui|dua|chuyen|day|copy|sao chep|chep|up|upload|tai|dang|chia se|mang)(?: \w+){0,6} (?:duoc (?:xong|roi)|cung duoc|thoai mai)\b/u,
  /\b(?:you (?:can|may)(?: now)?|it s (?:ok|okay|fine) to|go ahead and|feel free to) (?:send|upload|copy|share|move|push)\b/u,
];
const FORBIDS = new RegExp(`\\b(?:${NO_VI}|${NO_EN})\\b`, "u");
const SENDS = new RegExp(`\\b(?:${SEND_VI}|send|upload|copy|move|share|transfer)\\b`, "u");

/**
 * Whether the person asked that their files stay on this machine, as their words stand now: what they said last about
 * it counts. `messages` are theirs, oldest first. A sentence that both allows and forbids forbids.
 *
 * A machine of theirs is no cloud service. One they named for the work may have the files when the cloud is all they
 * ruled out, and one they send the files to by name has them whatever they said before.
 */
export function keepsFilesHere(messages: readonly string[], machines: readonly NamedMachine[], projects: readonly string[]): boolean {
  const namesAnother = (text: string): boolean => machinesGivenAsPlace(text, machines, projects).some((machine) => !machine.here);
  let kept: "all" | "cloud" | undefined;
  for (const sentence of messages.flatMap((message) => message.split(/[.!?;\n]+/u))) {
    const said = foldApart(sentence);
    if (ASKS_WHY.test(said)) continue;
    const stated = !ASKS_WHERE.test(sentence.normalize("NFC").toLowerCase()) && KEEP_STATED.some((rule) => rule.test(said));
    if (stated || KEEP.some((rule) => rule.test(said))) kept = "all";
    else if (NO_CLOUD.some((rule) => rule.test(said))) kept ??= "cloud";
    else if (RELEASE.some((rule) => rule.test(said)) || (SENDS.test(said) && !FORBIDS.test(said) && namesAnother(sentence))) kept = undefined;
  }
  return kept === "all" || (kept === "cloud" && !messages.some(namesAnother));
}

const CODE_LINE = /^\s*(?:import |from \S+ import |export |const |let |var |def |class |function |func |fn |pub |package |#include|using |public |private |return\b|if \(|for \(|while \(|\}|<\/?[a-z][^>]*>$)|[;{}]\s*$/u;

/** Whether a request carries source code in its own text, which leaves this machine with it. */
export function carriesSource(text: string): boolean {
  if (/```|~~~/u.test(text)) return true;
  return text.split("\n").filter((line) => CODE_LINE.test(line)).length >= 3;
}
