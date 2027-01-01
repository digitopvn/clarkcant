/**
 * Read a request for pictures of one project's website, in whatever order and words it was said.
 *
 * Every word has to be known. A project the person did not mean, a “not”, an “or”, a condition, an address and a second
 * errand all bring a word that is not on the lists below, so the request is refused rather than half understood. Nothing
 * here decides what may be captured: it only says which of the few known views were named.
 */

export type CaptureSlot = "overview" | "section" | "dashboard";

export interface CaptureWords {
  /** Several pictures were asked for without naming the home page alone, so a second public page may join it. */
  multiple: boolean;
  dashboard: boolean;
  readme: boolean;
  /** The person named the page with the prices. */
  pricing: boolean;
  /** The views in the order they were named. A second public page nobody named follows the home page. */
  order: CaptureSlot[];
  /** A project, or a word standing where its name would, was said. */
  named: boolean;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
const words = (list: string) => new Set(list.split(/\s+/u).filter(Boolean));

/** Said around a request without changing it. Vietnamese is written here without its marks. */
const AROUND = words(`
  please clark hey hi ok okay thanks thank you a an the of its it me us my our i we need needs want like would could can will now just only both
  and then also plus one two three four few some several couple bunch nice good new latest public main project from on at as well too again
  oi giup gium ho dum minh toi tui em anh chi ban cau voi va cung cac nhung mot hai ba bon vai may so it cai tam buc chiec cua du an cong khai
  nhe nha nhen a nay di luon roi xong sau do can muon xin lam on cam dep moi ngay bay gio ca lan thoi them nua lai tren tu
`);
const ACTIONS = words("take capture grab get snap shoot chup lay");
/** These put something somewhere, so they need the README as the place. */
const PLACING = words("add put insert include place embed dua chen gan nhet bo dat");
/** Never a project's name: these say where, whether or when, so what they stand beside is another request. */
const NOT_A_NAME = words(`
  to into onto in inside for with without not no never dont or if when after before button file folder this that
  vao vo len trong cho de voi khong dung hoac hay neu khi truoc nut tep thu muc
`);
const SEVERAL = words("few some several couple bunch two three four vai may nhung cac hai ba bon");

/** Longest first, each as one word that the lists below know. */
const PHRASES: readonly [RegExp, string][] = [
  [/\b(?:pricing|prices|price|plans)(?: (?:page|section|table))?\b|\b(?:trang )?(?:bang )?gia(?: ca)?\b/gu, " _pricing "],
  [/\b(?:admin|management) (?:page|panel|dashboard)\b|\bdashboards?(?: page)?\b|\b(?:trang |man hinh )?(?:bang dieu khien|quan tri|quan ly)\b/gu, " _dashboard "],
  [/\b(?:quick ?start|getting started|guides?|docs|documentation)(?: page)?\b|\b(?:trang )?(?:huong dan|tai lieu)\b/gu, " _guide "],
  [/\bhero(?: (?:shot|section|image|banner|area))?\b/gu, " _home _picture "],
  [/\b(?:home|landing|front|main) ?page\b|\btrang (?:chu|dau|chinh)\b/gu, " _home "],
  [/\bweb ?(?:site|page)s?\b|\bsite\b|\btrang(?: web)?\b|\bweb\b|\bpage\b/gu, " _site "],
  [/\bscreen ?shots\b|\b(?:pictures|photos|images|shots)\b/gu, " _pictures "],
  [/\bscreen ?shot\b|\b(?:picture|photo|image|shot)\b|\bman hinh\b|\bhinh(?: anh)?\b/gu, " _picture "],
];

const HELP = "(?:please|clark|hey|hi|ok|giup minh|giup toi|giup tui|giup em|giup|hay)";
const UPDATE = "(?:cap nhat|lam moi|update|refresh)(?: lai)?(?: (?:the|all|cac|may|nhung|het))*";
const SHOTS = "(?:_picture(?: chup)?(?: man hinh)?|(?:hinh|anh)(?: anh)?(?: chup)?(?: man hinh)?|(?:screen ?)?shots|pictures|photos|images)";
const PAGE = "(?: (?:trang chu|trang gia|home ?page|pricing page))?";
const TAIL = "(?: (?:di|nhe|nha|voi|giup|giup minh|giup tui|please))*[ .!]*$";

/**
 * “Cập nhật ảnh trong README” names no page: it asks for new pictures of the public website, to go where the earlier
 * ones are. It is read before anything else, because it has no word for taking a picture.
 */
function asksForNewPictures(said: string): boolean {
  const readme = "(?:the |its |our |my |file |du an |project )*(?:@(?:['’]s)? )?read ?me(?:\\.md)?";
  const whose = "(?: (?:(?:of|for|cua)(?: the| project| du an)* @|cua (?:no|minh|toi|tui)))?";
  const tidy = said.replaceAll(/ {2,}/gu, " ");
  return new RegExp(`^ (?:${HELP},? )*${UPDATE} (?:${SHOTS}${PAGE} (?:in|on|of|trong|o|cua) ${readme}${whose}|${readme} ${SHOTS}${whose})${TAIL}`, "u")
    .test(tidy);
}

/**
 * @param text one message, in lower case and composed form
 * @param name the project's name in the same form, or nothing to find out whether some project could stand there
 */
export function readCaptureWords(text: string, name: string | undefined): CaptureWords | undefined {
  let said = text;
  if (name !== undefined) {
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,99}$/u.test(name) || !said.includes(name)) return;
    if (/(?:^| )(?:or|and|hay|hoặc|và|not|không|đừng)(?: |$)/u.test(name)) return;
    said = said.replaceAll(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_-])${name}(?![\\p{L}\\p{M}\\p{N}_-])`, "gu"), "@");
    if (!said.includes("@")) return;
  }
  // “ảnh” is a picture and “anh” a person, but only somebody who writes the marks makes that difference.
  said = said.replaceAll(/(?<!\p{L})ảnh(?!\p{L})/gu, " _picture ").replaceAll(/(?<!\p{L})hãy(?!\p{L})/gu, " ");
  // Likewise "túi" is a bag, and "tui" the person speaking.
  said = said.replaceAll(/(?<!\p{L})túi(?!\p{L})/gu, " bag ");
  const marked = /[^\p{ASCII}]/u.test(text);
  said = " " + fold(said).replaceAll(/["'“‘]@["'”’]/gu, "@").replaceAll(/@['’]s(?![\p{L}])/gu, "@").replaceAll(/\bi['’]d like\b/gu, "i would like")
    .replaceAll(/\bwould you mind (?:taking|capturing|getting|grabbing)\b/gu, "would you take") + " ";
  if (name === undefined) said = said.replaceAll(/(?<= )[\p{L}\p{N}_-]+['’]s(?= )/gu, "@");
  // A question asks for the pictures only when it is a polite way to say so.
  const polite = /^ (?:(?:hey |hi |ok )?clark,? )?(?:can|could|would|will) you /u.test(said);
  const asked = /[ ,](?:co )?(?:duoc|dc) (?:khong|ko|hong|chu|k)(?: (?:nhi|a|vay|nhe|em|anh|ban|clark))?[ ?.!]*$/u;
  said = asked.test(said) ? said.replace(asked, " ") : said.replace(polite ? /[?.!]+ $/u : /[.!]+ $/u, " ");
  said = said.replace(/^ (?:(?:hey |hi |ok )?clark(?: oi)?,? )?hay /u, " ");
  if (asksForNewPictures(said)) {
    const pricing = /\b(?:trang gia|pricing page)\b/u.test(said);
    const home = /\b(?:trang chu|home ?page)\b/u.test(said);
    return {
      multiple: !home, dashboard: false, readme: true, pricing,
      order: pricing && !home ? ["section", "overview"] : ["overview", "section"],
      named: said.includes("@"),
    };
  }
  // The README, with what is done there: “to the README”, “rồi nhét vô README”, “Multix's README needs …”.
  const other = name === undefined ? "(?:[\\p{L}\\p{N}_-]+ )?" : "";
  const file = "(?:the |its |their |our |my |file |tep |trong |project |du an |@ )*(?:project |du an )?" + other + "read ?me(?:\\.md)?(?: file)?(?: (?:of|for|cua)(?: the| project| du an)* @(?: project)?| @| cua (?:no|minh|toi|tui))?";
  const before = said;
  let readme = false;
  const place = (pattern: string) => {
    said = said.replaceAll(new RegExp(pattern, "gu"), (whole: string) => {
      readme = true;
      return whole.includes("@") ? " @ " : " ";
    });
  };
  place(`,? (?:(?:and|then|to|de|va|roi|sau do) )*(?:(?:add|put|insert|place|embed|include|use|drop|dua|them|chen|gan|nhet|bo|dat|dan|cho|lam|dung) )?(?:(?:them|it|those|chung|no|ca|luon|het) )*(?:in|into|inside|to|for|on|onto|vao|vo|cho|trong|len)(?: trong| cho)? ${file}(?= |,)`);
  place(`,? (?:va )?de (?:lam|minh hoa|cap nhat) ${file}(?= |,)`);
  place(`^ (?:(?:please|clark|hey|giup minh|giup toi|giup tui|giup) )*(?:update|illustrate|cap nhat|minh hoa) ${file} (?:with|using|bang|voi)(?= )`);
  place(`^ ${file} (?:needs|need|can|dang can)(?= )`);
  // “Bỏ … trong README” takes a picture out. Page 3 and the page somebody has in front of them are no website.
  if (/^ (?:(?:please|clark|giup minh|giup toi|giup tui|giup) )*bo (?!.* (?:vao|vo) )/u.test(before)) return;
  if (/\b(?:trang|page)(?: so| number)? \d|\btrang nay\b/u.test(said)) return;
  // A picture somebody needs, or gets from the site, may be another picture. A screenshot, or a picture “of” the site, is not.
  const taken = /\b(?:screen ?)?shots?\b|\bman hinh\b/u.test(said);
  // At the start it is what to do, and elsewhere the thing to make.
  said = said.replace(/^ ((?:(?:please|clark|hey|hi|ok|can|could|would|will|you),? )*)screen ?shot (?!of )/u, " $1capture ");
  for (const [phrase, word] of PHRASES) said = said.replaceAll(phrase, word);
  // For somebody, or for the project itself. For anything else is a purpose nobody here can serve.
  said = said.replaceAll(/ (?:for|cho) (?=(?:(?:the|project|du an|cai) )*@|(?:me|us|minh|toi|tui|em|anh|chi)[ ,])/gu, " ");
  // A pause may stand between complete clauses. Any other mark could hide a second errand or an address.
  const parts = said.replaceAll(/,(?= )|\.(?= )/gu, " ").split(" ").filter(Boolean);
  const seen = new Set<string>();
  const unknown: number[] = [];
  parts.forEach((part, index) => {
    const known = part === "@" || part.startsWith("_") || /^[1-9]$/u.test(part) || AROUND.has(part) || ACTIONS.has(part) || PLACING.has(part);
    if (!known) unknown.push(index);
    seen.add(!marked && part === "anh" ? "_picture" : part);
  });
  let named = seen.has("@");
  if (name === undefined) {
    // One run of unknown words can be a project's name when it stands where a name would.
    const first = unknown[0];
    const last = unknown.at(-1);
    if (first !== undefined && last !== undefined) {
      if (last - first !== unknown.length - 1 || unknown.length > 4 || unknown.some((index) => NOT_A_NAME.has(parts[index] ?? "") || !/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(parts[index] ?? ""))) return;
      named = /^(?:of|cua|an|project)$/u.test(parts[first - 1] ?? "") || /^_(?:site|home|dashboard|guide|pricing)$/u.test(parts[first - 1] ?? "") ||
        (parts[last + 1] ?? "").startsWith("_");
      if (!named) return;
    }
  } else if (unknown.length > 0) return;
  const has = (list: Iterable<string>) => [...list].some((word) => seen.has(word));
  if (!readme && !taken && !has(["take", "capture", "snap", "shoot", "chup"]) && !/_pictures? +(?:(?:of|cua) |_)/u.test(said)) return;
  const wants = has(ACTIONS) || ["need", "needs", "want", "can", "muon"].some((word) => seen.has(word)) || /\bwould like\b/u.test(said) ||
    readme || (has(["_picture", "_pictures"]) && seen.has("them"));
  const picture = has(["_picture", "_pictures", "chup", "capture", "snap"]);
  if (!wants || !picture || (has(PLACING) && !readme) || !has(["_home", "_site", "_guide", "_pricing"])) return;
  const pricing = seen.has("_pricing");
  const at = (...names: string[]) => parts.findIndex((part) => names.includes(part));
  const second = at("_pricing", "_guide");
  // “The website” is the home page, unless it only says whose guide or prices are meant.
  const home = seen.has("_home") ? at("_home") : second < 0 ? at("_site") : -1;
  const rank: Record<CaptureSlot, number> = { overview: home, section: second < 0 ? home + 0.5 : second, dashboard: at("_dashboard") };
  const order = (["overview", "section", "dashboard"] as const).filter((slot) => slot !== "dashboard" || rank.dashboard >= 0)
    .toSorted((one, other) => rank[one] - rank[other]);
  const several = seen.has("_pictures") || has(SEVERAL) || parts.some((part) => /^[2-9]$/u.test(part));
  return {
    multiple: pricing || seen.has("_guide") || (several && !seen.has("_home")),
    dashboard: seen.has("_dashboard"),
    readme,
    pricing,
    order,
    named,
  };
}
