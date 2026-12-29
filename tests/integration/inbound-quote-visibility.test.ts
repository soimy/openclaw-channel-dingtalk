import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveByMsgId,
  upsertInboundMessageContext,
  upsertOutboundMessageContext,
} from "../../src/messaging/message-context-store";
import type {
  DingTalkConfig,
  HandleDingTalkMessageParams,
  QuotedRef,
} from "../../src/platform/types";
import http from "../../src/shared/http-client";
import {
  buildMessage,
  cleanupInboundSessionQueueIntegrationTest,
  dispatch,
  resetInboundSessionQueueIntegrationTest,
  shared,
  STORE_PATH,
} from "../unit/fixtures/inbound-session-queue-fixture";

vi.mock("../../src/shared/http-client", () => ({
  default: { post: vi.fn(), get: vi.fn(), isAxiosError: vi.fn() },
}));

const scope = { storePath: STORE_PATH, accountId: "main", conversationId: "cid_visibility" };

beforeEach(async () => {
  resetInboundSessionQueueIntegrationTest();
  const { extractMessageContent } = await vi.importActual<
    typeof import("../../src/messaging/message-utils")
  >("../../src/messaging/message-utils");
  shared.extractMessageContentMock.mockImplementation(extractMessageContent);
  shared.dispatchMock.mockResolvedValue({ queuedFinal: false, counts: { final: 0 } });
});
afterEach(cleanupInboundSessionQueueIntegrationTest);

function reply(config: Partial<DingTalkConfig> = {}): HandleDingTalkMessageParams {
  const msg = buildMessage("当前消息", "current");
  Object.assign(msg.dingtalkConfig, {
    messageType: "markdown",
    groupPolicy: "allowlist",
    groups: { [scope.conversationId]: {} },
    groupAllowFrom: ["requester", "dd:allowed"],
    contextVisibility: "allowlist",
    ...config,
  });
  Object.assign(msg.data, {
    conversationType: "2",
    conversationId: scope.conversationId,
    senderId: "raw-requester",
    senderStaffId: "requester",
    text: {
      content: "当前消息",
      isReplyMsg: true,
      repliedMsg: {
        msgId: "hop-1",
        msgType: "text",
        senderId: "outside",
        createdAt: Date.now() - 1000,
        content: { content: "引用预览" },
      },
    },
  });
  return msg;
}

async function contextFor(msg: HandleDingTalkMessageParams) {
  const finalize = shared.getRuntimeMock().channel.reply.finalizeInboundContext;
  const count = finalize.mock.calls.length;
  await dispatch(msg);
  expect(finalize).toHaveBeenCalledTimes(count + 1);
  return finalize.mock.calls[count][0];
}

