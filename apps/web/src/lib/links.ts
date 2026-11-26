/** Is the user already looking at the notification's target (same path, e.g. the open conversation)? */
export function isLinkOnScreen(link: string | undefined | null, pathname: string): boolean {
  if (!link) return false;
  const target = link.split(/[?#]/)[0]!.replace(/\/+$/, '');
  return target !== '' && target === pathname.replace(/\/+$/, '');
}
