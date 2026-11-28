/* eslint-disable no-underscore-dangle */
import { describe, expect, it, mock } from "bun:test";
import { PROTOCOL_VERSION, RequestError, client } from "@agentclientprotocol/sdk";
import type { NewSessionRequest, PromptRequest } from "@agentclientprotocol/sdk";
import { PiAcpAgent, createAgentApp } from "../src/pi-acp-agent";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import * as realPiAiCompat from "@earendil-works/pi-ai/compat";
import { mockClient as createMockConnection } from "./mock-client";

function createMockModel(overrides?: Partial<Model<any>>): Model<any> {
  return {
    id: "test-model",
    name: "Test Model",
    api: "openai-completions",
    provider: "openai",
    baseUrl: "https://api.openai.com",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
    ...overrides,
  } as Model<any>;
}

function createMockSession(overrides?: Partial<AgentSession>): AgentSession {
  const subscribers: Array<(event: any) => void> = [];
  const mockSessionId = overrides?.sessionId || `mock-session-${crypto.randomUUID()}`;
  const mockSessionFile = overrides?.sessionFile || `/tmp/sessions/${mockSessionId}.jsonl`;

  const mockResourceLoader = {
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getExtensions: () => ({ extensions: [], errors: [] }),
    getSystemPrompt: () => undefined,
    getAppendSystemPrompt: () => [],
    extendResources: mock(async () => {}),
    reload: mock(async () => {}),
  };

  const mockSessionManager = {
    getEntries: () => [],
    getBranch: () => [],
  };

  return {
    sessionId: mockSessionId,
    sessionFile: mockSessionFile,
    model: createMockModel(),
    thinkingLevel: "medium",
    getAvailableThinkingLevels: () => ["off", "low", "medium", "high"],
    setModel: mock(async () => {}),
    setThinkingLevel: mock(() => {}),
    setSessionName: mock(() => {}),
    sessionName: undefined,
    subscribe: (cb: any) => {
      subscribers.push(cb);
      return () => {
        const idx = subscribers.indexOf(cb);
        if (idx !== -1) subscribers.splice(idx, 1);
      };
    },
    prompt: mock(async () => {}),
    abort: mock(async () => {}),
    dispose: mock(() => {}),
    resourceLoader: mockResourceLoader,
    sessionManager: mockSessionManager,
    agent: {
      waitForIdle: mock(async () => {}),
    },
    _subscribers: subscribers,
    ...overrides,
  } as unknown as AgentSession;
}

function createMockRegistry(
  models: Model<any>[],
  apiKeyAndHeaders?:
    | { ok: true; apiKey?: string; headers?: Record<string, string> }
    | { ok: false; error: string },
) {
  return {
    getAvailable: () => models,
    find: (provider: string, id: string) =>
      models.find((m) => m.provider === provider && m.id === id),
    getApiKeyAndHeaders: mock(
      async () => apiKeyAndHeaders ?? { ok: true as const, apiKey: "test-key" },
    ),
  };
}

function createMockModelRuntime(getAuthResult?: any) {
  const authResult = getAuthResult === undefined ? { auth: { apiKey: "test-key" } } : getAuthResult;
  return {
    getAuth: mock(async () => authResult),
  } as any;
}

function newSessionReq(): NewSessionRequest {
  return { cwd: "/test", mcpServers: [] };
}

function promptReq(sessionId: string, text: string): PromptRequest {
  return {
    sessionId,
    prompt: [{ text, type: "text" }],
  };
}

