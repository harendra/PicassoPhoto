use crate::db::Database;
use crate::media;
use crate::models::{
    BackupAssetItemResult, BackupAssetsResult, BackupProgressEvent, BackupTestResult,
    CloudBackupConfig, CloudBackupConfigUpdate,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use uuid::Uuid;

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const DRIVE_FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
const DRIVE_ABOUT_URL: &str = "https://www.googleapis.com/drive/v3/about";
const PHOTOS_UPLOADS_URL: &str = "https://photoslibrary.googleapis.com/v1/uploads";
const PHOTOS_BATCH_CREATE_URL: &str = "https://photoslibrary.googleapis.com/v1/mediaItems:batchCreate";
const PHOTOS_ALBUMS_URL: &str = "https://photoslibrary.googleapis.com/v1/albums";

const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";
const PHOTOS_SCOPE: &str = "https://www.googleapis.com/auth/photoslibrary.appendonly https://www.googleapis.com/auth/userinfo.email";

// Build-time bundled Google Desktop App OAuth credentials (loaded via build.rs from
// PICASSO_GOOGLE_CLIENT_ID / PICASSO_GOOGLE_CLIENT_SECRET env vars or gitignored .env.local).
// Never hardcode secrets in tracked source files.
const BUNDLED_GOOGLE_CLIENT_ID: &str = match option_env!("PICASSO_GOOGLE_CLIENT_ID") {
    Some(v) => v,
    None => "",
};
const BUNDLED_GOOGLE_CLIENT_SECRET: &str = match option_env!("PICASSO_GOOGLE_CLIENT_SECRET") {
    Some(v) => v,
    None => "",
};

fn bundled_oauth_pair() -> (String, String) {
    let cid = if !BUNDLED_GOOGLE_CLIENT_ID.trim().is_empty() {
        BUNDLED_GOOGLE_CLIENT_ID.trim().to_string()
    } else {
        std::env::var("PICASSO_GOOGLE_CLIENT_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };
    let csec = if !BUNDLED_GOOGLE_CLIENT_SECRET.trim().is_empty() {
        BUNDLED_GOOGLE_CLIENT_SECRET.trim().to_string()
    } else {
        std::env::var("PICASSO_GOOGLE_CLIENT_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };
    (cid, csec)
}

fn resolve_google_oauth_credentials(
    cfg: &StoredBackupConfigFile,
    secrets: &StoredBackupSecrets,
) -> (String, String, bool) {
    let custom_id = cfg.google_client_id.trim();
    if !custom_id.is_empty() {
        return (
            custom_id.to_string(),
            secrets.google_client_secret.trim().to_string(),
            false,
        );
    }
    let (bundled_id, bundled_secret) = bundled_oauth_pair();
    let has_bundled = !bundled_id.is_empty();
    (bundled_id, bundled_secret, has_bundled)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StoredOAuthTokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_at_epoch: i64,
    account_email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StoredBackupSecrets {
    google_client_secret: String,
    google_drive: Option<StoredOAuthTokens>,
    google_photos: Option<StoredOAuthTokens>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredBackupConfigFile {
    active_provider: Option<String>,
    google_client_id: String,
    drive_mode: String,
    drive_folder_name: String,
    drive_folder_id: Option<String>,
    drive_local_sync_dir: Option<String>,
    drive_organize_by_date: bool,
    photos_album_name: String,
    photos_album_id: Option<String>,
}

impl Default for StoredBackupConfigFile {
    fn default() -> Self {
        Self {
            active_provider: None,
            google_client_id: String::new(),
            drive_mode: "oauth_api".to_string(),
            drive_folder_name: "PicassoPhoto Backup".to_string(),
            drive_folder_id: None,
            drive_local_sync_dir: None,
            drive_organize_by_date: true,
            photos_album_name: "PicassoPhoto Backup".to_string(),
            photos_album_id: None,
        }
    }
}

fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("cloud_backup_config.json")
}

fn secrets_path(data_dir: &Path) -> PathBuf {
    data_dir.join("cloud_backup_tokens.json")
}

fn write_json_atomic<T: Serialize>(path: &Path, val: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, format!("{}\n", json)).map_err(|e| e.to_string())?;
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, format!("{}\n", json)).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn load_config_file(data_dir: &Path) -> StoredBackupConfigFile {
    fs::read_to_string(config_path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_config_file(data_dir: &Path, cfg: &StoredBackupConfigFile) -> Result<(), String> {
    write_json_atomic(&config_path(data_dir), cfg)
}

fn load_secrets(data_dir: &Path) -> StoredBackupSecrets {
    fs::read_to_string(secrets_path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_secrets(data_dir: &Path, secrets: &StoredBackupSecrets) -> Result<(), String> {
    write_json_atomic(&secrets_path(data_dir), secrets)
}

fn is_drive_ready(cfg: &StoredBackupConfigFile, secrets: &StoredBackupSecrets) -> bool {
    if cfg.drive_mode == "desktop_folder" {
        cfg.drive_local_sync_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|p| Path::new(p).exists())
            .unwrap_or(false)
    } else {
        secrets
            .google_drive
            .as_ref()
            .map(|t| !t.access_token.is_empty() || t.refresh_token.is_some())
            .unwrap_or(false)
    }
}

fn is_photos_ready(secrets: &StoredBackupSecrets) -> bool {
    secrets
        .google_photos
        .as_ref()
        .map(|t| !t.access_token.is_empty() || t.refresh_token.is_some())
        .unwrap_or(false)
}

pub fn load_public_config(data_dir: &Path) -> CloudBackupConfig {
    let cfg = load_config_file(data_dir);
    let secrets = load_secrets(data_dir);
    let (_, resolved_secret, using_bundled) = resolve_google_oauth_credentials(&cfg, &secrets);
    CloudBackupConfig {
        active_provider: cfg.active_provider.clone(),
        google_client_id: cfg.google_client_id.clone(),
        has_client_secret: !resolved_secret.is_empty(),
        using_bundled_oauth: using_bundled,
        drive_mode: if cfg.drive_mode == "desktop_folder" {
            "desktop_folder".to_string()
        } else {
            "oauth_api".to_string()
        },
        drive_connected: is_drive_ready(&cfg, &secrets),
        drive_account_email: secrets
            .google_drive
            .as_ref()
            .and_then(|t| t.account_email.clone()),
        drive_folder_name: if cfg.drive_folder_name.trim().is_empty() {
            "PicassoPhoto Backup".to_string()
        } else {
            cfg.drive_folder_name
        },
        drive_folder_id: cfg.drive_folder_id,
        drive_local_sync_dir: cfg.drive_local_sync_dir,
        drive_organize_by_date: cfg.drive_organize_by_date,
        photos_connected: is_photos_ready(&secrets),
        photos_account_email: secrets
            .google_photos
            .as_ref()
            .and_then(|t| t.account_email.clone()),
        photos_album_name: cfg.photos_album_name,
        photos_album_id: cfg.photos_album_id,
    }
}

pub fn update_config(
    data_dir: &Path,
    patch: CloudBackupConfigUpdate,
) -> Result<CloudBackupConfig, String> {
    let mut cfg = load_config_file(data_dir);
    let mut secrets = load_secrets(data_dir);

    if let Some(active) = patch.active_provider {
        let trimmed = active.trim();
        cfg.active_provider = if trimmed == "google_drive" || trimmed == "google_photos" {
            Some(trimmed.to_string())
        } else {
            None
        };
    }

    if let Some(cid) = patch.google_client_id {
        cfg.google_client_id = cid.trim().to_string();
    }

    if let Some(csec) = patch.google_client_secret {
        secrets.google_client_secret = csec.trim().to_string();
        save_secrets(data_dir, &secrets)?;
    }

    if let Some(mode) = patch.drive_mode {
        cfg.drive_mode = if mode == "desktop_folder" {
            "desktop_folder".to_string()
        } else {
            "oauth_api".to_string()
        };
    }

    if let Some(folder_name) = patch.drive_folder_name {
        let cleaned = folder_name.trim().to_string();
        let next = if cleaned.is_empty() {
            "PicassoPhoto Backup".to_string()
        } else {
            cleaned
        };
        if next != cfg.drive_folder_name {
            cfg.drive_folder_name = next;
            // Folder name changed -> clear cached Drive folder ID so it resolves freshly
            cfg.drive_folder_id = None;
        }
    }

    if let Some(sync_dir) = patch.drive_local_sync_dir {
        let trimmed = sync_dir.trim().to_string();
        if trimmed.is_empty() {
            cfg.drive_local_sync_dir = None;
        } else {
            cfg.drive_local_sync_dir = Some(trimmed);
            if cfg.drive_mode == "desktop_folder" && cfg.active_provider.is_none() {
                cfg.active_provider = Some("google_drive".to_string());
            }
        }
    }

    if let Some(org) = patch.drive_organize_by_date {
        cfg.drive_organize_by_date = org;
    }

    if let Some(album_name) = patch.photos_album_name {
        let cleaned = album_name.trim().to_string();
        if cleaned != cfg.photos_album_name {
            cfg.photos_album_name = cleaned;
            cfg.photos_album_id = None;
        }
    }

    save_config_file(data_dir, &cfg)?;
    Ok(load_public_config(data_dir))
}

/// Import Google Cloud Console Desktop OAuth `client_secret_*.json` directly from disk.
pub fn import_google_oauth_json(
    data_dir: &Path,
    json_path: &Path,
) -> Result<CloudBackupConfig, String> {
    let raw = fs::read_to_string(json_path)
        .map_err(|e| format!("Could not read credentials file: {}", e))?;
    let v: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON file: {}", e))?;

    let node = v
        .get("installed")
        .or_else(|| v.get("web"))
        .unwrap_or(&v);

    let client_id = node
        .get("client_id")
        .and_then(|s| s.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Could not find 'client_id' in that JSON file. Please export a Desktop App OAuth client JSON from Google Cloud Console."
                .to_string()
        })?
        .to_string();

    let client_secret = node
        .get("client_secret")
        .and_then(|s| s.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let mut cfg = load_config_file(data_dir);
    let mut secrets = load_secrets(data_dir);
    cfg.google_client_id = client_id;
    if !client_secret.is_empty() {
        secrets.google_client_secret = client_secret;
    }
    save_config_file(data_dir, &cfg)?;
    save_secrets(data_dir, &secrets)?;
    Ok(load_public_config(data_dir))
}

pub fn disconnect_provider(data_dir: &Path, provider: &str) -> Result<CloudBackupConfig, String> {
    let mut cfg = load_config_file(data_dir);
    let mut secrets = load_secrets(data_dir);

    match provider {
        "google_drive" => {
            secrets.google_drive = None;
            cfg.drive_folder_id = None;
            if cfg.drive_mode == "desktop_folder" {
                cfg.drive_local_sync_dir = None;
            }
            if cfg.active_provider.as_deref() == Some("google_drive") {
                cfg.active_provider = if is_photos_ready(&secrets) {
                    Some("google_photos".to_string())
                } else {
                    None
                };
            }
        }
        "google_photos" => {
            secrets.google_photos = None;
            cfg.photos_album_id = None;
            if cfg.active_provider.as_deref() == Some("google_photos") {
                cfg.active_provider = if is_drive_ready(&cfg, &secrets) {
                    Some("google_drive".to_string())
                } else {
                    None
                };
            }
        }
        _ => return Err(format!("Unknown backup provider: {}", provider)),
    }

    save_secrets(data_dir, &secrets)?;
    save_config_file(data_dir, &cfg)?;
    Ok(load_public_config(data_dir))
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))
}

fn encode_form_body(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn parse_query_params(raw_query: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for pair in raw_query.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            let dk = urlencoding::decode(k)
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| k.to_string());
            let dv = urlencoding::decode(&v.replace('+', " "))
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| v.to_string());
            out.insert(dk, dv);
        }
    }
    out
}

fn write_oauth_html_response(stream: &mut std::net::TcpStream, ok: bool, title: &str, body_msg: &str) {
    let accent = if ok { "#10b981" } else { "#ef4444" };
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{}</title>\
         <style>body{{font-family:-apple-system,Segoe UI,sans-serif;background:#18181b;color:#f4f4f5;\
         display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}}\
         .card{{background:#202024;border:1px solid #32323b;border-radius:16px;padding:32px 36px;\
         max-width:460px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.45);}}\
         h1{{margin:0 0 10px;font-size:20px;color:{};}}p{{margin:0;font-size:14px;color:#a1a1aa;line-height:1.5;}}\
         </style></head><body><div class=\"card\"><h1>{}</h1><p>{}</p></div></body></html>",
        title, accent, title, body_msg
    );
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

/// Interactive Desktop OAuth 2.0 PKCE loopback sign-in for Google Drive or Google Photos.
pub async fn start_google_oauth(
    data_dir: PathBuf,
    provider: String,
    cancel_flag: Arc<AtomicBool>,
) -> Result<CloudBackupConfig, String> {
    if provider != "google_drive" && provider != "google_photos" {
        return Err(format!("Unsupported provider: {}", provider));
    }

    let cfg = load_config_file(&data_dir);
    let secrets = load_secrets(&data_dir);
    let (client_id, client_secret, _) = resolve_google_oauth_credentials(&cfg, &secrets);
    if client_id.is_empty() {
        return Err(
            "Google OAuth Client ID is not configured. Add credentials in Settings first."
                .to_string(),
        );
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not open local sign-in callback port: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Could not configure callback listener: {}", e))?;

    let redirect_uri = format!("http://127.0.0.1:{}/callback", port);

    // PKCE code_verifier (86 URL-safe chars from 2 UUIDs) + S256 code_challenge
    let verifier_raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let code_verifier = URL_SAFE_NO_PAD.encode(verifier_raw.as_bytes());
    let challenge_hash = Sha256::digest(code_verifier.as_bytes());
    let code_challenge = URL_SAFE_NO_PAD.encode(challenge_hash);
    let state_token = Uuid::new_v4().simple().to_string();

    let scope = if provider == "google_drive" {
        DRIVE_SCOPE
    } else {
        PHOTOS_SCOPE
    };

    let auth_url = format!(
        "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256&state={}",
        GOOGLE_AUTH_URL,
        urlencoding::encode(&client_id),
        urlencoding::encode(&redirect_uri),
        urlencoding::encode(scope),
        urlencoding::encode(&code_challenge),
        urlencoding::encode(&state_token),
    );

    tauri_plugin_opener::open_url(&auth_url, None::<&str>)
        .map_err(|e| format!("Could not open system browser for Google sign-in: {}", e))?;

    // Wait for loopback OAuth callback on blocking thread (max 180s, cancellable)
    let expected_state = state_token.clone();
    let provider_label = if provider == "google_drive" {
        "Google Drive"
    } else {
        "Google Photos"
    }
    .to_string();

    let auth_code = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err("Google sign-in was cancelled.".to_string());
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buf = [0u8; 8192];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        continue;
                    }
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req_str.lines().next().unwrap_or("");
                    let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("");

                    if !path_and_query.starts_with("/callback") {
                        let not_found = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = stream.write_all(not_found.as_bytes());
                        continue;
                    }

                    let raw_query = path_and_query.split_once('?').map(|x| x.1).unwrap_or("");
                    let params = parse_query_params(raw_query);

                    if let Some(err) = params.get("error") {
                        let msg = format!("Google denied access: {}", err);
                        write_oauth_html_response(
                            &mut stream,
                            false,
                            "Sign-In Cancelled",
                            &format!("{} You can close this tab and return to Picasso Photo Manager.", msg),
                        );
                        return Err(msg);
                    }

                    if params.get("state").map(|s| s.as_str()) != Some(expected_state.as_str()) {
                        write_oauth_html_response(
                            &mut stream,
                            false,
                            "Verification Failed",
                            "OAuth state mismatch. Please close this tab and try connecting again.",
                        );
                        return Err("OAuth state verification failed.".to_string());
                    }

                    if let Some(code) = params.get("code").filter(|c| !c.is_empty()) {
                        write_oauth_html_response(
                            &mut stream,
                            true,
                            &format!("{} Connected!", provider_label),
                            "Authorization succeeded. You can close this browser tab and return to Picasso Photo Manager.",
                        );
                        return Ok(code.clone());
                    }

                    write_oauth_html_response(
                        &mut stream,
                        false,
                        "Authorization Failed",
                        "No authorization code was received from Google. Please try again.",
                    );
                    return Err("No authorization code received from Google.".to_string());
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(format!("Callback listener error: {}", e)),
            }
        }
        Err("Timed out waiting for Google sign-in in browser (3 minutes).".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    // Exchange authorization code + PKCE verifier for access_token & refresh_token
    let client = build_http_client()?;
    let mut form_pairs: Vec<(&str, &str)> = vec![
        ("code", &auth_code),
        ("client_id", &client_id),
        ("redirect_uri", &redirect_uri),
        ("grant_type", "authorization_code"),
        ("code_verifier", &code_verifier),
    ];
    if !client_secret.is_empty() {
        form_pairs.push(("client_secret", &client_secret));
    }

    let token_resp = client
        .post(GOOGLE_TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(encode_form_body(&form_pairs))
        .send()
        .await
        .map_err(|e| format!("Failed to reach Google OAuth server: {}", e))?;

    let token_status = token_resp.status();
    let token_text = token_resp.text().await.unwrap_or_default();
    if !token_status.is_success() {
        return Err(format!(
            "Google token exchange failed ({}): {}",
            token_status,
            extract_google_error(&token_text)
        ));
    }

    let token_json: serde_json::Value = serde_json::from_str(&token_text)
        .map_err(|e| format!("Invalid token response from Google: {}", e))?;

    let access_token = token_json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Google token response did not include an access_token.".to_string())?
        .to_string();
    let refresh_token = token_json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let expires_in = token_json
        .get("expires_in")
        .and_then(|v| v.as_i64())
        .unwrap_or(3600);
    let expires_at_epoch = Utc::now().timestamp() + expires_in;

    // Fetch user's email address for clear account status display
    let account_email = fetch_google_account_email(&client, &access_token).await;

    let mut cfg = load_config_file(&data_dir);
    let mut secrets = load_secrets(&data_dir);

    let prev_refresh = if provider == "google_drive" {
        secrets
            .google_drive
            .as_ref()
            .and_then(|t| t.refresh_token.clone())
    } else {
        secrets
            .google_photos
            .as_ref()
            .and_then(|t| t.refresh_token.clone())
    };

    let stored = StoredOAuthTokens {
        access_token,
        refresh_token: refresh_token.or(prev_refresh),
        expires_at_epoch,
        account_email,
    };

    if provider == "google_drive" {
        secrets.google_drive = Some(stored);
        cfg.drive_mode = "oauth_api".to_string();
        cfg.drive_folder_id = None;
    } else {
        secrets.google_photos = Some(stored);
        cfg.photos_album_id = None;
    }

    if cfg.active_provider.is_none() {
        cfg.active_provider = Some(provider);
    }

    save_secrets(&data_dir, &secrets)?;
    save_config_file(&data_dir, &cfg)?;
    Ok(load_public_config(&data_dir))
}

fn extract_google_error(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
        if let Some(desc) = v.get("error_description").and_then(|x| x.as_str()) {
            return desc.to_string();
        }
        if let Some(msg) = v
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
        {
            return msg.to_string();
        }
        if let Some(err) = v.get("error").and_then(|x| x.as_str()) {
            return err.to_string();
        }
    }
    raw.chars().take(240).collect()
}

async fn fetch_google_account_email(client: &reqwest::Client, access_token: &str) -> Option<String> {
    let resp = client
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().await.ok()?;
    val.get("email")
        .and_then(|e| e.as_str())
        .map(|s| s.to_string())
}

async fn ensure_valid_access_token(
    data_dir: &Path,
    client: &reqwest::Client,
    provider: &str,
) -> Result<String, String> {
    let cfg = load_config_file(data_dir);
    let mut secrets = load_secrets(data_dir);

    let tokens = match provider {
        "google_drive" => secrets.google_drive.clone(),
        "google_photos" => secrets.google_photos.clone(),
        _ => None,
    }
    .ok_or_else(|| {
        format!(
            "{} is not connected yet. Connect it in Settings first.",
            provider_display_name(provider)
        )
    })?;

    let now = Utc::now().timestamp();
    if !tokens.access_token.is_empty() && tokens.expires_at_epoch > now + 120 {
        return Ok(tokens.access_token);
    }

    let refresh_token = tokens.refresh_token.clone().ok_or_else(|| {
        format!(
            "{} session expired. Please reconnect in Settings.",
            provider_display_name(provider)
        )
    })?;

    let (client_id, client_secret, _) = resolve_google_oauth_credentials(&cfg, &secrets);
    if client_id.is_empty() {
        return Err("Google OAuth Client ID is missing in Settings.".to_string());
    }

    let mut form_pairs: Vec<(&str, &str)> = vec![
        ("client_id", &client_id),
        ("refresh_token", &refresh_token),
        ("grant_type", "refresh_token"),
    ];
    if !client_secret.is_empty() {
        form_pairs.push(("client_secret", &client_secret));
    }

    let resp = client
        .post(GOOGLE_TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(encode_form_body(&form_pairs))
        .send()
        .await
        .map_err(|e| format!("Failed to refresh Google access token: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Google token refresh failed ({}). Please reconnect {} in Settings. ({})",
            status,
            provider_display_name(provider),
            extract_google_error(&text)
        ));
    }

    let v: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("Invalid refresh response from Google: {}", e))?;
    let new_access = v
        .get("access_token")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "Google refresh response missing access_token.".to_string())?
        .to_string();
    let expires_in = v.get("expires_in").and_then(|x| x.as_i64()).unwrap_or(3600);

    let updated = StoredOAuthTokens {
        access_token: new_access.clone(),
        refresh_token: Some(refresh_token),
        expires_at_epoch: Utc::now().timestamp() + expires_in,
        account_email: tokens.account_email,
    };

    if provider == "google_drive" {
        secrets.google_drive = Some(updated);
    } else {
        secrets.google_photos = Some(updated);
    }
    let _ = save_secrets(data_dir, &secrets);
    Ok(new_access)
}

pub fn provider_display_name(provider: &str) -> &'static str {
    match provider {
        "google_drive" => "Google Drive",
        "google_photos" => "Google Photos",
        _ => "Cloud Backup",
    }
}

