use crate::models::{AssetEdit, AssetExif};
use chrono::{DateTime, NaiveDateTime, Utc};
use image::{imageops::FilterType, DynamicImage, GenericImageView, ImageFormat};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub const RAW_EXTENSIONS: &[&str] = &[
    "nef", "nrw", "cr2", "cr3", "arw", "sr2", "srf", "dng", "raf", "orf", "rw2", "pef", "rwl",
    "3fr", "srw", "iiq", "kdc", "mrw", "x3f",
];

pub const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "heic", "heif", "tif", "tiff", "bmp", "gif", "avif",
];

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mts", "m2ts", "mkv", "avi", "webm", "m4v"];

pub fn classify_media(path: &Path) -> Option<(&'static str, &'static str)> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if RAW_EXTENSIONS.contains(&ext.as_str()) {
        Some(("raw", "image/x-raw"))
    } else if ext == "jpg" || ext == "jpeg" {
        Some(("jpeg", "image/jpeg"))
    } else if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        let mime = match ext.as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            "heic" | "heif" => "image/heic",
            "tif" | "tiff" => "image/tiff",
            "avif" => "image/avif",
            _ => "image/jpeg",
        };
        Some(("image", mime))
    } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        let mime = match ext.as_str() {
            "mov" => "video/quicktime",
            "webm" => "video/webm",
            "mkv" => "video/x-matroska",
            _ => "video/mp4",
        };
        Some(("video", mime))
    } else {
        None
    }
}

