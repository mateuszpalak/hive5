/**
 * The content column both Dashboard tabs (Overview and Inbox) put under their scroll area, so the lead
 * cards ("First steps", "Add a device") sit at the same width and position on either tab. A block box:
 * the cards stretch to its width and keep their own bottom margins. The padding sits inside the max
 * width, so the cards line up with the page header.
 */
export const DASHBOARD_CONTENT = 'mx-auto w-full max-w-6xl p-4 sm:p-6';
