import assert from "node:assert/strict";
import test from "node:test";
import { CompileQueue } from "../../web/src/compileQueue.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("CompileQueue debounces rapid edits into one compile after 1500 ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const started: number[] = [];
  const succeeded: Array<{ id: number; value: string }> = [];

  const queue = new CompileQueue<string>(
    {
      compile: async (id) => {
        started.push(id);
        return `ok-${id}`;
      },
      onSuccess: (id, value) => {
        succeeded.push({ id, value });
      },
      onError: (_id, err) => {
        throw err;
      },
    },
    1500
  );

  queue.scheduleDebounced();
  t.mock.timers.tick(500);
  queue.scheduleDebounced();
  t.mock.timers.tick(500);
  queue.scheduleDebounced();
  t.mock.timers.tick(1499);

  assert.equal(started.length, 0);

  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(started, [1]);
  assert.deepEqual(succeeded, [{ id: 1, value: "ok-1" }]);
  assert.equal(queue.isRunning, false);

  queue.dispose();
});

test("CompileQueue avoids overlap and runs exactly one follow-up for mid-compile edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const gate1 = deferred<string>();
  const gate2 = deferred<string>();
  const started: number[] = [];
  const succeeded: string[] = [];
  let activeCount = 0;
  let maxConcurrent = 0;

  const queue = new CompileQueue<string>(
    {
      compile: async (id) => {
        started.push(id);
        activeCount++;
        maxConcurrent = Math.max(maxConcurrent, activeCount);
        try {
          return id === 1 ? await gate1.promise : await gate2.promise;
        } finally {
          activeCount--;
        }
      },
      onSuccess: (_id, value) => {
        succeeded.push(value);
      },
      onError: (_id, err) => {
        throw err;
      },
    },
    1500
  );

  const firstRun = queue.triggerNow();
  assert.equal(queue.isRunning, true);
  assert.deepEqual(started, [1]);

  // Rapid edits while compile #1 is in flight must queue only one follow-up and never overlap
  queue.scheduleDebounced();
  queue.scheduleDebounced();
  void queue.triggerNow();
  assert.equal(queue.hasPendingFollowUp, true);
  assert.deepEqual(started, [1]);

  gate1.resolve("first");
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(started, [1, 2]);
  assert.equal(maxConcurrent, 1);

  gate2.resolve("second");
  await firstRun;

  // Advancing past debounce window must not fire a spurious third compile
  t.mock.timers.tick(2000);
  await Promise.resolve();

  assert.deepEqual(started, [1, 2]);
  assert.deepEqual(succeeded, ["first", "second"]);
  assert.equal(queue.isRunning, false);
  assert.equal(queue.hasPendingFollowUp, false);

  queue.dispose();
});

test("CompileQueue discards stale responses after invalidatePending", async () => {
  const gate1 = deferred<string>();
  const succeeded: Array<{ id: number; value: string }> = [];
  let idleCount = 0;

  const queue = new CompileQueue<string>({
    compile: async () => gate1.promise,
    onSuccess: (id, value) => {
      succeeded.push({ id, value });
    },
    onError: (_id, err) => {
      throw err;
    },
    onIdle: () => {
      idleCount++;
    },
  });

  const run = queue.triggerNow();
  assert.equal(queue.latestRequestId, 1);

  // Superseded before completion (e.g. workspace reset or newer request issued)
  queue.invalidatePending();
  assert.equal(queue.latestRequestId, 2);

  gate1.resolve("stale-pdf");
  await run;

  assert.deepEqual(succeeded, []);
  assert.equal(idleCount, 0);
  assert.equal(queue.isRunning, false);

  queue.dispose();
});
