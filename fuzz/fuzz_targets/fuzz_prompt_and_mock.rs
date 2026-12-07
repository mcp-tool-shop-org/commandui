#![no_main]

use commandui_runtime_planner::mock;
use commandui_runtime_planner::prompt::build_planner_prompt;
use commandui_runtime_planner::status::{model_is_present, status_for};
use commandui_runtime_planner::types::PlanContext;
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if text.len() > 8192 {
        return;
    }

    let ctx = PlanContext {
        session_id: "fuzz-session".to_string(),
        cwd: text.to_string(),
        project_root: Some(text.to_string()),
        os: "linux".to_string(),
        shell: "bash".to_string(),
        recent_commands: vec![text.to_string()],
        ..PlanContext::default()
    };

    let prompt = build_planner_prompt(&ctx, text);
    assert!(!prompt.is_empty());

    let proposal = mock::generate(&ctx, text);
    assert_eq!(proposal.source, "mock");
    assert!(!proposal.command.is_empty());

    let _ = model_is_present(&[text.to_string()], text);
    let st = status_for(text, text, text);
    assert!(!st.headline.is_empty());
});
