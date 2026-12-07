#![no_main]

use commandui_runtime_persistence::schema::init_schema;
use commandui_runtime_persistence::settings::{self, SettingsSnapshot};
use commandui_runtime_persistence::workflow::{self, Workflow};
use libfuzzer_sys::fuzz_target;
use rusqlite::Connection;

fuzz_target!(|data: &[u8]| {
    if data.len() > 16_384 {
        return;
    }
    let Ok(conn) = Connection::open_in_memory() else {
        return;
    };
    if init_schema(&conn).is_err() {
        return;
    }

    if let Ok(patch) = serde_json::from_slice::<SettingsSnapshot>(data) {
        if settings::update(&conn, &patch).is_ok() {
            let loaded = settings::get(&conn).expect("settings::get after update must succeed");
            assert!(loaded.product_mode.is_some());
            assert!(loaded.planner_model.is_some());
        }
    }

    if let Ok(wf) = serde_json::from_slice::<Workflow>(data) {
        if workflow::add(&conn, &wf).is_ok() {
            let listed = workflow::list(&conn).expect("workflow::list after add must succeed");
            assert!(!listed.is_empty());
        }
    }
});
