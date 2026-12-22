// A product's family and its weight, read from its name when the material table has none. Pure.

const RULES: [string, RegExp][] = [      // order matters: the first rule that matches wins
  ['PACK_COMBO', /COMBO|BULK PACK|\bBULK\b/],
  ['NAMKEEN_BOONDI', /BOONDI/],
  ['NAMKEEN_DAL', /MOONG DAL|CHANA DAL|MASOOR/],
  ['NAMKEEN_SEV_BHUJIA', /BHUJIA|\bSEV\b|SEV\b/],
  ['NAMKEEN_MIXTURE', /MIX|NAVRAT|ALL IN ONE|KHATTA|CHANA ?CHUR|TADKA|MAZ+A|SWEET & SPICY|CHATPATI|THODA ?MEETHA|GOLDEN|SHAHI|KASHMIRI|KAJU|CASHEW|NAMKEEN/],
  ['FROZEN', /\bFZ\b|FROZEN|TIKKI|PARATHA|SAMOSA|KACHORI|NUGGET|PATTIES|SPRING ROLL|MOMO/],
  ['BAKERY_CAKE', /CAKE|PASTRY|BROWNIE|MUFFIN|COOKIE|BISCUIT|RUSK|PUFF|TART|BREAD|CROISSANT|DONUT|SWISS ROLL/],
  ['SWEETS_MITHAI', /RAKHI|ANARKALI|ANURODH|MITHAI|BARFI|BURFI|LADDU|LADOO|PEDA|KATLI|SOAN|RASGULLA|GULAB JAMUN|HALWA|PETHA|GHEWAR|BALUSHAHI|SANDESH|CHAMCHAM|KALAKAND|MILK CAKE|DATES|KAJU|PISTA|BADAM|DRY ?FRUIT|SWEET/],
  ['NAMKEEN_SNACK_OTHER', /MATHI|MATHRI|CHIPS|PAPDI|KHAKHRA|NIMKI|SHAKARPARA|CHAKLI|MURUKKU|PEANUT|CHANA/],
];
export const FAMILY_LABEL: Record<string, string> = {
  NAMKEEN_MIXTURE: 'Mixtures', NAMKEEN_SEV_BHUJIA: 'Sev and bhujia', NAMKEEN_BOONDI: 'Boondi', NAMKEEN_DAL: 'Dal', NAMKEEN_SNACK_OTHER: 'Other snacks',
  SWEETS_MITHAI: 'Sweets', BAKERY_CAKE: 'Bakery', FROZEN: 'Frozen', PACK_COMBO: 'Packs and combos', UNASSIGNED: 'Not yet assigned', OTHER: 'Other', PLANT_TOTAL: 'All products',
};

export const familyOf = (name: string): string => RULES.find(([, re]) => re.test(name.toUpperCase()))?.[0] ?? 'UNASSIGNED';

const NUM = '(\\d+(?:\\.\\d+)?)';
const inRange = (x: number, [lo, hi]: readonly [number, number]) => x >= lo && x <= hi;
const CASE_KG = [1, 40] as const, PACK_KG = [0.005, 25] as const;

/** A carton's net kg: the weight after the name's last '*' ('…*9.2880 KG', '200*48*9.60'), or the one weight in it. */
export function caseWeight(name: string): number | null {
  const d = name.toUpperCase().trim();
  if (!d.includes('*')) {
    const t = [...d.matchAll(new RegExp(`${NUM}\\s*(KGS?)\\b`, 'g'))];
    return t.length === 1 && !/\d\s*(GMS?|G)\b/.test(d) && inRange(Number(t[0]![1]), CASE_KG) ? Number(t[0]![1]) : null;
  }
  const parts = d.split('*');
  const m = new RegExp(`^${NUM}\\s*(KG|KGS)?\\s*(\\([^)]*\\)|\\|?\\s*[A-Z]{2,4})?\\s*$`).exec(parts.at(-1)!.trim());
  if (!m) return null;
  const w = Number(m[1]);
  if (!inRange(w, CASE_KG)) return null;
  // 'pack*count*case': the pack weight × count must give the case weight, in grams or, where only that adds up, in kg
  if (parts.length >= 3) {
    const pm = new RegExp(`${NUM}\\s*(GMS?|G|KGS?)?\\s*$`).exec(parts.at(-3)!), cm = /^\s*(\d+)\s*$/.exec(parts.at(-2)!);
    if (pm && cm) {
      const kg = Number(pm[1]) * Number(cm[1]), unit = pm[2] ?? '';
      const agrees = (!unit.startsWith('K') && Math.abs(kg / 1000 - w) / w <= 0.02) || (!unit.startsWith('G') && Math.abs(kg - w) / w <= 0.02);
      return agrees ? w : null;
    }
  }
  return w;
}

/** One pack's kg: the only weight in its name. */
export function packWeight(name: string): number | null {
  const t = new Map([...name.toUpperCase().matchAll(new RegExp(`${NUM}\\s*(KGS?|GMS?|G)\\b`, 'g'))].map((m) => [`${Number(m[1])}${m[2]}`, m]));
  if (t.size !== 1) return null;
  const [m] = t.values();
  const kg = m![2]!.startsWith('KG') ? Number(m![1]) : Number(m![1]) / 1000;
  return inRange(kg, PACK_KG) ? kg : null;
}
