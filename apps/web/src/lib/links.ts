function splitHref(href: string): { path: string; tab: string } {
  const beforeHash = href.split('#')[0]!;
  const q = beforeHash.indexOf('?');
  const path = (q < 0 ? beforeHash : beforeHash.slice(0, q)).replace(/\/+$/, '');
  const tab = q < 0 ? '' : (new URLSearchParams(beforeHash.slice(q + 1)).get('c') ?? '');
  return { path, tab };
}

export function isLinkOnScreen(link: string | undefined | null, here: string): boolean {
  if (!link) return false;
  const target = splitHref(link);
  const current = splitHref(here);
  return target.path !== '' && target.path === current.path && target.tab === current.tab;
}