fn format_bytes_human(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < UNITS.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if idx == 0 {
        format!("{} B", bytes)
    } else {
        format!("{:.1} {}", val, UNITS[idx])
    }
}

/// Test connectivity for Google Drive (API or Desktop Sync Folder) or Google Photos.
pub async fn test_connection(data_dir: &Path, provider: &str) -> Result<BackupTestResult, String> {
    let cfg = load_config_file(data_dir);

    if provider == "google_drive" && cfg.drive_mode == "desktop_folder" {
        let dir = cfg
            .drive_local_sync_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Select your Google Drive synced folder first.".to_string())?;
        let p = Path::new(dir);
        if !p.exists() || !p.is_dir() {
            return Ok(BackupTestResult {
                ok: false,
                provider: provider.to_string(),
                message: format!("Folder not found: {}", dir),
                account_email: None,
                storage_summary: None,
            });
        }
        let probe = p.join(".picasso_backup_probe");
        return match fs::write(&probe, b"ok") {
            Ok(()) => {
                let _ = fs::remove_file(&probe);
                Ok(BackupTestResult {
                    ok: true,
                    provider: provider.to_string(),
                    message: format!("Google Drive folder is reachable and writable ({})", dir),
                    account_email: None,
                    storage_summary: Some(dir.to_string()),
                })
            }
            Err(e) => Ok(BackupTestResult {
                ok: false,
                provider: provider.to_string(),
                message: format!("Folder is not writable: {}", e),
                account_email: None,
                storage_summary: None,
            }),
        };
    }

    let client = build_http_client()?;
    let token = ensure_valid_access_token(data_dir, &client, provider).await?;

    if provider == "google_drive" {
        let resp = client
            .get(DRIVE_ABOUT_URL)
            .query(&[("fields", "user(emailAddress,displayName),storageQuota(limit,usage)")])
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| format!("Could not reach Google Drive: {}", e))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Ok(BackupTestResult {
                ok: false,
                provider: provider.to_string(),
                message: format!("Google Drive check failed ({}): {}", status, extract_google_error(&text)),
                account_email: None,
                storage_summary: None,
            });
        }
        let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        let email = v
            .get("user")
            .and_then(|u| u.get("emailAddress"))
            .and_then(|e| e.as_str())
            .map(|s| s.to_string());
        let usage = v
            .get("storageQuota")
            .and_then(|q| q.get("usage"))
            .and_then(|x| x.as_str())
            .and_then(|s| s.parse::<u64>().ok());
        let limit = v
            .get("storageQuota")
            .and_then(|q| q.get("limit"))
            .and_then(|x| x.as_str())
            .and_then(|s| s.parse::<u64>().ok());
        let quota_str = match (usage, limit) {
            (Some(u), Some(l)) if l > 0 => {
                Some(format!("{} / {} used", format_bytes_human(u), format_bytes_human(l)))
            }
            (Some(u), _) => Some(format!("{} used", format_bytes_human(u))),
            _ => None,
        };
        Ok(BackupTestResult {
            ok: true,
            provider: provider.to_string(),
            message: format!(
                "Google Drive connected{}",
                email.as_deref().map(|e| format!(" ({})", e)).unwrap_or_default()
            ),
            account_email: email,
            storage_summary: quota_str,
        })
    } else {
        let email = fetch_google_account_email(&client, &token).await;
        Ok(BackupTestResult {
            ok: true,
            provider: provider.to_string(),
            message: format!(
                "Google Photos connected{}",
                email.as_deref().map(|e| format!(" ({})", e)).unwrap_or_default()
            ),
            account_email: email,
            storage_summary: if cfg.photos_album_name.trim().is_empty() {
                Some("Uploads to main Google Photos Library".to_string())
            } else {
                Some(format!("Target album: {}", cfg.photos_album_name.trim()))
            },
        })
    }
}

