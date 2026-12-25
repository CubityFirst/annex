// Every user_preferences column a user sets for themselves, except `handle`,
// which has its own lock guard (routes/me/update-handle.ts).
type PreferenceColumn =
  | "personal_plan_style" | "personal_presence_color" | "personal_crit_sparkles"
  | "reading_font" | "editing_font" | "ui_font"
  | "theme_mode" | "theme_custom_color" | "timezone" | "bio";

export type PreferenceValues = Partial<Record<PreferenceColumn, string | number | null>>;

// Writes only the given columns, creating the user's row when they have none.
// Column names go straight into the SQL, so they must be literals in the
// caller, never request keys.
export async function savePreferences(db: D1Database, userId: string, values: PreferenceValues): Promise<void> {
  const cols = Object.keys(values);
  await db.prepare(
    `INSERT INTO user_preferences (user_id, ${cols.join(", ")}) VALUES (?${", ?".repeat(cols.length)})
     ON CONFLICT(user_id) DO UPDATE SET ${cols.map(c => `${c} = excluded.${c}`).join(", ")}`,
  ).bind(userId, ...Object.values(values)).run();
}
