import { it, expect } from "vitest";
import { createSqliteD1 } from "../test/sqliteD1";
import { savePreferences } from "./preferences";

it("creates the row on the first save and later touches only the given columns", async () => {
  const { db, sqlite } = createSqliteD1();
  sqlite.exec("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES ('u1', 'e', 'n', 't', 0, 0)");
  const stored = () => sqlite.prepare("SELECT bio, reading_font, ui_font, personal_crit_sparkles FROM user_preferences WHERE user_id = 'u1'").get();
  await savePreferences(db, "u1", { bio: "Hi", reading_font: "mono" });
  expect(stored()).toEqual({ bio: "Hi", reading_font: "mono", ui_font: null, personal_crit_sparkles: null });
  await savePreferences(db, "u1", { ui_font: "sans", reading_font: null, personal_crit_sparkles: 0 });
  expect(stored()).toEqual({ bio: "Hi", reading_font: null, ui_font: "sans", personal_crit_sparkles: 0 });
});
