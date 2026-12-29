import * as dns from "node:dns";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Logger, RetryOptions } from "../platform/types";

type PluginDebugLogParams = {
  accountId: string;
  storePath?: string;
  debug?: boolean;
  baseLog?: Logger;
  now?: () => Date;
  fsImpl?: Pick<typeof fs, "appendFileSync" | "mkdirSync">;
};

type PluginDebugWriter = {
  filePath: string;
  warned: boolean;
  directoryReady: boolean;
};

const pluginDebugWriters = new Map<string, PluginDebugWriter>();
const closedPluginDebugScopes = new Set<string>();

function padNumber(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function formatTimezoneOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteMinutes = Math.abs(offsetMinutes);
  const hours = Math.floor(absoluteMinutes / 60);
  const minutes = absoluteMinutes % 60;
  return `${sign}${padNumber(hours)}:${padNumber(minutes)}`;
}

function formatPluginDebugTimestamp(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())} ${padNumber(date.getHours())}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}.${padNumber(date.getMilliseconds(), 3)}${formatTimezoneOffset(date)}`;
}

function formatPluginDebugDate(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())}`;
}

function resolvePluginDebugLogFilePath(params: {
  storePath: string;
  accountId: string;
  date: Date;
}): string {
  return path.join(
    path.dirname(params.storePath),
    "logs",
    "dingtalk",
    params.accountId,
    `debug-${formatPluginDebugDate(params.date)}.log`,
  );
}

function formatPluginDebugLine(params: { accountId: string; date: Date; message: string }): string {
  return `[${formatPluginDebugTimestamp(params.date)}] [debug] [dingtalk] [account:${params.accountId}] ${params.message}`;
}

function buildPluginDebugWriterKey(params: {
  storePath: string;
  accountId: string;
  date: Date;
}): string {
  return JSON.stringify([params.storePath, params.accountId, formatPluginDebugDate(params.date)]);
}

function buildPluginDebugScopeKey(params: { storePath: string; accountId: string }): string {
  return JSON.stringify([params.storePath, params.accountId]);
}

function resolvePluginDebugWriter(params: {
  storePath: string;
  accountId: string;
  date: Date;
}): PluginDebugWriter {
  const key = buildPluginDebugWriterKey(params);
  const existing = pluginDebugWriters.get(key);
  if (existing) {
    return existing;
  }

  const created = {
    filePath: resolvePluginDebugLogFilePath(params),
    warned: false,
    directoryReady: false,
  };
  pluginDebugWriters.set(key, created);
  return created;
}

export function resolvePluginDebugLog(params: PluginDebugLogParams): Logger {
  const baseLog = params.baseLog;
  const fsImpl = params.fsImpl ?? fs;
  const scopeKey = params.storePath
    ? buildPluginDebugScopeKey({ storePath: params.storePath, accountId: params.accountId })
    : undefined;

  if (scopeKey) {
    closedPluginDebugScopes.delete(scopeKey);
  }

  return {
    debug: (message: string) => {
      if (!params.debug) {
        baseLog?.debug?.(message);
        return;
      }

      const date = params.now ? params.now() : new Date();
      const line = formatPluginDebugLine({
        accountId: params.accountId,
        date,
        message,
      });

      try {
        process.stdout.write(`${line}\n`);
      } catch {
        // Ignore stdout failures so plugin debug logging never breaks message handling.
      }

      if (params.storePath && scopeKey && !closedPluginDebugScopes.has(scopeKey)) {
        const writer = resolvePluginDebugWriter({
          storePath: params.storePath,
          accountId: params.accountId,
          date,
        });
        try {
          if (!writer.directoryReady) {
            fsImpl.mkdirSync(path.dirname(writer.filePath), { recursive: true });
            writer.directoryReady = true;
          }
          fsImpl.appendFileSync(writer.filePath, `${line}\n`, "utf8");
        } catch (err) {
          if (!writer.warned) {
            writer.warned = true;
            baseLog?.warn?.(
              `[DingTalk] Plugin debug log file unavailable: accountId=${params.accountId} path=${writer.filePath} error=${getErrorMessage(err)}`,
            );
          }
        }
      }

      try {
        baseLog?.debug?.(message);
      } catch {
        // Ignore upstream debug failures so plugin-owned debug remains best-effort.
      }
    },
    info: (message: string) => baseLog?.info?.(message),
    warn: (message: string) => baseLog?.warn?.(message),
    error: (message: string) => baseLog?.error?.(message),
  };
}

