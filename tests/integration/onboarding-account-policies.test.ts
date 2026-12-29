import {
  moveSingleAccountChannelSectionToDefaultAccount,
  normalizeAccountId,
  type OpenClawConfig,
  type WizardPrompter,
} from "openclaw/plugin-sdk/setup";
import { describe, expect, it, vi } from "vitest";
import { dingtalkPlugin } from "../../src/channel";
import { dingtalkSetupAdapter, dingtalkSetupWizard } from "../../src/platform/onboarding";
import type { DingTalkChannelConfig } from "../../src/platform/types";

const restricted = { dmPolicy: "pairing", groupPolicy: "disabled" } as const;
const open = { dmPolicy: "open", groupPolicy: "open" } as const;
const bot = (id: string) => ({ clientId: id, clientSecret: "test-secret" });
const work = bot("work");

async function configure(
  channel: Partial<DingTalkChannelConfig>,
  action: "default" | "existing" | "new",
  id: string,
  policies: Partial<Pick<DingTalkChannelConfig, "dmPolicy" | "groupPolicy">> = {},
  accountOverride?: string,
) {
  const cfg: OpenClawConfig = { channels: { dingtalk: channel } };
  const answers: Record<string, string | undefined> = {
    "Choose DingTalk account": action,
    "Select existing DingTalk account": id,
    "How do you want to get DingTalk bot credentials?": "manual",
    "Direct message policy": policies.dmPolicy,
    "Group message policy": policies.groupPolicy,
  };
  const prompter: WizardPrompter = {
    intro: vi.fn(),
    outro: vi.fn(),
    progress: vi.fn(),
    note: vi.fn(),
    multiselect: vi.fn(),
    confirm: async () => false,
    select: async ({ message, options, initialValue }) => {
      const answer = answers[message] ?? initialValue;
      const option = options.find(({ value }) => value === answer);
      if (!option) throw new Error(`Missing option for ${message}`);
      return option.value;
    },
    text: async ({ message, initialValue }) => {
      if (message === "New DingTalk account ID") return id;
      if (message === "Client ID (AppKey)") return "updated";
      return initialValue || "test-secret";
    },
  };
  const accountId = await dingtalkSetupWizard.resolveAccountIdForConfigure!({
    cfg,
    prompter,
    accountOverride,
    shouldPromptAccountIds: true,
    listAccountIds: dingtalkPlugin.config.listAccountIds,
    defaultAccountId: dingtalkPlugin.config.defaultAccountId!(cfg),
  });
  // The SDK performs this migration before finalize, even when editing an existing account.
  const scoped =
    accountId === "default" && !channel.accounts
      ? cfg
      : moveSingleAccountChannelSectionToDefaultAccount({
          cfg,
          channelKey: "dingtalk",
          setupSurface: dingtalkPlugin.setup,
        });
  const result = await dingtalkSetupWizard.finalize!({
    cfg: scoped,
    accountId,
    prompter,
    credentialValues: {},
    forceAllowFrom: false,
    runtime: { log: vi.fn(), error: vi.fn(), exit: vi.fn() },
  });
  const saved = result?.cfg?.channels?.dingtalk as DingTalkChannelConfig;
  const parsed = dingtalkPlugin.configSchema!.runtime!.safeParse(saved);
  if (!parsed.success) throw new Error(JSON.stringify(parsed.issues));
  const reloaded: OpenClawConfig = { channels: { dingtalk: parsed.data } };
  const account = (key: string) => dingtalkPlugin.config.resolveAccount(reloaded, key).config;
  return { saved, accountId, account, ids: dingtalkPlugin.config.listAccountIds(reloaded) };
}