/// Ultra-fast content fingerprint (<0.1ms even for 60MB RAW files): hashes file size + first 64KB + last 64KB.
pub fn compute_fast_fingerprint(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut hasher = Sha256::new();
    hasher.update(len.to_le_bytes());

    let mut buf = [0u8; 64 * 1024];
    let n1 = file.read(&mut buf).map_err(|e| e.to_string())?;
    hasher.update(&buf[..n1]);

    if len > (64 * 1024) {
        let seek_pos = len.saturating_sub(64 * 1024);
        if file.seek(SeekFrom::Start(seek_pos)).is_ok() {
            let n2 = file.read(&mut buf).map_err(|e| e.to_string())?;
            hasher.update(&buf[..n2]);
        }
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn compute_sha256(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Fast 64-bit difference hash (dHash) for near-duplicate detection (F9).
pub fn compute_dhash(img: &DynamicImage) -> String {
    let small = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash: u64 = 0;
    let mut bit = 0;
    for y in 0..8 {
        for x in 0..8 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    format!("{:016x}", hash)
}

/// Extract the largest embedded JPEG preview from a camera RAW file (F4 fallback).
/// Scans for JPEG SOI (`FF D8 FF`) .. EOI (`FF D9`) segments and picks the largest valid JPEG.
pub fn extract_embedded_jpeg_from_raw(path: &Path) -> Option<Vec<u8>> {
    let data = fs::read(path).ok()?;
    let mut best: Option<&[u8]> = None;
    let len = data.len();
    let mut i = 0;
    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
            // Find matching EOI after a reasonable minimum size (8 KB)
            let mut j = i + 3;
            while j + 1 < len {
                if data[j] == 0xFF && data[j + 1] == 0xD9 {
                    let candidate = &data[i..=j + 1];
                    if candidate.len() > 8 * 1024 {
                        if best.map(|b| candidate.len() > b.len()).unwrap_or(true) {
                            best = Some(candidate);
                        }
                    }
                    break;
                }
                j += 1;
            }
            i = j.saturating_add(2);
        } else {
            i += 1;
        }
    }
    best.map(|s| s.to_vec())
}

pub fn decode_image_with_raw_fallback(path: &Path, media_type: &str) -> Result<(DynamicImage, bool), String> {
    if media_type == "raw" {
        if let Some(jpeg_bytes) = extract_embedded_jpeg_from_raw(path) {
            if let Ok(img) = image::load_from_memory_with_format(&jpeg_bytes, ImageFormat::Jpeg) {
                return Ok((img, true));
            }
        }
        // Try generic decoder (e.g., TIFF-based DNG)
        let img = image::open(path).map_err(|e| format!("RAW decode failed: {}", e))?;
        Ok((img, false))
    } else {
        let img = image::open(path).map_err(|e| format!("Image decode failed: {}", e))?;
        Ok((img, false))
    }
}

pub fn parse_exif(path: &Path) -> (Option<AssetExif>, Option<String>, i32) {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return (None, None, 1),
    };
    let mut reader = BufReader::new(file);
    let exif = match exif::Reader::new().read_from_container(&mut reader) {
        Ok(e) => e,
        Err(_) => return (None, None, 1),
    };

    let get_str = |tag: exif::Tag| -> Option<String> {
        exif.get_field(tag, exif::In::PRIMARY)
            .map(|f| f.display_value().to_string().trim_matches('"').trim().to_string())
            .filter(|s| !s.is_empty())
    };

    let get_f64 = |tag: exif::Tag| -> Option<f64> {
        let field = exif.get_field(tag, exif::In::PRIMARY)?;
        if let exif::Value::Rational(ref v) = field.value {
            let r = v.first()?;
            if r.denom != 0 {
                return Some(r.num as f64 / r.denom as f64);
            }
        }
        None
    };

    let orientation = exif
        .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(1) as i32;

    let iso = exif
        .get_field(exif::Tag::PhotographicSensitivity, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .map(|v| v as i32);

    let captured_at = get_str(exif::Tag::DateTimeOriginal)
        .or_else(|| get_str(exif::Tag::DateTimeDigitized))
        .or_else(|| get_str(exif::Tag::DateTime))
        .and_then(|raw| normalize_exif_timestamp(&raw));

    let gps_lat = parse_gps_coord(&exif, exif::Tag::GPSLatitude, exif::Tag::GPSLatitudeRef);
    let gps_lon = parse_gps_coord(&exif, exif::Tag::GPSLongitude, exif::Tag::GPSLongitudeRef);

    let info = AssetExif {
        camera_make: get_str(exif::Tag::Make),
        camera_model: get_str(exif::Tag::Model),
        lens_model: get_str(exif::Tag::LensModel),
        focal_length_mm: get_f64(exif::Tag::FocalLength),
        aperture_f: get_f64(exif::Tag::FNumber),
        shutter_speed: get_str(exif::Tag::ExposureTime),
        iso,
        gps_lat,
        gps_lon,
        color_space: get_str(exif::Tag::ColorSpace),
        icc_profile_name: None,
    };

    (Some(info), captured_at, orientation)
}

fn parse_gps_coord(exif: &exif::Exif, coord_tag: exif::Tag, ref_tag: exif::Tag) -> Option<f64> {
    let field = exif.get_field(coord_tag, exif::In::PRIMARY)?;
    let vals = match field.value {
        exif::Value::Rational(ref v) if v.len() >= 3 => v,
        _ => return None,
    };
    let d = vals[0].num as f64 / vals[0].denom.max(1) as f64;
    let m = vals[1].num as f64 / vals[1].denom.max(1) as f64;
    let s = vals[2].num as f64 / vals[2].denom.max(1) as f64;
    let mut dec = d + m / 60.0 + s / 3600.0;
    if let Some(r) = exif.get_field(ref_tag, exif::In::PRIMARY) {
        let sref = r.display_value().to_string();
        if sref.contains('S') || sref.contains('W') {
            dec = -dec;
        }
    }
    Some(dec)
}

pub fn normalize_exif_timestamp(raw: &str) -> Option<String> {
    // EXIF format: "YYYY:MM:DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS"
    let cleaned = raw.trim().replace('/', ":");
    let dt = NaiveDateTime::parse_from_str(&cleaned, "%Y:%m:%d %H:%M:%S")
        .or_else(|_| NaiveDateTime::parse_from_str(&cleaned, "%Y-%m-%d %H:%M:%S"))
        .ok()?;
    Some(DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc).to_rfc3339())
}

pub fn apply_orientation(img: DynamicImage, orientation: i32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

pub fn apply_non_destructive_edits(mut img: DynamicImage, edit: &AssetEdit) -> DynamicImage {
    match edit.rotate_deg.rem_euclid(360) {
        90 => img = img.rotate90(),
        180 => img = img.rotate180(),
        270 => img = img.rotate270(),
        _ => {}
    }
    if edit.flip_h {
        img = img.fliph();
    }
    if edit.flip_v {
        img = img.flipv();
    }
    if let (Some(cx), Some(cy), Some(cw), Some(ch)) = (edit.crop_x, edit.crop_y, edit.crop_w, edit.crop_h) {
        let (w, h) = img.dimensions();
        let x = ((cx.clamp(0.0, 1.0)) * w as f64) as u32;
        let y = ((cy.clamp(0.0, 1.0)) * h as f64) as u32;
        let rw = ((cw.clamp(0.05, 1.0)) * w as f64).min((w - x) as f64) as u32;
        let rh = ((ch.clamp(0.05, 1.0)) * h as f64).min((h - y) as f64) as u32;
        if rw > 0 && rh > 0 {
            img = img.crop_imm(x, y, rw, rh);
        }
    }
    if edit.exposure.abs() > 0.01 {
        img = img.brighten((edit.exposure * 40.0) as i32);
    }
    if edit.contrast.abs() > 0.01 {
        img = img.adjust_contrast((edit.contrast * 30.0) as f32);
    }
    img
}

/// Generate a cached WebP/JPEG thumbnail derivative (320px or 1600px).
pub fn ensure_derivative(
    source_path: &Path,
    media_type: &str,
    orientation: i32,
    cache_dir: &Path,
    asset_id: &str,
    variant: &str,
) -> Result<(PathBuf, u32, u32, bool), String> {
    let max_edge = match variant {
        "thumb" => 320u32,
        "preview" => 1600u32,
        _ => 1600u32,
    };
    let out_dir = cache_dir.join(variant);
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let out_path = out_dir.join(format!("{}.jpg", asset_id));
    if out_path.exists() {
        return Ok((out_path, max_edge, max_edge, media_type == "raw"));
    }

    let (raw_img, used_fallback) = decode_image_with_raw_fallback(source_path, media_type)?;
    let oriented = apply_orientation(raw_img, orientation);
    let (w, h) = oriented.dimensions();
    let filter = if variant == "thumb" {
        FilterType::Triangle
    } else {
        FilterType::Lanczos3
    };
    let resized = if w > max_edge || h > max_edge {
        oriented.resize(max_edge, max_edge, filter)
    } else {
        oriented
    };
    let (rw, rh) = resized.dimensions();
    resized
        .save_with_format(&out_path, ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok((out_path, rw, rh, used_fallback))
}