fn escape_drive_query_literal(input: &str) -> String {
    input.replace('\\', "\\\\").replace('\'', "\\'")
}

async fn find_or_create_drive_folder(
    client: &reqwest::Client,
    token: &str,
    name: &str,
    parent_id: Option<&str>,
) -> Result<String, String> {
    let parent_clause = match parent_id {
        Some(pid) => format!(" and '{}' in parents", escape_drive_query_literal(pid)),
        None => " and 'root' in parents".to_string(),
    };
    let q = format!(
        "name = '{}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false{}",
        escape_drive_query_literal(name),
        parent_clause
    );

    let list_resp = client
        .get(DRIVE_FILES_URL)
        .bearer_auth(token)
        .query(&[
            ("q", q.as_str()),
            ("fields", "files(id,name)"),
            ("spaces", "drive"),
            ("pageSize", "1"),
        ])
        .send()
        .await
        .map_err(|e| format!("Google Drive folder lookup failed: {}", e))?;

    if list_resp.status().is_success() {
        if let Ok(v) = list_resp.json::<serde_json::Value>().await {
            if let Some(id) = v
                .get("files")
                .and_then(|f| f.as_array())
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("id"))
                .and_then(|id| id.as_str())
            {
                return Ok(id.to_string());
            }
        }
    }

    let mut metadata = serde_json::json!({
        "name": name,
        "mimeType": "application/vnd.google-apps.folder"
    });
    if let Some(pid) = parent_id {
        metadata["parents"] = serde_json::json!([pid]);
    }

    let create_resp = client
        .post(DRIVE_FILES_URL)
        .bearer_auth(token)
        .query(&[("fields", "id")])
        .json(&metadata)
        .send()
        .await
        .map_err(|e| format!("Could not create Google Drive folder '{}': {}", name, e))?;

    let status = create_resp.status();
    let text = create_resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Failed to create Google Drive folder '{}' ({}): {}",
            name,
            status,
            extract_google_error(&text)
        ));
    }

    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid Drive response: {}", e))?;
    v.get("id")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google Drive did not return folder ID.".to_string())
}

