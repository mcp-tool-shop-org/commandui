/**
 * Mock bridge for browser preview mode.
 * Returns plausible stub data so the UI is interactive without the Tauri backend.
 * Emits CustomEvents on window to simulate Tauri's event system.
 */

let sessionCounter = 0;

/** Emit a mock Tauri-style event that AppShell can subscribe to */
function emitMockEvent(eventName: string, payload: unknown) {
  window.dispatchEvent(
    new CustomEvent(`mock:${eventName}`, { detail: payload }),
  );
}

/** Subscribe to mock events (mirrors Tauri listen() API) */
export function onMockEvent<T>(
  eventName: string,
  callback: (payload: T) => void,
): () => void {
  const handler = (e: Event) => callback((e as CustomEvent).detail as T);
  window.addEventListener(`mock:${eventName}`, handler);
  return () => window.removeEventListener(`mock:${eventName}`, handler);
}

/** Fake command output for common commands */
function mockCommandOutput(command: string): string[] {
  const cmd = command.trim().toLowerCase();
  if (cmd.startsWith("echo ")) {
    return [command.slice(5)];
  }
  if (cmd === "ls" || cmd === "dir") {
    return [
      "README.md    package.json    src/",
      "node_modules/    tsconfig.json    .gitignore",
    ];
  }
  if (cmd === "pwd" || cmd === "cd") {
    return ["~/projects"];
  }
  if (cmd.startsWith("git status")) {
    return [
      "On branch main",
      "nothing to commit, working tree clean",
    ];
  }
  if (cmd.startsWith("git log")) {
    return [
      "abc1234 fix: browser preview mode (2 hours ago)",
      "def5678 feat: initial v0 scaffold (3 hours ago)",
    ];
  }
  return [`(preview) ${command}`, "This command did not run. Open the CommandUI application to use your terminal."];
}

