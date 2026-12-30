import type { DeinflectCandidate, DictionaryRequiredPos } from "./dictionary-types";
import { normalizeLookupText } from "./translation-cache";

// Pure Japanese deinflector — zero dependencies, zero I/O.
// Generates deterministic stem candidates with required POS constraints;
// verification against real dictionary entries is performed later by dictionary-db.ts.

export const JP_DEINFLECT_MAX_DEPTH = 4;

// Bitflags for internal morphological chaining states.
const S_ANY = 1 << 0; // Surface / unchained input
const S_V1 = 1 << 1; // Ichidan dictionary form (-る)
const S_V5 = 1 << 2; // Godan dictionary form
const S_VK = 1 << 3; // 来る / くる
const S_VS = 1 << 4; // する / ~する
const S_ADJI = 1 << 5; // i-adjective (-い)
const S_ADJN = 1 << 6; // na-adjective stem
const S_TE_V1 = 1 << 7; // Te-form intermediate (ichidan / derived ichidan)
const S_TE_V5 = 1 << 8; // Te-form intermediate (godan)
const S_TE_IRREG = 1 << 9; // Te-form intermediate (suru/kuru)
const S_DERIVED_V1 = 1 << 10; // Derived ichidan form (potential/passive/causative/progressive/aspect)
const S_NOUN = 1 << 11; // Noun stem (copula inflections: 学生だった, 学生じゃない, etc.)
const S_DERIVED_V5U = 1 << 12; // Derived godan-u auxiliary (~てしまう / ~ちゃう / ~じゃう)
const S_DERIVED_V5K = 1 << 13; // Derived godan-k auxiliary (~ておく / ~とく / ~どく)
const S_DERIVED_ADJI = 1 << 14; // Derived i-adjective auxiliary (~たい / ~やすい / ~にくい)

const S_VERB_V1_LIKE = S_V1 | S_DERIVED_V1;
const S_ADJI_LIKE = S_ADJI | S_DERIVED_ADJI;
const S_FINAL_DICT = S_V1 | S_V5 | S_VK | S_VS | S_ADJI | S_ADJN | S_NOUN;
const S_CHAINABLE =
  S_TE_V1 | S_TE_V5 | S_TE_IRREG | S_DERIVED_V1 | S_DERIVED_V5U | S_DERIVED_V5K | S_DERIVED_ADJI;

interface DeinflectRule {
  kanaIn: string;
  kanaOut: string;
  /** Which current states can fire this rule */
  fromStates: number;
  /** Resulting state after reversing this inflection */
  toState: number;
  /** Required dictionary POS if `toState` is a final dictionary state */
  requiredPos: DictionaryRequiredPos;
  /** Thai description of the reversed inflection */
  label: string;
  /** Minimum stem length remaining after stripping kanaIn (default 1) */
  minStemLength?: number;
}

interface GodanRow {
  dict: string;
  iRow: string;
  aRow: string;
  eRow: string;
  oRow: string;
  pos: DictionaryRequiredPos;
}

const GODAN_ROWS: readonly GodanRow[] = [
  { dict: "う", iRow: "い", aRow: "わ", eRow: "え", oRow: "お", pos: "v5u" },
  { dict: "く", iRow: "き", aRow: "か", eRow: "け", oRow: "こ", pos: "v5k" },
  { dict: "ぐ", iRow: "ぎ", aRow: "が", eRow: "げ", oRow: "ご", pos: "v5g" },
  { dict: "す", iRow: "し", aRow: "さ", eRow: "せ", oRow: "そ", pos: "v5s" },
  { dict: "つ", iRow: "ち", aRow: "た", eRow: "て", oRow: "と", pos: "v5t" },
  { dict: "ぬ", iRow: "に", aRow: "な", eRow: "ね", oRow: "の", pos: "v5n" },
  { dict: "ぶ", iRow: "び", aRow: "ば", eRow: "べ", oRow: "ぼ", pos: "v5b" },
  { dict: "む", iRow: "み", aRow: "ま", eRow: "め", oRow: "も", pos: "v5m" },
  { dict: "る", iRow: "り", aRow: "ら", eRow: "れ", oRow: "ろ", pos: "v5r" },
];

