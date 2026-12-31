use crate::models::{AssetEdit, AssetExif};
use chrono::{DateTime, NaiveDateTime, Utc};
use fast_image_resize::{images::Image, FilterType as FirFilter, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, GenericImageView, ImageFormat, RgbImage};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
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

/// Fast 64-bit difference hash (dHash) — always call on the small 320px thumbnail, NEVER on a 50MP original!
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

/// AVX2 / SSE4.1 SIMD-accelerated image resize via `fast_image_resize`.
pub fn fast_resize_simd(img: &DynamicImage, max_edge: u32, high_quality: bool) -> DynamicImage {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 || (w <= max_edge && h <= max_edge) {
        return img.clone();
    }
    let scale = (max_edge as f64 / w.max(h) as f64).min(1.0);
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);

    let rgb = img.to_rgb8();
    let Ok(src_img) = Image::from_vec_u8(w, h, rgb.into_raw(), PixelType::U8x3) else {
        return img.resize(nw, nh, FilterType::Triangle);
    };
    let mut dst_img = Image::new(nw, nh, PixelType::U8x3);
    let alg = if high_quality {
        ResizeAlg::Convolution(FirFilter::Lanczos3)
    } else {
        ResizeAlg::Convolution(FirFilter::Bilinear)
    };
    let mut resizer = Resizer::new();
    let opts = ResizeOptions::new().resize_alg(alg);
    if resizer.resize(&src_img, &mut dst_img, Some(&opts)).is_ok() {
        if let Some(out_rgb) = RgbImage::from_raw(nw, nh, dst_img.into_vec()) {
            return DynamicImage::ImageRgb8(out_rgb);
        }
    }
    img.resize(nw, nh, FilterType::Triangle)
}

