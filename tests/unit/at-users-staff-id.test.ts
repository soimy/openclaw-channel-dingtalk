import { describe, expect, it } from "vitest";
import { extractMessageContent } from "../../src/messaging/message-utils";
import type { DingTalkInboundMessage } from "../../src/platform/types";

function makeGroupMessage(overrides: Partial<DingTalkInboundMessage> = {}): DingTalkInboundMessage {
  return {
    msgId: "msg_at_staff_1",
    msgtype: "text",
    createAt: Date.now(),
    conversationId: "cid_group_1",
    conversationType: "2",
    senderId: "sender_dt_1",
    senderNick: "Alice",
    chatbotUserId: "bot_1",
    sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=test",
    text: { content: "@Bob please check" },
    ...overrides,
  };
}

describe("atUsers staffId extraction (#580)", () => {
  it("extracts trimmed, deduplicated staffIds and per-record pairings from data.atUsers on text messages", () => {
    const content = extractMessageContent(
      makeGroupMessage({
        atUsers: [
          { dingtalkId: "$:LWCP_v1:$bot", staffId: "" },
          { dingtalkId: "$:LWCP_v1:$bob", staffId: " staff_bob_01 " },
          { dingtalkId: "$:LWCP_v1:$bob2", staffId: "staff_bob_01" },
          { dingtalkId: "$:LWCP_v1:$carol", staffId: "staff_carol_02" },
          { dingtalkId: "$:LWCP_v1:$nostaff" },
        ],
      }),
    );

    expect(content.atUserDingtalkIds).toEqual([
      "$:LWCP_v1:$bot",
      "$:LWCP_v1:$bob",
      "$:LWCP_v1:$bob2",
      "$:LWCP_v1:$carol",
      "$:LWCP_v1:$nostaff",
    ]);
    expect(content.atUserStaffIds).toEqual(["staff_bob_01", "staff_carol_02"]);
    expect(content.atUserIdentities).toEqual([
      { dingtalkId: "$:LWCP_v1:$bot" },
      { dingtalkId: "$:LWCP_v1:$bob", staffId: "staff_bob_01" },
      { dingtalkId: "$:LWCP_v1:$bob2", staffId: "staff_bob_01" },
      { dingtalkId: "$:LWCP_v1:$carol", staffId: "staff_carol_02" },
      { dingtalkId: "$:LWCP_v1:$nostaff" },
    ]);
  });

  it("omits atUserStaffIds own property when atUsers has no staffId", () => {
    const content = extractMessageContent(
      makeGroupMessage({
        atUsers: [{ dingtalkId: "$:LWCP_v1:$bob" }],
      }),
    );

    expect(content.atUserDingtalkIds).toEqual(["$:LWCP_v1:$bob"]);
    expect(content.atUserIdentities).toEqual([{ dingtalkId: "$:LWCP_v1:$bob" }]);
    expect("atUserStaffIds" in content).toBe(false);
  });

  it("ignores malformed non-string staffId values without throwing", () => {
    const content = extractMessageContent(
      makeGroupMessage({
        atUsers: [
          { dingtalkId: "$:LWCP_v1:$bad", staffId: 12345 as unknown as string },
          { dingtalkId: "$:LWCP_v1:$good", staffId: "staff_ok" },
        ],
      }),
    );

    expect(content.atUserStaffIds).toEqual(["staff_ok"]);
    expect(content.atUserIdentities).toEqual([
      { dingtalkId: "$:LWCP_v1:$bad" },
      { dingtalkId: "$:LWCP_v1:$good", staffId: "staff_ok" },
    ]);
  });

  it("extracts atUserStaffIds, atUserIdentities, and atMentions on richText messages", () => {
    const content = extractMessageContent(
      makeGroupMessage({
        msgtype: "richText",
        text: undefined,
        atUsers: [{ dingtalkId: "$:LWCP_v1:$bob", staffId: "staff_bob_01" }],
        content: {
          richText: [
            { type: "text", text: "hello " },
            { type: "at", atName: "Bob", atUserId: "$:LWCP_v1:$bob" },
          ],
        },
      }),
    );

    expect(content.atUserStaffIds).toEqual(["staff_bob_01"]);
    expect(content.atUserIdentities).toEqual([
      { dingtalkId: "$:LWCP_v1:$bob", staffId: "staff_bob_01" },
    ]);
    expect(content.atMentions).toEqual([{ name: "Bob", userId: "$:LWCP_v1:$bob" }]);
  });
});