async fn upload_file_to_google_drive_api(
    data_dir: &Path,
    client: &reqwest::Client,
    token: &str,
    cfg: &mut StoredBackupConfigFile,
    folder_cache: &mut HashMap<String, String>,
    file_path: &Path,
    file_name: &str,
    mime_type: &str,
    effective_date: &str,
) -> Result<(String, Option<String>, String), String> {
    let root_name = if cfg.drive_folder_name.trim().is_empty() {
        "PicassoPhoto Backup"
    } else {
        cfg.drive_folder_name.trim()
    };

    let root_folder_id = if let Some(ref existing_id) = cfg.drive_folder_id {
        existing_id.clone()
    } else {
        let resolved = find_or_create_drive_folder(client, token, root_name, None).await?;
        cfg.drive_folder_id = Some(resolved.clone());
        let _ = save_config_file(data_dir, cfg);
        resolved
    };

    let mut target_parent_id = root_folder_id.clone();
    let mut remote_location = root_name.to_string();

    if cfg.drive_organize_by_date && effective_date.len() >= 7 {
        let year = &effective_date[0..4];
        let month = &effective_date[5..7];
        let year_key = format!("y:{}", year);
        let year_id = if let Some(id) = folder_cache.get(&year_key) {
            id.clone()
        } else {
            let id = find_or_create_drive_folder(client, token, year, Some(&root_folder_id)).await?;
            folder_cache.insert(year_key, id.clone());
            id
        };
        let month_key = format!("m:{}/{}", year, month);
        let month_id = if let Some(id) = folder_cache.get(&month_key) {
            id.clone()
        } else {
            let id = find_or_create_drive_folder(client, token, month, Some(&year_id)).await?;
            folder_cache.insert(month_key, id.clone());
            id
        };
        target_parent_id = month_id;
        remote_location = format!("{}/{}/{}", root_name, year, month);
    }

    let meta = fs::metadata(file_path)
        .map_err(|e| format!("Could not read local file '{}': {}", file_name, e))?;
    let total_size = meta.len();

    // Initiate Google Drive Resumable Upload session (works cleanly for both JPEGs and large RAW/4K video files)
    let start_res = initiate_drive_resumable_session(
        client,
        token,
        file_name,
        mime_type,
        total_size,
        &target_parent_id,
    )
    .await;

    let session_uri = match start_res {
        Ok(uri) => uri,
        Err((404, _)) => {
            // Cached folder was deleted on Google Drive -> re-create root folder and retry once!
            cfg.drive_folder_id = None;
            folder_cache.clear();
            let recreated_root = find_or_create_drive_folder(client, token, root_name, None).await?;
            cfg.drive_folder_id = Some(recreated_root.clone());
            let _ = save_config_file(data_dir, cfg);
            initiate_drive_resumable_session(
                client,
                token,
                file_name,
                mime_type,
                total_size,
                &recreated_root,
            )
            .await
            .map_err(|(_, msg)| msg)?
        }
        Err((_, msg)) => return Err(msg),
    };

    // Upload file bytes in 8 MB chunks (multiple of Google Drive's 256 KiB chunk requirement)
    const CHUNK_SIZE: usize = 8 * 1024 * 1024;
    let mut file = File::open(file_path)
        .map_err(|e| format!("Could not open '{}': {}", file_name, e))?;

    let final_body = if total_size == 0 || total_size <= CHUNK_SIZE as u64 {
        let mut bytes = Vec::with_capacity(total_size as usize);
        file.read_to_end(&mut bytes)
            .map_err(|e| format!("Could not read '{}': {}", file_name, e))?;
        let put_resp = client
            .put(&session_uri)
            .header("Content-Type", mime_type)
            .header("Content-Length", bytes.len().to_string())
            .body(bytes)
            .send()
            .await
            .map_err(|e| format!("Upload failed for '{}': {}", file_name, e))?;
        let status = put_resp.status();
        let text = put_resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!(
                "Google Drive upload failed ({}): {}",
                status,
                extract_google_error(&text)
            ));
        }
        text
    } else {
        let mut offset: u64 = 0;
        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut completed_text = String::new();

        while offset < total_size {
            let mut filled = 0usize;
            while filled < CHUNK_SIZE {
                let n = file
                    .read(&mut buf[filled..])
                    .map_err(|e| format!("Read error on '{}': {}", file_name, e))?;
                if n == 0 {
                    break;
                }
                filled += n;
            }
            if filled == 0 {
                break;
            }

            let start = offset;
            let end = offset + (filled as u64) - 1;
            let chunk_bytes = buf[..filled].to_vec();

            let put_resp = client
                .put(&session_uri)
                .header("Content-Type", mime_type)
                .header("Content-Length", filled.to_string())
                .header(
                    "Content-Range",
                    format!("bytes {}-{}/{}", start, end, total_size),
                )
                .body(chunk_bytes)
                .send()
                .await
                .map_err(|e| format!("Chunk upload failed for '{}': {}", file_name, e))?;

            let status_code = put_resp.status().as_u16();
            let text = put_resp.text().await.unwrap_or_default();
            if status_code == 308 {
                offset = end + 1;
                continue;
            }
            if status_code == 200 || status_code == 201 {
                completed_text = text;
                break;
            }
            return Err(format!(
                "Google Drive upload failed ({}): {}",
                status_code,
                extract_google_error(&text)
            ));
        }
        completed_text
    };

    let v: serde_json::Value = serde_json::from_str(&final_body).unwrap_or_default();
    let remote_id = v
        .get("id")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let remote_url = v
        .get("webViewLink")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            if remote_id.is_empty() {
                None
            } else {
                Some(format!("https://drive.google.com/file/d/{}/view", remote_id))
            }
        });

    Ok((remote_id, remote_url, remote_location))
}

