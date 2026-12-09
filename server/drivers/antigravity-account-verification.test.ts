// Fork: Google holding an Antigravity account for verification reads as a sign-out, so another sign-in carries on.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { antigravityAccountVerification, antigravityTurnFailure, antigravityValidationUrl } from "./antigravity-turn-outcome.ts";
import { antigravityClassifyError } from "./antigravity.ts";

const errorStep = (error: string) => ({
  type: 17,
  payload: new TextEncoder().encode(`\n$Agent execution terminated due to error.\u0012agent executor error: ${error}: ${error}\n(1) attached stack trace`),
  reachedModel: false,
});
const VERIFY = "Error 403, Message: Verify your account to continue., Status: PERMISSION_DENIED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com reason:VALIDATION_REQUIRED]]";
const DENIED = "Error 403, Message: The caller does not have permission., Status: PERMISSION_DENIED, Details: []";

describe("an Antigravity account Google holds for verification", () => {
  it("is told apart from any other refusal, keeping Google's words", () => {
    const failure = antigravityTurnFailure("Google Gemini (Antigravity)", "end_turn", errorStep(VERIFY), Date.now());
    expect(antigravityAccountVerification(failure)).toBe(true);
    expect(failure?.message).toContain("Verify your account to continue");
    expect(antigravityAccountVerification(antigravityTurnFailure("Google Gemini (Antigravity)", "end_turn", errorStep(DENIED), Date.now()))).toBe(false);
  });

  it("stops the turn as a sign-out does, so the bot's next sign-in takes over", () => {
    const failure = antigravityTurnFailure("Google Gemini (Antigravity)", "end_turn", errorStep(VERIFY), Date.now());
    expect(antigravityClassifyError(failure)).toBe("invalid_credentials");
    expect(antigravityClassifyError(antigravityTurnFailure("Google Gemini (Antigravity)", "end_turn", errorStep(DENIED), Date.now()))).toBeUndefined();
  });

  it("finds the link Google sent with its last 403 in the newest runtime log, and nothing when no log names one", async () => {
    const root = mkdtempSync(join(tmpdir(), "omb-agy-verify-"));
    try {
      expect(await antigravityValidationUrl(root)).toBeUndefined();
      const log = join(root, "antigravity-acp", "log");
      mkdirSync(log, { recursive: true });
      const entry = (plt: string) => `"validation_url": "https://accounts.google.com/v3/signin/continue?plt=${plt}&flowName=GlifWebSignIn&authuser",\n`;
      writeFileSync(join(log, "acp-server-1.log"), entry("old"));
      utimesSync(join(log, "acp-server-1.log"), new Date(1_000_000), new Date(1_000_000));
      writeFileSync(join(log, "acp-server-2.log"), `${entry("first")}${entry("last")}`);
      writeFileSync(join(log, "notes.log"), entry("other"));
      expect(await antigravityValidationUrl(root)).toBe("https://accounts.google.com/v3/signin/continue?plt=last&flowName=GlifWebSignIn&authuser");
      writeFileSync(join(log, "acp-server-3.log"), `"validation_url": "https://example.com/phish"\n`);
      expect(await antigravityValidationUrl(root)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
