import { describe, expect, test } from "vitest";
import {
  PublicInsightBoardError,
  computeFnv1aHash,
  createPublicInsightBoardService,
  scrubPiiVerbatim,
} from "./index";

const fixedClock = (): Date => new Date("2026-12-18T12:30:00.000Z");

describe("PublicInsightBoardService (R22-F72)", () => {
  test("scrubs emails, phones, credit cards, SSNs, and IP addresses deterministically", () => {
    const raw =
      "Contact jane.doe@acme.io or +1 (415) 555-0199 from 192.168.1.44; card 4111-2222-3333-4444 and SSN 123-45-6789.";

    const result = scrubPiiVerbatim(raw);

    expect(result.hadPii).toBe(true);
    expect(result.redactionCount).toBe(5);
    expect(result.scrubbedText).toBe(
      "Contact [REDACTED_EMAIL] or [REDACTED_PHONE] from [REDACTED_IP]; card [REDACTED_CARD] and SSN [REDACTED_SSN]."
    );
    expect(result.scrubbedText).not.toContain("jane.doe@acme.io");
    expect(result.scrubbedText).not.toContain("4111-2222-3333-4444");
    expect(result.scrubbedText).not.toContain("123-45-6789");
  });

  test("creates a branded board and enforces per-tenant slug uniqueness", () => {
    const service = createPublicInsightBoardService({
      now: () => new Date("2026-12-18T10:00:00.000Z"),
    });

    const board = service.createBoard({
      tenantId: "tenant-alpha",
      boardId: "trust-q4",
      actorId: "user-1",
      brand: {
        slug: "Acme-Trust",
        brandTitle: "Acme You Said, We Did",
        accentColor: "#1A73E8",
        logoUrl: "https://cdn.acme.example/logo.svg",
      },
    });

    expect(board.boardId).toBe("trust-q4");
    expect(board.brand.slug).toBe("acme-trust");
    expect(board.status).toBe("draft");

    expect(() =>
      service.createBoard({
        tenantId: "tenant-alpha",
        boardId: "trust-q4-dup",
        actorId: "user-1",
        brand: {
          slug: "acme-trust",
          brandTitle: "Duplicate Slug",
          accentColor: "#1A73E8",
        },
      })
    ).toThrowError(PublicInsightBoardError);

    const otherTenantBoard = service.createBoard({
      tenantId: "tenant-beta",
      boardId: "trust-q4",
      actorId: "user-2",
      brand: {
        slug: "acme-trust",
        brandTitle: "Beta Trust Board",
        accentColor: "#0F9D58",
      },
    });
    expect(otherTenantBoard.tenantId).toBe("tenant-beta");
  });

  test("blocks 1-click publish while sensitive quotes await approval, then publishes after approval", () => {
    const service = createPublicInsightBoardService({
      now: () => new Date("2026-12-18T11:00:00.000Z"),
    });

    service.createBoard({
      tenantId: "tenant-alpha",
      boardId: "board-1",
      actorId: "pm-1",
      brand: {
        slug: "alpha-changelog",
        brandTitle: "Alpha Public Trust Board",
        accentColor: "#2563EB",
      },
    });

    const normalItem = service.addInsightItem({
      tenantId: "tenant-alpha",
      boardId: "board-1",
      itemId: "item-a",
      themeId: "theme-export",
      themeTitle: "CSV Export Speed",
      youSaidVerbatim: "Exports timed out for bob@client.org.",
      weDidSummary: "Moved exports to streaming workers with 4x speedup.",
    });
    expect(normalItem.status).toBe("draft");
    expect(normalItem.youSaid).toBe("Exports timed out for [REDACTED_EMAIL].");

    const sensitiveItem = service.addInsightItem({
      tenantId: "tenant-alpha",
      boardId: "board-1",
      itemId: "item-b",
      themeId: "theme-billing",
      themeTitle: "Invoice Clarity",
      youSaidVerbatim: "Card 4532 1111 2222 3333 was double-charged.",
      weDidSummary: "Added idempotent billing keys and automatic refunds.",
      sensitive: true,
      flaggedReason: "Mentions billing dispute",
    });
    expect(sensitiveItem.status).toBe("pending_review");
    expect(sensitiveItem.piiRedactionCount).toBe(1);

    const beforeApproval = service.getBoardState("tenant-alpha", "board-1");
    expect(beforeApproval.pendingSensitiveCount).toBe(1);
    expect(beforeApproval.canPublish).toBe(false);

    expect(() =>
      service.publishBoard({
        tenantId: "tenant-alpha",
        boardId: "board-1",
        publisherId: "pm-1",
      })
    ).toThrowError(/unapproved sensitive quotes/i);

    const approved = service.approveItem({
      tenantId: "tenant-alpha",
      boardId: "board-1",
      itemId: "item-b",
      reviewerId: "legal-reviewer",
      decision: "approve",
    });
    expect(approved.status).toBe("approved");
    expect(approved.approvedBy).toBe("legal-reviewer");

    const published = service.publishBoard({
      tenantId: "tenant-alpha",
      boardId: "board-1",
      publisherId: "pm-1",
    });
    expect(published.board.status).toBe("published");
    expect(published.changelogExport.entryCount).toBe(2);
    expect(published.board.items.every((item) => item.status === "published")).toBe(true);
  });

  test("produces deterministic R05 changelog export with pure-TS FNV-1a snapshot hash", () => {
    const serviceA = createPublicInsightBoardService({ now: fixedClock });
    const serviceB = createPublicInsightBoardService({ now: fixedClock });

    const services = [serviceA, serviceB] as const;
    const hashes = services.map((svc) => {
      svc.createBoard({
        tenantId: "tenant-hash",
        boardId: "board-hash",
        actorId: "pm-1",
        brand: {
          slug: "hash-board",
          brandTitle: "Hash Trust Board",
          accentColor: "#111827",
        },
      });
      svc.addInsightItem({
        tenantId: "tenant-hash",
        boardId: "board-hash",
        itemId: "item-2",
        themeId: "theme-2",
        themeTitle: "Theme Two",
        youSaidVerbatim: "Second quote",
        weDidSummary: "Second fix",
      });
      svc.addInsightItem({
        tenantId: "tenant-hash",
        boardId: "board-hash",
        itemId: "item-1",
        themeId: "theme-1",
        themeTitle: "Theme One",
        youSaidVerbatim: "First quote",
        weDidSummary: "First fix",
      });
      return svc.publishBoard({
        tenantId: "tenant-hash",
        boardId: "board-hash",
        publisherId: "pm-1",
      });
    });

    const firstResult = hashes[0];
    const secondResult = hashes[1];
    expect(firstResult).toBeDefined();
    expect(secondResult).toBeDefined();
    if (!firstResult || !secondResult) {
      return;
    }

    expect(firstResult.changelogExport.schemaVersion).toBe("r05.changelog.v1");
    expect(firstResult.changelogExport.entries.map((e) => e.entryId)).toEqual(["item-1", "item-2"]);
    expect(firstResult.changelogExport.snapshotHash).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(firstResult.changelogExport.snapshotHash).toBe(secondResult.changelogExport.snapshotHash);
    expect(computeFnv1aHash("r22-f72")).toBe(computeFnv1aHash("r22-f72"));
  });

  test("enforces strict tenant isolation across reads, mutations, and publishing", () => {
    const service = createPublicInsightBoardService();
    service.createBoard({
      tenantId: "tenant-owner",
      boardId: "isolated-board",
      actorId: "owner-1",
      brand: {
        slug: "owner-board",
        brandTitle: "Owner Board",
        accentColor: "#0EA5E9",
      },
    });

    expect(() => service.getBoardState("tenant-intruder", "isolated-board")).toThrowError(
      PublicInsightBoardError
    );

    expect(() =>
      service.addInsightItem({
        tenantId: "tenant-intruder",
        boardId: "isolated-board",
        themeId: "t-1",
        themeTitle: "Injected",
        youSaidVerbatim: "Unauthorized quote",
        weDidSummary: "Unauthorized action",
      })
    ).toThrowError(PublicInsightBoardError);

    expect(() =>
      service.publishBoard({
        tenantId: "tenant-intruder",
        boardId: "isolated-board",
        publisherId: "intruder-1",
      })
    ).toThrowError(PublicInsightBoardError);
  });

  test("rejects invalid brand configuration and resets rejected sensitive items to draft", () => {
    const service = createPublicInsightBoardService();

    expect(() =>
      service.createBoard({
        tenantId: "tenant-x",
        actorId: "pm-1",
        brand: {
          slug: "bad slug!",
          brandTitle: "Bad",
          accentColor: "#123456",
        },
      })
    ).toThrowError(PublicInsightBoardError);

    expect(() =>
      service.createBoard({
        tenantId: "tenant-x",
        actorId: "pm-1",
        brand: {
          slug: "valid-slug",
          brandTitle: "Bad Color",
          accentColor: "blue",
        },
      })
    ).toThrowError(PublicInsightBoardError);

    const board = service.createBoard({
      tenantId: "tenant-x",
      actorId: "pm-1",
      brand: {
        slug: "valid-slug",
        brandTitle: "Valid Board",
        accentColor: "#123456",
      },
    });
    const item = service.addInsightItem({
      tenantId: "tenant-x",
      boardId: board.boardId,
      themeId: "t-sec",
      themeTitle: "Security",
      youSaidVerbatim: "Sensitive security note",
      weDidSummary: "Patched issue",
      sensitive: true,
    });

    service.approveItem({
      tenantId: "tenant-x",
      boardId: board.boardId,
      itemId: item.itemId,
      reviewerId: "sec-1",
      decision: "approve",
    });

    const rejected = service.approveItem({
      tenantId: "tenant-x",
      boardId: board.boardId,
      itemId: item.itemId,
      reviewerId: "sec-2",
      decision: "reject",
    });

    expect(rejected.status).toBe("draft");
    expect(rejected.approvedBy).toBeUndefined();
    expect(service.getBoardState("tenant-x", board.boardId).canPublish).toBe(false);
  });
});
