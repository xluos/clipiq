import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  FileTrustedRenderRequestLedger,
  trustedRenderRequestDirectoryName,
} from "../electron/editorial/trusted-render-file-ledger";
import type {
  TrustedRenderCommit,
  TrustedRenderReservation,
} from "../electron/editorial/trusted-render-executor";

const REQUEST_DIGEST = "a".repeat(64);
const COMMIT: TrustedRenderCommit = {
  receiptDigestSha256: "b".repeat(64),
  output: {
    mediaSha256: "c".repeat(64),
    bytes: 123,
    ffprobeDigestSha256: "d".repeat(64),
  },
};

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("FileTrustedRenderRequestLedger", () => {
  let temporaryDirectory: string;
  let ledgerRoot: string;

  beforeEach(async () => {
    temporaryDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-render-ledger-"),
    );
    ledgerRoot = path.join(temporaryDirectory, "ledger");
    await fs.mkdir(ledgerRoot);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  function ledger(): FileTrustedRenderRequestLedger {
    return new FileTrustedRenderRequestLedger({
      rootDirectory: ledgerRoot,
    });
  }

  it("atomically reserves one SHA-256 request directory across instances", async () => {
    const requestId = "request/concurrent-a";
    const left = ledger();
    const right = ledger();

    const reservations = await Promise.all([
      left.reserve({ requestId, requestDigestSha256: REQUEST_DIGEST }),
      right.reserve({ requestId, requestDigestSha256: REQUEST_DIGEST }),
    ]);

    expect(reservations.filter(Boolean)).toHaveLength(1);
    expect(reservations.filter((value) => value === null)).toHaveLength(1);
    const directoryName = hash(requestId);
    expect(trustedRenderRequestDirectoryName(requestId)).toBe(directoryName);
    expect(await fs.readdir(ledgerRoot)).toEqual([directoryName]);
    expect(await fs.readdir(path.join(ledgerRoot, directoryName)))
      .toEqual(["reservation.json"]);
  });

  it("blocks replay after restart and commits idempotently", async () => {
    const requestId = "request-restart-a";
    const reservation = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(reservation).not.toBeNull();

    const restarted = ledger();
    await expect(restarted.reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
    await restarted.commit(reservation!, COMMIT);
    await expect(ledger().commit(reservation!, COMMIT)).resolves.toBeUndefined();

    const changedCommit: TrustedRenderCommit = {
      ...COMMIT,
      receiptDigestSha256: "e".repeat(64),
    };
    await expect(ledger().commit(reservation!, changedCommit))
      .rejects.toThrow(/different reservation or value/);
    await expect(ledger().release({
      ...reservation!,
      reservationId: "wrong-token",
    })).resolves.toBeUndefined();
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
  });

  it("serializes concurrent identical commits to one durable value", async () => {
    const requestId = "request-concurrent-commit-a";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(active).not.toBeNull();

    await expect(Promise.all([
      ledger().commit(active!, COMMIT),
      ledger().commit(active!, COMMIT),
    ])).resolves.toEqual([undefined, undefined]);

    const committed = JSON.parse(await fs.readFile(path.join(
      ledgerRoot,
      hash(requestId),
      "committed.json",
    ), "utf8")) as Record<string, unknown>;
    expect(committed).toMatchObject({
      state: "committed",
      requestId,
      receiptDigestSha256: COMMIT.receiptDigestSha256,
      output: COMMIT.output,
    });
    await expect(fs.lstat(path.join(
      ledgerRoot,
      hash(requestId),
      "commit-intent.json",
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("soaks 128 cooperating commit contenders without operation-lock flakes", async () => {
    for (let round = 0; round < 8; round += 1) {
      const requestId = `request-concurrent-commit-soak-${round}`;
      const active = await ledger().reserve({
        requestId,
        requestDigestSha256: REQUEST_DIGEST,
      });
      expect(active).not.toBeNull();

      const outcomes = await Promise.allSettled(
        Array.from(
          { length: 16 },
          () => ledger().commit(active!, COMMIT),
        ),
      );
      expect(outcomes.filter(({ status }) => status === "rejected"))
        .toEqual([]);
      expect(outcomes.filter(({ status }) => status === "fulfilled"))
        .toHaveLength(16);

      const committed = JSON.parse(await fs.readFile(path.join(
        ledgerRoot,
        hash(requestId),
        "committed.json",
      ), "utf8")) as Record<string, unknown>;
      expect(committed).toMatchObject({
        requestId,
        receiptDigestSha256: COMMIT.receiptDigestSha256,
      });
    }
  }, 20_000);

  it("never overwrites a concurrently published different commit", async () => {
    const requestId = "request-no-replace-commit-a";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(active).not.toBeNull();
    const requestDirectory = path.join(ledgerRoot, hash(requestId));
    const committedPath = path.join(
      requestDirectory,
      "committed.json",
    );
    const conflictingDocument = {
      schemaVersion: "clipiq.trusted-render-file-ledger/commit-v1",
      state: "committed",
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
      reservationId: active!.reservationId,
      receiptDigestSha256: "e".repeat(64),
      output: {
        ...COMMIT.output,
        mediaSha256: "f".repeat(64),
      },
    };
    const finalPublishEntered = deferred();
    const resumeFinalPublish = deferred();
    const originalLink = fs.link.bind(fs);
    let paused = false;
    vi.spyOn(fs, "link").mockImplementation(
      async (existingPath, newPath) => {
        if (
          !paused
          && path.resolve(String(newPath)) === committedPath
        ) {
          paused = true;
          finalPublishEntered.resolve();
          await resumeFinalPublish.promise;
        }
        return originalLink(existingPath, newPath);
      },
    );

    const commitOutcome = ledger().commit(active!, COMMIT)
      .then(
        () => ({ status: "fulfilled" as const }),
        (reason: unknown) => ({
          status: "rejected" as const,
          reason,
        }),
      );
    await finalPublishEntered.promise;
    await fs.writeFile(
      committedPath,
      JSON.stringify(conflictingDocument),
      { flag: "wx", mode: 0o600 },
    );
    resumeFinalPublish.resolve();

    const outcome = await commitOutcome;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(String(outcome.reason)).toMatch(
        /different reservation or value/,
      );
    }
    expect(JSON.parse(
      await fs.readFile(committedPath, "utf8"),
    )).toEqual(conflictingDocument);
  });

  it("serializes differing commits without allowing the loser to overwrite", async () => {
    const requestId = "request-concurrent-different-commit-a";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(active).not.toBeNull();
    const changedCommit: TrustedRenderCommit = {
      ...COMMIT,
      receiptDigestSha256: "e".repeat(64),
      output: {
        ...COMMIT.output,
        mediaSha256: "f".repeat(64),
      },
    };

    const outcomes = await Promise.allSettled([
      ledger().commit(active!, COMMIT),
      ledger().commit(active!, changedCommit),
    ]);
    expect(outcomes.filter(({ status }) => status === "fulfilled"))
      .toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === "rejected"))
      .toHaveLength(1);

    const committed = JSON.parse(await fs.readFile(path.join(
      ledgerRoot,
      hash(requestId),
      "committed.json",
    ), "utf8")) as {
      receiptDigestSha256: string;
      output: TrustedRenderCommit["output"];
    };
    const durableValue = {
      receiptDigestSha256: committed.receiptDigestSha256,
      output: committed.output,
    };
    expect([COMMIT, changedCommit]).toContainEqual(durableValue);
  });

  it("serializes release, stale handles, and a new reservation without ABA mutation", async () => {
    const requestId = "request-release-aba-a";
    const first = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(first).not.toBeNull();
    const requestDirectory = path.join(ledgerRoot, hash(requestId));
    const reservationPath = path.join(
      requestDirectory,
      "reservation.json",
    );
    const releaseUnlinkEntered = deferred();
    const resumeReleaseUnlink = deferred();
    const originalUnlink = fs.unlink.bind(fs);
    let paused = false;
    vi.spyOn(fs, "unlink").mockImplementation(async (targetPath) => {
      if (
        !paused
        && path.resolve(String(targetPath)) === reservationPath
      ) {
        paused = true;
        releaseUnlinkEntered.resolve();
        await resumeReleaseUnlink.promise;
      }
      return originalUnlink(targetPath);
    });

    const firstRelease = ledger().release(first!);
    await releaseUnlinkEntered.promise;
    const freshReservation = ledger().reserve({
      requestId,
      requestDigestSha256: "f".repeat(64),
    });
    const staleCommit = ledger().commit(first!, COMMIT).then(
      () => ({ status: "fulfilled" as const }),
      (reason: unknown) => ({
        status: "rejected" as const,
        reason,
      }),
    );
    const staleRelease = ledger().release(first!).then(
      () => ({ status: "fulfilled" as const }),
      (reason: unknown) => ({
        status: "rejected" as const,
        reason,
      }),
    );
    resumeReleaseUnlink.resolve();

    await firstRelease;
    const fresh = await freshReservation;
    expect(fresh).not.toBeNull();
    const [staleCommitOutcome, staleReleaseOutcome] = await Promise.all([
      staleCommit,
      staleRelease,
    ]);
    expect(staleCommitOutcome.status).toBe("rejected");
    if (staleCommitOutcome.status === "rejected") {
      expect(String(staleCommitOutcome.reason))
        .toMatch(/no longer active|different reservation or value/);
    }
    if (staleReleaseOutcome.status === "rejected") {
      expect(String(staleReleaseOutcome.reason))
        .toMatch(/another caller/);
    }

    const durableReservation = JSON.parse(await fs.readFile(
      reservationPath,
      "utf8",
    )) as Record<string, unknown>;
    expect(durableReservation).toMatchObject({
      state: "reserved",
      requestId,
      requestDigestSha256: "f".repeat(64),
      reservationId: fresh!.reservationId,
    });
    expect(await fs.readdir(requestDirectory))
      .toEqual(["reservation.json"]);
  });

  it("retries an old-lock observation across release and a rapid new generation", async () => {
    const requestId = "request-operation-lock-generation-race";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(active).not.toBeNull();

    const requestDirectory = path.join(ledgerRoot, hash(requestId));
    const reservationPath = path.join(
      requestDirectory,
      "reservation.json",
    );
    const lockPath = path.join(
      ledgerRoot,
      `${hash(requestId)}.operation-lock`,
    );
    const ownerReleasePaused = deferred();
    const resumeOwnerRelease = deferred();
    const originalUnlink = fs.unlink.bind(fs);
    let releasePaused = false;
    vi.spyOn(fs, "unlink").mockImplementation(async (targetPath) => {
      if (
        !releasePaused
        && path.resolve(String(targetPath)) === reservationPath
      ) {
        releasePaused = true;
        ownerReleasePaused.resolve();
        await resumeOwnerRelease.promise;
      }
      return originalUnlink(targetPath);
    });

    const ownerRelease = ledger().release(active!);
    await ownerReleasePaused.promise;

    const waiterRealpathPaused = deferred();
    const resumeWaiterRealpath = deferred();
    const replacementObserved = deferred();
    const originalRealpath = fs.realpath.bind(fs);
    let waiterPaused = false;
    let oldOwnerReleased = false;
    vi.spyOn(fs, "realpath").mockImplementation(async (targetPath) => {
      if (path.resolve(String(targetPath)) === lockPath) {
        if (!waiterPaused) {
          waiterPaused = true;
          waiterRealpathPaused.resolve();
          await resumeWaiterRealpath.promise;
          return originalRealpath(targetPath);
        }
        if (oldOwnerReleased) {
          replacementObserved.resolve();
        }
      }
      return originalRealpath(targetPath);
    });

    const contender = ledger().reserve({
      requestId,
      requestDigestSha256: "f".repeat(64),
    });
    await waiterRealpathPaused.promise;

    resumeOwnerRelease.resolve();
    await ownerRelease;
    oldOwnerReleased = true;
    await fs.mkdir(lockPath);
    resumeWaiterRealpath.resolve();

    await replacementObserved.promise;
    await fs.rmdir(lockPath);

    const fresh = await contender;
    expect(fresh).toMatchObject({
      requestId,
      requestDigestSha256: "f".repeat(64),
    });
    await expect(fs.readFile(reservationPath, "utf8"))
      .resolves.toContain(fresh!.reservationId);
  });

  it("does not claim a replacement generation created during lock acquisition", async () => {
    const requestId = "request-owner-acquire-generation-race";
    const lockPath = path.join(
      ledgerRoot,
      `${hash(requestId)}.operation-lock`,
    );
    const ownerRealpathPaused = deferred();
    const resumeOwnerRealpath = deferred();
    const originalRealpath = fs.realpath.bind(fs);
    let paused = false;
    vi.spyOn(fs, "realpath").mockImplementation(async (targetPath) => {
      if (
        !paused
        && path.resolve(String(targetPath)) === lockPath
      ) {
        paused = true;
        ownerRealpathPaused.resolve();
        await resumeOwnerRealpath.promise;
      }
      return originalRealpath(targetPath);
    });

    const reservation = ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    await ownerRealpathPaused.promise;
    await fs.rmdir(lockPath);
    await fs.mkdir(lockPath);
    resumeOwnerRealpath.resolve();

    await expect(reservation).rejects.toThrow(
      /changed immediately after creation/,
    );
    expect((await fs.lstat(lockPath)).isDirectory()).toBe(true);
    await expect(fs.lstat(path.join(
      ledgerRoot,
      hash(requestId),
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a wrong token and only releases the matching live reservation", async () => {
    const requestId = "request-release-a";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(active).not.toBeNull();
    const wrong: TrustedRenderReservation = {
      ...active!,
      reservationId: "another-token",
    };

    await expect(ledger().commit(wrong, COMMIT))
      .rejects.toThrow(/no longer active/);
    await expect(ledger().release(wrong))
      .rejects.toThrow(/another caller/);
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();

    await ledger().release(active!);
    await expect(fs.lstat(path.join(
      ledgerRoot,
      hash(requestId),
    ))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.not.toBeNull();
  });

  it("permanently blocks partial reservations instead of guessing replay safety", async () => {
    const requestId = "request-partial-a";
    const requestDirectory = path.join(ledgerRoot, hash(requestId));
    await fs.mkdir(requestDirectory);
    const fabricated: TrustedRenderReservation = {
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
      reservationId: "fabricated-token",
    };

    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
    await expect(ledger().release(fabricated))
      .rejects.toThrow(/unknown or incomplete state/);
    await expect(ledger().commit(fabricated, COMMIT))
      .rejects.toThrow(/incomplete or no longer active/);
    expect((await fs.lstat(requestDirectory)).isDirectory()).toBe(true);
    await fs.writeFile(
      path.join(requestDirectory, "reservation.json"),
      "{\"schemaVersion\":",
    );
    await expect(ledger().release(fabricated))
      .rejects.toThrow(/not valid JSON/);
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
  });

  it("never recursively removes an entry with unexpected state", async () => {
    const requestId = "request-unknown-state-a";
    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    const requestDirectory = path.join(ledgerRoot, hash(requestId));
    const sentinelPath = path.join(requestDirectory, "do-not-delete.txt");
    await fs.writeFile(sentinelPath, "keep");

    await expect(ledger().release(active!))
      .rejects.toThrow(/unknown or incomplete state/);
    await expect(fs.readFile(sentinelPath, "utf8")).resolves.toBe("keep");
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
  });

  it("hashes path-like request ids and rejects unsafe ledger roots", async () => {
    expect(() => new FileTrustedRenderRequestLedger({
      rootDirectory: "relative-ledger",
    })).toThrow(/absolute path/);
    expect(() => new FileTrustedRenderRequestLedger({
      rootDirectory: path.parse(ledgerRoot).root,
    })).toThrow(/filesystem root/);

    const requestId = "request/../../must-not-escape";
    await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    expect(await fs.readdir(ledgerRoot)).toEqual([hash(requestId)]);
    await expect(fs.lstat(
      path.join(temporaryDirectory, "must-not-escape"),
    )).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a symlink ledger root", async () => {
    const target = path.join(temporaryDirectory, "target-ledger");
    const linked = path.join(temporaryDirectory, "linked-ledger");
    await fs.mkdir(target);
    try {
      await fs.symlink(
        target,
        linked,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (
        error
        && typeof error === "object"
        && "code" in error
        && ["EPERM", "EACCES"].includes(String(error.code))
      ) {
        return;
      }
      throw error;
    }

    const linkedLedger = new FileTrustedRenderRequestLedger({
      rootDirectory: linked,
    });
    await expect(linkedLedger.reserve({
      requestId: "request-linked-root",
      requestDigestSha256: REQUEST_DIGEST,
    })).rejects.toThrow(/ordinary directory/);
  });

  it("honors an aborted signal without creating or mutating a slot", async () => {
    const controller = new AbortController();
    controller.abort();
    const requestId = "request-aborted-a";

    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(await fs.readdir(ledgerRoot)).toEqual([]);

    const active = await ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    });
    await expect(ledger().commit(active!, COMMIT, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(ledger().release(active!, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).resolves.toBeNull();
  });

  it("never steals an abandoned operation lock during automatic recovery", async () => {
    const requestId = "request-abandoned-lock-a";
    const lockPath = path.join(
      ledgerRoot,
      `${hash(requestId)}.operation-lock`,
    );
    await fs.mkdir(lockPath);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      await expect(ledger().reserve({
        requestId,
        requestDigestSha256: REQUEST_DIGEST,
        signal: controller.signal,
      })).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      clearTimeout(timer);
    }
    expect((await fs.lstat(lockPath)).isDirectory()).toBe(true);
    await expect(fs.lstat(path.join(
      ledgerRoot,
      hash(requestId),
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not downgrade an unproven EPERM into lock contention", async () => {
    const requestId = "request-operation-lock-permission-error";
    const permissionError = Object.assign(
      new Error("operation lock permission denied"),
      { code: "EPERM" },
    );
    vi.spyOn(fs, "mkdir").mockRejectedValueOnce(permissionError);

    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).rejects.toBe(permissionError);
    expect(await fs.readdir(ledgerRoot)).toEqual([]);
  });

  it("does not retry a same-generation realpath EPERM", async () => {
    const requestId = "request-operation-lock-realpath-permission-error";
    const lockPath = path.join(
      ledgerRoot,
      `${hash(requestId)}.operation-lock`,
    );
    const permissionError = Object.assign(
      new Error("operation lock realpath permission denied"),
      { code: "EPERM" },
    );
    const originalRealpath = fs.realpath.bind(fs);
    vi.spyOn(fs, "realpath").mockImplementation(async (targetPath) => {
      if (path.resolve(String(targetPath)) === lockPath) {
        throw permissionError;
      }
      return originalRealpath(targetPath);
    });

    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).rejects.toBe(permissionError);
    expect((await fs.lstat(lockPath)).isDirectory()).toBe(true);
  });

  it("fails closed for a real linked operation lock", async () => {
    const requestId = "request-linked-operation-lock";
    const lockPath = path.join(
      ledgerRoot,
      `${hash(requestId)}.operation-lock`,
    );
    const target = path.join(temporaryDirectory, "linked-lock-target");
    await fs.mkdir(target);
    try {
      await fs.symlink(
        target,
        lockPath,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (
        error
        && typeof error === "object"
        && "code" in error
        && ["EPERM", "EACCES"].includes(String(error.code))
      ) {
        return;
      }
      throw error;
    }

    await expect(ledger().reserve({
      requestId,
      requestDigestSha256: REQUEST_DIGEST,
    })).rejects.toThrow(/ordinary directory|resolved through a link/);
    expect((await fs.lstat(lockPath)).isSymbolicLink()).toBe(true);
  });
});