function uuid(): string {
  return crypto.randomUUID?.() ?? `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const mockSessions: Record<string, Record<string, unknown>> = {};
const mockHistory: Array<Record<string, unknown>> = [];
const mockWorkflows: Array<Record<string, unknown>> = [];
const mockMemoryItems: Array<Record<string, unknown>> = [];
const mockMemorySuggestions: Array<Record<string, unknown>> = [];
const mockRunningExecs = new Set<string>();
let completionDelayMs: number | undefined;
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

function later(fn: () => void, ms: number) {
  const id = setTimeout(() => {
    pendingTimers.delete(id);
    fn();
  }, ms);
  pendingTimers.add(id);
}

/** Drop leftover sessions and timers so one test cannot leak into the next. */
export function resetMockBridge(options: { completionDelayMs?: number } = {}) {
  completionDelayMs = options.completionDelayMs;
  for (const id of pendingTimers) clearTimeout(id);
  pendingTimers.clear();
  sessionCounter = 0;
  for (const id of Object.keys(mockSessions)) delete mockSessions[id];
  mockHistory.length = 0;
  mockWorkflows.length = 0;
  mockMemoryItems.length = 0;
  mockMemorySuggestions.length = 0;
  mockRunningExecs.clear();
}

const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
  session_create(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    sessionCounter++;
    const now = new Date().toISOString();
    const session = {
      id: uuid(),
      label: (req.label as string) || `Session ${sessionCounter}`,
      cwd: (req.cwd as string) || "~/projects",
      shell: "shell",
      status: "active" as const,
      createdAt: now,
      lastActiveAt: now,
    };
    mockSessions[session.id] = session;

    // Simulate boot → ready
    later(() => {
      emitMockEvent("session:exec_state_changed", {
        sessionId: session.id,
        execState: "ready",
        changedAt: new Date().toISOString(),
      });
      emitMockEvent("session:ready", {
        sessionId: session.id,
        cwd: session.cwd,
      });
    }, 100);

    return { session };
  },

  session_list() {
    return { sessions: Object.values(mockSessions) };
  },

  session_close(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    delete mockSessions[req.sessionId as string];
    return { ok: true };
  },

  session_update_cwd() {
    return { ok: true };
  },

  terminal_execute(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const executionId = (req.executionId as string) ?? uuid();
    const sessionId = req.sessionId as string;
    const command = (req.command as string) ?? "echo mock";

    // Track for interrupt support
    const execKey = `${sessionId}:${executionId}`;
    mockRunningExecs.add(execKey);

    // Simulate async PTY output
    later(() => {
      emitMockEvent("session:exec_state_changed", {
        sessionId,
        execState: "running",
        changedAt: new Date().toISOString(),
      });
      emitMockEvent("terminal:execution_started", {
        execution: { id: executionId, sessionId, command },
      });

      // Emit the command echo
      emitMockEvent("terminal:line", {
        sessionId,
        executionId,
        text: `$ ${command}\r\n`,
      });
    }, 50);

    // Emit output lines with staggered timing
    const outputLines = mockCommandOutput(command);
    outputLines.forEach((line, i) => {
      later(() => {
        if (!mockRunningExecs.has(execKey)) return;
        emitMockEvent("terminal:line", { sessionId, executionId, text: `${line}\r\n` });
      }, 150 + i * 80);
    });

    // Emit prompt + execution finished
    later(() => {
      const wasInterrupted = !mockRunningExecs.has(execKey);
      mockRunningExecs.delete(execKey);

      emitMockEvent("terminal:line", {
        sessionId,
        text: "~/projects $ ",
      });
      emitMockEvent("terminal:execution_finished", {
        executionId,
        sessionId,
        status: wasInterrupted ? "interrupted" : "success",
        exitCode: wasInterrupted ? 130 : 0,
      });
      emitMockEvent("session:exec_state_changed", {
        sessionId,
        execState: "ready",
        changedAt: new Date().toISOString(),
      });
    }, completionDelayMs ?? 200 + outputLines.length * 80);

    return {
      execution: {
        id: executionId,
        sessionId,
        command,
        source: req.source === "semantic" ? "semantic" : "raw",
        status: "running",
        startedAt: new Date().toISOString(),
      },
    };
  },

  terminal_interrupt(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const sessionId = req.sessionId as string;

    // Mark all running execs for this session as interrupted
    for (const key of mockRunningExecs) {
      if (key.startsWith(`${sessionId}:`)) {
        mockRunningExecs.delete(key);
      }
    }

    emitMockEvent("session:exec_state_changed", {
      sessionId,
      execState: "interrupting",
      changedAt: new Date().toISOString(),
    });

    return { ok: true };
  },

  terminal_resync(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const sessionId = req.sessionId as string;

    later(() => {
      emitMockEvent("session:exec_state_changed", {
        sessionId,
        execState: "ready",
        changedAt: new Date().toISOString(),
      });
    }, 200);

    return { ok: true };
  },

  terminal_resize() {
    return { ok: true };
  },

  terminal_write() {
    return { ok: true };
  },

  planner_generate_plan(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const context = (req.context ?? {}) as Record<string, unknown>;
    const model = (req.model as string) || "qwen2.5:14b";
    const endpoint = (req.endpoint as string) || "http://localhost:11434";
    if (req.probeOnly) {
      return {
        plan: null,
        review: null,
        status: {
          state: "notRunning",
          model,
          endpoint,
          headline: "Ollama is not running.",
          fix: "Start Ollama, then choose Check again.",
          link: "https://ollama.com/download",
          linkLabel: "Download Ollama",
        },
      };
    }
    const intent = (req.userIntent as string) || "do something";
    const planId = uuid();
    const projectFacts = (context.projectFacts ?? []) as Array<Record<string, string>>;
    const memoryItems = (context.memoryItems ?? []) as Array<Record<string, string>>;

    // Check if any workflow matches the intent
    let command = `echo "practice plan for: ${intent}"`;
    let explanation = `This is a stand-in plan for "${intent}". Open the CommandUI application for a plan from your own model.`;

    const wfFact = projectFacts.find(
      (f) => f.kind === "workflow" && intent.toLowerCase().includes(f.label.toLowerCase()),
    );
    if (wfFact) {
      command = wfFact.value.replace(/ \(last run:.*\)$/, "");
      explanation = `Matched known workflow "${wfFact.label}".`;
    }

    // Build retrievedContext from project facts
    const retrievedContext: string[] = [];
    if (context.cwd) retrievedContext.push(`cwd: ${context.cwd}`);
    for (const fact of projectFacts) {
      retrievedContext.push(`${fact.kind}:${fact.label}`);
    }

    return {
      plan: {
        id: planId,
        sessionId: req.sessionId ?? "preview",
        source: "mock",
        userIntent: intent,
        command,
        explanation,
        assumptions: [],
        confidence: wfFact ? 0.95 : 0.85,
        risk: "low",
        destructive: false,
        requiresConfirmation: false,
        touchesFiles: false,
        touchesNetwork: false,
        escalatesPrivileges: false,
        generatedAt: new Date().toISOString(),
      },
      review: {
        planId,
        ambiguityFlags: [],
        safetyFlags: [],
        memoryUsed: memoryItems.map((m) => `${m.kind}:${m.key}`),
        retrievedContext,
      },
      status: {
        state: "ready",
        model,
        endpoint,
        headline: "Ready.",
        fix: `Ask can draft a command with ${model}.`,
        link: "https://ollama.com/library",
        linkLabel: "Model library",
      },
    };
  },

  history_append(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const item = req.item as Record<string, unknown> ?? { id: uuid(), ...req, createdAt: new Date().toISOString() };
    mockHistory.unshift(item);
    return { ok: true };
  },

  history_list(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const sessionId = req.sessionId as string | undefined;
    const items = sessionId
      ? mockHistory.filter((h) => (h as Record<string, unknown>).sessionId === sessionId)
      : mockHistory;
    return { items };
  },

  history_update(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const id = req.historyId as string;
    const idx = mockHistory.findIndex((h) => (h as Record<string, unknown>).id === id);
    if (idx >= 0) {
      const item = mockHistory[idx] as Record<string, unknown>;
      if (req.status !== undefined) item.status = req.status;
      if (req.exitCode !== undefined) item.exitCode = req.exitCode;
      if (req.executedCommand !== undefined) item.executedCommand = req.executedCommand;
      if (req.finishedAt !== undefined) item.finishedAt = req.finishedAt;
      if (req.durationMs !== undefined) item.durationMs = req.durationMs;
    }
    return { ok: true };
  },

  plan_store() {
    return { ok: true };
  },

  workflow_add(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const wf = req.workflow as Record<string, unknown> ?? { id: uuid(), ...req, createdAt: new Date().toISOString() };
    if (wf.steps) {
      wf.stepsJson = JSON.stringify(wf.steps);
    }
    const existing = mockWorkflows.findIndex((w) => (w as Record<string, unknown>).id === wf.id);
    if (existing >= 0) {
      mockWorkflows[existing] = wf;
    } else {
      mockWorkflows.push(wf);
    }
    return { ok: true };
  },

  workflow_list() {
    return { workflows: mockWorkflows };
  },

  workflow_delete(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const id = req.id as string;
    const idx = mockWorkflows.findIndex((w) => (w as Record<string, unknown>).id === id);
    if (idx >= 0) {
      mockWorkflows.splice(idx, 1);
    }
    return { ok: true };
  },

  settings_get() {
    return {
      settings: {
        productMode: "guided",
        defaultInputMode: "ask",
        fontSize: "md",
        simplifiedSummaries: false,
        plannerModel: "qwen2.5:14b",
        plannerEndpoint: "http://localhost:11434",
      },
    };
  },

  settings_update() {
    return { ok: true };
  },

  memory_list() {
    const pending = mockMemorySuggestions.filter(
      (s) => (s as Record<string, unknown>).status === "pending",
    );
    return { items: mockMemoryItems, suggestions: pending };
  },

  memory_add(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const item = { id: uuid(), ...req, createdAt: new Date().toISOString() };
    mockMemoryItems.push(item);
    return { item };
  },

  memory_store_suggestion(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const suggestion = req.suggestion as Record<string, unknown>;
    const exists = mockMemorySuggestions.some(
      (s) => (s as Record<string, unknown>).id === suggestion.id,
    );
    if (!exists) {
      mockMemorySuggestions.push(suggestion);
    }
    return { ok: true, inserted: !exists };
  },

  memory_list_resolved_suggestions() {
    const resolved = mockMemorySuggestions
      .filter((s) => (s as Record<string, unknown>).status !== "pending")
      .map((s) => ({
        id: (s as Record<string, unknown>).id as string,
        status: (s as Record<string, unknown>).status as string,
      }));
    return { resolved };
  },

  memory_accept_suggestion(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const id = req.suggestionId as string;
    const idx = mockMemorySuggestions.findIndex(
      (s) => (s as Record<string, unknown>).id === id,
    );
    const suggestion =
      idx >= 0 ? (mockMemorySuggestions[idx] as Record<string, unknown>) : null;

    if (suggestion) {
      suggestion.status = "accepted";
      const now = new Date().toISOString();
      const createdItem = {
        id: uuid(),
        scope: suggestion.scope ?? "project",
        kind: suggestion.kind ?? "accepted_substitution",
        key: suggestion.proposedKey ?? "mock-key",
        value: suggestion.proposedValue ?? "mock-value",
        confidence: suggestion.confidence ?? 0.9,
        source: "accepted",
        createdAt: now,
        updatedAt: now,
      };
      mockMemoryItems.push(createdItem);
      return { ok: true, createdItem };
    }

    return { ok: true };
  },

  memory_dismiss_suggestion(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const id = req.suggestionId as string;
    const idx = mockMemorySuggestions.findIndex(
      (s) => (s as Record<string, unknown>).id === id,
    );
    if (idx >= 0) {
      (mockMemorySuggestions[idx] as Record<string, unknown>).status = "dismissed";
    }
    return { ok: true };
  },

  memory_delete(args) {
    const req = (args.request ?? {}) as Record<string, unknown>;
    const id = req.memoryId as string;
    const idx = mockMemoryItems.findIndex(
      (m) => (m as Record<string, unknown>).id === id,
    );
    if (idx >= 0) {
      mockMemoryItems.splice(idx, 1);
    }
    return { ok: true };
  },
};

export function mockInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const handler = handlers[command];
  if (handler) {
    return Promise.resolve(handler(args ?? {}) as T);
  }
  console.warn(`[mock-bridge] Unknown command: ${command}`);
  return Promise.resolve({ ok: true } as T);
}
