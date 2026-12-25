// Numbers and not the `--text-ui-*` tokens: `ctx.font` of a canvas cannot read a CSS variable, and
// the drawn text must have the size that was measured.

export const TITLE_FONT_SIZE = 13
export const ESTIMATE_FONT_SIZE = 9
export const COUNT_FONT_SIZE = 10
// Upper limit of the mean advance of a digit or slash at COUNT_FONT_SIZE.
export const COUNT_CHAR_W = COUNT_FONT_SIZE * 0.54
export const SECTION_FONT_SIZE = 11

export const RAIL_FONT_SIZE = 10.5
export const RAIL_CHAR_W = RAIL_FONT_SIZE * 0.6
