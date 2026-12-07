import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  normalizeCommand,
  runDetectors,
  type DetectorInput,
} from "./memoryDetectors";
import {
  hydrateWorkflow,
  toStoredWorkflow,
  type Workflow,
  type WorkflowStep,
} from "./workflow";
import type { HistoryItem } from "./history";

const SEED = 20261207;

describe("domain property-based fuzzing (fast-check)", () => {
  it("normalizeCommand never throws and never leaks env/URL/user@host tokens", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        const { family, full } = normalizeCommand(raw);
        expect(typeof family).toBe("string");
        expect(typeof full).toBe("string");
        expect(full).toBe(raw.trim().replace(/\s+/g, " "));
        // Idempotency on normalized full command
        expect(normalizeCommand(full)).toEqual({ family, full });
        // Family is either empty (rejected executable) or a prefix of full
        if (family.length > 0) {
          expect(full.startsWith(family)).toBe(true);
          const firstToken = family.split(" ")[0] ?? "";
          expect(/[=@]|:\/\//.test(firstToken)).toBe(false);
        }
      }),
      { numRuns: 250, seed: SEED },
    );
  });

  it("normalizeCommand strips secret-bearing first arguments for non-subcommand executables", () => {
    const secretArgArb = fc.oneof(
      fc.constant("TOKEN=supersecret"),
      fc.constant("https://user:pass@example.com/api"),
      fc.constant("admin@prod.internal"),
      fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !/\s/.test(s)),
    );
    fc.assert(
      fc.property(
        fc.constantFrom("curl", "ssh", "export", "env", "scp", "wget"),
        secretArgArb,
        (exe, arg) => {
          const { family } = normalizeCommand(`${exe} ${arg}`);
          expect(family).toBe(exe);
        },
      ),
      { numRuns: 150, seed: SEED },
    );
  });

  it("toStoredWorkflow and hydrateWorkflow round-trip arbitrary valid step lists", () => {
    const stepArb: fc.Arbitrary<WorkflowStep> = fc.record(
      {
        command: fc.string({ minLength: 1, maxLength: 80 }),
        label: fc.option(fc.string({ maxLength: 60 }), { nil: undefined }),
      },
      { requiredKeys: ["command"] },
    );

    const workflowArb: fc.Arbitrary<Workflow> = fc.record({
      id: fc.string({ minLength: 1, maxLength: 32 }),
      label: fc.string({ minLength: 1, maxLength: 64 }),
      source: fc.constantFrom("raw", "semantic", "promoted"),
      command: fc.string({ minLength: 1, maxLength: 80 }),
      steps: fc.option(fc.array(stepArb, { minLength: 1, maxLength: 10 }), {
        nil: undefined,
      }),
      createdAt: fc.constant("2026-12-07T00:00:00Z"),
    });

    fc.assert(
      fc.property(workflowArb, (wf) => {
        const stored = toStoredWorkflow(wf);
        const hydrated = hydrateWorkflow({ ...stored, steps: undefined });
        expect(hydrated).not.toHaveProperty("stepsJson");
        expect(hydrated.id).toBe(wf.id);
        expect(hydrated.command).toBe(wf.command);
        if (wf.steps) {
          const expected = wf.steps.map((s) =>
            s.label !== undefined ? { command: s.command, label: s.label } : { command: s.command },
          );
          expect(hydrated.steps).toEqual(expected);
        } else {
          expect(hydrated.steps).toBeUndefined();
        }
      }),
      { numRuns: 200, seed: SEED },
    );
  });

  it("hydrateWorkflow never throws on arbitrary malformed or adversarial stepsJson", () => {
    const base: Workflow = {
      id: "wf-fuzz",
      label: "fuzz",
      source: "promoted",
      command: "echo hi",
      createdAt: "2026-12-07T00:00:00Z",
    };

    const adversarialStepsJsonArb = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.jsonValue().map((v) => JSON.stringify(v)),
      fc.constant(null),
      fc.constant(undefined),
    );

    fc.assert(
      fc.property(adversarialStepsJsonArb, (stepsJson) => {
        const hydrated = hydrateWorkflow({ ...base, stepsJson });
        expect(hydrated).not.toHaveProperty("stepsJson");
        if (hydrated.steps !== undefined) {
          expect(hydrated.steps.length).toBeGreaterThan(0);
          for (const step of hydrated.steps) {
            expect(typeof step.command).toBe("string");
            expect(step.command.length).toBeGreaterThan(0);
            if (step.label !== undefined) {
              expect(typeof step.label).toBe("string");
            }
          }
        }
      }),
      { numRuns: 250, seed: SEED },
    );
  });

  it("runDetectors preserves confidence bounds, scope isolation, and dismissal suppression", () => {
    const historyItemArb: fc.Arbitrary<HistoryItem> = fc.record({
      id: fc.uuid(),
      sessionId: fc.constantFrom("s1", "s2", "s3"),
      source: fc.constantFrom("raw", "semantic"),
      userInput: fc.constantFrom("check status", "run tests", "fetch"),
      status: fc.constantFrom("success", "failure", "interrupted"),
      executedCommand: fc.constantFrom(
        "git status",
        "git diff",
        "pnpm test",
        "cargo check",
        "curl https://secret.invalid",
        "FOO=bar echo hi",
        "   ",
      ),
      cwd: fc.constantFrom("/repo/a", "/repo/b", ""),
      createdAt: fc
        .integer({ min: 1_700_000_000_000, max: 1_700_001_000_000 })
        .map((ms) => new Date(ms).toISOString()),
    });

    fc.assert(
      fc.property(
        fc.array(historyItemArb, { maxLength: 30 }),
        fc.option(fc.constantFrom("/repo/a", "/repo/b"), { nil: undefined }),
        (history, projectRoot) => {
          const input: DetectorInput = {
            history,
            existingSuggestions: [],
            existingMemory: [],
            projectRoot,
          };
          const suggestions = runDetectors(input);
          const ids = new Set<string>();
          for (const s of suggestions) {
            expect(s.id.length).toBeGreaterThan(0);
            expect(ids.has(s.id)).toBe(false);
            ids.add(s.id);
            expect(s.confidence).toBeGreaterThanOrEqual(0);
            expect(s.confidence).toBeLessThanOrEqual(1);
            expect(s.status).toBe("pending");
            expect(s.scope).toBe(projectRoot ? "project" : "global");
          }

          // Dismissing every emitted suggestion in the same scope must suppress all of them
          const dismissed = suggestions.map((s) => ({ ...s, status: "dismissed" as const }));
          const rerun = runDetectors({
            ...input,
            existingSuggestions: dismissed,
          });
          expect(rerun).toEqual([]);
        },
      ),
      { numRuns: 150, seed: SEED },
    );
  });
});