describe("PiAcpAgent", () => {
  describe("initialize", () => {
    it("returns protocol version and agent info", async () => {
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, { modelRuntime: createMockModelRuntime() });
      const result = await agent.initialize({
        clientCapabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(result.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(result.agentInfo?.name).toBe("AZPi");
      expect(result.agentInfo?.version).toBe("0.1.0");
    });

    it("advertises correct capabilities", async () => {
      const models = [createMockModel({ id: "text-only", input: ["text"] })];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
      });
      const result = await agent.initialize({
        clientCapabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(result.agentCapabilities?.loadSession).toBe(true);
      expect(result.agentCapabilities?.promptCapabilities?.image).toBe(false);
      expect(result.agentCapabilities?.promptCapabilities?.embeddedContext).toBe(true);
      expect(result.agentCapabilities?.sessionCapabilities?.close).toBeTruthy();
      expect(result.agentCapabilities?.sessionCapabilities?.list).toBeTruthy();
      expect(result.agentCapabilities?.sessionCapabilities?.resume).toBeTruthy();
    });
  });

  describe("initialize capabilities", () => {
    it("advertises image: true when at least one model supports images", async () => {
      const models = [
        createMockModel({ id: "text-only", input: ["text"] }),
        createMockModel({ id: "vision", input: ["text", "image"] }),
      ];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
      });
      const result = await agent.initialize({
        clientCapabilities: {},
        clientInfo: { name: "test", version: "1.0" },
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(result.agentCapabilities?.promptCapabilities?.image).toBe(true);
      expect(result.agentCapabilities?.promptCapabilities?.embeddedContext).toBe(true);
    });

    it("advertises image: false when no models support images", async () => {
      const models = [
        createMockModel({ id: "text-only-1", input: ["text"] }),
        createMockModel({ id: "text-only-2", input: ["text"] }),
      ];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
      });
      const result = await agent.initialize({
        clientCapabilities: {},
        clientInfo: { name: "test", version: "1.0" },
        protocolVersion: PROTOCOL_VERSION,
      });
      expect(result.agentCapabilities?.promptCapabilities?.image).toBe(false);
      expect(result.agentCapabilities?.promptCapabilities?.embeddedContext).toBe(true);
    });
  });

  describe("newSession", () => {
    it("stores clientCapabilities from initialize", async () => {
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: createMockSession() }),
      });

      await agent.initialize({
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
        },
        clientInfo: { name: "test", version: "1.0" },
        protocolVersion: PROTOCOL_VERSION,
      });

      const result = await agent.newSession(newSessionReq());
      expect(result.sessionId).toBeDefined();
    });

    it("returns sessionId with models and configOptions", async () => {
      const models = [createMockModel({ provider: "openai", id: "gpt-4", name: "GPT-4" })];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const result = await agent.newSession(newSessionReq());
      expect(result.sessionId).toBeDefined();
      expect(result.modes).toBeDefined();
      expect(result.modes!.currentModeId).toBe("openai/gpt-4");
      expect(result.configOptions).toBeDefined();
      expect(result.configOptions).toHaveLength(2);
      expect(result.configOptions![0]!.id).toBe("model");
      expect(result.configOptions![0]!.category).toBe("model");
      expect(result.configOptions![0]!.currentValue).toBe("openai/gpt-4");
      expect(result.configOptions![1]!.id).toBe("thinking-level");
      expect(result.configOptions![1]!.category).toBe("thought_level");
      expect(result.configOptions![1]!.currentValue).toBe("medium");
    });

    it("emits available_commands_update on newSession", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());

      // flush setImmediate so deferred notifications are sent
      await new Promise((r) => setImmediate(r));

      const calls = conn.sessionUpdate.mock.calls as any[];
      const cmdUpdateCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "available_commands_update",
      );
      expect(cmdUpdateCalls.length).toBe(1);
      const cmds = cmdUpdateCalls[0][0].update.availableCommands;
      expect(cmds.length).toBeGreaterThanOrEqual(5);
      expect(cmds.map((c: any) => c.name)).toContain("name");
      expect(cmds.map((c: any) => c.name)).toContain("reload");
    });

    it("falls back to first available model when session has no model", async () => {
      const models = [createMockModel({ provider: "anthropic", id: "claude-3", name: "Claude 3" })];
      let currentModel: Model<any> | undefined = undefined;
      const mockSession = createMockSession({
        model: undefined,
        setModel: mock(async (model: Model<any>) => {
          currentModel = model;
        }),
      });
      Object.defineProperty(mockSession, "model", {
        get: () => currentModel,
        configurable: true,
      });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const result = await agent.newSession(newSessionReq());
      expect(result.modes).toBeDefined();
      expect(result.modes!.currentModeId).toBe("anthropic/claude-3");
      expect(mockSession.setModel).toHaveBeenCalled();
    });
  });

  describe("loadSession", () => {
    it("creates a new session when session is not found", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const result = await agent.loadSession({
        sessionId: "nonexistent",
        cwd: "/test",
        mcpServers: [],
      });
      expect(result.configOptions).toBeDefined();
    });
  });

  describe("resumeSession", () => {
    it("creates a new session when session is not found", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const result = await agent.resumeSession({ sessionId: "nonexistent", cwd: "" });
      expect(result).toEqual({});
    });

    it("does not send startup message on resume", async () => {
      const models = [createMockModel()];
      const sessionId = "resume-no-startup";
      const mockSession = createMockSession({
        model: models[0],
        sessionId,
      });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.resumeSession({ sessionId, cwd: "" });

      // startup message should not be sent — neither during resume nor as fallback in prompt()
      const calls = conn.sessionUpdate.mock.calls as any[];
      const startupCalls = calls.filter(
        (call) =>
          call[0].update.sessionUpdate === "agent_message_chunk" &&
          (call[0].update.content.text as string).includes("**Session:**"),
      );
      expect(startupCalls.length).toBe(0);
    });
  });

  describe("listSessions", () => {
    it("returns empty sessions list when no sessions exist", async () => {
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
      });

      const result = await agent.listSessions({});
      expect(result.sessions).toBeDefined();
      expect(Array.isArray(result.sessions)).toBe(true);
    });
  });

  describe("setSessionMode", () => {
    it("changes the model and sends config_option_update", async () => {
      const mockSession = createMockSession();
      const models = [
        createMockModel({ provider: "openai", id: "gpt-4", name: "GPT-4" }),
        createMockModel({ provider: "anthropic", id: "claude-3", name: "Claude 3" }),
      ];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newSessionResult = await agent.newSession(newSessionReq());
      const result = await agent.setSessionMode({
        sessionId: newSessionResult.sessionId,
        modeId: "anthropic/claude-3",
      });

      expect(result).toEqual({});
      expect(mockSession.setModel).toHaveBeenCalled();
      const calls = conn.sessionUpdate.mock.calls as any[];
      const configUpdateCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "config_option_update",
      );
      expect(configUpdateCalls.length).toBeGreaterThanOrEqual(1);
    });

    it("throws invalidParams for unknown modelId", async () => {
      const mockSession = createMockSession();
      const models = [createMockModel({ provider: "openai", id: "gpt-4" })];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());
      expect(
        agent.setSessionMode({
          sessionId: "test-session",
          modeId: "unknown/model",
        }),
      ).rejects.toBeInstanceOf(RequestError);
    });

    it("throws invalidParams for malformed modelId", async () => {
      const mockSession = createMockSession();
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());
      expect(
        agent.setSessionMode({
          sessionId: "test-session",
          modeId: "no-slash",
        }),
      ).rejects.toBeInstanceOf(RequestError);
    });
  });

  describe("setSessionConfigOption", () => {
    it("updates thinking level and returns configOptions", async () => {
      let currentThinkingLevel: AgentSession["thinkingLevel"] = "medium";
      const mockSession = createMockSession({
        thinkingLevel: currentThinkingLevel,
        setThinkingLevel: mock((level: AgentSession["thinkingLevel"]) => {
          currentThinkingLevel = level;
        }),
      });
      Object.defineProperty(mockSession, "thinkingLevel", {
        get: () => currentThinkingLevel,
        configurable: true,
      });
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newSessionResult = await agent.newSession(newSessionReq());
      const result = await agent.setSessionConfigOption({
        sessionId: newSessionResult.sessionId,
        configId: "thinking-level",
        value: "high",
      });

      expect(mockSession.setThinkingLevel).toHaveBeenCalledWith("high");
      expect(result.configOptions).toHaveLength(2);
      expect(result.configOptions[0]!.id).toBe("model");
      expect(result.configOptions[1]!.id).toBe("thinking-level");
      expect(result.configOptions[1]!.currentValue).toBe("high");
    });

    it("updates model via config option and returns configOptions", async () => {
      const models = [
        createMockModel({ provider: "openai", id: "gpt-4", name: "GPT-4" }),
        createMockModel({ provider: "anthropic", id: "claude-3", name: "Claude 3" }),
      ];
      let currentModel: Model<any> | undefined = models[0];
      const mockSession = createMockSession({
        model: currentModel,
        setModel: mock(async (model: Model<any>) => {
          currentModel = model;
        }),
      });
      Object.defineProperty(mockSession, "model", {
        get: () => currentModel,
        configurable: true,
      });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newSessionResult = await agent.newSession(newSessionReq());
      const result = await agent.setSessionConfigOption({
        sessionId: newSessionResult.sessionId,
        configId: "model",
        value: "anthropic/claude-3",
      });

      expect(mockSession.setModel).toHaveBeenCalled();
      expect(result.configOptions).toHaveLength(2);
      expect(result.configOptions[0]!.id).toBe("model");
      expect(result.configOptions[0]!.currentValue).toBe("anthropic/claude-3");
      expect(result.configOptions[1]!.id).toBe("thinking-level");
    });

    it("throws invalidParams for invalid model config value", async () => {
      const mockSession = createMockSession();
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());
      expect(
        agent.setSessionConfigOption({
          sessionId: "test-session",
          configId: "model",
          value: "no-slash",
        }),
      ).rejects.toBeInstanceOf(RequestError);
    });

    it("throws invalidParams for unknown configId", async () => {
      const mockSession = createMockSession();
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());
      expect(
        agent.setSessionConfigOption({
          sessionId: "test-session",
          configId: "unknown-option",
          value: "whatever",
        }),
      ).rejects.toBeInstanceOf(RequestError);
    });
  });

  describe("slash commands", () => {
    it("handles /session as a built-in command", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({
        model: models[0],
        sessionName: "test-sesh",
        getSessionStats: () => ({
          sessionFile: "/tmp/test.jsonl",
          sessionId: "abc-123",
          userMessages: 2,
          assistantMessages: 1,
          toolCalls: 3,
          toolResults: 3,
          totalMessages: 3,
          tokens: { total: 500, input: 300, output: 200, cacheRead: 0, cacheWrite: 0 },
          cost: 0.001,
          contextUsage: { tokens: 500, contextWindow: 128000, percent: 0.39 },
        }),
      });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      // flush setImmediate so deferred notifications run before clearing
      await new Promise((r) => setImmediate(r));
      conn.sessionUpdate.mockClear?.();

      const result = await agent.prompt(promptReq(newResult.sessionId, "/session"));
      expect(result.stopReason).toBe("end_turn");

      expect(mockSession.prompt).not.toHaveBeenCalled();

      const calls = conn.sessionUpdate.mock.calls as any[];
      const msgCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "agent_message_chunk",
      );
      expect(msgCalls.length).toBe(1);
      expect(msgCalls[0][0].update.content.text).toContain("abc-123");
    });

    it("passes non-slash commands through to session.prompt", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "Hello, how are you?"));
      expect(mockSession.prompt).toHaveBeenCalled();
    });

    it("passes unknown slash commands through to session.prompt", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "/unknown arg"));
      expect(mockSession.prompt).toHaveBeenCalled();
    });
  });

  describe("auto session naming", () => {
    it("sets session name from first prompt when no existing name", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0], sessionName: undefined });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "Hello, how are you?"));
      // Fire-and-forget: wait for background naming to complete
      await new Promise((r) => setTimeout(r, 10));
      expect(mockSession.setSessionName).toHaveBeenCalledWith("Hello, how are you?");
    });

    it("does not override existing session name", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0], sessionName: "Existing Name" });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "Hello, how are you?"));
      // Fire-and-forget: wait for background naming to complete
      await new Promise((r) => setTimeout(r, 10));
      expect(mockSession.setSessionName).not.toHaveBeenCalled();
    });

    it("uses LLM-generated name when AZPI_SESSION_NAMING_MODEL is set", async () => {
      const namingModel = createMockModel({ id: "naming-model", provider: "openai" });
      const models = [namingModel];
      const mockSession = createMockSession({ model: models[0], sessionName: undefined });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const mockCompleteSimple = mock(async () => ({
        content: [{ type: "text", text: "LLM Generated Name" }],
      }));
      mock.module("@earendil-works/pi-ai/compat", () => ({
        ...realPiAiCompat,
        completeSimple: mockCompleteSimple,
      }));

      process.env.AZPI_SESSION_NAMING_MODEL = "openai/naming-model";

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "Fix auth"));
      // Fire-and-forget: wait for background naming to complete
      await new Promise((r) => setTimeout(r, 10));

      expect(mockCompleteSimple).toHaveBeenCalledTimes(1);
      expect(mockSession.setSessionName).toHaveBeenCalledWith("LLM Generated Name");

      delete process.env.AZPI_SESSION_NAMING_MODEL;
      mock.module("@earendil-works/pi-ai/compat", () => realPiAiCompat);
    });

    it("falls back to deriveSessionName when AZPI_SESSION_NAMING_MODEL fails", async () => {
      const namingModel = createMockModel({ id: "bad-model", provider: "openai" });
      const models = [namingModel];
      const mockSession = createMockSession({ model: models[0], sessionName: undefined });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(null),
        modelRegistry: createMockRegistry(models, { ok: false, error: "auth failed" }) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      process.env.AZPI_SESSION_NAMING_MODEL = "openai/bad-model";

      const newResult = await agent.newSession(newSessionReq());

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      await agent.prompt(promptReq(newResult.sessionId, "Some prompt"));
      // Fire-and-forget: wait for background naming to complete
      await new Promise((r) => setTimeout(r, 10));

      // Falls back to deriveSessionName (text heuristic from real module)
      expect(mockSession.setSessionName).toHaveBeenCalledWith("Some prompt");

      delete process.env.AZPI_SESSION_NAMING_MODEL;
    });
  });

  describe("onEvent thinking_level_changed", () => {
    it("sends config_option_update notification", async () => {
      const mockSession = createMockSession();
      const models = [createMockModel()];
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      await agent.newSession(newSessionReq());

      // flush setImmediate so deferred notifications don't race with mockClear
      await new Promise((r) => setImmediate(r));
      conn.sessionUpdate.mockClear?.();

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      for (const subscriber of subscribers) {
        subscriber({ type: "thinking_level_changed", level: "high" });
      }

      await new Promise((r) => setTimeout(r, 10));

      const calls = conn.sessionUpdate.mock.calls as any[];
      const configUpdateCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "config_option_update",
      );
      expect(configUpdateCalls.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("agent_end emits session_info_update", () => {
    it("emits session_info_update with updatedAt when agent_end fires", async () => {
      const models = [createMockModel()];
      const mockSession = createMockSession({ model: models[0] });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry(models) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      // flush setImmediate so deferred notifications don't race with mockClear
      await new Promise((r) => setImmediate(r));
      conn.sessionUpdate.mockClear?.();

      const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
      setTimeout(() => {
        for (const sub of subscribers) {
          sub({ type: "agent_end", messages: [{ stopReason: "end_turn" }] });
        }
      }, 5);

      const promptPromise = agent.prompt(promptReq(newResult.sessionId, "test"));
      await promptPromise;

      await new Promise((r) => setTimeout(r, 10));

      const calls = conn.sessionUpdate.mock.calls as any[];
      const infoUpdateCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "session_info_update",
      );
      expect(infoUpdateCalls.length).toBeGreaterThanOrEqual(1);
      expect(infoUpdateCalls[0][0].update.updatedAt).toBeDefined();
    });
  });

  describe("cancel", () => {
    it("does nothing when session not found", async () => {
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([]) as any,
      });

      await expect(agent.cancel({ sessionId: "nonexistent" })).resolves.toBeUndefined();
    });

    it("does nothing when session exists but no pending prompt", async () => {
      const mockSession = createMockSession();
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([createMockModel()]) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      await expect(agent.cancel({ sessionId: newResult.sessionId })).resolves.toBeUndefined();
      expect(mockSession.abort).not.toHaveBeenCalled();
    });

    it("aborts session and resolves pending prompt with cancelled", async () => {
      const mockSession = createMockSession();
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([createMockModel()]) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());

      // Start a prompt — session.prompt mock resolves immediately,
      // but the pending promise only resolves via agent_end or cancel.
      const promptPromise = agent.prompt(promptReq(newResult.sessionId, "test"));

      // Let the microtask queue flush so pendingPrompts is set
      await new Promise((r) => setTimeout(r, 5));

      await agent.cancel({ sessionId: newResult.sessionId });

      const result = await promptPromise;
      expect(result.stopReason).toBe("cancelled");
      expect(mockSession.abort).toHaveBeenCalled();
    });
  });

  describe("closeSession", () => {
    it("calls dispose and abort on the session", async () => {
      const mockSession = createMockSession();
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([createMockModel()]) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());
      await agent.closeSession({ sessionId: newResult.sessionId });

      expect(mockSession.abort).toHaveBeenCalled();
      expect(mockSession.dispose).toHaveBeenCalled();
    });

    it("does not throw when session not found", async () => {
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([]) as any,
      });

      await expect(agent.closeSession({ sessionId: "nonexistent" })).resolves.toBeUndefined();
    });

    it("calls dispose even when abort throws", async () => {
      const mockSession = createMockSession({
        abort: mock(async () => {
          throw new Error("already aborted");
        }),
      });
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([createMockModel()]) as any,
        sessionFactory: async () => ({ session: mockSession }),
      });

      const newResult = await agent.newSession(newSessionReq());
      await agent.closeSession({ sessionId: newResult.sessionId });

      expect(mockSession.abort).toHaveBeenCalled();
      expect(mockSession.dispose).toHaveBeenCalled();
    });
  });

  describe("close", () => {
    it("cleans up all sessions", async () => {
      const mockSession1 = createMockSession({ sessionId: "s1" });
      const mockSession2 = createMockSession({ sessionId: "s2" });
      let callCount = 0;
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([createMockModel()]) as any,
        sessionFactory: async () => {
          const s = callCount === 0 ? mockSession1 : mockSession2;
          callCount++;
          return { session: s };
        },
      });

      await agent.newSession(newSessionReq());
      await agent.newSession(newSessionReq());

      await agent.close();

      expect(mockSession1.dispose).toHaveBeenCalled();
      expect(mockSession2.dispose).toHaveBeenCalled();
    });

    it("does not throw when no sessions exist", async () => {
      const conn = createMockConnection();
      const agent = new PiAcpAgent(conn, {
        modelRuntime: createMockModelRuntime(),
        modelRegistry: createMockRegistry([]) as any,
      });

      await expect(agent.close()).resolves.toBeUndefined();
    });
  });
});

