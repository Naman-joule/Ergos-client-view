/** Excel sheet names for a list of names, in order: no []:*?/\, at most `max` characters (Excel's limit is 31; pass
 *  less to leave room for an ending), none equal (ignoring case) to another or to one in `taken`. */
export function sheetNames(names: string[], taken: string[] = [], max = 31): string[] {
  const used = new Set(taken.map((x) => x.toLowerCase()));
  return names.map((name) => {
    const base = name.replace(/[[\]:*?/\\]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '') || 'Plant';
    let out = base.slice(0, max).trim();
    for (let i = 2; used.has(out.toLowerCase()); i++) { const end = ` (${i})`; out = base.slice(0, max - end.length).trim() + end; }
    used.add(out.toLowerCase());
    return out;
  });
}
