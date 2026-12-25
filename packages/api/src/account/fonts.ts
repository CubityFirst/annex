// Allowed font-choice ids for the reading_font / editing_font / ui_font
// columns on user_preferences. NULL on the row means "use the default" - the frontend treats
// missing values as the default sans stack. Adding a new choice: append
// the id here, and add its CSS stack and FONT_LABELS entries in
// packages/frontend/src/lib/fonts.ts.
export const FONT_CHOICES = ["mono", "sans", "dyslexic"] as const;
export type FontChoice = typeof FONT_CHOICES[number];

export function isFontChoice(value: unknown): value is FontChoice {
  return typeof value === "string" && (FONT_CHOICES as readonly string[]).includes(value);
}