describe("group quote visibility", () => {
  it.each(["allowlist", "allowlist_quote"] as const)(
    "rechecks older messages after the group list changes (%s)",
    async (contextVisibility) => {
      const original = reply({ groupAllowFrom: ["outside", "allowed"] });
      original.data.msgId = "original";
      original.data.senderId = "raw-outside";
      original.data.senderStaffId = "outside";
      original.data.text = { content: "已移出名单" };
      await contextFor(original);

      const middle = reply({ groupAllowFrom: ["outside", "allowed"] });
      middle.data.msgId = "hop-1";
      middle.data.senderId = "raw-allowed";
      middle.data.senderStaffId = "allowed";
      middle.data.text!.repliedMsg!.msgId = "original";
      middle.data.text!.repliedMsg!.senderId = "raw-outside";
      middle.data.text!.content = "保留的消息";
      expect((await contextFor(middle)).ReplyToBody).toBe("已移出名单");

      const current = reply({ contextVisibility });
      current.data.text!.repliedMsg!.senderId = "raw-allowed";
      const ctx = await contextFor(current);
      expect(ctx.ReplyToBody).toBe("保留的消息");
      expect(ctx.UntrustedContext).toBeUndefined();
    },
  );

  it.each([
    ["allowlist", ["allowed", "outside", "allowed"], []],
    ["allowlist", ["allowed", "allowed", "outside"], [2]],
    ["allowlist", ["allowed", undefined], []],
    ["allowlist", ["allowed", "raw-requester", "ALLOWED"], [2, 3]],
    ["allowlist_quote", ["outside", "outside"], []],
    ["allowlist_quote", ["outside", "allowed"], [2]],
    ["allowlist_quote", ["allowed", "bot", "outside"], [2]],
    ["all", ["allowed", "outside", "allowed"], [2, 3]],
  ] as const)(
    "keeps a contiguous chain for %s with senders %j",
    async (contextVisibility, senders, depths) => {
      let quotedRef: QuotedRef | undefined;
      for (let depth = senders.length; depth > 0; depth--) {
        const senderId = senders[depth - 1];
        const value = "hop-" + depth;
        const record = {
          ...scope,
          createdAt: Date.now() - depth * 1000,
          messageType: "text",
          text: "正文-" + depth,
          senderId,
          quotedRef,
          topic: null,
        };
        if (senderId === "bot") {
          upsertOutboundMessageContext({
            ...record,
            delivery: { kind: "session", processQueryKey: value },
          });
          quotedRef = { targetDirection: "outbound", key: "processQueryKey", value };
        } else {
          upsertInboundMessageContext({ ...record, msgId: value });
          quotedRef = { targetDirection: "inbound", key: "msgId", value };
        }
      }

      const ctx = await contextFor(reply({ contextVisibility }));
      expect(ctx.ReplyToBody).toBe("正文-1");
      expect(ctx.ReplyToIsQuote).toBe(true);
      if (!depths.length) {
        expect(ctx.UntrustedContext).toBeUndefined();
        return;
      }
      expect(ctx.UntrustedContext).toHaveLength(1);
      const entries = JSON.parse(ctx.UntrustedContext[0]).quotedChain;
      expect(entries.map((entry: { depth: number }) => entry.depth)).toEqual(depths);
      for (const entry of entries) {
        expect(entry.body).toBe("正文-" + entry.depth);
        expect(entry).not.toHaveProperty("senderId");
      }
    },
  );

  it.each([
    { contextVisibility: "allowlist" },
    { groupAllowFrom: undefined, allowFrom: ["outside"] },
    {
      groups: {
        [scope.conversationId]: { requireMention: true },
        "*": { groupAllowFrom: ["requester"] },
      },
      groupAllowFrom: ["requester", "outside"],
    },
  ] satisfies Partial<DingTalkConfig>[])(
    "excludes a blocked preview and reference with %j",
    async (config) => {
      const ctx = await contextFor(reply(config));
      expect(ctx.RawBody).toBe("当前消息");
      for (const key of [
        "ReplyToBody",
        "ReplyToId",
        "ReplyToSender",
        "ReplyToIsQuote",
        "QuotedRef",
        "QuotedRefJson",
        "UntrustedContext",
      ]) {
        expect(ctx[key]).toBeUndefined();
      }
    },
  );

  it.each(["allowlist_quote", "all"] as const)(
    "keeps explicit previews under %s",
    async (contextVisibility) => {
      const ctx = await contextFor(reply({ contextVisibility }));
      expect(ctx.ReplyToBody).toBe("引用预览");
      expect(ctx.ReplyToIsQuote).toBe(true);
      expect(ctx.UntrustedContext).toBeUndefined();
    },
  );

  it("keeps direct messages outside the group filter", async () => {
    const msg = reply();
    msg.data.conversationType = "1";
    expect((await contextFor(msg)).ReplyToBody).toBe("引用预览");
  });

  it.each(["allowlist", "allowlist_quote"] as const)(
    "does not turn an empty reply's preview into a command or journal body (%s)",
    async (contextVisibility) => {
      const msg = reply({ contextVisibility });
      msg.data.text!.content = " ";
      msg.data.text!.repliedMsg!.content = { content: "/learn whereami" };
      const ctx = await contextFor(msg);
      expect(ctx.ReplyToBody).toBe(
        contextVisibility === "allowlist_quote" ? "/learn whereami" : undefined,
      );
      expect(ctx.RawBody).not.toContain("/learn whereami");
      expect(ctx.CommandBody).not.toContain("/learn whereami");
      expect(resolveByMsgId({ ...scope, msgId: "current" })?.text).not.toContain("/learn whereami");
      expect(shared.sendBySessionMock).not.toHaveBeenCalled();
    },
  );

  it.each(["picture", "file", "interactiveCard"])(
    "blocks quoted %s before download or extraction",
    async (msgType) => {
      const msg = reply();
      const quoted = msg.data.text!.repliedMsg!;
      quoted.msgType = msgType;
      quoted.content = { fileName: "blocked.txt", downloadCode: "blocked-code" };
      shared.resolveQuotedFileMock.mockResolvedValue({
        media: { path: "/blocked.txt", mimeType: "text/plain" },
      });
      shared.extractAttachmentTextMock.mockResolvedValue({ text: "附件摘录", sourceType: "text" });
      const ctx = await contextFor(msg);
      expect(ctx.RawBody).toBe("当前消息");
      expect(ctx.MediaPath).toBeUndefined();
      expect(ctx.MediaPaths).toBeUndefined();
      expect(http.post).not.toHaveBeenCalled();
      expect(shared.resolveQuotedFileMock).not.toHaveBeenCalled();
      expect(shared.extractAttachmentTextMock).not.toHaveBeenCalled();
    },
  );

  it("rejects cached images even when the preview sender would pass", async () => {
    upsertInboundMessageContext({
      ...scope,
      createdAt: Date.now(),
      msgId: "hop-1",
      messageType: "richText",
      media: { downloadCodes: ["image-1", "image-2"] },
      senderId: "outside",
      topic: null,
    });
    const msg = reply();
    msg.data.text!.repliedMsg!.senderId = "allowed";
    const ctx = await contextFor(msg);
    expect(ctx.ReplyToBody).toBeUndefined();
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each(["hop-1", undefined])(
    "keeps an explicit file without attributing it to the replier (id %s)",
    async (msgId) => {
      const msg = reply({ contextVisibility: "allowlist_quote" });
      msg.data.text!.repliedMsg!.msgType = "file";
      msg.data.text!.repliedMsg!.msgId = msgId;
      shared.resolveQuotedFileMock.mockResolvedValue({
        media: { path: "/ok.txt", mimeType: "text/plain" },
      });
      shared.extractAttachmentTextMock.mockResolvedValue({ text: "可见摘录", sourceType: "text" });
      const ctx = await contextFor(msg);
      expect(ctx.MediaPath).toBe("/ok.txt");
      expect(ctx.RawBody).toContain("可见摘录");
      expect(resolveByMsgId({ ...scope, msgId: "current" })?.attachmentText).toBeUndefined();
      if (msgId) {
        expect(resolveByMsgId({ ...scope, msgId })?.attachmentText).toBe("可见摘录");
      }
    },
  );

  it("does not persist a preview as a new author when the group later restricts visibility", async () => {
    const msg = reply({ contextVisibility: "all" });
    msg.data.text!.content = "";
    expect((await contextFor(msg)).ReplyToBody).toBe("引用预览");

    const followup = reply();
    followup.data.msgId = "followup";
    followup.data.text!.repliedMsg!.msgId = "current";
    const ctx = await contextFor(followup);
    expect(ctx.ReplyToBody).toBe("[引用消息]");
    expect(ctx.UntrustedContext).toBeUndefined();
  });
});
