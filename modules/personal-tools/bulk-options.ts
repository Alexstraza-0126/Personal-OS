export function previewOptions(existing: string[], text: string) {
  const original = new Set(existing.map(item => item.trim()));
  const seen = new Set<string>();
  const additions: string[] = [];
  const rows = text.split(/\r?\n/).map((raw, index) => {
    const name = raw.trim();
    const status = !name ? '空行' : original.has(name) ? '名单已有' : seen.has(name) ? '本批重复'
      : name.length > 10000 || existing.length + additions.length >= 50 ? '超限' : '新增';
    if (status === '新增') additions.push(name);
    seen.add(name);
    return { line: index + 1, name, status };
  });
  return { rows, additions, options: [...existing, ...additions] };
}
