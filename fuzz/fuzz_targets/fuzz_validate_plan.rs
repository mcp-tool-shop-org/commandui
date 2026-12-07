#![no_main]

use commandui_runtime_planner::types::LlmPlanResponse;
use commandui_runtime_planner::validate::{accept_llm_plan, command_floor};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    // 1. Fuzz arbitrary JSON as an LLM plan response and enforce fail-closed invariants.
    if let Ok(mut plan) = serde_json::from_slice::<LlmPlanResponse>(data) {
        if accept_llm_plan(&mut plan).is_ok() {
            assert!(
                matches!(plan.risk.as_str(), "low" | "medium" | "high"),
                "accepted plan has invalid risk: {}",
                plan.risk
            );
            assert!(
                (0.0..=1.0).contains(&plan.confidence),
                "accepted plan has out-of-range confidence: {}",
                plan.confidence
            );
            if plan.destructive {
                assert_ne!(plan.risk, "low", "destructive plan cannot have low risk");
                assert!(plan.requires_approval, "destructive plan must require approval");
            }
            if plan.escalates_privileges {
                assert_eq!(plan.risk, "high", "privilege escalation must be high risk");
                assert!(
                    plan.requires_approval,
                    "privilege escalation must require approval"
                );
            }
            if matches!(plan.risk.as_str(), "medium" | "high") {
                assert!(
                    plan.requires_approval,
                    "medium/high risk plan must require approval"
                );
            }
        }
    }

    // 2. Fuzz raw UTF-8 strings directly through the command safety floor.
    if let Ok(cmd) = std::str::from_utf8(data) {
        let floor = command_floor(cmd);
        let mut plan = LlmPlanResponse {
            intent_summary: "fuzz".to_string(),
            command: cmd.to_string(),
            risk: "low".to_string(),
            explanation: "fuzz explanation".to_string(),
            assumptions: vec![],
            requires_approval: false,
            destructive: false,
            touches_files: false,
            touches_network: false,
            escalates_privileges: false,
            confidence: 0.5,
            expected_output: None,
        };
        if accept_llm_plan(&mut plan).is_ok() {
            if floor.destructive || floor.escalates_privileges || floor.high_risk {
                assert_eq!(plan.risk, "high");
                assert!(plan.requires_approval);
            } else if floor.truncates_file {
                assert!(matches!(plan.risk.as_str(), "medium" | "high"));
                assert!(plan.requires_approval);
            }
        }
    }
});