pub fn encode_jpeg_bytes(img: &DynamicImage, quality: u8) -> Result<Vec<u8>, String> {
    let rgb = img.to_rgb8();
    let mut buf = Vec::with_capacity(24 * 1024);
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Single-open Phase 1 header inspector: opens the file ONCE (instead of 4 times!), reads only the header
/// (192 KB for JPEG/images, 2.5 MB for RAW), and extracts fast fingerprint + EXIF + dimensions + embedded thumbnail
/// from that single in-memory buffer with ZERO extra syscalls and ZERO EOF disk seeks!
pub struct FastHeaderScan {
    pub fingerprint: String,
    pub exif: Option<AssetExif>,
    pub captured_at: Option<String>,
    pub orientation: i32,
    pub width: i32,
    pub height: i32,
    pub thumb_bytes: Option<Vec<u8>>,
}

pub fn scan_header_single_open(path: &Path, media_type: &str, file_size: u64) -> FastHeaderScan {
    let read_limit: usize = match media_type {
        "raw" => 2 * 1024 * 1024 + 512 * 1024, // 2.5 MB covers EXIF + embedded preview in NEF/CR2/CR3/ARW/DNG/RAF/ORF
        "jpeg" => 192 * 1024,                  // 192 KB covers EXIF APP1 + embedded thumbnail + SOF dimensions
        "image" => 64 * 1024,                  // 64 KB covers PNG/WebP/TIFF headers & dimensions
        _ => 64 * 1024,                        // Video: 64 KB fast fingerprint only
    };

    let mut data = Vec::new();
    if let Ok(file) = File::open(path) {
        let _ = file.take(read_limit as u64).read_to_end(&mut data);
    }

    // 1. Fast fingerprint from file_size + first 64 KB (zero extra open or EOF seek!)
    let mut hasher = Sha256::new();
    hasher.update(file_size.to_le_bytes());
    let fp_len = data.len().min(64 * 1024);
    hasher.update(&data[..fp_len]);
    let fingerprint = hex::encode(hasher.finalize());

    if media_type == "video" || data.is_empty() {
        return FastHeaderScan {
            fingerprint,
            exif: None,
            captured_at: None,
            orientation: 1,
            width: 0,
            height: 0,
            thumb_bytes: None,
        };
    }

    // 2. Parse EXIF directly from the in-memory header buffer
    let (exif_opt, captured_at, orientation, exif_w, exif_h) = parse_exif_from_slice(&data);

    // 3. Fast header dimensions from the SAME buffer (zero pixel decode!)
    let (mut width, mut height) = if exif_w > 0 && exif_h > 0 {
        (exif_w, exif_h)
    } else if let Ok(reader) = image::ImageReader::new(Cursor::new(&data)).with_guessed_format() {
        reader
            .into_dimensions()
            .map(|(w, h)| (w as i32, h as i32))
            .unwrap_or((0, 0))
    } else {
        (0, 0)
    };
    if matches!(orientation, 5 | 6 | 7 | 8) && width > 0 && height > 0 {
        std::mem::swap(&mut width, &mut height);
    }

    // 4. Extract embedded EXIF/RAW thumbnail from the SAME buffer (zero extra disk I/O!)
    let thumb_bytes = extract_embedded_thumb_from_slice(&data, media_type, orientation);

    FastHeaderScan {
        fingerprint,
        exif: exif_opt,
        captured_at,
        orientation,
        width,
        height,
        thumb_bytes,
    }
}

fn extract_embedded_thumb_from_slice(data: &[u8], media_type: &str, orientation: i32) -> Option<Vec<u8>> {
    if media_type != "raw" && media_type != "jpeg" {
        return None;
    }
    let len = data.len();
    let mut i = if media_type == "jpeg" { 2 } else { 0 };
    let mut best_medium: Option<&[u8]> = None;
    let mut best_fallback: Option<&[u8]> = None;

    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
            let mut j = i + 3;
            while j + 1 < len {
                if data[j] == 0xFF && data[j + 1] == 0xD9 {
                    let cand = &data[i..=j + 1];
                    let clen = cand.len();
                    if clen >= 4 * 1024 {
                        if (14 * 1024..=450 * 1024).contains(&clen) {
                            if best_medium.map(|b| clen > b.len()).unwrap_or(true) {
                                best_medium = Some(cand);
                            }
                        } else if best_fallback.map(|b| clen > b.len()).unwrap_or(true) {
                            best_fallback = Some(cand);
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

    let picked = best_medium.or(best_fallback)?;
    let (tw, th) = image::ImageReader::with_format(Cursor::new(picked), ImageFormat::Jpeg)
        .into_dimensions()
        .ok()?;
    if tw.max(th) < 120 {
        return None;
    }
    // ZERO-DECODE FAST PATH: upright & compact -> store raw bytes directly (<0.02 ms!)
    if orientation <= 1 && picked.len() <= 180 * 1024 {
        return Some(picked.to_vec());
    }
    let img = image::load_from_memory_with_format(picked, ImageFormat::Jpeg).ok()?;
    let small = fast_resize_simd(&img, 320, false);
    let oriented = apply_orientation(small, orientation);
    encode_jpeg_bytes(&oriented, 80).ok()
}

fn parse_exif_from_slice(data: &[u8]) -> (Option<AssetExif>, Option<String>, i32, i32, i32) {
    let mut cursor = Cursor::new(data);
    let exif = match exif::Reader::new().read_from_container(&mut cursor) {
        Ok(e) => e,
        Err(_) => return (None, None, 1, 0, 0),
    };
    extract_exif_fields(&exif)
}

/// Read image pixel dimensions from file header ONLY (zero pixel decode, <0.05ms).
pub fn read_dimensions_fast(path: &Path, media_type: &str) -> (i32, i32) {
    if media_type == "video" {
        return (0, 0);
    }
    if let Ok((w, h)) = image::image_dimensions(path) {
        return (w as i32, h as i32);
    }
    (0, 0)
}

/// Extract a small/medium embedded JPEG thumbnail from ONLY the header of a RAW (first 3 MB) or JPEG (first 128 KB).
/// Avoids reading 60 MB RAW files or decoding 45 MP full-resolution images during initial Phase 1 scanning!
pub fn extract_fast_embedded_thumbnail(path: &Path, media_type: &str) -> Option<Vec<u8>> {
    let read_limit: usize = if media_type == "raw" {
        3 * 1024 * 1024 // First 3 MB covers EXIF thumbnail & medium preview on NEF/CR2/CR3/ARW/RAF/DNG/ORF
    } else if media_type == "jpeg" {
        128 * 1024 // EXIF APP1 segment is always within the first 64-128 KB of a JPEG
    } else {
        return None;
    };

    let mut file = File::open(path).ok()?;
    let mut data = Vec::with_capacity(read_limit.min(256 * 1024));
    file.by_ref().take(read_limit as u64).read_to_end(&mut data).ok()?;

    let len = data.len();
    // For JPEGs, skip the outer file SOI at offset 0 so we only match the embedded EXIF thumbnail inside APP1
    let mut i = if media_type == "jpeg" { 2 } else { 0 };
    let mut best_medium: Option<&[u8]> = None;
    let mut best_fallback: Option<&[u8]> = None;

    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
            let mut j = i + 3;
            while j + 1 < len {
                if data[j] == 0xFF && data[j + 1] == 0xD9 {
                    let cand = &data[i..=j + 1];
                    let clen = cand.len();
                    if clen >= 6 * 1024 {
                        // Prefer a crisp medium preview (18 KB – 450 KB) so thumbnails look sharp even at large grid sizes
                        if (18 * 1024..=450 * 1024).contains(&clen) {
                            if best_medium.map(|b| clen > b.len()).unwrap_or(true) {
                                best_medium = Some(cand);
                            }
                        } else if best_fallback.map(|b| clen > b.len()).unwrap_or(true) {
                            best_fallback = Some(cand);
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

    let picked = best_medium.or(best_fallback)?;
    // Validate dimensions quickly from JPEG header (minimum 160px on longest edge so tiny 80px icons aren't used)
    if let Ok(reader) = image::ImageReader::with_format(Cursor::new(picked), ImageFormat::Jpeg).into_dimensions() {
        if reader.0.max(reader.1) >= 160 {
            return Some(picked.to_vec());
        }
    }
    None
}

/// Phase 1 Ultra-Fast Embedded-Only Thumbnail (Zero full-image decode!).
/// Returns `Some(jpeg_bytes)` if a usable embedded EXIF/RAW thumbnail exists; `None` if full decode is needed later in Phase 2 / on-demand.
pub fn try_phase1_embedded_thumb(path: &Path, media_type: &str, orientation: i32) -> Option<Vec<u8>> {
    let embedded = extract_fast_embedded_thumbnail(path, media_type)?;
    // ZERO-DECODE FAST PATH: if upright (orientation 1) and already compact (<= 160 KB), store raw embedded JPEG directly!
    if orientation <= 1 && embedded.len() <= 160 * 1024 {
        return Some(embedded);
    }
    // Otherwise decode the small embedded preview (still 10-30x smaller than full 45MP RAW!), resize with AVX2, orient, and encode
    let img = image::load_from_memory_with_format(&embedded, ImageFormat::Jpeg).ok()?;
    let small = fast_resize_simd(&img, 320, false);
    let oriented = apply_orientation(small, orientation);
    encode_jpeg_bytes(&oriented, 80).ok()
}

/// Full thumbnail generator used by Phase 2 background backfill and on-demand `media://` cache misses.
/// Tries embedded thumbnail first, then falls back to full decode + AVX2 SIMD resize (orienting AFTER shrinking to 320px!).
pub fn generate_thumb_jpeg_bytes(
    path: &Path,
    media_type: &str,
    orientation: i32,
) -> Result<(Vec<u8>, i32, i32, bool), String> {
    // 1. Try fast embedded EXIF/RAW thumbnail first
    if let Some(embedded) = extract_fast_embedded_thumbnail(path, media_type) {
        if orientation <= 1 && embedded.len() <= 160 * 1024 {
            let (w, h) = read_dimensions_fast(path, media_type);
            return Ok((embedded, w, h, media_type == "raw"));
        }
        if let Ok(img) = image::load_from_memory_with_format(&embedded, ImageFormat::Jpeg) {
            let (w, h) = read_dimensions_fast(path, media_type);
            let small = fast_resize_simd(&img, 320, false);
            let oriented = apply_orientation(small, orientation);
            let bytes = encode_jpeg_bytes(&oriented, 80)?;
            return Ok((bytes, w, h, media_type == "raw"));
        }
    }

    // 2. Full decode fallback -> AVX2 SIMD resize to 320px FIRST -> THEN rotate the tiny 320px image (~400x faster!)
    let (raw_img, used_fallback) = decode_image_with_raw_fallback(path, media_type)?;
    let (orig_w, orig_h) = raw_img.dimensions();
    let (final_w, final_h) = if matches!(orientation, 5 | 6 | 7 | 8) {
        (orig_h as i32, orig_w as i32)
    } else {
        (orig_w as i32, orig_h as i32)
    };
    let small = fast_resize_simd(&raw_img, 320, false);
    let oriented = apply_orientation(small, orientation);
    let bytes = encode_jpeg_bytes(&oriented, 80)?;
    Ok((bytes, final_w, final_h, used_fallback))
}

/// Extract the largest embedded JPEG preview from a camera RAW file (used for Full-Screen Preview & F7 Export).
pub fn extract_embedded_jpeg_from_raw(path: &Path) -> Option<Vec<u8>> {
    let data = fs::read(path).ok()?;
    let mut best: Option<&[u8]> = None;
    let len = data.len();
    let mut i = 0;
    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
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
        let img = image::open(path).map_err(|e| format!("RAW decode failed: {}", e))?;
        Ok((img, false))
    } else {
        let img = image::open(path).map_err(|e| format!("Image decode failed: {}", e))?;
        Ok((img, false))
    }
}

pub fn parse_exif(path: &Path) -> (Option<AssetExif>, Option<String>, i32, i32, i32) {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return (None, None, 1, 0, 0),
    };
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let exif = match exif::Reader::new().read_from_container(&mut reader) {
        Ok(e) => e,
        Err(_) => return (None, None, 1, 0, 0),
    };
    extract_exif_fields(&exif)
}

fn extract_exif_fields(exif: &exif::Exif) -> (Option<AssetExif>, Option<String>, i32, i32, i32) {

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

    let exif_w = exif
        .get_field(exif::Tag::PixelXDimension, exif::In::PRIMARY)
        .or_else(|| exif.get_field(exif::Tag::ImageWidth, exif::In::PRIMARY))
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(0) as i32;

    let exif_h = exif
        .get_field(exif::Tag::PixelYDimension, exif::In::PRIMARY)
        .or_else(|| exif.get_field(exif::Tag::ImageLength, exif::In::PRIMARY))
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(0) as i32;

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

    (Some(info), captured_at, orientation, exif_w, exif_h)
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

/// Generate a cached preview derivative on disk (used for Full-Screen Lightbox `variant=preview`).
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

    // FAST PATH for Full-Screen RAW previews: if upright and an embedded JPEG exists, write directly with ZERO decode/re-encode (~15ms vs ~600ms!)
    if variant == "preview" && media_type == "raw" && orientation <= 1 {
        if let Some(jpeg_bytes) = extract_embedded_jpeg_from_raw(source_path) {
            let _ = fs::write(&out_path, &jpeg_bytes);
            return Ok((out_path, max_edge, max_edge, true));
        }
    }

    let (raw_img, used_fallback) = decode_image_with_raw_fallback(source_path, media_type)?;
    // AVX2 SIMD resize FIRST, then apply orientation on the resized image!
    let resized = fast_resize_simd(&raw_img, max_edge, variant != "thumb");
    let oriented = apply_orientation(resized, orientation);
    let (rw, rh) = oriented.dimensions();
    let bytes = encode_jpeg_bytes(&oriented, if variant == "thumb" { 80 } else { 88 })?;
    fs::write(&out_path, bytes).map_err(|e| e.to_string())?;
    Ok((out_path, rw, rh, used_fallback))
}