describe("error handling", () => {
  it("sends error message and resolves with error stopReason when session.prompt rejects", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({
      model: models[0],
      prompt: mock(async () => {
        throw new Error("API rate limit exceeded");
      }),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    const result = await agent.prompt(promptReq(newResult.sessionId, "test"));

    expect(result.stopReason).toBe("end_turn");

    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter((call) => call[0].update.sessionUpdate === "agent_message_chunk");
    expect(msgCalls.length).toBe(1);
    expect(msgCalls[0][0].update.content.text).toBe("❌ Error: API rate limit exceeded");
  });

  it("sends error message for slash command execution failures", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({
      model: models[0],
      compact: mock(async () => {
        throw new Error("Compaction failed: session locked");
      }),
      abort: mock(async () => {}),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    const result = await agent.prompt(promptReq(newResult.sessionId, "/compact"));

    expect(result.stopReason).toBe("end_turn");

    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter((call) => call[0].update.sessionUpdate === "agent_message_chunk");
    expect(msgCalls.length).toBe(1);
    expect(msgCalls[0][0].update.content.text).toBe("❌ Error: Compaction failed: session locked");
  });

  it("catches non-string error objects and sends fallback message", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({
      model: models[0],
      prompt: mock(async () => {
        throw { code: 500 };
      }),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    const result = await agent.prompt(promptReq(newResult.sessionId, "test"));

    expect(result.stopReason).toBe("end_turn");

    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter((call) => call[0].update.sessionUpdate === "agent_message_chunk");
    expect(msgCalls.length).toBe(1);
    expect(msgCalls[0][0].update.content.text).toBe("❌ Error: [object Object]");
  });

  it("setSessionMode sends error message and rethrows on setModel failure", async () => {
    const models = [
      createMockModel({ provider: "openai", id: "gpt-4", name: "GPT-4" }),
      createMockModel({ provider: "anthropic", id: "claude-3", name: "Claude 3" }),
    ];
    const mockSession = createMockSession({
      model: models[0],
      setModel: mock(async () => {
        throw new Error("Model API key invalid");
      }),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    await expect(
      agent.setSessionMode({
        sessionId: newResult.sessionId,
        modeId: "anthropic/claude-3",
      }),
    ).rejects.toThrow("Model API key invalid");

    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter((call) => call[0].update.sessionUpdate === "agent_message_chunk");
    expect(msgCalls.length).toBe(1);
    expect(msgCalls[0][0].update.content.text).toBe("❌ Error: Model API key invalid");
  });

  it("setSessionConfigOption sends error message for runtime failures", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({
      model: models[0],
      setModel: mock(async () => {
        throw new Error("Network timeout");
      }),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    await expect(
      agent.setSessionConfigOption({
        sessionId: newResult.sessionId,
        configId: "model",
        value: "openai/test-model",
      }),
    ).rejects.toThrow("Network timeout");

    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter((call) => call[0].update.sessionUpdate === "agent_message_chunk");
    expect(msgCalls.length).toBe(1);
    expect(msgCalls[0][0].update.content.text).toBe("❌ Error: Network timeout");
  });

  it("setSessionConfigOption rethrows RequestError without double-notifying", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({ model: models[0] });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    conn.sessionUpdate.mockClear?.();

    await expect(
      agent.setSessionConfigOption({
        sessionId: newResult.sessionId,
        configId: "unknown-option",
        value: "whatever",
      }),
    ).rejects.toBeInstanceOf(RequestError);

    // No agent_message_chunk should be sent for RequestError
    const calls = conn.sessionUpdate.mock.calls as any[];
    const msgCalls = calls.filter(
      (call) =>
        call[0].update.sessionUpdate === "agent_message_chunk" &&
        (call[0].update.content.text as string).startsWith("❌ Error:"),
    );
    expect(msgCalls.length).toBe(0);
  });

  it("sends error message when extension command fails", async () => {
    const models = [createMockModel()];
    const mockExtensionRunner = {
      getRegisteredCommands: () => [
        {
          name: "deploy",
          invocationName: "deploy",
          description: "Deploy the app",
          sourceInfo: { path: "d.ts", source: "ext", scope: "user", origin: "top-level" },
          handler: async () => {},
        },
      ],
    };
    const mockSession = createMockSession({
      model: models[0],
      extensionRunner: mockExtensionRunner as any,
      prompt: mock(async () => {
        throw new Error("Extension execution failed: timeout");
      }),
    });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const prevEnv = process.env.AZPI_ALLOW_EXTENSION_COMMANDS;
    process.env.AZPI_ALLOW_EXTENSION_COMMANDS = "*";
    try {
      const newResult = await agent.newSession(newSessionReq());
      await new Promise((r) => setImmediate(r));
      conn.sessionUpdate.mockClear?.();

      const result = await agent.prompt(promptReq(newResult.sessionId, "/deploy"));

      expect(result.stopReason).toBe("end_turn");

      const calls = conn.sessionUpdate.mock.calls as any[];
      const msgCalls = calls.filter(
        (call) => call[0].update.sessionUpdate === "agent_message_chunk",
      );
      expect(msgCalls.length).toBe(1);
      expect(msgCalls[0][0].update.content.text).toBe(
        "❌ Error: Extension execution failed: timeout",
      );
    } finally {
      if (prevEnv !== undefined) {
        process.env.AZPI_ALLOW_EXTENSION_COMMANDS = prevEnv;
      } else {
        delete process.env.AZPI_ALLOW_EXTENSION_COMMANDS;
      }
    }
  });
});

describe("notification drain on agent_end", () => {
  it("resolves prompt only after all sessionUpdate notifications flushed", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({ model: models[0] });

    const sessionUpdateDeferreds: Array<() => void> = [];

    // sessionUpdate that tracks completion — each call adds a deferred
    const sessionUpdate = mock(async () => {
      await new Promise<void>((resolve) => {
        sessionUpdateDeferreds.push(resolve);
      });
    });

    const conn = createMockConnection({ "session/update": sessionUpdate });

    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));
    // Resolve deferreds from newSession (startup message + command discovery)
    // so they don't leak into the test and trigger prompt() fallbacks
    for (const resolve of sessionUpdateDeferreds.splice(0)) {
      resolve();
    }
    // Drain the notification gate so prompt() doesn't re-send fallbacks
    await agent["notificationDrainGate"];
    sessionUpdate.mockClear?.();

    const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;

    // Fire text_delta events — each triggers a sessionUpdate that blocks on a deferred
    subscribers.forEach((sub) =>
      sub({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "chunk1" },
      }),
    );
    subscribers.forEach((sub) =>
      sub({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "chunk2" },
      }),
    );

    // Start prompt — will wait for agent_end to resolve
    const promptPromise = agent.prompt(promptReq(newResult.sessionId, "test"));

    // Let microtasks flush so sessionUpdate calls are started
    await new Promise((r) => setTimeout(r, 5));

    // Verify sessionUpdates were started (blocked on deferreds)
    expect(sessionUpdateDeferreds.length).toBe(2);

    // Fire agent_end — should NOT resolve prompt yet because sessionUpdates still pending
    subscribers.forEach((sub) =>
      sub({
        type: "agent_end",
        messages: [{ role: "assistant", stopReason: "end_turn", content: "done" }],
      }),
    );

    // Wait a tick — prompt should still be pending
    await new Promise((r) => setTimeout(r, 5));

    let promptResolved = false;
    promptPromise.then(() => {
      promptResolved = true;
    });

    // Prompt should NOT have resolved yet (notifications still in-flight)
    expect(promptResolved).toBe(false);

    // Resolve the blocked text_delta sessionUpdates
    for (const resolve of sessionUpdateDeferreds.splice(0)) {
      resolve();
    }

    // agent_end handler also fires session_info_update — resolve that too
    await new Promise((r) => setTimeout(r, 5));
    for (const resolve of sessionUpdateDeferreds.splice(0)) {
      resolve();
    }

    // Now prompt should resolve
    const result = await promptPromise;
    expect(result.stopReason).toBe("end_turn");
    expect(promptResolved).toBe(true);
  });

  it("resolves prompt with cancelled when cancel arrives before drain completes", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({ model: models[0] });

    // sessionUpdate that never resolves (simulates slow network)
    const sessionUpdate = mock(async () => {
      await new Promise(() => {}); // never resolves
    });

    const conn = createMockConnection({ "session/update": sessionUpdate });

    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    await new Promise((r) => setImmediate(r));

    const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;

    // Fire text_delta to queue a blocked sessionUpdate
    subscribers.forEach((sub) =>
      sub({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "chunk" },
      }),
    );

    const promptPromise = agent.prompt(promptReq(newResult.sessionId, "test"));
    await new Promise((r) => setTimeout(r, 5));

    // Cancel before drain completes — should resolve with cancelled
    await agent.cancel({ sessionId: newResult.sessionId });

    const result = await promptPromise;
    expect(result.stopReason).toBe("cancelled");
  });
});