export function closePluginDebugLog(params: { accountId: string; storePath?: string }): void {
  if (!params.storePath) {
    return;
  }

  const scopeKey = buildPluginDebugScopeKey({
    storePath: params.storePath,
    accountId: params.accountId,
  });
  closedPluginDebugScopes.add(scopeKey);

  for (const key of pluginDebugWriters.keys()) {
    const [writerStorePath, writerAccountId] = JSON.parse(key) as [string, string, string];
    if (writerStorePath === params.storePath && writerAccountId === params.accountId) {
      pluginDebugWriters.delete(key);
    }
  }
}

/**
 * Mask sensitive fields in data for safe logging
 * Prevents PII leakage in debug logs
 */
export function maskSensitiveData(data: unknown): any {
  if (data === null || data === undefined) {
    return data;
  }

  if (typeof data !== "object") {
    return data as string | number;
  }

  const masked = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  const sensitiveFields = new Set(["token", "accessToken"]);

  function maskObj(obj: Record<string, unknown>): void {
    for (const key in obj) {
      if (sensitiveFields.has(key)) {
        const val = obj[key];
        if (typeof val === "string" && val.length > 6) {
          obj[key] = val.slice(0, 3) + "*".repeat(val.length - 6) + val.slice(-3);
        } else if (typeof val === "string") {
          obj[key] = "*".repeat(val.length);
        }
      } else if (typeof obj[key] === "object" && obj[key] !== null && !Array.isArray(obj[key])) {
        maskObj(obj[key] as Record<string, unknown>);
      }
    }
  }

  maskObj(masked);
  return masked;
}

export function stringifyUnknown(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    const serialized = JSON.stringify(value);
    return serialized ?? String(value);
  } catch {
    return "[unserializable]";
  }
}

export function parseBooleanLike(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (value === 1) {
      return true;
    }
    if (value === 0) {
      return false;
    }
    return undefined;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) {
      return true;
    }
    if (["0", "false", "no", "n", "off"].includes(normalized)) {
      return false;
    }
  }
  return undefined;
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }
  }
  return stringifyUnknown(err);
}

export function getErrorResponseData(err: unknown): unknown {
  if (!err || typeof err !== "object") {
    return undefined;
  }
  return (err as { response?: { data?: unknown } }).response?.data;
}

export function formatDingTalkErrorPayload(payload: unknown): string {
  if (payload === null || payload === undefined) {
    return "payload=unknown";
  }

  let code: string | undefined;
  let message: string | undefined;
  if (typeof payload === "object" && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.code === "string" || typeof obj.code === "number") {
      code = String(obj.code);
    }
    if (typeof obj.message === "string") {
      message = obj.message;
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(maskSensitiveData(payload));
  } catch {
    if (typeof payload === "string") {
      serialized = payload;
    } else if (
      typeof payload === "number" ||
      typeof payload === "boolean" ||
      typeof payload === "bigint"
    ) {
      serialized = `${payload}`;
    } else {
      serialized = "[unserializable-payload]";
    }
  }

  const parts: string[] = [];
  if (code) {
    parts.push(`code=${code}`);
  }
  if (message) {
    parts.push(`message=${message}`);
  }
  parts.push(`payload=${serialized}`);
  return parts.join(" ");
}

