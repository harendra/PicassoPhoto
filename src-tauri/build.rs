use std::collections::HashMap;
use std::fs;
use std::path::Path;

fn load_env_file(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(content) = fs::read_to_string(path) else {
        return map;
    };
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            let mut val = v.trim();
            if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
                || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
            {
                val = &val[1..val.len() - 1];
            }
            if !key.is_empty() && !val.is_empty() {
                map.insert(key.to_string(), val.to_string());
            }
        }
    }
    map
}

fn emit_google_oauth_env() {
    println!("cargo:rerun-if-env-changed=PICASSO_GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=PICASSO_GOOGLE_CLIENT_SECRET");
    println!("cargo:rerun-if-changed=../.env.local");
    println!("cargo:rerun-if-changed=.env.local");

    let mut file_vars = load_env_file(Path::new("../.env.local"));
    for (k, v) in load_env_file(Path::new(".env.local")) {
        file_vars.insert(k, v);
    }

    for key in ["PICASSO_GOOGLE_CLIENT_ID", "PICASSO_GOOGLE_CLIENT_SECRET"] {
        let resolved = std::env::var(key)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| file_vars.get(key).cloned());
        if let Some(val) = resolved {
            println!("cargo:rustc-env={}={}", key, val);
        }
    }
}

fn main() {
    emit_google_oauth_env();
    tauri_build::build()
}