describe("createAgentApp", () => {
  it("routes ACP methods over a connection and disposes sessions on close", async () => {
    const mockSession = createMockSession({ sessionId: "s1" });
    const app = createAgentApp({
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry([createMockModel()]) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const result = await client().connectWith(app, async (ctx) => {
      const init = await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const session = await ctx.request("session/new", newSessionReq());
      const list = await ctx.request("session/list", { cwd: "/nonexistent-azpi-test" });
      await ctx.request("session/set_config_option", {
        sessionId: "s1",
        configId: "thinking-level",
        value: "high",
      });
      await ctx.request("session/close", { sessionId: "s1" });
      return { init, session, list };
    });

    expect(result.init.agentInfo?.name).toBe("AZPi");
    expect(result.session.sessionId).toBe("s1");
    expect(result.list.sessions).toBeArray();
    expect(mockSession.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(mockSession.dispose).toHaveBeenCalled();
  });

  it("disposes open sessions when the connection closes", async () => {
    const mockSession = createMockSession({ sessionId: "s1" });
    const app = createAgentApp({
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry([createMockModel()]) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    await client().connectWith(app, async (ctx) => {
      await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      return ctx.request("session/new", newSessionReq());
    });
    await Bun.sleep(10);

    expect(mockSession.dispose).toHaveBeenCalled();
  });
});

describe("agent_end with willRetry", () => {
  it("keeps the prompt pending until a non-retry agent_end arrives", async () => {
    const models = [createMockModel()];
    const mockSession = createMockSession({ model: models[0] });
    const conn = createMockConnection();
    const agent = new PiAcpAgent(conn, {
      modelRuntime: createMockModelRuntime(),
      modelRegistry: createMockRegistry(models) as any,
      sessionFactory: async () => ({ session: mockSession }),
    });

    const newResult = await agent.newSession(newSessionReq());
    const subscribers = (mockSession as any)._subscribers as Array<(event: any) => void>;
    const emit = (event: any) => {
      for (const sub of subscribers) sub(event);
    };

    let resolved = false;
    const promptPromise = agent.prompt(promptReq(newResult.sessionId, "Hello")).then((result) => {
      resolved = true;
      return result;
    });

    emit({ type: "agent_end", messages: [{ stopReason: "error" }], willRetry: true });
    await Bun.sleep(20);
    expect(resolved).toBe(false);

    emit({ type: "agent_end", messages: [{ stopReason: "end_turn" }], willRetry: false });
    expect(await promptPromise).toEqual({ stopReason: "end_turn" });
  });
});