async fn initiate_drive_resumable_session(
    client: &reqwest::Client,
    token: &str,
    file_name: &str,
    mime_type: &str,
    total_size: u64,
    parent_id: &str,
) -> Result<String, (u16, String)> {
    let metadata = serde_json::json!({
        "name": file_name,
        "parents": [parent_id]
    });

    let resp = client
        .post(DRIVE_UPLOAD_URL)
        .bearer_auth(token)
        .query(&[("uploadType", "resumable"), ("fields", "id,name,webViewLink")])
        .header("X-Upload-Content-Type", mime_type)
        .header("X-Upload-Content-Length", total_size.to_string())
        .json(&metadata)
        .send()
        .await
        .map_err(|e| (0u16, format!("Could not connect to Google Drive: {}", e)))?;

    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        let text = resp.text().await.unwrap_or_default();
        return Err((
            code,
            format!(
                "Google Drive upload init failed ({}): {}",
                status,
                extract_google_error(&text)
            ),
        ));
    }

    resp.headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .ok_or_else(|| (0u16, "Google Drive did not return an upload session URL.".to_string()))
}

fn backup_file_to_drive_desktop_folder(
    cfg: &StoredBackupConfigFile,
    file_path: &Path,
    file_name: &str,
    effective_date: &str,
) -> Result<(String, Option<String>, String), String> {
    let base_dir = cfg
        .drive_local_sync_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Google Drive desktop folder is not configured in Settings.".to_string())?;

    let mut target_dir = PathBuf::from(base_dir);
    if !target_dir.exists() {
        return Err(format!(
            "Google Drive sync folder does not exist: {}",
            base_dir
        ));
    }

    if cfg.drive_organize_by_date && effective_date.len() >= 7 {
        target_dir = target_dir
            .join(&effective_date[0..4])
            .join(&effective_date[5..7]);
    }
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Could not create backup folder: {}", e))?;

    let src_meta = fs::metadata(file_path)
        .map_err(|e| format!("Could not access '{}': {}", file_name, e))?;
    let src_size = src_meta.len();
    let src_mtime = src_meta.modified().ok();

    let mut dest_file = target_dir.join(file_name);
    let mut skip_copy = false;
    if dest_file.exists() {
        if let Ok(dst_meta) = fs::metadata(&dest_file) {
            if dst_meta.len() == src_size {
                let same = match (
                    media::compute_fast_fingerprint(file_path),
                    media::compute_fast_fingerprint(&dest_file),
                ) {
                    (Ok(a), Ok(b)) => a == b,
                    _ => false,
                };
                if same {
                    skip_copy = true;
                }
            }
        }
        if !skip_copy {
            let stem = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("photo");
            let ext = file_path.extension().and_then(|e| e.to_str()).unwrap_or("");
            let unique = if ext.is_empty() {
                format!("{}_{}", stem, &Uuid::new_v4().to_string()[..6])
            } else {
                format!("{}_{}.{}", stem, &Uuid::new_v4().to_string()[..6], ext)
            };
            dest_file = target_dir.join(unique);
        }
    }

    if !skip_copy {
        fs::copy(file_path, &dest_file)
            .map_err(|e| format!("Failed copying '{}' to Google Drive folder: {}", file_name, e))?;
        if let Some(mt) = src_mtime {
            if let Ok(f) = fs::OpenOptions::new().write(true).open(&dest_file) {
                let _ = f.set_modified(mt);
            }
        }
    }

    let dest_str = dest_file.to_string_lossy().to_string();
    Ok((
        dest_str.clone(),
        Some(dest_str.clone()),
        target_dir.to_string_lossy().to_string(),
    ))
}