const RULES: readonly DeinflectRule[] = [
  // ── 1. Exact Irregular Whole/Suffix Shortcuts (Suru, Kuru, Iku, Ii) ────────
  { kanaIn: "しませんでした", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "していません", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ (ปฏิเสธสุภาพ)", minStemLength: 0 },
  { kanaIn: "していました", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ (อดีตสุภาพ)", minStemLength: 0 },
  { kanaIn: "しています", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ (สุภาพ)", minStemLength: 0 },
  { kanaIn: "していない", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ (ปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "していた", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ (อดีต)", minStemLength: 0 },
  { kanaIn: "している", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "กำลังทำ", minStemLength: 0 },
  { kanaIn: "しなかった", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธอดีต", minStemLength: 0 },
  { kanaIn: "しなくては", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "しなければ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "しなくちゃ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "しなきゃ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "しないで", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปขอร้องปฏิเสธ (อย่า)", minStemLength: 0 },
  { kanaIn: "しました", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "しません", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธสุภาพ", minStemLength: 0 },
  { kanaIn: "しましょう", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปชักชวนสุภาพ", minStemLength: 0 },
  { kanaIn: "します", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปสุภาพ", minStemLength: 0 },
  { kanaIn: "しない", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธ", minStemLength: 0 },
  { kanaIn: "しねえ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "せず", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธ (โดยไม่)", minStemLength: 0 },
  { kanaIn: "せずに", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปปฏิเสธ (โดยไม่)", minStemLength: 0 },
  { kanaIn: "した", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "したり", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "ยกตัวอย่างการกระทำ", minStemLength: 0 },
  { kanaIn: "して", kanaOut: "する", fromStates: S_ANY | S_TE_IRREG, toState: S_VS, requiredPos: "vs", label: "รูป -て", minStemLength: 0 },
  { kanaIn: "すれば", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "したら", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "しよう", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปตั้งใจ/ชักชวน", minStemLength: 0 },
  { kanaIn: "しろ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปคำสั่ง", minStemLength: 0 },
  { kanaIn: "せよ", kanaOut: "する", fromStates: S_ANY, toState: S_VS, requiredPos: "vs", label: "รูปคำสั่ง (ทางการ)", minStemLength: 0 },
  { kanaIn: "したい", kanaOut: "する", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VS, requiredPos: "vs", label: "รูปแสดงความต้องการ", minStemLength: 0 },
  { kanaIn: "しやすい", kanaOut: "する", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VS, requiredPos: "vs", label: "ทำได้ง่าย", minStemLength: 0 },
  { kanaIn: "しにくい", kanaOut: "する", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VS, requiredPos: "vs", label: "ทำได้ยาก", minStemLength: 0 },
  { kanaIn: "し始める", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "เริ่มทำ", minStemLength: 0 },
  { kanaIn: "しはじめる", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "เริ่มทำ", minStemLength: 0 },
  { kanaIn: "し続ける", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "ทำต่อเนื่อง", minStemLength: 0 },
  { kanaIn: "しつづける", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "ทำต่อเนื่อง", minStemLength: 0 },
  { kanaIn: "しすぎる", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "ทำมากเกินไป", minStemLength: 0 },
  { kanaIn: "し過ぎる", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "ทำมากเกินไป", minStemLength: 0 },
  { kanaIn: "される", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "รูปถูกกระทำ", minStemLength: 0 },
  { kanaIn: "させる", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "รูปให้กระทำ", minStemLength: 0 },
  { kanaIn: "させられる", kanaOut: "する", fromStates: S_ANY | S_DERIVED_V1, toState: S_VS, requiredPos: "vs", label: "รูปถูกให้กระทำ", minStemLength: 0 },

  // 来る (kanji + kana irregular)
  { kanaIn: "来ませんでした", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "来ています", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "กำลังทำ (สุภาพ)", minStemLength: 0 },
  { kanaIn: "来ている", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "กำลังทำ", minStemLength: 0 },
  { kanaIn: "来なかった", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธอดีต", minStemLength: 0 },
  { kanaIn: "来なくては", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "来なければ", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "来なくちゃ", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "来なきゃ", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "来ないで", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปขอร้องปฏิเสธ (อย่า)", minStemLength: 0 },
  { kanaIn: "来ました", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "来ません", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธสุภาพ", minStemLength: 0 },
  { kanaIn: "来ます", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปสุภาพ", minStemLength: 0 },
  { kanaIn: "来ない", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธ", minStemLength: 0 },
  { kanaIn: "来ねえ", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "来た", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "来たら", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "来たり", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ยกตัวอย่างการกระทำ", minStemLength: 0 },
  { kanaIn: "来れば", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "来よう", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปตั้งใจ/ชักชวน", minStemLength: 0 },
  { kanaIn: "来い", kanaOut: "来る", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปคำสั่ง", minStemLength: 0 },
  { kanaIn: "来たい", kanaOut: "来る", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VK, requiredPos: "vk", label: "รูปแสดงความต้องการ", minStemLength: 0 },
  { kanaIn: "来て", kanaOut: "来る", fromStates: S_ANY | S_TE_IRREG, toState: S_VK, requiredPos: "vk", label: "รูป -て", minStemLength: 0 },
  { kanaIn: "来られる", kanaOut: "来る", fromStates: S_ANY | S_DERIVED_V1, toState: S_VK, requiredPos: "vk", label: "รูปสามารถ/ถูกกระทำ", minStemLength: 0 },
  { kanaIn: "来させる", kanaOut: "来る", fromStates: S_ANY | S_DERIVED_V1, toState: S_VK, requiredPos: "vk", label: "รูปให้กระทำ", minStemLength: 0 },
  { kanaIn: "きませんでした", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "こなかった", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธอดีต", minStemLength: 0 },
  { kanaIn: "こなくては", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "こなければ", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (เงื่อนไขปฏิเสธ)", minStemLength: 0 },
  { kanaIn: "こなくちゃ", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "こなきゃ", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "ต้องทำ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "こないで", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปขอร้องปฏิเสธ (อย่า)", minStemLength: 0 },
  { kanaIn: "きました", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปอดีตสุภาพ", minStemLength: 0 },
  { kanaIn: "きません", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธสุภาพ", minStemLength: 0 },
  { kanaIn: "きます", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปสุภาพ", minStemLength: 0 },
  { kanaIn: "こない", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธ", minStemLength: 0 },
  { kanaIn: "こねえ", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปปฏิเสธ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "きた", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "きたら", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "くれば", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "こよう", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปตั้งใจ/ชักชวน", minStemLength: 0 },
  { kanaIn: "こい", kanaOut: "くる", fromStates: S_ANY, toState: S_VK, requiredPos: "vk", label: "รูปคำสั่ง", minStemLength: 0 },
  { kanaIn: "きたい", kanaOut: "くる", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VK, requiredPos: "vk", label: "รูปแสดงความต้องการ", minStemLength: 0 },
  { kanaIn: "きて", kanaOut: "くる", fromStates: S_ANY | S_TE_IRREG, toState: S_VK, requiredPos: "vk", label: "รูป -て", minStemLength: 0 },

  // 行く special godan-k past/te/tara/tari exception
  { kanaIn: "行っています", kanaOut: "行く", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "กำลังทำ (สุภาพ)", minStemLength: 0 },
  { kanaIn: "行っている", kanaOut: "行く", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "กำลังทำ", minStemLength: 0 },
  { kanaIn: "行ったら", kanaOut: "行く", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "行ったり", kanaOut: "行く", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "ยกตัวอย่างการกระทำ", minStemLength: 0 },
  { kanaIn: "行った", kanaOut: "行く", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "行って", kanaOut: "行く", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5k", label: "รูป -て", minStemLength: 0 },
  { kanaIn: "いっている", kanaOut: "いく", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "กำลังทำ", minStemLength: 0 },
  { kanaIn: "いったら", kanaOut: "いく", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "いったり", kanaOut: "いく", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "ยกตัวอย่างการกระทำ", minStemLength: 0 },
  { kanaIn: "いった", kanaOut: "いく", fromStates: S_ANY, toState: S_V5, requiredPos: "v5k", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "いって", kanaOut: "いく", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5k", label: "รูป -て", minStemLength: 0 },

  // いい / よい irregular i-adjective
  { kanaIn: "よくなかった", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปปฏิเสธอดีต", minStemLength: 0 },
  { kanaIn: "よくなかった", kanaOut: "よい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปปฏิเสธอดีต", minStemLength: 0 },
  { kanaIn: "よくなければ", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปเงื่อนไขปฏิเสธ", minStemLength: 0 },
  { kanaIn: "よくなきゃ", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปเงื่อนไขปฏิเสธ (ภาษาพูด)", minStemLength: 0 },
  { kanaIn: "よくない", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปปฏิเสธ", minStemLength: 0 },
  { kanaIn: "よくない", kanaOut: "よい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปปฏิเสธ", minStemLength: 0 },
  { kanaIn: "よかったら", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "よかった", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "よかった", kanaOut: "よい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปอดีต", minStemLength: 0 },
  { kanaIn: "よくて", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูป -て", minStemLength: 0 },
  { kanaIn: "よければ", kanaOut: "いい", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปเงื่อนไข", minStemLength: 0 },
  { kanaIn: "よすぎる", kanaOut: "いい", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJI, requiredPos: "adj-i", label: "มากเกินไป", minStemLength: 0 },
  { kanaIn: "よ過ぎる", kanaOut: "いい", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJI, requiredPos: "adj-i", label: "มากเกินไป", minStemLength: 0 },

  // ── 2. Progressive (-ている / -でいる), Colloquial Contractions & Te-Auxiliaries ─
  { kanaIn: "ていませんでした", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (ปฏิเสธอดีตสุภาพ)" },
  { kanaIn: "でいませんでした", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (ปฏิเสธอดีตสุภาพ)" },
  { kanaIn: "ていました", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (อดีตสุภาพ)" },
  { kanaIn: "でいました", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (อดีตสุภาพ)" },
  { kanaIn: "ていません", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (ปฏิเสธสุภาพ)" },
  { kanaIn: "でいません", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (ปฏิเสธสุภาพ)" },
  { kanaIn: "ています", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (สุภาพ)" },
  { kanaIn: "でいます", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (สุภาพ)" },
  { kanaIn: "ていなかった", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (ปฏิเสธอดีต)" },
  { kanaIn: "でいなかった", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (ปฏิเสธอดีต)" },
  { kanaIn: "ていない", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (ปฏิเสธ)" },
  { kanaIn: "でいない", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (ปฏิเสธ)" },
  { kanaIn: "ていた", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (อดีต)" },
  { kanaIn: "でいた", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (อดีต)" },
  { kanaIn: "ている", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ" },
  { kanaIn: "でいる", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ" },
  // Contracted progressive (~てる / ~でる): chains from S_DERIVED_V1 so 食べてた, 食べてない, 飲んでなかった, 行ってました all resolve
  { kanaIn: "てる", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "กำลังทำ (ภาษาพูด)" },
  { kanaIn: "でる", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V5, requiredPos: "any", label: "กำลังทำ (ภาษาพูด)" },

  // Basic Aspect & Colloquial Te-form Auxiliaries
  // ~てしまう / ~ちゃう / ~じゃう (chains via S_DERIVED_V5U across past/neg/polite/imperative/volitional)
  { kanaIn: "てしまう", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V5U, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำจนเสร็จ/เผลอทำ" },
  { kanaIn: "でしまう", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V5U, toState: S_TE_V5, requiredPos: "any", label: "ทำจนเสร็จ/เผลอทำ" },
  { kanaIn: "ちゃう", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V5U, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำจนเสร็จ/เผลอทำ (ภาษาพูด)" },
  { kanaIn: "じゃう", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V5U, toState: S_TE_V5, requiredPos: "any", label: "ทำจนเสร็จ/เผลอทำ (ภาษาพูด)" },
  // ~ておく / ~とく / ~どく (chains via S_DERIVED_V5K across past/neg/polite/te/imperative)
  { kanaIn: "ておく", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V5K, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำเตรียมไว้ล่วงหน้า" },
  { kanaIn: "でおく", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V5K, toState: S_TE_V5, requiredPos: "any", label: "ทำเตรียมไว้ล่วงหน้า" },
  { kanaIn: "とく", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V5K, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำเตรียมไว้ล่วงหน้า (ภาษาพูด)" },
  { kanaIn: "どく", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V5K, toState: S_TE_V5, requiredPos: "any", label: "ทำเตรียมไว้ล่วงหน้า (ภาษาพูด)" },
  // ~てみる (chains via S_DERIVED_V1: 食べてみた, 食べてみます, 飲んでみて)
  { kanaIn: "てみる", kanaOut: "て", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ลองทำดู" },
  { kanaIn: "でみる", kanaOut: "で", fromStates: S_ANY | S_DERIVED_V1, toState: S_TE_V5, requiredPos: "any", label: "ลองทำดู" },
  // ~てくる / ~ていく (directional aspect: 食べてきた, 買っていく, 飛んでくる)
  { kanaIn: "てきました", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำมา (อดีตสุภาพ)" },
  { kanaIn: "できます", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำมา (สุภาพ)" },
  { kanaIn: "てきます", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำมา (สุภาพ)" },
  { kanaIn: "てきた", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำมา (อดีต)" },
  { kanaIn: "できた", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำมา (อดีต)" },
  { kanaIn: "てくる", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำมา/เริ่มเป็นมา" },
  { kanaIn: "でくる", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำมา/เริ่มเป็นมา" },
  { kanaIn: "ていきました", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำต่อไป (อดีตสุภาพ)" },
  { kanaIn: "ていきます", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำต่อไป (สุภาพ)" },
  { kanaIn: "ていった", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำต่อไป (อดีต)" },
  { kanaIn: "でいった", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำต่อไป (อดีต)" },
  { kanaIn: "ていく", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำต่อไปเรื่อยๆ" },
  { kanaIn: "でいく", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำต่อไปเรื่อยๆ" },
  { kanaIn: "てく", kanaOut: "て", fromStates: S_ANY, toState: S_TE_V1 | S_TE_V5 | S_TE_IRREG, requiredPos: "any", label: "ทำต่อไป (ภาษาพูด)" },
  { kanaIn: "でく", kanaOut: "で", fromStates: S_ANY, toState: S_TE_V5, requiredPos: "any", label: "ทำต่อไป (ภาษาพูด)" },

  // ── 3. Ichidan (-る) Inflections & Derived Ichidan Chaining ────────────────
  { kanaIn: "ませんでした", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธอดีตสุภาพ" },
  { kanaIn: "ました", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปอดีตสุภาพ" },
  { kanaIn: "ません", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธสุภาพ" },
  { kanaIn: "ましょう", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปชักชวนสุภาพ" },
  { kanaIn: "ます", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปสุภาพ" },
  { kanaIn: "なかった", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธอดีต" },
  { kanaIn: "なくては", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ต้องทำ (เงื่อนไขปฏิเสธ)" },
  { kanaIn: "なければ", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ต้องทำ (เงื่อนไขปฏิเสธ)" },
  { kanaIn: "なくちゃ", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ต้องทำ (ภาษาพูด)" },
  { kanaIn: "なきゃ", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ต้องทำ (ภาษาพูด)" },
  { kanaIn: "なくて", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธ (-て)" },
  { kanaIn: "ないで", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปขอร้องปฏิเสธ (อย่า)" },
  { kanaIn: "ない", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธ" },
  { kanaIn: "ねえ", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธ (ภาษาพูด)" },
  { kanaIn: "ずに", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปปฏิเสธ (โดยไม่)" },
  { kanaIn: "たかった", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปอยากทำ (อดีต)" },
  { kanaIn: "たくない", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปไม่อยากทำ" },
  { kanaIn: "たい", kanaOut: "る", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปแสดงความต้องการ" },
  { kanaIn: "やすい", kanaOut: "る", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ทำได้ง่าย" },
  { kanaIn: "にくい", kanaOut: "る", fromStates: S_ANY | S_DERIVED_ADJI, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ทำได้ยาก" },
  { kanaIn: "たら", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปเงื่อนไข" },
  { kanaIn: "たり", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "れば", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปเงื่อนไข" },
  { kanaIn: "よう", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปตั้งใจ/ชักชวน" },
  { kanaIn: "ろ", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปคำสั่ง" },
  { kanaIn: "よ", kanaOut: "る", fromStates: S_ANY, toState: S_V1, requiredPos: "v1", label: "รูปคำสั่ง (ทางการ)" },
  { kanaIn: "た", kanaOut: "る", fromStates: S_ANY, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูปอดีต" },
  { kanaIn: "て", kanaOut: "る", fromStates: S_ANY | S_TE_V1, toState: S_VERB_V1_LIKE, requiredPos: "v1", label: "รูป -て" },

  // Ichidan passive / potential / causative / causative-passive / compound aspect (chains from S_DERIVED_V1!)
  { kanaIn: "させられる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "รูปถูกให้กระทำ" },
  { kanaIn: "させる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "รูปให้กระทำ" },
  { kanaIn: "られる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "รูปสามารถ/ถูกกระทำ" },
  { kanaIn: "始める", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "เริ่มทำ" },
  { kanaIn: "はじめる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "เริ่มทำ" },
  { kanaIn: "続ける", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "ทำต่อเนื่อง" },
  { kanaIn: "つづける", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "ทำต่อเนื่อง" },
  { kanaIn: "すぎる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "ทำมากเกินไป" },
  { kanaIn: "過ぎる", kanaOut: "る", fromStates: S_ANY | S_DERIVED_V1, toState: S_V1, requiredPos: "v1", label: "ทำมากเกินไป" },

  // ── 4. Godan (v5) Polite (-ます), Desiderative & Masu-stem Aspect ──────────
  ...buildGodanPoliteRules(),

  // ── 5. Godan (v5) Negative (-ない / -なかった / -なきゃ / -ねえ / -ずに) ───
  ...buildGodanNegativeRules(),

  // ── 6. Godan (v5) Past (-た/-だ), Te-form (-て/-で), -たら, -たり ──────────
  { kanaIn: "ったら", kanaOut: "う", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5U, requiredPos: "v5u", label: "รูปเงื่อนไข" },
  { kanaIn: "ったら", kanaOut: "つ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5t", label: "รูปเงื่อนไข" },
  { kanaIn: "ったら", kanaOut: "る", fromStates: S_ANY, toState: S_V5, requiredPos: "v5r", label: "รูปเงื่อนไข" },
  { kanaIn: "ったり", kanaOut: "う", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5U, requiredPos: "v5u", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "ったり", kanaOut: "つ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5t", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "ったり", kanaOut: "る", fromStates: S_ANY, toState: S_V5, requiredPos: "v5r", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "った", kanaOut: "う", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5U, requiredPos: "v5u", label: "รูปอดีต" },
  { kanaIn: "った", kanaOut: "つ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5t", label: "รูปอดีต" },
  { kanaIn: "った", kanaOut: "る", fromStates: S_ANY, toState: S_V5, requiredPos: "v5r", label: "รูปอดีต" },
  { kanaIn: "って", kanaOut: "う", fromStates: S_ANY | S_TE_V5, toState: S_V5 | S_DERIVED_V5U, requiredPos: "v5u", label: "รูป -て" },
  { kanaIn: "って", kanaOut: "つ", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5t", label: "รูป -て" },
  { kanaIn: "って", kanaOut: "る", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5r", label: "รูป -て" },
  { kanaIn: "いたら", kanaOut: "く", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5K, requiredPos: "v5k", label: "รูปเงื่อนไข" },
  { kanaIn: "いたり", kanaOut: "く", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5K, requiredPos: "v5k", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "いた", kanaOut: "く", fromStates: S_ANY, toState: S_V5 | S_DERIVED_V5K, requiredPos: "v5k", label: "รูปอดีต" },
  { kanaIn: "いて", kanaOut: "く", fromStates: S_ANY | S_TE_V5, toState: S_V5 | S_DERIVED_V5K, requiredPos: "v5k", label: "รูป -て" },
  { kanaIn: "いだら", kanaOut: "ぐ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5g", label: "รูปเงื่อนไข" },
  { kanaIn: "いだり", kanaOut: "ぐ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5g", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "いだ", kanaOut: "ぐ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5g", label: "รูปอดีต" },
  { kanaIn: "いで", kanaOut: "ぐ", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5g", label: "รูป -て" },
  { kanaIn: "したら", kanaOut: "す", fromStates: S_ANY, toState: S_V5, requiredPos: "v5s", label: "รูปเงื่อนไข" },
  { kanaIn: "したり", kanaOut: "す", fromStates: S_ANY, toState: S_V5, requiredPos: "v5s", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "した", kanaOut: "す", fromStates: S_ANY, toState: S_V5, requiredPos: "v5s", label: "รูปอดีต" },
  { kanaIn: "して", kanaOut: "す", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5s", label: "รูป -て" },
  { kanaIn: "んだら", kanaOut: "ぬ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5n", label: "รูปเงื่อนไข" },
  { kanaIn: "んだら", kanaOut: "ぶ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5b", label: "รูปเงื่อนไข" },
  { kanaIn: "んだら", kanaOut: "む", fromStates: S_ANY, toState: S_V5, requiredPos: "v5m", label: "รูปเงื่อนไข" },
  { kanaIn: "んだり", kanaOut: "ぬ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5n", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "んだり", kanaOut: "ぶ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5b", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "んだり", kanaOut: "む", fromStates: S_ANY, toState: S_V5, requiredPos: "v5m", label: "ยกตัวอย่างการกระทำ" },
  { kanaIn: "んだ", kanaOut: "ぬ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5n", label: "รูปอดีต" },
  { kanaIn: "んだ", kanaOut: "ぶ", fromStates: S_ANY, toState: S_V5, requiredPos: "v5b", label: "รูปอดีต" },
  { kanaIn: "んだ", kanaOut: "む", fromStates: S_ANY, toState: S_V5, requiredPos: "v5m", label: "รูปอดีต" },
  { kanaIn: "んで", kanaOut: "ぬ", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5n", label: "รูป -て" },
  { kanaIn: "んで", kanaOut: "ぶ", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5b", label: "รูป -て" },
  { kanaIn: "んで", kanaOut: "む", fromStates: S_ANY | S_TE_V5, toState: S_V5, requiredPos: "v5m", label: "รูป -て" },

  // ── 7. Godan (v5) Potential / Passive / Causative / Conditional / Volitional / Imperative
  ...buildGodanDerivedRules(),

  // ── 8. i-Adjectives (-い) & Derived i-Adjectives (~たい / ~やすい / ~にくい) ─
  { kanaIn: "くありませんでした", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปปฏิเสธอดีตสุภาพ" },
  { kanaIn: "くありません", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปปฏิเสธสุภาพ" },
  { kanaIn: "くなかった", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปปฏิเสธอดีต" },
  { kanaIn: "くなければ", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปเงื่อนไขปฏิเสธ" },
  { kanaIn: "くなきゃ", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปเงื่อนไขปฏิเสธ (ภาษาพูด)" },
  { kanaIn: "くなくちゃ", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปเงื่อนไขปฏิเสธ (ภาษาพูด)" },
  { kanaIn: "くない", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปปฏิเสธ" },
  { kanaIn: "くねえ", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปปฏิเสธ (ภาษาพูด)" },
  { kanaIn: "かったら", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปเงื่อนไข" },
  { kanaIn: "かった", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปอดีต" },
  { kanaIn: "くて", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูป -て" },
  { kanaIn: "ければ", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI_LIKE, requiredPos: "adj-i", label: "รูปเงื่อนไข" },
  { kanaIn: "く", kanaOut: "い", fromStates: S_ANY, toState: S_ADJI, requiredPos: "adj-i", label: "รูปกริยาวิเศษณ์" },
  { kanaIn: "すぎる", kanaOut: "い", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJI, requiredPos: "adj-i", label: "มากเกินไป" },
  { kanaIn: "過ぎる", kanaOut: "い", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJI, requiredPos: "adj-i", label: "มากเกินไป" },

  // ── 9. na-Adjectives & Nouns + Copula ──────────────────────────────────────
  ...buildCopulaRules(),
  { kanaIn: "な", kanaOut: "", fromStates: S_ANY, toState: S_ADJN, requiredPos: "adj-na", label: "รูปขยายคำนาม" },
  { kanaIn: "に", kanaOut: "", fromStates: S_ANY, toState: S_ADJN, requiredPos: "adj-na", label: "รูปกริยาวิเศษณ์" },
  { kanaIn: "すぎる", kanaOut: "", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJN, requiredPos: "adj-na", label: "มากเกินไป" },
  { kanaIn: "過ぎる", kanaOut: "", fromStates: S_ANY | S_DERIVED_V1, toState: S_ADJN, requiredPos: "adj-na", label: "มากเกินไป" },
];

function godanTargetState(row: GodanRow): number {
  if (row.pos === "v5u") return S_V5 | S_DERIVED_V5U;
  if (row.pos === "v5k") return S_V5 | S_DERIVED_V5K;
  return S_V5;
}

function buildGodanPoliteRules(): DeinflectRule[] {
  const out: DeinflectRule[] = [];
  const endings: Array<[string, string]> = [
    ["ませんでした", "รูปปฏิเสธอดีตสุภาพ"],
    ["ました", "รูปอดีตสุภาพ"],
    ["ません", "รูปปฏิเสธสุภาพ"],
    ["ましょう", "รูปชักชวนสุภาพ"],
    ["ます", "รูปสุภาพ"],
    ["たかった", "รูปอยากทำ (อดีต)"],
    ["たくない", "รูปไม่อยากทำ"],
  ];
  const derivedAdjEndings: Array<[string, string]> = [
    ["たい", "รูปแสดงความต้องการ"],
    ["やすい", "ทำได้ง่าย"],
    ["にくい", "ทำได้ยาก"],
  ];
  const compoundV1Endings: Array<[string, string]> = [
    ["始める", "เริ่มทำ"],
    ["はじめる", "เริ่มทำ"],
    ["続ける", "ทำต่อเนื่อง"],
    ["つづける", "ทำต่อเนื่อง"],
    ["すぎる", "ทำมากเกินไป"],
    ["過ぎる", "ทำมากเกินไป"],
  ];

  for (const row of GODAN_ROWS) {
    const toState = godanTargetState(row);
    for (const [suffix, label] of endings) {
      out.push({
        kanaIn: `${row.iRow}${suffix}`,
        kanaOut: row.dict,
        fromStates: S_ANY,
        toState,
        requiredPos: row.pos,
        label,
      });
    }
    for (const [suffix, label] of derivedAdjEndings) {
      out.push({
        kanaIn: `${row.iRow}${suffix}`,
        kanaOut: row.dict,
        fromStates: S_ANY | S_DERIVED_ADJI,
        toState: S_V5,
        requiredPos: row.pos,
        label,
      });
    }
    for (const [suffix, label] of compoundV1Endings) {
      out.push({
        kanaIn: `${row.iRow}${suffix}`,
        kanaOut: row.dict,
        fromStates: S_ANY | S_DERIVED_V1,
        toState: S_V5,
        requiredPos: row.pos,
        label,
      });
    }
  }
  return out;
}

function buildGodanNegativeRules(): DeinflectRule[] {
  const out: DeinflectRule[] = [];
  const endings: Array<[string, string]> = [
    ["なかった", "รูปปฏิเสธอดีต"],
    ["なくては", "ต้องทำ (เงื่อนไขปฏิเสธ)"],
    ["なければ", "ต้องทำ (เงื่อนไขปฏิเสธ)"],
    ["なくちゃ", "ต้องทำ (ภาษาพูด)"],
    ["なきゃ", "ต้องทำ (ภาษาพูด)"],
    ["なくて", "รูปปฏิเสธ (-て)"],
    ["ないで", "รูปขอร้องปฏิเสธ (อย่า)"],
    ["ない", "รูปปฏิเสธ"],
    ["ねえ", "รูปปฏิเสธ (ภาษาพูด)"],
    ["ずに", "รูปปฏิเสธ (โดยไม่)"],
    ["ぬ", "รูปปฏิเสธ (ทางการ)"],
    ["ん", "รูปปฏิเสธ (ภาษาพูด)"],
  ];
  for (const row of GODAN_ROWS) {
    const toState = godanTargetState(row);
    for (const [suffix, label] of endings) {
      out.push({
        kanaIn: `${row.aRow}${suffix}`,
        kanaOut: row.dict,
        fromStates: S_ANY,
        toState,
        requiredPos: row.pos,
        label,
      });
    }
  }
  return out;
}

function buildGodanDerivedRules(): DeinflectRule[] {
  const out: DeinflectRule[] = [];
  for (const row of GODAN_ROWS) {
    const toState = godanTargetState(row);
    // Potential (-える) -> chains from S_ANY or S_DERIVED_V1 (e.g. 話せなかった)
    out.push({
      kanaIn: `${row.eRow}る`,
      kanaOut: row.dict,
      fromStates: S_ANY | S_DERIVED_V1,
      toState: S_V5,
      requiredPos: row.pos,
      label: "รูปแสดงความสามารถ",
    });
    // Passive (-あれる)
    out.push({
      kanaIn: `${row.aRow}れる`,
      kanaOut: row.dict,
      fromStates: S_ANY | S_DERIVED_V1,
      toState: S_V5,
      requiredPos: row.pos,
      label: "รูปถูกกระทำ",
    });
    // Causative (-あせる)
    out.push({
      kanaIn: `${row.aRow}せる`,
      kanaOut: row.dict,
      fromStates: S_ANY | S_DERIVED_V1,
      toState: S_V5,
      requiredPos: row.pos,
      label: "รูปให้กระทำ",
    });
    // Causative-passive (-あせられる / -あされる)
    out.push({
      kanaIn: `${row.aRow}せられる`,
      kanaOut: row.dict,
      fromStates: S_ANY | S_DERIVED_V1,
      toState: S_V5,
      requiredPos: row.pos,
      label: "รูปถูกให้กระทำ",
    });
    out.push({
      kanaIn: `${row.aRow}される`,
      kanaOut: row.dict,
      fromStates: S_ANY | S_DERIVED_V1,
      toState: S_V5,
      requiredPos: row.pos,
      label: "รูปถูกให้กระทำ",
    });
    // Conditional (-えば)
    out.push({
      kanaIn: `${row.eRow}ば`,
      kanaOut: row.dict,
      fromStates: S_ANY,
      toState,
      requiredPos: row.pos,
      label: "รูปเงื่อนไข",
    });
    // Volitional (-おう)
    out.push({
      kanaIn: `${row.oRow}う`,
      kanaOut: row.dict,
      fromStates: S_ANY,
      toState,
      requiredPos: row.pos,
      label: "รูปตั้งใจ/ชักชวน",
    });
    // Imperative (-え: 行け, 飲め, 話せ, 待て, 買え, 帰れ)
    out.push({
      kanaIn: row.eRow,
      kanaOut: row.dict,
      fromStates: S_ANY,
      toState,
      requiredPos: row.pos,
      label: "รูปคำสั่ง",
    });
  }
  return out;
}

function buildCopulaRules(): DeinflectRule[] {
  const out: DeinflectRule[] = [];
  const copulaEndings: Array<[string, string]> = [
    ["ではありませんでした", "รูปปฏิเสธอดีตสุภาพ"],
    ["じゃありませんでした", "รูปปฏิเสธอดีตสุภาพ"],
    ["ではありません", "รูปปฏิเสธสุภาพ"],
    ["じゃありません", "รูปปฏิเสธสุภาพ"],
    ["ではなかった", "รูปปฏิเสธอดีต"],
    ["じゃなかった", "รูปปฏิเสธอดีต"],
    ["ではなくて", "รูปปฏิเสธ (-て)"],
    ["じゃなくて", "รูปปฏิเสธ (-て)"],
    ["ではない", "รูปปฏิเสธ"],
    ["じゃない", "รูปปฏิเสธ"],
    ["じゃねえ", "รูปปฏิเสธ (ภาษาพูด)"],
    ["だったら", "รูปเงื่อนไข"],
    ["でしょう", "รูปคาดคะเนสุภาพ"],
    ["だろう", "รูปคาดคะเน"],
    ["である", "รูปทางการ"],
    ["でした", "รูปอดีตสุภาพ"],
    ["だった", "รูปอดีต"],
    ["です", "รูปสุภาพ"],
    ["だ", "รูปธรรมดา"],
  ];

  // Emit for both adj-na (静かだった) and noun (学生だった, 先生じゃない) —
  // dictionary-db.ts verifies POS compatibility and deduplicates dual-POS entries cleanly.
  for (const [kanaIn, label] of copulaEndings) {
    out.push({
      kanaIn,
      kanaOut: "",
      fromStates: S_ANY,
      toState: S_ADJN,
      requiredPos: "adj-na",
      label,
    });
    out.push({
      kanaIn,
      kanaOut: "",
      fromStates: S_ANY,
      toState: S_NOUN,
      requiredPos: "noun",
      label,
    });
  }
  return out;
}

interface QueueNode {
  term: string;
  state: number;
  steps: string[];
  requiredPos: DictionaryRequiredPos;
  depth: number;
}

/**
 * Pure Japanese deinflector.
 * - Always returns the unmodified normalized surface first at depth 0 (`requiredPos: "any"`).
 * - Never deinflects length-1 surface strings (returns only the depth-0 candidate).
 * - Caps chaining at `JP_DEINFLECT_MAX_DEPTH` (4), deduplicated in deterministic BFS order.
 * - `steps` are stored in outside-in order (the order suffixes are peeled from the surface);
 *   display helpers (`lib/dictionary-ui.ts`) reverse them to stem-outward order for presentation.
 * - Never claims candidates are real words; DB verification + POS check happen in dictionary-db.ts.
 */
export function deinflectJapanese(surface: string): DeinflectCandidate[] {
  const normalized = normalizeLookupText(surface);
  if (!normalized) return [];

  const results: DeinflectCandidate[] = [
    {
      term: normalized,
      steps: [],
      requiredPos: "any",
      depth: 0,
    },
  ];

  // Amendment C: never deinflect single-character surfaces (exact/reading lookup only).
  if (normalized.length <= 1) {
    return results;
  }

  const emittedKeys = new Set<string>([normalized + "\u001Fany"]);
  const visitedQueueKeys = new Set<string>([normalized + "\u001F" + S_ANY]);

  const queue: QueueNode[] = [
    {
      term: normalized,
      state: S_ANY,
      steps: [],
      requiredPos: "any",
      depth: 0,
    },
  ];

  let head = 0;
  while (head < queue.length) {
    const node = queue[head++];
    if (node.depth >= JP_DEINFLECT_MAX_DEPTH) continue;

    for (const rule of RULES) {
      if ((node.state & rule.fromStates) === 0) continue;
      if (!node.term.endsWith(rule.kanaIn)) continue;

      const stemLen = node.term.length - rule.kanaIn.length;
      const minStem = rule.minStemLength ?? 1;
      if (stemLen < minStem) continue;

      const nextTerm = node.term.slice(0, stemLen) + rule.kanaOut;
      if (!nextTerm || nextTerm === node.term) continue;

      // Avoid duplicate redundant "รูป -て" label when chaining from progressive/te-auxiliaries.
      const isTeChainFromAux =
        (node.state & (S_TE_V1 | S_TE_V5 | S_TE_IRREG)) !== 0 && rule.label === "รูป -て";
      const nextSteps = isTeChainFromAux ? node.steps : [...node.steps, rule.label];
      const nextDepth = node.depth + 1;

      if ((rule.toState & S_FINAL_DICT) !== 0) {
        const emitKey = nextTerm + "\u001F" + rule.requiredPos;
        if (!emittedKeys.has(emitKey)) {
          emittedKeys.add(emitKey);
          results.push({
            term: nextTerm,
            steps: nextSteps,
            requiredPos: rule.requiredPos,
            depth: nextDepth,
          });
        }
      }

      // Allow further chaining only for intermediate states (te-form or derived verb/adj).
      const chainState = rule.toState & S_CHAINABLE;
      if (chainState !== 0 && nextDepth < JP_DEINFLECT_MAX_DEPTH) {
        const visitKey = nextTerm + "\u001F" + chainState;
        if (!visitedQueueKeys.has(visitKey)) {
          visitedQueueKeys.add(visitKey);
          queue.push({
            term: nextTerm,
            state: chainState,
            steps: nextSteps,
            requiredPos: rule.requiredPos,
            depth: nextDepth,
          });
        }
      }
    }
  }

  return results;
}
