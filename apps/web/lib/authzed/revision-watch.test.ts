import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { createRevisionWatch } from "./revision-watch";

afterEach(() => vi.useRealTimers());

test("only caches while connected, invalidates data and schema changes, ignores stale streams", () => {
  vi.useFakeTimers();
  const first = Object.assign(new EventEmitter(), { cancel: vi.fn() });
  const second = Object.assign(new EventEmitter(), { cancel: vi.fn() });
  const watch = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const listener = createRevisionWatch({ watch });
  expect(listener.cacheGeneration()).toBeNull();
  first.emit("metadata");
  expect(listener.cacheGeneration()).toBe(0);
  first.emit("data", { updates: [] });
  expect(listener.cacheGeneration()).toBe(0);
  first.emit("data", { updates: [{}] });
  expect(listener.cacheGeneration()).toBe(1);
  first.emit("data", { schemaUpdated: true, updates: [] });
  expect(listener.cacheGeneration()).toBe(2);
  first.emit("error", new Error("offline"));
  expect(listener.cacheGeneration()).toBeNull();
  expect(watch).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1500);
  expect(listener.cacheGeneration()).toBeNull();
  first.emit("metadata");
  expect(listener.cacheGeneration()).toBeNull();
  second.emit("metadata");
  first.emit("close");
  expect(listener.cacheGeneration()).toBe(3);
  listener.close();
  expect(second.cancel).toHaveBeenCalledOnce();
  expect(listener.cacheGeneration()).toBeNull();
  expect(watch).toHaveBeenCalledTimes(2);
});
