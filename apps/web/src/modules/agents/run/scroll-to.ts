const MAX_FRAMES = 60;

export function scrollToWhenShown(id: string, frames = MAX_FRAMES): void {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (el?.offsetParent) el.scrollIntoView({ block: 'center' });
    else if (frames > 0) scrollToWhenShown(id, frames - 1);
  });
}