describe("DingTalk setup account isolation", () => {
  it("keeps other accounts' inherited restrictions when editing a named account", async () => {
    const root = { ...restricted, allowFrom: ["user"], groupAllowFrom: ["staff"] };
    const { saved, account } = await configure(
      {
        ...root,
        accounts: { work, sales: bot("sales") },
      },
      "existing",
      "sales",
      restricted,
    );
    expect(account("work")).toMatchObject({ ...work, ...root });
    expect(account("sales")).toMatchObject({ ...root, clientId: "updated" });
    expect(saved.accounts).toEqual({ work, sales: expect.any(Object) });
    expect(saved).toMatchObject(root);
  });

  it.each([restricted, open])(
    "keeps a new account inheriting $dmPolicy / $groupPolicy",
    async (root) => {
      const { saved, account } = await configure(
        {
          ...root,
          accounts: { work, other: bot("other") },
        },
        "new",
        "Sales",
      );
      expect(account("work")).toMatchObject({ ...work, ...root });
      expect(account("sales")).toMatchObject({ ...root, clientId: "updated" });
      expect(saved.accounts?.sales.dmPolicy).toBeUndefined();
      expect(saved.accounts?.sales.groupPolicy).toBeUndefined();
    },
  );

  it.each([true, false])(
    "keeps the original bot (enabled=%s) when adding the first named account",
    async (enabled) => {
      const root = {
        ...bot("original"),
        ...restricted,
        enabled,
        allowFrom: ["member"],
        messageType: "card" as const,
        journalTTLDays: 2,
        bypassProxyForSend: true,
      };
      const { ids, account, saved } = await configure(root, "new", "sales", open);
      expect(ids).toContain("default");
      expect(saved).toMatchObject(root);
      expect(account("default")).toMatchObject(root);
      for (const field of ["clientId", "clientSecret", "dmPolicy", "groupPolicy", "allowFrom"]) {
        expect(saved.accounts?.default).not.toHaveProperty(field);
      }
      expect(account("sales")).toMatchObject({ ...open, clientId: "updated" });
    },
  );

  it.each(["default", "Default", " default "])(
    "writes changes to accounts[%j] only",
    async (id) => {
      const { saved, account, accountId } = await configure(
        {
          ...restricted,
          accounts: { [id]: { ...bot(id), ...restricted }, work },
        },
        "default",
        id,
        open,
      );
      expect(accountId).toBe(id);
      expect(account(id)).toMatchObject({ clientId: "updated", ...open });
      expect(account("work")).toMatchObject({ ...work, ...restricted });
      expect(saved).toMatchObject(restricted);
    },
  );

  it("scopes default changes when a named account already depends on the root", async () => {
    const root = { ...bot("original"), ...restricted, journalTTLDays: 2, bypassProxyForSend: true };
    const { saved, account } = await configure(
      { ...root, accounts: { work } },
      "default",
      "default",
      open,
    );
    expect(saved).toMatchObject(root);
    expect(account("default")).toMatchObject({ ...root, clientId: "updated", ...open });
    expect(account("work")).toMatchObject({ ...work, ...restricted });
  });

  it("keeps a single default account at the top level", async () => {
    const { saved } = await configure(
      { ...bot("original"), ...restricted },
      "default",
      "default",
      open,
    );
    expect(saved).toMatchObject({ clientId: "updated", ...open });
    expect(saved.accounts).toBeUndefined();
  });

  it.each(["Main", " work "])(
    "edits the selected raw key %j and retains its explicit override",
    async (id) => {
      const { saved, accountId, account } = await configure(
        {
          ...restricted,
          accounts: { [id]: { ...bot(id), dmPolicy: "open" } },
        },
        "existing",
        id,
      );
      expect(accountId).toBe(id);
      expect(Object.keys(saved.accounts!)).toEqual([id]);
      expect(account(id)).toMatchObject({ clientId: "updated", ...restricted, dmPolicy: "open" });
      expect(saved.accounts?.[id].groupPolicy).toBeUndefined();
    },
  );

  it.each([
    ["Main", "main"],
    ["main", "Main"],
    [" work ", "work"],
  ])("rejects an external alias %j / %j before account selection", async (id, alias) => {
    const channel = { accounts: { [id]: bot(id) } };
    await expect(configure(channel, "existing", id, {}, alias)).rejects.toThrow(/pairing identity/);
    const cfg = { channels: { dingtalk: channel } };
    expect(() => dingtalkSetupAdapter.resolveAccountId!({ cfg, accountId: alias })).toThrow(
      /pairing identity/,
    );
  });

  it("still rejects collisions in the stored keys", async () => {
    const channel = { accounts: { Main: bot("one"), main: bot("two") } };
    await expect(configure(channel, "existing", "Main")).rejects.toThrow(/pairing identity/);
  });

  it("preserves exact keys and scopes generic setup and name-only writes", () => {
    const root = { ...restricted, name: "Channel", enabled: false };
    const main = { ...bot("main"), enabled: false };
    const cfg = { channels: { dingtalk: { ...root, accounts: { Main: main, work } } } };
    const accountId = dingtalkSetupAdapter.resolveAccountId!({ cfg, accountId: "Main" });
    const renamed = dingtalkSetupAdapter.applyAccountName!({ cfg, accountId, name: "Office" });
    expect(renamed.channels?.dingtalk).toEqual({
      ...root,
      accounts: { Main: { ...main, name: "Office" }, work },
    });
    expect(
      dingtalkSetupAdapter.applyAccountConfig({
        cfg,
        accountId,
        input: { name: "Office" },
      }),
    ).toEqual(renamed);
    const updated = dingtalkSetupAdapter.applyAccountConfig({
      cfg: renamed,
      accountId,
      input: { token: "updated", name: "Sales" },
    });
    expect(updated.channels?.dingtalk).toEqual({
      ...root,
      accounts: { Main: { ...bot("updated"), name: "Sales", enabled: true }, work },
    });
    expect(() =>
      dingtalkSetupAdapter.applyAccountConfig({
        cfg,
        accountId: "main",
        input: { token: "updated" },
      }),
    ).toThrow(/pairing identity/);
  });

  it("does not normalize an external ID into a different existing bot", () => {
    const cfg = { channels: { dingtalk: { accounts: { "team-a": bot("team-a") } } } };
    expect(() => dingtalkSetupAdapter.resolveAccountId!({ cfg, accountId: "team/a" })).toThrow(
      /exact account ID/,
    );
  });

  it.each(["Main", " work ", "Default", "team/a", "team-a"])(
    "keeps CLI credentials and optional wizard names on the original key %j",
    async (id) => {
      const accounts = { "team-a": bot("first"), "team/a": bot("second"), [id]: bot(id) };
      const channel = { ...restricted, accounts };
      const cfg = { channels: { dingtalk: channel } };
      const accountId = dingtalkSetupAdapter.resolveAccountId!({
        cfg,
        accountId: id === "Default" ? undefined : id,
      });
      const input = { token: "updated", password: "new-test-secret" };
      // Both channels add flows normalize the key again immediately before writing.
      const prepared =
        (await dingtalkSetupAdapter.prepareAccountConfigInput?.({
          cfg,
          accountId,
          input,
          runtime: { log: vi.fn(), error: vi.fn(), exit: vi.fn() },
        })) ?? input;
      const updated = dingtalkSetupAdapter.applyAccountConfig({
        cfg,
        accountId: normalizeAccountId(accountId),
        input: prepared,
      });
      expect(updated.channels?.dingtalk).toMatchObject({
        accounts: { ...accounts, [id]: { clientId: "updated", clientSecret: "new-test-secret" } },
      });
      const { saved } = await configure(channel, id === "Default" ? "default" : "existing", id);
      const renamed = dingtalkSetupAdapter.applyAccountName!({
        cfg: { channels: { dingtalk: { ...saved } } },
        accountId: normalizeAccountId(id),
        name: "Selected",
      });
      expect(renamed.channels?.dingtalk).toEqual({
        ...saved,
        accounts: { ...saved.accounts, [id]: { ...saved.accounts![id], name: "Selected" } },
      });
    },
  );

  it("rejects unscoped ambiguous renames and new accounts borrowing the original bot's credentials", () => {
    const cfg = {
      channels: {
        dingtalk: {
          ...bot("original"),
          enabled: false,
          accounts: { "team-a": bot("one"), "team/a": bot("two") },
        },
      },
    };
    for (const accountId of ["team-a", "unknown", "default"]) {
      expect(() =>
        dingtalkSetupAdapter.applyAccountName!({ cfg, accountId, name: "Sales" }),
      ).toThrow();
    }
    for (const accountId of ["default", "unknown", "toString", "constructor"]) {
      expect(() =>
        dingtalkSetupAdapter.applyAccountConfig({ cfg, accountId, input: { name: "Sales" } }),
      ).toThrow(/requires its own/);
    }
    expect(dingtalkPlugin.config.listAccountIds(cfg)).toEqual(["team-a", "team/a"]);
  });

  it("prompts again for new IDs that would alias a raw default or named account", async () => {
    const cfg = {
      channels: { dingtalk: { accounts: { Default: bot("one"), " Main ": bot("two") } } },
    };
    const text = vi
      .fn()
      .mockResolvedValueOnce("default")
      .mockResolvedValueOnce("main")
      .mockResolvedValueOnce("Sales");
    const id = await dingtalkSetupWizard.resolveAccountIdForConfigure!({
      cfg,
      shouldPromptAccountIds: true,
      defaultAccountId: "Default",
      listAccountIds: dingtalkPlugin.config.listAccountIds,
      prompter: { select: async () => "new", note: vi.fn(), text } as unknown as WizardPrompter,
    });
    expect(id).toBe("sales");
  });
});