async fn ensure_google_photos_album(
    data_dir: &Path,
    client: &reqwest::Client,
    token: &str,
    cfg: &mut StoredBackupConfigFile,
) -> Result<Option<String>, String> {
    let album_name = cfg.photos_album_name.trim().to_string();
    if album_name.is_empty() {
        return Ok(None);
    }
    if let Some(ref existing_id) = cfg.photos_album_id {
        if !existing_id.is_empty() {
            return Ok(Some(existing_id.clone()));
        }
    }

    let resp = client
        .post(PHOTOS_ALBUMS_URL)
        .bearer_auth(token)
        .json(&serde_json::json!({
            "album": { "title": album_name }
        }))
        .send()
        .await
        .map_err(|e| format!("Could not create Google Photos album: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "Failed to create Google Photos album '{}' ({}): {}",
            album_name,
            status,
            extract_google_error(&text)
        ));
    }
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid Google Photos album response: {}", e))?;
    let id = v
        .get("id")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google Photos did not return an album ID.".to_string())?;

    cfg.photos_album_id = Some(id.clone());
    let _ = save_config_file(data_dir, cfg);
    Ok(Some(id))
}

async fn upload_file_to_google_photos(
    data_dir: &Path,
    client: &reqwest::Client,
    token: &str,
    cfg: &mut StoredBackupConfigFile,
    file_path: &Path,
    file_name: &str,
    mime_type: &str,
) -> Result<(String, Option<String>, String), String> {
    let bytes = fs::read(file_path)
        .map_err(|e| format!("Could not read local file '{}': {}", file_name, e))?;

    // Step 1: Upload raw media bytes to Google Photos to obtain an uploadToken
    let upload_resp = client
        .post(PHOTOS_UPLOADS_URL)
        .bearer_auth(token)
        .header("Content-Type", "application/octet-stream")
        .header("X-Goog-Upload-Content-Type", mime_type)
        .header("X-Goog-Upload-Protocol", "raw")
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("Google Photos byte upload failed for '{}': {}", file_name, e))?;

    let upload_status = upload_resp.status();
    let upload_token = upload_resp.text().await.unwrap_or_default();
    if !upload_status.is_success() || upload_token.trim().is_empty() {
        return Err(format!(
            "Google Photos upload failed ({}): {}",
            upload_status,
            extract_google_error(&upload_token)
        ));
    }

    // Step 2: Create the media item inside the configured album (or main library)
    let album_id = ensure_google_photos_album(data_dir, client, token, cfg).await?;
    let batch_res = batch_create_google_photos_item(
        client,
        token,
        album_id.as_deref(),
        file_name,
        upload_token.trim(),
    )
    .await;

    let (remote_id, product_url) = match batch_res {
        Ok(pair) => pair,
        Err((true, _)) if album_id.is_some() => {
            // Album may have been deleted in Google Photos -> recreate album and retry once
            cfg.photos_album_id = None;
            let new_album_id = ensure_google_photos_album(data_dir, client, token, cfg).await?;
            batch_create_google_photos_item(
                client,
                token,
                new_album_id.as_deref(),
                file_name,
                upload_token.trim(),
            )
            .await
            .map_err(|(_, msg)| msg)?
        }
        Err((_, msg)) => return Err(msg),
    };

    let loc = if cfg.photos_album_name.trim().is_empty() {
        "Google Photos Library".to_string()
    } else {
        format!("Google Photos / {}", cfg.photos_album_name.trim())
    };
    Ok((remote_id, product_url, loc))
}

