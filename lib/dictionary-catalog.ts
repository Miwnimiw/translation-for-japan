// Built-in downloadable Kotoba JMdict Thai Dictionary Pack Catalog.
// All 5 packs are non-overlapping with the built-in Starter Pack (572 words) and with each other:
// 27,829 + 50,000 × 4 = 227,829 additional words (228,401 total with Starter Pack).

export type DownloadablePackSlug = "v16-all" | "ext1" | "ext2" | "ext3" | "ext4";

export interface DownloadableDictionaryPack {
  readonly slug: DownloadablePackSlug;
  readonly packId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly entryCount: number;
  readonly priority: number;
  readonly rawBytes: number;
  readonly gzBytes: number;
  readonly gzFileName: string;
  readonly downloadUrl: string;
  readonly recommended?: boolean;
}

export const DOWNLOADABLE_DICTIONARY_PACKS: readonly DownloadableDictionaryPack[] = Object.freeze([
  {
    slug: "v16-all",
    packId: "kotoba-jmdict-all-th-v16",
    title: "JMdict Common ไทย (ชุดหลัก v16)",
    subtitle: "คำศัพท์ญี่ปุ่นที่ใช้บ่อยทั้งหมดในชีวิตประจำวัน ข่าว มังงะ และอนิเมะ",
    badge: "แนะนำ · ชุดหลัก",
    entryCount: 27_829,
    priority: 100,
    rawBytes: 9_168_559,
    gzBytes: 1_703_437,
    gzFileName: "v16-all.json.gz",
    downloadUrl: "/api/dictionary-packs/v16-all",
    recommended: true,
  },
  {
    slug: "ext1",
    packId: "kotoba-jmdict-ext1-50k-th-v17",
    title: "JMdict Extension 1 (v17 · 50,000 คำ)",
    subtitle: "คำกริยาผันได้ คุณศัพท์ กริยาวิเศษณ์ คำอุทาน สำนวนสั้น และคำใช้บ่อยที่เหลือ",
    badge: "ชุดขยาย 1/4",
    entryCount: 50_000,
    priority: 110,
    rawBytes: 17_530_727,
    gzBytes: 3_424_710,
    gzFileName: "ext1.json.gz",
    downloadUrl: "/api/dictionary-packs/ext1",
  },
  {
    slug: "ext2",
    packId: "kotoba-jmdict-ext2-50k-th-v17",
    title: "JMdict Extension 2 (v17 · 50,000 คำ)",
    subtitle: "คำนามยุคใหม่ทั่วไป และคำศัพท์หมวดยอดนิยม (ไอที อาหาร เกม กีฬา ธุรกิจ การแพทย์)",
    badge: "ชุดขยาย 2/4",
    entryCount: 50_000,
    priority: 120,
    rawBytes: 15_148_025,
    gzBytes: 2_878_777,
    gzFileName: "ext2.json.gz",
    downloadUrl: "/api/dictionary-packs/ext2",
  },
  {
    slug: "ext3",
    packId: "kotoba-jmdict-ext3-50k-th-v17",
    title: "JMdict Extension 3 (v17 · 50,000 คำ)",
    subtitle: "คำประสมขนาดกลาง ศัพท์ข่าว สังคม เศรษฐกิจ วรรณกรรม และวัฒนธรรม",
    badge: "ชุดขยาย 3/4",
    entryCount: 50_000,
    priority: 130,
    rawBytes: 15_344_439,
    gzBytes: 3_110_435,
    gzFileName: "ext3.json.gz",
    downloadUrl: "/api/dictionary-packs/ext3",
  },
  {
    slug: "ext4",
    packId: "kotoba-jmdict-ext4-50k-th-v17",
    title: "JMdict Extension 4 (v17 · 50,000 คำ)",
    subtitle: "ศัพท์เฉพาะทาง วิทยาศาสตร์ เทคนิค และคำขยายครบ 200,000 คำ",
    badge: "ชุดขยาย 4/4",
    entryCount: 50_000,
    priority: 140,
    rawBytes: 16_039_853,
    gzBytes: 2_927_819,
    gzFileName: "ext4.json.gz",
    downloadUrl: "/api/dictionary-packs/ext4",
  },
]);

export const DOWNLOADABLE_PACK_MAP: Readonly<
  Record<DownloadablePackSlug, DownloadableDictionaryPack>
> = Object.freeze(
  DOWNLOADABLE_DICTIONARY_PACKS.reduce(
    (acc, item) => {
      acc[item.slug] = item;
      return acc;
    },
    {} as Record<DownloadablePackSlug, DownloadableDictionaryPack>
  )
);

/**
 * Strict allowlist lookup by slug — blocks any path traversal or unknown pack id.
 */
export function getDownloadablePackBySlug(raw: unknown): DownloadableDictionaryPack | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !Object.prototype.hasOwnProperty.call(DOWNLOADABLE_PACK_MAP, trimmed)) {
    return null;
  }
  return DOWNLOADABLE_PACK_MAP[trimmed as DownloadablePackSlug];
}

export const TOTAL_DOWNLOADABLE_PACK_ENTRIES = DOWNLOADABLE_DICTIONARY_PACKS.reduce(
  (sum, item) => sum + item.entryCount,
  0
);
