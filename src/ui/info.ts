// (i) buttons: each explains one setting in a popover, shown on hover or focus and pinned by a
// click or tap. One shared popover, positioned in the viewport, so a scrolling drawer can't clip it.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Markup for an (i) button. `about` names the setting for screen readers. */
export function infoBtn(about: string, text: string): string {
  return `<button type="button" class="info" aria-label="About ${esc(about)}" data-info="${esc(text)}"></button>`;
}

export function setupInfo(): void {
  const pop = document.createElement('div');
  pop.id = 'info-pop';
  pop.setAttribute('role', 'tooltip');
  pop.hidden = true;
  document.body.appendChild(pop);
  let current: HTMLElement | null = null;
  let pinned = false;

  /** Show the popover for btn: beside the pointer when `at` is given, otherwise under the icon. */
  const show = (btn: HTMLElement, at?: { x: number; y: number }) => {
    if (current && current !== btn) current.removeAttribute('aria-describedby');
    current = btn;
    pop.textContent = btn.dataset.info ?? '';
    pop.hidden = false;
    btn.setAttribute('aria-describedby', 'info-pop');
    place(at ?? (() => { const r = btn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom, above: r.top }; })());
  };
  /** Put the popover below-right of a point (12 px clear of a cursor), flipping to stay on screen. */
  const place = (p: { x: number; y: number; above?: number }) => {
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const gap = p.above === undefined ? 14 : 6;
    let left = p.above === undefined ? p.x + 12 : p.x - w / 2;
    left = Math.min(Math.max(8, left), innerWidth - w - 8);
    const top = p.y + gap + h <= innerHeight - 8 ? p.y + gap : Math.max(8, (p.above ?? p.y) - gap - h);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };
  const hide = () => {
    pop.hidden = true;
    pinned = false;
    current?.removeAttribute('aria-describedby');
    current = null;
  };
  const infoOf = (t: EventTarget | null) => (t instanceof Element ? (t.closest('.info') as HTMLElement | null) : null);

  // On hover it follows the pointer; a click pins it where it is.
  document.addEventListener('mouseover', (e) => { const b = infoOf(e.target); if (b && !pinned) show(b, { x: e.clientX, y: e.clientY }); });
  document.addEventListener('mousemove', (e) => { if (!pinned && !pop.hidden && infoOf(e.target) === current) place({ x: e.clientX, y: e.clientY }); });
  document.addEventListener('mouseout', (e) => { if (infoOf(e.target) && !pinned) hide(); });
  // Keyboard focus opens it under the icon; a mouse press focuses too, so leave a hover popover in place.
  document.addEventListener('focusin', (e) => { const b = infoOf(e.target); if (b && (current !== b || pop.hidden)) show(b); });
  document.addEventListener('focusout', (e) => { if (infoOf(e.target)) hide(); });
  // A click or tap pins it open; a second click, a click elsewhere, Esc, or scrolling closes it.
  document.addEventListener('click', (e) => {
    const b = infoOf(e.target);
    if (!b) { if (pinned) hide(); return; }
    e.preventDefault(); // inside a <summary>, don't toggle the <details>
    if (pinned && current === b) { hide(); return; }
    // A tap opens it under the icon; a mouse click keeps it where hovering put it.
    if (current !== b || pop.hidden) show(b, e.detail > 0 && e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : undefined);
    pinned = true;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { hide(); e.stopPropagation(); } }, true);
  document.addEventListener('scroll', () => { if (!pop.hidden) hide(); }, true);
}
