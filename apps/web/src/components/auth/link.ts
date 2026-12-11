/** Inline text link: ink, underline on hover, visible focus ring. */
export const linkClass = [
  "rounded-[4px] font-medium text-ink underline-offset-[3px]",
  "hover:underline outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
].join(" ");

/** Quieter link beside a field label ("Email me a code instead"). */
export const quietLinkClass = [
  "rounded-[4px] text-[12.5px] leading-[18px] font-normal text-ink-secondary underline-offset-[3px]",
  "hover:underline hover:text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
].join(" ");
