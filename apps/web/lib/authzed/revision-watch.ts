import "server-only";
import { v1 } from "@authzed/authzed-node";

type WatchClient = Pick<ReturnType<typeof v1.NewClient>, "watch">;

// One stream per shared channel. A gap invalidates the entire cache, including
// any RPC still in flight. A new read reconnects on demand, never on a hot loop.
export function createRevisionWatch(client: WatchClient) {
  let active: ReturnType<WatchClient["watch"]> | undefined;
  let generation = 0;
  let ready = false;
  let stopped = false;
  let retryAfter = 0;
  function connect() {
    const stream = client.watch(v1.WatchRequest.create({}), { deadline: Date.now() + 300_000 });
    active = stream;
    const disconnect = () => {
      if (active !== stream) return;
      ready = false;
      active = undefined;
      generation++;
      retryAfter = Date.now() + 1_500;
    };
    stream.on("metadata", () => {
      if (active === stream) ready = true;
    });
    stream.on("data", (event: v1.WatchResponse) => {
      if (active !== stream) return;
      ready = true;
      if (event.schemaUpdated || event.updates.length > 0) generation++;
    });
    stream.on("end", disconnect);
    stream.on("error", disconnect);
    stream.on("close", disconnect);
  }
  return {
    cacheGeneration() {
      if (!active && !stopped && Date.now() >= retryAfter) connect();
      return ready ? generation : null;
    },
    close() {
      stopped = true;
      ready = false;
      active?.cancel();
      active = undefined;
    },
  };
}
