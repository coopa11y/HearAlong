import type { AccountStore } from "./accounts.js";
import { normalizeUsername } from "./accounts.js";
import type { SetupStore } from "./store.js";
import { WorkLimit } from "../work-limit.js";

// The owner is in the configuration file and managed users are in SQLite.
// Keep the collision check and publication in one application-wide queue.
export class LoginNamespace {
  private tail = Promise.resolve();
  private readonly admission = new WorkLimit(8, 8);
  constructor(
    private readonly store: SetupStore,
    private readonly accounts: AccountStore,
  ) {}

  owner<T>(name: unknown, write: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      if (typeof name === "string" && this.accounts.credentials(normalizeUsername(name))) this.duplicate();
      return write();
    });
  }

  managed<T>(name: string, write: () => T): Promise<T> {
    return this.serial(async () => {
      if (normalizeUsername(name) === normalizeUsername(this.store.configuration.owner.name)) this.duplicate();
      return write();
    });
  }

  private serial<T>(write: () => Promise<T>): Promise<T> {
    return this.admission.run("login-names", () => {
      const result = this.tail.then(write);
      this.tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    });
  }

  private duplicate(): never {
    throw new Error("That username is already in use.");
  }
}
