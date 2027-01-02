/**
 * Brings an element into view by scrolling only the area it scrolls in. `scrollIntoView` would also move bb's
 * own containers around the tab.
 */
const MARGIN = 12;

export function scrollTo(element: HTMLElement): void {
  for (let area = element.parentElement; area !== null; area = area.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(area).overflowY) || area.scrollHeight <= area.clientHeight) continue;
    const from = element.getBoundingClientRect();
    const within = area.getBoundingClientRect();
    if (from.top < within.top || from.bottom > within.bottom) area.scrollTop += from.top - within.top - MARGIN;
    return;
  }
}