async fn batch_create_google_photos_item(
    client: &reqwest::Client,
    token: &str,
    album_id: Option<&str>,
    file_name: &str,
    upload_token: &str,
) -> Result<(String, Option<String>), (bool, String)> {
    let mut payload = serde_json::json!({
        "newMediaItems": [
            {
                "description": "Backed up via Picasso Photo Manager",
                "simpleMediaItem": {
                    "fileName": file_name,
                    "uploadToken": upload_token
                }
            }
        ]
    });
    if let Some(aid) = album_id {
        payload["albumId"] = serde_json::json!(aid);
    }

    let resp = client
        .post(PHOTOS_BATCH_CREATE_URL)
        .bearer_auth(token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| (false, format!("Google Photos media creation failed: {}", e)))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let maybe_album_err = status.as_u16() == 400 || status.as_u16() == 404;
        return Err((
            maybe_album_err,
            format!(
                "Google Photos save failed ({}): {}",
                status,
                extract_google_error(&text)
            ),
        ));
    }

    let v: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| (false, format!("Invalid Google Photos response: {}", e)))?;
    let first = v
        .get("newMediaItemResults")
        .and_then(|r| r.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| (false, "Google Photos returned no upload result.".to_string()))?;

    let code = first
        .get("status")
        .and_then(|s| s.get("code"))
        .and_then(|c| c.as_i64())
        .unwrap_or(0);
    if code != 0 {
        let msg = first
            .get("status")
            .and_then(|s| s.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("Unknown Google Photos error");
        return Err((false, format!("Google Photos rejected '{}': {}", file_name, msg)));
    }

    let media_item = first.get("mediaItem");
    let remote_id = media_item
        .and_then(|m| m.get("id"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let product_url = media_item
        .and_then(|m| m.get("productUrl"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());

    Ok((remote_id, product_url))
}

/// Back up one or more catalog assets to the preset (or explicitly requested) online destination.
pub async fn backup_assets<F>(
    db: Arc<Database>,
    asset_ids: Vec<String>,
    provider_override: Option<String>,
    on_progress: F,
) -> Result<BackupAssetsResult, String>
where
    F: Fn(BackupProgressEvent) + Send + Sync,
{
    if asset_ids.is_empty() {
        return Err("No images selected for backup.".to_string());
    }

    let data_dir = db.data_dir.clone();
    let mut cfg = load_config_file(&data_dir);
    let secrets = load_secrets(&data_dir);

    let provider = provider_override
        .filter(|p| p == "google_drive" || p == "google_photos")
        .or_else(|| cfg.active_provider.clone())
        .or_else(|| {
            if is_drive_ready(&cfg, &secrets) {
                Some("google_drive".to_string())
            } else if is_photos_ready(&secrets) {
                Some("google_photos".to_string())
            } else {
                None
            }
        })
        .ok_or_else(|| {
            "No backup destination configured yet. Open Settings to set up Google Drive or Google Photos."
                .to_string()
        })?;

    let use_local_drive_folder = provider == "google_drive" && cfg.drive_mode == "desktop_folder";
    if use_local_drive_folder {
        if !is_drive_ready(&cfg, &secrets) {
            return Err(
                "Google Drive synced folder is not configured or not found. Open Settings to select your Google Drive folder."
                    .to_string(),
            );
        }
    } else if provider == "google_drive" && !is_drive_ready(&cfg, &secrets) {
        return Err("Google Drive is not connected yet. Open Settings to sign in.".to_string());
    } else if provider == "google_photos" && !is_photos_ready(&secrets) {
        return Err("Google Photos is not connected yet. Open Settings to sign in.".to_string());
    }

    let client = if !use_local_drive_folder {
        Some(build_http_client()?)
    } else {
        None
    };

    let total = asset_ids.len();
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    let mut drive_folder_cache: HashMap<String, String> = HashMap::new();

    for (idx, asset_id) in asset_ids.iter().enumerate() {
        let row: Result<(String, String, String, String), String> = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT file_path, file_name, mime_type, COALESCE(effective_date_override, effective_date)
                 FROM assets WHERE id = ?1",
                params![asset_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| format!("Asset not found in library: {}", e))
        };

        let (file_path_str, file_name, mime_type, effective_date) = match row {
            Ok(v) => v,
            Err(err) => {
                failed.push(BackupAssetItemResult {
                    asset_id: asset_id.clone(),
                    file_name: asset_id.clone(),
                    success: false,
                    provider: provider.clone(),
                    remote_id: None,
                    remote_url: None,
                    remote_location: None,
                    backed_up_at: None,
                    error: Some(err),
                });
                continue;
            }
        };

        on_progress(BackupProgressEvent {
            completed: idx,
            total,
            current_file: file_name.clone(),
            provider: provider.clone(),
            done: false,
        });

        let file_path = Path::new(&file_path_str);
        if !file_path.exists() {
            failed.push(BackupAssetItemResult {
                asset_id: asset_id.clone(),
                file_name,
                success: false,
                provider: provider.clone(),
                remote_id: None,
                remote_url: None,
                remote_location: None,
                backed_up_at: None,
                error: Some(format!("Original file is offline or missing: {}", file_path_str)),
            });
            continue;
        }

        let upload_res = if use_local_drive_folder {
            backup_file_to_drive_desktop_folder(&cfg, file_path, &file_name, &effective_date)
        } else {
            let http = client.as_ref().unwrap();
            match ensure_valid_access_token(&data_dir, http, &provider).await {
                Ok(token) => {
                    if provider == "google_drive" {
                        upload_file_to_google_drive_api(
                            &data_dir,
                            http,
                            &token,
                            &mut cfg,
                            &mut drive_folder_cache,
                            file_path,
                            &file_name,
                            &mime_type,
                            &effective_date,
                        )
                        .await
                    } else {
                        upload_file_to_google_photos(
                            &data_dir,
                            http,
                            &token,
                            &mut cfg,
                            file_path,
                            &file_name,
                            &mime_type,
                        )
                        .await
                    }
                }
                Err(e) => Err(e),
            }
        };

        match upload_res {
            Ok((remote_id, remote_url, remote_location)) => {
                let backed_up_at = Utc::now().to_rfc3339();
                let _ = db.record_asset_backup(
                    asset_id,
                    &provider,
                    if remote_id.is_empty() {
                        None
                    } else {
                        Some(remote_id.as_str())
                    },
                    remote_url.as_deref(),
                    Some(remote_location.as_str()),
                    &backed_up_at,
                );
                succeeded.push(BackupAssetItemResult {
                    asset_id: asset_id.clone(),
                    file_name,
                    success: true,
                    provider: provider.clone(),
                    remote_id: if remote_id.is_empty() { None } else { Some(remote_id) },
                    remote_url,
                    remote_location: Some(remote_location),
                    backed_up_at: Some(backed_up_at),
                    error: None,
                });
            }
            Err(err) => {
                failed.push(BackupAssetItemResult {
                    asset_id: asset_id.clone(),
                    file_name,
                    success: false,
                    provider: provider.clone(),
                    remote_id: None,
                    remote_url: None,
                    remote_location: None,
                    backed_up_at: None,
                    error: Some(err),
                });
            }
        }
    }

    on_progress(BackupProgressEvent {
        completed: total,
        total,
        current_file: String::new(),
        provider: provider.clone(),
        done: true,
    });

    let backed_up_count = succeeded.len();
    let failed_count = failed.len();
    Ok(BackupAssetsResult {
        provider,
        succeeded,
        failed,
        total_requested: total,
        backed_up_count,
        failed_count,
    })
}
