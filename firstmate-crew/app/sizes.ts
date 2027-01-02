/** The board's text and touch sizes. On a phone, where a finger taps, both are larger, as in bb's own controls. */
export const BODY = "text-[13px] leading-snug max-md:pointer-coarse:text-[15px]";
export const SMALL = "text-xs max-md:pointer-coarse:text-[13px]";
export const TITLE = "text-sm font-semibold leading-snug max-md:pointer-coarse:text-base max-md:pointer-coarse:leading-snug";
/** A button one taps with a finger. */
export const TAP = "max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-[15px]";
/** Waiting on the captain: bb's attention colour, darkened or lightened towards the text so it can be read. */
export const ATTENTION_TEXT = "text-[color-mix(in_oklab,var(--attention)_60%,var(--foreground))]";