export function formatDingTalkErrorPayloadLog(
  scope: string,
  payload: unknown,
  prefix: "[DingTalk]" | "[DingTalk][AICard]" = "[DingTalk]",
): string {
  return `${prefix}[ErrorPayload][${scope}] ${formatDingTalkErrorPayload(payload)}`;
}

export function getProxyBypassOption(config?: {
  bypassProxyForSend?: boolean;
}): { proxy: false } | Record<string, never> {
  return config?.bypassProxyForSend ? { proxy: false } : {};
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

type LookupOptions = dns.LookupOneOptions | dns.LookupAllOptions;

export function createResolve4FallbackLookup(log?: Logger, accountId?: string) {
  return createResolve4FallbackLookupWithDeps(log, accountId, dns, net);
}

export function createResolve4FallbackLookupWithDeps(
  log: Logger | undefined,
  accountId: string | undefined,
  dnsImpl: Pick<typeof dns, "lookup" | "resolve4">,
  netImpl: Pick<typeof net, "isIP">,
) {
  let fallbackLogged = false;

  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    const ipFamily = netImpl.isIP(hostname);
    if (ipFamily !== 0) {
      if (options.all) {
        callback(null, [{ address: hostname, family: ipFamily }], ipFamily);
        return;
      }

      callback(null, hostname, ipFamily);
      return;
    }

    dnsImpl.lookup(hostname, options, (lookupErr, address, family) => {
      if (!lookupErr) {
        callback(null, address, family);
        return;
      }

      if (lookupErr.code !== "ENOTFOUND") {
        callback(lookupErr, address, family);
        return;
      }

      dnsImpl.resolve4(hostname, (resolveErr, addresses) => {
        if (resolveErr || !addresses || addresses.length === 0) {
          callback(lookupErr, address, family);
          return;
        }

        if (!fallbackLogged) {
          fallbackLogged = true;
          log?.warn?.(
            `[${accountId ?? "default"}] System DNS lookup failed for ${hostname} (ENOTFOUND); using resolve4 fallback ${addresses[0]}`,
          );
        }

        if (options.all) {
          callback(
            null,
            addresses.map((item) => ({ address: item, family: 4 })),
            4,
          );
          return;
        }

        callback(null, addresses[0], 4);
      });
    });
  };
}

