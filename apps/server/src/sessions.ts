import fs from "node:fs";
import path from "node:path";

export type SessionEntry = {
  id: string;
  createdAt: string;
  messages: Array<{ role: string; content: string; createdAt: number }>;
};

const SESSION_ID = /^sess_[A-Za-z0-9-]{1,64}$/;

export class SessionStore {
  private dir: string;

  /** Ids come from URLs, where %2F decodes to a path separator. */
  private file(id: string): string | null {
    return SESSION_ID.test(id) ? path.join(this.dir, `${id}.json`) : null;
  }

  constructor(baseDir: string) {
    this.dir = path.join(baseDir, "sessions");
    fs.mkdirSync(this.dir, { recursive: true });
  }

  list(): SessionEntry[] {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8")))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): SessionEntry | null {
    const file = this.file(id);
    if (!file || !fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }

  save(entry: SessionEntry): void {
    const file = this.file(entry.id);
    if (!file) throw new Error("Invalid session id");
    fs.writeFileSync(file, JSON.stringify(entry, null, 2), "utf8");
  }

  delete(id: string): boolean {
    const file = this.file(id);
    if (!file || !fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  }

  clear(): void {
    for (const f of fs.readdirSync(this.dir)) {
      if (f.endsWith(".json")) fs.unlinkSync(path.join(this.dir, f));
    }
  }
}
