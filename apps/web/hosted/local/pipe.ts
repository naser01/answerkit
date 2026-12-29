import { EventEmitter } from "node:events";

/* ---------------------------------------------------------------
   Joins postgres.js to PGlite inside this process. postgres.js speaks
   Postgres's protocol to a socket; this is that socket, and what is
   written to it goes to PGlite as a function call. So no port is opened:
   nothing outside this process can reach the database.
   --------------------------------------------------------------- */

/** What the pipe needs of PGlite. */
export type Engine = { execProtocolRaw(message: Uint8Array): Promise<Uint8Array> };

export class Pipe extends EventEmitter {
  readyState: "open" | "closed" = "open";
  #engine: Engine;
  /** One message at a time, in the order they were written. */
  #turn: Promise<void> = Promise.resolve();
  #held: Buffer[] | null = null;

  constructor(engine: Engine) {
    super();
    this.#engine = engine;
  }

  write(chunk: Uint8Array, done?: () => void) {
    // postgres.js uses its buffer again after a write, so the bytes are copied.
    const message = Uint8Array.from(chunk);
    this.#turn = this.#turn.then(async () => {
      if (this.readyState === "closed") return;
      try {
        const reply = Buffer.from(await this.#engine.execProtocolRaw(message));
        if (reply.length) this.#give(reply);
        done?.();
      } catch (error) {
        this.emit("error", error);
        this.destroy();
      }
    });
    return true;
  }

  #give(reply: Buffer) {
    if (this.#held) this.#held.push(reply);
    else this.emit("data", reply);
  }

  pause() {
    this.#held ??= [];
    return this;
  }

  resume() {
    const held = this.#held;
    this.#held = null;
    for (const reply of held ?? []) this.#give(reply);
    return this;
  }

  /** postgres.js says goodbye with a last message ("X"), which would end PGlite itself: it's left out. */
  end() {
    void this.#turn.then(() => this.destroy());
    return this;
  }

  destroy() {
    if (this.readyState === "closed") return this;
    this.readyState = "closed";
    queueMicrotask(() => this.emit("close", false));
    return this;
  }
}