function getHeaderCaseInsensitive(headers: unknown, key: string): string | undefined {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    return undefined;
  }

  const entries = Object.entries(headers as Record<string, unknown>);
  const matched = entries.find(([name]) => name.toLowerCase() === key.toLowerCase());
  if (!matched) {
    return undefined;
  }

  const value = matched[1];
  if (Array.isArray(value)) {
    return value.length > 0 ? String(value[0]) : undefined;
  }
  if (value === null || value === undefined) {
    return undefined;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function formatDingTalkConnectionErrorLog(
  scope: string,
  err: unknown,
  baseMessage: string,
): string | null {
  if (!err || typeof err !== "object") {
    return null;
  }

  const errRecord = err as Record<string, unknown>;
  const stage =
    typeof errRecord.dingtalkConnectionStage === "string"
      ? errRecord.dingtalkConnectionStage
      : scope;
  const endpoint =
    typeof errRecord.dingtalkConnectionEndpoint === "string"
      ? errRecord.dingtalkConnectionEndpoint
      : undefined;

  const hasResponse =
    "response" in errRecord && errRecord.response !== null && errRecord.response !== undefined;
  if (!hasResponse && !endpoint && stage === scope) {
    return null;
  }

  const parts: string[] = [`${baseMessage} [DingTalk][ConnectionError][${stage}]`];
  if (endpoint) {
    parts.push(`endpoint=${endpoint}`);
  }

  const response = (err as { response?: { status?: unknown; data?: unknown; headers?: unknown } })
    .response;
  if (response) {
    if (response.status !== undefined && response.status !== null) {
      const statusText =
        typeof response.status === "string" ||
        typeof response.status === "number" ||
        typeof response.status === "boolean" ||
        typeof response.status === "bigint"
          ? String(response.status)
          : JSON.stringify(response.status);
      parts.push(`status=${statusText}`);
    }

    let requestId = getHeaderCaseInsensitive(response.headers, "x-acs-dingtalk-request-id");
    if (
      !requestId &&
      response.data &&
      typeof response.data === "object" &&
      !Array.isArray(response.data)
    ) {
      const data = response.data as Record<string, unknown>;
      if (typeof data.requestId === "string") {
        requestId = data.requestId;
      } else if (typeof data.requestid === "string") {
        requestId = data.requestid;
      }
    }
    if (requestId) {
      parts.push(`requestId=${requestId}`);
    }

    if (response.data !== undefined) {
      parts.push(formatDingTalkErrorPayload(response.data));
    }
  }

  if (stage === "connect.websocket") {
    parts.push("Likely websocket/proxy/WSS issue after connections/open succeeded");
  }

  parts.push("See docs/connection-troubleshooting.md or run scripts/dingtalk-connection-check.*");

  return parts.join(" ");
}

/**
 * Cleanup orphaned temp files from dingtalk media
 * Run at startup to clean up files from crashed processes
 */
export function cleanupOrphanedTempFiles(log?: Logger): number {
  const tempDir = os.tmpdir();
  const dingtalkPattern = /^dingtalk_\d+\..+$/;
  let cleaned = 0;

  try {
    const files = fs.readdirSync(tempDir);
    const now = Date.now();
    const maxAge = 24 * 60 * 60 * 1000;

    for (const file of files) {
      if (!dingtalkPattern.test(file)) {
        continue;
      }

      const filePath = path.join(tempDir, file);
      try {
        const stats = fs.statSync(filePath);
        if (now - stats.mtime.getTime() > maxAge) {
          fs.unlinkSync(filePath);
          cleaned++;
          log?.debug?.(`[DingTalk] Cleaned up orphaned temp file: ${file}`);
        }
      } catch (err: unknown) {
        log?.debug?.(`[DingTalk] Failed to cleanup temp file ${file}: ${getErrorMessage(err)}`);
      }
    }

    if (cleaned > 0) {
      log?.info?.(`[DingTalk] Cleaned up ${cleaned} orphaned temp files`);
    }
  } catch (err: unknown) {
    log?.debug?.(`[DingTalk] Failed to cleanup temp directory: ${getErrorMessage(err)}`);
  }

  return cleaned;
}

/**
 * Retry logic for API calls with exponential backoff
 * Handles transient failures like 401 token expiry
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const { maxRetries = 3, baseDelayMs = 100, log } = options;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      const statusCode = (err as { response?: { status?: number } }).response?.status;
      const isRetryable =
        statusCode === 401 || statusCode === 429 || (statusCode && statusCode >= 500);

      const responseData = getErrorResponseData(err);
      if (responseData !== undefined) {
        log?.debug?.(formatDingTalkErrorPayloadLog("retry.beforeDecision", responseData));
      }

      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      log?.debug?.(`[DingTalk] Retry attempt ${attempt}/${maxRetries} after ${delayMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new Error("Retry exhausted without returning");
}

/**
 * Get current timestamp in ISO-compatible epoch milliseconds for status tracking.
 */
export function getCurrentTimestamp(): number {
  return Date.now();
}

const MAX_MENTIONED_STAFF_ID_LENGTH = 128;

// Reject ASCII control chars and Unicode line separators without mutating identifiers.
export function hasControlOrLineSeparator(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

export function normalizeValidStaffId(value: unknown): string | undefined {
  if (typeof value !== "string" || hasControlOrLineSeparator(value)) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_MENTIONED_STAFF_ID_LENGTH) {
    return undefined;
  }
  return trimmed;
}

export function normalizeValidDingtalkId(value: unknown): string | undefined {
  if (typeof value !== "string" || hasControlOrLineSeparator(value)) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed;
}
