import type { PluginRuntime } from "openclaw/plugin-sdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sendService from "../../src/messaging/send-service";
import { setDingTalkRuntime } from "../../src/platform/runtime";
import type { DingTalkInboundMessage } from "../../src/platform/types";

const shared = vi.hoisted(() => ({
  sendMessageMock: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("../../src/messaging/send-service", () => ({
  sendMessage: shared.sendMessageMock,
  sendBySession: vi.fn(),
  sendProactiveMedia: vi.fn(),
  uploadMedia: vi.fn(),
}));

vi.mock("../../src/card/card-service", () => ({
  createAICard: vi.fn(),
  streamAICard: vi.fn(),
  finishAICard: vi.fn(),
  isCardInTerminalState: vi.fn().mockReturnValue(false),
  formatContentForCard: vi.fn((s: string) => s),
}));

vi.mock("../../src/messaging/media-utils", () => ({
  downloadMedia: vi.fn(),
  extractFileFromMessage: vi.fn(),
}));

import {
  buildGroupTurnContextPrompt,
  handleDingTalkMessage,
} from "../../src/gateway/inbound-handler";

function buildRuntime() {
  const finalizeInboundContext = vi.fn((ctx: Record<string, unknown>) => ctx);
  return {
    channel: {
      routing: {
        resolveAgentRoute: vi.fn().mockReturnValue({
          agentId: "main",
          sessionKey: "agent:main:dingtalk:group:cid_group_ctx",
          mainSessionKey: "agent:main:main",
        }),
      },
      session: {
        resolveStorePath: vi.fn().mockReturnValue("/tmp/dingtalk-group-ctx-store.json"),
        readSessionUpdatedAt: vi.fn().mockReturnValue(null),
        recordInboundSession: vi.fn().mockResolvedValue(undefined),
      },
      reply: {
        resolveEnvelopeFormatOptions: vi.fn().mockReturnValue({}),
        formatInboundEnvelope: vi.fn().mockReturnValue("formatted-body"),
        finalizeInboundContext,
        dispatchReplyWithBufferedBlockDispatcher: vi.fn().mockResolvedValue({ queuedFinal: false }),
      },
    },
  };
}

function makeInboundGroupMessage(
  overrides: Partial<DingTalkInboundMessage> = {},
): DingTalkInboundMessage {
  return {
    msgId: `m_group_ctx_${Math.random().toString(36).slice(2, 8)}`,
    msgtype: "text",
    text: { content: "@Bob @Carol please review" },
    conversationType: "2",
    conversationId: "cid_group_ctx",
    conversationTitle: "Dev Group",
    senderId: "raw_sender_1",
    senderStaffId: "staff_sender_1",
    senderNick: "Alice",
    chatbotUserId: "bot_1",
    sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=test",
    createAt: Date.now(),
    ...overrides,
  };
}

async function runInboundAndGetGroupPrompt(data: DingTalkInboundMessage): Promise<string> {
  const runtime = buildRuntime();
  setDingTalkRuntime(runtime as unknown as PluginRuntime);

  await handleDingTalkMessage({
    cfg: {} as any,
    accountId: "main",
    sessionWebhook: data.sessionWebhook,
    log: undefined,
    dingtalkConfig: { groupPolicy: "open", messageType: "markdown", ackReaction: "" } as any,
    data,
  });

  const ctx = runtime.channel.reply.finalizeInboundContext.mock.calls[0]?.[0] as
    | { GroupSystemPrompt?: string }
    | undefined;
  return ctx?.GroupSystemPrompt ?? "";
}

describe("inbound-handler group turn context (atUsers staffId)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shared.sendMessageMock.mockResolvedValue({ ok: true });
    vi.spyOn(sendService, "sendMessage").mockResolvedValue({ ok: true });
  });

  it("keeps byte-for-byte baseline GroupSystemPrompt when no valid staffId is present", () => {
    const baseline = buildGroupTurnContextPrompt({
      conversationId: "cid_1",
      senderDingtalkId: "staff_sender",
      senderName: "Alice",
      mentionedDingtalkIds: ["$:A", "$:B"],
    });

    const withNoStaffUsers = buildGroupTurnContextPrompt({
      conversationId: "cid_1",
      senderDingtalkId: "staff_sender",
      senderName: "Alice",
      mentionedDingtalkIds: ["$:A", "$:B"],
      mentionedUsers: [{ dingtalkId: "$:A" }, { dingtalkId: "$:B", staffId: "   " }],
    });

    const withOnlyInvalidStaffIds = buildGroupTurnContextPrompt({
      conversationId: "cid_1",
      senderDingtalkId: "staff_sender",
      senderName: "Alice",
      mentionedDingtalkIds: ["$:A", "$:B"],
      mentionedUsers: [
        { dingtalkId: "$:A", staffId: "a".repeat(129) },
        { dingtalkId: "$:B", staffId: "bad\nstaff" },
      ],
    });

    expect(withNoStaffUsers).toBe(baseline);
    expect(withOnlyInvalidStaffIds).toBe(baseline);
    expect(baseline).not.toContain("mentionedUsers");
    expect(baseline).not.toContain("mentionedStaffIds");
  });

  it("rejects invalid staffIds without mutating or truncating, and JSON-encodes valid identifiers verbatim", () => {
    const extraUsers = Array.from({ length: 55 }, (_, i) => ({
      dingtalkId: `$:u_${i}`,
      staffId: `staff_${i}`,
    }));
    const prompt = buildGroupTurnContextPrompt({
      conversationId: "cid_validate",
      senderDingtalkId: "staff_sender",
      senderName: "Alice",
      mentionedDingtalkIds: ["$:special", "$:too_long", "$:ctrl"],
      mentionedUsers: [
        { dingtalkId: "$:special", staffId: "dept,a=1" },
        { dingtalkId: "$:too_long", staffId: "x".repeat(129) },
        { dingtalkId: "$:ctrl", staffId: "bad\nid" },
        { dingtalkId: "$:leading_nl", staffId: "\nS01" },
        { dingtalkId: "$:ctrl_nul", staffId: "bad\x00id" },
        { dingtalkId: "$:ctrl_ls", staffId: "bad\u2028id" },
        ...extraUsers,
      ],
    });

    const line = prompt.split("\n").find((l) => l.startsWith("- mentionedUsers: "));
    expect(line).toBeDefined();
    const parsed = JSON.parse(line!.slice("- mentionedUsers: ".length)) as Array<{
      dingtalkId?: string;
      staffId?: string;
      mentionName?: string;
    }>;

    // Valid staffId with comma and '=' is preserved verbatim via JSON.stringify (no char replacement).
    expect(parsed[0]).toEqual({ dingtalkId: "$:special", staffId: "dept,a=1" });
    // Over-length (129 chars) and control-char staffIds are rejected rather than truncated/mutated.
    expect(parsed[1]).toEqual({ dingtalkId: "$:too_long" });
    expect(parsed[2]).toEqual({ dingtalkId: "$:ctrl" });
    expect(parsed[3]).toEqual({ dingtalkId: "$:leading_nl" });
    expect(parsed[4]).toEqual({ dingtalkId: "$:ctrl_nul" });
    expect(parsed[5]).toEqual({ dingtalkId: "$:ctrl_ls" });
    expect(prompt).not.toContain("x".repeat(128));
    expect(prompt).not.toContain("bad id");
    // Capped at 50 entries.
    expect(parsed).toHaveLength(50);
  });

  it("preserves distinct { dingtalkId, staffId } pairings end-to-end through extractMessageContent and handleDingTalkMessage", async () => {
    const promptFirstHasStaff = await runInboundAndGetGroupPrompt(
      makeInboundGroupMessage({
        atUsers: [{ dingtalkId: "A", staffId: "S01" }, { dingtalkId: "B" }],
      }),
    );

    const promptSecondHasStaff = await runInboundAndGetGroupPrompt(
      makeInboundGroupMessage({
        atUsers: [{ dingtalkId: "A" }, { dingtalkId: "B", staffId: "S01" }],
      }),
    );

    expect(promptFirstHasStaff).not.toBe(promptSecondHasStaff);
    expect(promptFirstHasStaff).toContain(
      '- mentionedUsers: [{"dingtalkId":"A","staffId":"S01"},{"dingtalkId":"B"}]',
    );
    expect(promptSecondHasStaff).toContain(
      '- mentionedUsers: [{"dingtalkId":"A"},{"dingtalkId":"B","staffId":"S01"}]',
    );
  });

  it("attaches mentionName only on explicit unique richText atUserId match and leaves ambiguous/unmatched entries unknown", async () => {
    const promptUnique = await runInboundAndGetGroupPrompt(
      makeInboundGroupMessage({
        msgtype: "richText",
        text: undefined,
        atUsers: [
          { dingtalkId: "A", staffId: "S01" },
          { dingtalkId: "B", staffId: "S02" },
        ],
        content: {
          richText: [
            { type: "text", text: "hi " },
            { type: "at", atName: "Bob", atUserId: "A" },
            { type: "text", text: " and " },
            { type: "at", atName: "Carol" },
          ],
        },
      }),
    );

    // A gets mentionName="Bob" because richText explicitly linked atUserId="A";
    // B has no explicit atUserId link, so Carol is NOT guessed onto B by index/order.
    expect(promptUnique).toContain(
      '- mentionedUsers: [{"dingtalkId":"A","staffId":"S01","mentionName":"Bob"},{"dingtalkId":"B","staffId":"S02"}]',
    );

    const promptAmbiguous = await runInboundAndGetGroupPrompt(
      makeInboundGroupMessage({
        msgtype: "richText",
        text: undefined,
        atUsers: [{ dingtalkId: "A", staffId: "S01" }],
        content: {
          richText: [
            { type: "at", atName: "Bob", atUserId: "A" },
            { type: "at", atName: "Robert", atUserId: "A" },
          ],
        },
      }),
    );

    // Conflicting names for the same atUserId -> mentionName omitted.
    expect(promptAmbiguous).toContain('- mentionedUsers: [{"dingtalkId":"A","staffId":"S01"}]');
  });
});
