// Multi-provider LLM adapter. Server-side only — keys stay in env. V2.1 adds live web
// search grounding so the narrative can reflect recent catalysts (mints, partnerships,
// news) instead of stale training knowledge.
//  - Claude: web_search_20260209 server tool (authoritative, from the claude-api skill)
//  - Gemini: googleSearch grounding
//  - OpenAI: Responses API web_search tool, with a graceful fallback to plain chat if the
//    tool shape has drifted (model/tool IDs are past this build's knowledge cutoff)
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

export type Provider = "claude" | "gemini" | "openai";
export const PROVIDERS: Provider[] = ["claude", "gemini", "openai"];

// Engine = an API provider OR the local Claude CLI (Max plan, no API credit spent).
export type Engine = Provider | "claude-cli";
const CLI_TIMEOUT_MS = 110_000;

// Auto-selection: prefer any API whose key is set (in PROVIDERS order), else the CLI.
export function pickEngine(): Engine {
  for (const p of PROVIDERS) if (hasKey(p)) return p;
  return "claude-cli";
}

const CLAUDE_MODEL = "claude-opus-4-8";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";

export class NoKeyError extends Error {
  constructor(public provider: Provider) {
    super(`missing API key for ${provider}`);
  }
}

export function providerEnvVar(p: Provider): string {
  return p === "claude" ? "ANTHROPIC_API_KEY" : p === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
}
export function hasKey(p: Provider): boolean {
  return Boolean(process.env[providerEnvVar(p)]);
}

export interface GenResult {
  text: string;
  webUsed: boolean; // whether live web search actually ran
}

// Run the local Claude Code CLI headlessly. Uses the machine's logged-in Max plan, so it
// spends no API credit. stream-json lets us read the final text AND detect a real WebSearch
// invocation (vs. the tool merely being allowed).
//   --system-prompt          → replaces the Claude Code agent identity with our analyst prompt
//                              (otherwise it inherits CLAUDE.md/persona and refuses to emit JSON)
//   --setting-sources project + neutral cwd → skips the user-level hooks/settings that would
//                              otherwise inject unrelated instructions into the turn
function claudeCli(system: string, user: string, web: boolean): Promise<GenResult> {
  return new Promise((resolve, reject) => {
    // SECURITY (RCE fix): this CLI is an autonomous agent and we feed it UNTRUSTED input — the
    // NFT collection name/description come from OpenSea and are controlled by whoever created the
    // collection. Left unrestricted, Claude Code defaults to the FULL built-in toolset (incl. Bash),
    // so a prompt-injection hidden in that text can make the agent run shell commands on the server
    // = remote code execution. Hard-disable ALL tools with `--tools ""`, and only enable the
    // read-only WebSearch tool (never Bash/Write/Edit/Read) when we actually want live grounding.
    // Keep the default permission mode and NEVER pass --dangerously-skip-permissions.
    const args = [
      "-p", user,
      "--system-prompt", system,
      "--setting-sources", "project",
      "--tools", web ? "WebSearch" : "",
      "--disallowedTools", "Bash Edit Write Read NotebookEdit",
      "--permission-mode", "default",
      "--output-format", "stream-json",
      "--verbose",
    ];
    const child = spawn(process.env.CLAUDE_CLI_PATH || "claude", args, {
      env: process.env,
      cwd: tmpdir(),
      stdio: ["ignore", "pipe", "pipe"], // no TTY stdin → CLI must not block waiting on it
    });

    let out = "";
    let errBuf = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), CLI_TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (errBuf += d));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      let text = "";
      let webUsed = false;
      for (const line of out.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        let ev: Record<string, unknown>;
        try { ev = JSON.parse(t); } catch { continue; }
        if (ev.type === "result" && typeof ev.result === "string") text = ev.result;
        if (ev.type === "assistant") {
          const content = (ev.message as { content?: Array<Record<string, unknown>> })?.content ?? [];
          for (const b of content) {
            if (b.type === "tool_use" && b.name === "WebSearch") webUsed = true;
          }
        }
      }
      if (!text) return reject(new Error(errBuf.trim() || `claude cli exited ${code}`));
      resolve({ text, webUsed });
    });
  });
}

export async function generate(
  provider: Engine,
  system: string,
  user: string,
  web: boolean,
): Promise<GenResult> {
  if (provider === "claude-cli") return claudeCli(system, user, web);
  if (!hasKey(provider)) throw new NoKeyError(provider);

  if (provider === "claude") {
    const client = new Anthropic();
    const res = await client.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 2048,
      system,
      messages: [{ role: "user", content: user }],
      tools: web
        ? [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }]
        : undefined,
    });
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const webUsed = res.content.some((b) => b.type === "web_search_tool_result");
    return { text, webUsed };
  }

  if (provider === "gemini") {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const res = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: user,
      config: {
        systemInstruction: system,
        maxOutputTokens: 2048,
        tools: web ? [{ googleSearch: {} }] : undefined,
      },
    });
    const grounded = Boolean(
      res.candidates?.[0]?.groundingMetadata?.groundingChunks?.length,
    );
    return { text: res.text ?? "", webUsed: grounded };
  }

  // openai — try Responses API with web_search; fall back to plain chat if unsupported
  const client = new OpenAI();
  if (web) {
    try {
      const r = await client.responses.create({
        model: OPENAI_MODEL,
        tools: [{ type: "web_search" }],
        input: `${system}\n\n${user}`,
        max_output_tokens: 2048,
      });
      return { text: r.output_text ?? "", webUsed: true };
    } catch {
      /* tool shape drifted or model lacks web search → fall through */
    }
  }
  const res = await client.chat.completions.create({
    model: OPENAI_MODEL,
    max_tokens: 2048,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  return { text: res.choices[0]?.message?.content ?? "", webUsed: false };
}

export function modelFor(p: Engine): string {
  if (p === "claude-cli") return "claude cli · max";
  return p === "claude" ? CLAUDE_MODEL : p === "gemini" ? GEMINI_MODEL : OPENAI_MODEL;
}
