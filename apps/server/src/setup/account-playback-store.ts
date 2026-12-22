import type { DatabaseSync } from "node:sqlite";
import type { PlaybackPreferences } from "@hearalong/shared";

export const defaultPreferences: Readonly<PlaybackPreferences> = {
  nextEpisodeBehavior: "always",
  primaryLanguage: "eng",
};

export class AccountPlaybackStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly ownerId: string,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS owner_preferences (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), language TEXT NOT NULL, behavior TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_companion_preferences (
        account_id TEXT PRIMARY KEY, language TEXT NOT NULL,
        track_type TEXT NOT NULL CHECK(track_type IN ('any','description','standard'))
      );
    `);
  }

  get(id: string): PlaybackPreferences | undefined {
    const primary = (
      id === this.ownerId
        ? this.db
            .prepare(
              "SELECT language AS primaryLanguage, behavior AS nextEpisodeBehavior FROM owner_preferences WHERE singleton=1",
            )
            .get()
        : this.db
            .prepare("SELECT language AS primaryLanguage, behavior AS nextEpisodeBehavior FROM accounts WHERE id=?")
            .get(id)
    ) as PlaybackPreferences | undefined;
    if (!primary) return;
    const companion = this.db
      .prepare("SELECT language, track_type FROM account_companion_preferences WHERE account_id=?")
      .get(id);
    return {
      ...primary,
      ...(typeof companion?.language === "string" && companion.language
        ? { companionLanguage: companion.language }
        : {}),
      ...(companion?.track_type === "description" || companion?.track_type === "standard"
        ? { companionTrackType: companion.track_type }
        : {}),
    };
  }

  save(id: string, value: PlaybackPreferences): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (id === this.ownerId) {
        this.db
          .prepare("INSERT OR REPLACE INTO owner_preferences VALUES(1, ?, ?)")
          .run(value.primaryLanguage, value.nextEpisodeBehavior);
      } else if (
        !this.db
          .prepare("UPDATE accounts SET language=?, behavior=? WHERE id=?")
          .run(value.primaryLanguage, value.nextEpisodeBehavior, id).changes
      ) {
        throw new Error("The account no longer exists.");
      }
      if (value.companionLanguage || (value.companionTrackType && value.companionTrackType !== "any")) {
        this.db
          .prepare("INSERT OR REPLACE INTO account_companion_preferences VALUES (?, ?, ?)")
          .run(id, value.companionLanguage ?? "", value.companionTrackType ?? "any");
      } else {
        this.db.prepare("DELETE FROM account_companion_preferences WHERE account_id=?").run(id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
