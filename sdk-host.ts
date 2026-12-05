import { OpenCode } from "@opencode/sdk";

export const sdkVersion: string = require("@opencode/sdk/package.json").version;

export function createSdkHost(options: Pick<OpenCode.CreateOptions, "plugins" | "database"> = {}) {
  return OpenCode.create({
    app: { version: sdkVersion },
    database: { path: `${process.env.HOME}/.local/share/opencode/opencode.db` },
    ...options,
  });
}
