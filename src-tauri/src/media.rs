use crate::models::{AssetEdit, AssetExif};
use chrono::{DateTime, Datelike, NaiveDateTime, Utc};
use fast_image_resize::{images::Image, FilterType as FirFilter, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, GenericImageView, ImageFormat, RgbImage};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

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

/// F7: High-fidelity SIMD resampling supporting Lanczos-3 (default), Catmull-Rom, Mitchell-Netravali, and Area averaging.
pub fn resize_with_method(img: &DynamicImage, target_w: u32, target_h: u32, method: &str) -> DynamicImage {
    let (w, h) = img.dimensions();
    let nw = target_w.max(1);
    let nh = target_h.max(1);
    if w == 0 || h == 0 || (w == nw && h == nh) {
        return img.clone();
    }

    let filter = match method {
        "catmull_rom" => FirFilter::CatmullRom,
        "mitchell" => FirFilter::Mitchell,
        "area" => FirFilter::Box,
        _ => FirFilter::Lanczos3,
    };

    let rgb = img.to_rgb8();
    if let Ok(src_img) = Image::from_vec_u8(w, h, rgb.into_raw(), PixelType::U8x3) {
        let mut dst_img = Image::new(nw, nh, PixelType::U8x3);
        let mut resizer = Resizer::new();
        let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter));
        if resizer.resize(&src_img, &mut dst_img, Some(&opts)).is_ok() {
            if let Some(out_rgb) = RgbImage::from_raw(nw, nh, dst_img.into_vec()) {
                return DynamicImage::ImageRgb8(out_rgb);
            }
        }
    }

    let fallback = match method {
        "catmull_rom" => FilterType::CatmullRom,
        "mitchell" => FilterType::Gaussian,
        "area" => FilterType::Triangle,
        _ => FilterType::Lanczos3,
    };
    img.resize_exact(nw, nh, fallback)
}

/// F7: Encode JPEG honoring user quality (10-100) and optional Target File-Size Compression (binary search under KB budget).
pub fn encode_jpeg_with_target_kb(
    img: &DynamicImage,
    initial_quality: u8,
    target_max_kb: Option<u64>,
) -> Result<Vec<u8>, String> {
    let max_q = initial_quality.clamp(30, 100);
    let first = encode_jpeg_bytes(img, max_q)?;
    let Some(kb) = target_max_kb.filter(|&v| v > 0) else {
        return Ok(first);
    };
    let budget = (kb * 1024) as usize;
    if first.len() <= budget {
        return Ok(first);
    }

    let mut lo: u8 = 25;
    let mut hi: u8 = max_q.saturating_sub(1).max(25);
    let mut best: Option<Vec<u8>> = None;
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        let candidate = encode_jpeg_bytes(img, mid)?;
        if candidate.len() <= budget {
            best = Some(candidate);
            if mid == 100 {
                break;
            }
            lo = mid + 1;
        } else {
            if mid <= 25 {
                if best.is_none() {
                    best = Some(candidate);
                }
                break;
            }
            hi = mid - 1;
        }
    }
    Ok(best.unwrap_or(first))
}

/// Patch TIFF Orientation tag (0x0112) to 1 (upright) and optionally strip GPS IFD pointer (0x8825) inside an APP1 EXIF segment.
fn patch_exif_app1_payload(payload: &mut [u8], strip_gps_only: bool) {
    // APP1 EXIF payload begins with b"Exif\0\0" followed by TIFF header ("II" or "MM")
    if payload.len() < 16 || &payload[0..6] != b"Exif\0\0" {
        return;
    }
    let tiff = &mut payload[6..];
    let little = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let read_u16 = |b: &[u8]| -> u16 {
        if little {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    };
    let read_u32 = |b: &[u8]| -> u32 {
        if little {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };

    let ifd0_off = read_u32(&tiff[4..8]) as usize;
    if ifd0_off + 2 > tiff.len() {
        return;
    }
    let entry_count = read_u16(&tiff[ifd0_off..ifd0_off + 2]) as usize;
    for idx in 0..entry_count {
        let e = ifd0_off + 2 + idx * 12;
        if e + 12 > tiff.len() {
            break;
        }
        let tag = read_u16(&tiff[e..e + 2]);
        if tag == 0x0112 {
            // Orientation = 1 (pixels were already oriented upright during export)
            let val = if little { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
            tiff[e + 8] = val[0];
            tiff[e + 9] = val[1];
            tiff[e + 10] = 0;
            tiff[e + 11] = 0;
        } else if strip_gps_only && tag == 0x8825 {
            // Redact GPSInfo IFD pointer cleanly so GPS coordinates are stripped while preserving all other EXIF
            let gps_off = read_u32(&tiff[e + 8..e + 12]) as usize;
            if gps_off + 2 <= tiff.len() {
                let gps_cnt = read_u16(&tiff[gps_off..gps_off + 2]) as usize;
                let end = (gps_off + 2 + gps_cnt * 12).min(tiff.len());
                for byte in &mut tiff[gps_off..end] {
                    *byte = 0;
                }
            }
            // Rewrite tag to unused private tag + zero offset
            tiff[e..e + 12].fill(0);
        }
    }
}

/// F7: Preserve original JPEG APP1 (EXIF/XMP), APP2 (ICC Profile), and APP13 (IPTC) metadata segments into exported JPEGs.
pub fn preserve_jpeg_metadata(
    source_path: &Path,
    encoded_jpeg: Vec<u8>,
    strip_gps_only: bool,
) -> Vec<u8> {
    if encoded_jpeg.len() < 4 || encoded_jpeg[0] != 0xFF || encoded_jpeg[1] != 0xD8 {
        return encoded_jpeg;
    }
    let Ok(mut file) = File::open(source_path) else {
        return encoded_jpeg;
    };
    let mut header = Vec::new();
    // 512 KB covers EXIF, XMP, IPTC, and ICC profiles in virtually all JPEGs
    let _ = file.by_ref().take(512 * 1024).read_to_end(&mut header);
    if header.len() < 4 || header[0] != 0xFF || header[1] != 0xD8 {
        return encoded_jpeg;
    }

    let mut preserved: Vec<u8> = Vec::new();
    let mut pos = 2usize;
    while pos + 4 <= header.len() {
        if header[pos] != 0xFF {
            break;
        }
        while pos < header.len() && header[pos] == 0xFF {
            pos += 1;
        }
        if pos >= header.len() {
            break;
        }
        let marker = header[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if pos + 2 > header.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([header[pos], header[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > header.len() {
            break;
        }
        // Keep APP1 (EXIF & XMP), APP2 (ICC_PROFILE), and APP13 (IPTC)
        if marker == 0xE1 || marker == 0xE2 || marker == 0xED {
            let mut seg = Vec::with_capacity(2 + seg_len);
            seg.push(0xFF);
            seg.push(marker);
            seg.extend_from_slice(&header[pos..pos + seg_len]);
            if marker == 0xE1 && seg.len() > 10 && &seg[4..10] == b"Exif\0\0" {
                patch_exif_app1_payload(&mut seg[4..], strip_gps_only);
            }
            preserved.extend_from_slice(&seg);
        }
        pos += seg_len;
    }

    if preserved.is_empty() {
        return encoded_jpeg;
    }

    // Insert right after SOI (and after APP0 JFIF if present)
    let mut insert_at = 2usize;
    if encoded_jpeg.len() >= 6 && encoded_jpeg[2] == 0xFF && encoded_jpeg[3] == 0xE0 {
        let app0_len = u16::from_be_bytes([encoded_jpeg[4], encoded_jpeg[5]]) as usize;
        if 4 + app0_len <= encoded_jpeg.len() {
            insert_at = 4 + app0_len;
        }
    }

    let mut out = Vec::with_capacity(encoded_jpeg.len() + preserved.len());
    out.extend_from_slice(&encoded_jpeg[..insert_at]);
    out.extend_from_slice(&preserved);
    out.extend_from_slice(&encoded_jpeg[insert_at..]);
    out
}

/// Minimal 5x7 uppercase/ASCII bitmap font for zero-dependency subtle F7 corner watermarks.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x11, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '@' | '©' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        _ => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    }
}

fn resolve_anchor_positions(
    w: u32,
    h: u32,
    box_w: u32,
    box_h: u32,
    margin: u32,
    position: &str,
) -> Vec<(u32, u32)> {
    let max_x = w.saturating_sub(box_w);
    let max_y = h.saturating_sub(box_h);
    let left_x = margin.min(max_x);
    let center_x = max_x / 2;
    let right_x = w.saturating_sub(box_w + margin);
    let top_y = margin.min(max_y);
    let mid_y = max_y / 2;
    let bot_y = h.saturating_sub(box_h + margin);

    if position == "tiled" {
        let mut pts = Vec::new();
        let step_x = (box_w + (w / 5).max(80)).max(box_w + 32);
        let step_y = (box_h + (h / 4).max(70)).max(box_h + 32);
        let mut row = 0u32;
        let mut y = margin;
        while y + box_h <= h {
            let offset_x = if row % 2 == 1 { step_x / 2 } else { 0 };
            let mut x = margin.saturating_add(offset_x);
            while x + box_w <= w {
                pts.push((x, y));
                x = x.saturating_add(step_x);
            }
            y = y.saturating_add(step_y);
            row += 1;
        }
        if pts.is_empty() {
            pts.push((center_x, mid_y));
        }
        return pts;
    }

    let pt = match position {
        "top_left" => (left_x, top_y),
        "top_center" => (center_x, top_y),
        "top_right" => (right_x, top_y),
        "middle_left" => (left_x, mid_y),
        "center" => (center_x, mid_y),
        "middle_right" => (right_x, mid_y),
        "bottom_left" => (left_x, bot_y),
        "bottom_center" => (center_x, bot_y),
        _ => (right_x, bot_y),
    };
    vec![pt]
}

/// F7 / F20: Apply a subtle, configurable-opacity text watermark (9-point anchor or tiled).
pub fn apply_text_watermark(
    img: DynamicImage,
    text: &str,
    position: &str,
    opacity: f32,
) -> DynamicImage {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return img;
    }
    let mut rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    if w < 64 || h < 64 {
        return DynamicImage::ImageRgb8(rgb);
    }

    let chars: Vec<char> = trimmed.chars().take(48).collect();
    let base_scale = ((w.min(h) / 360).max(2)).min(8);
    let scale = if position == "tiled" {
        (base_scale.saturating_sub(1)).max(2)
    } else {
        base_scale
    };
    let char_w = 6 * scale;
    let text_w = (chars.len() as u32) * char_w;
    let text_h = 7 * scale;
    let pad_x = scale * 4;
    let pad_y = scale * 3;
    let box_w = (text_w + pad_x * 2).min(w);
    let box_h = (text_h + pad_y * 2).min(h);
    let margin = (w.min(h) / 36).max(12);

    let anchors = resolve_anchor_positions(w, h, box_w, box_h, margin, position);
    let alpha = opacity.clamp(0.1, 0.95);
    let bg_alpha = if position == "tiled" {
        (alpha * 0.28).clamp(0.04, 0.35)
    } else {
        (alpha * 0.55).clamp(0.08, 0.65)
    };

    for (bx, by) in anchors {
        // Translucent dark backdrop pill for legibility on bright skies/snow
        for py in by..(by + box_h).min(h) {
            for px in bx..(bx + box_w).min(w) {
                let p = rgb.get_pixel_mut(px, py);
                p[0] = ((p[0] as f32) * (1.0 - bg_alpha)) as u8;
                p[1] = ((p[1] as f32) * (1.0 - bg_alpha)) as u8;
                p[2] = ((p[2] as f32) * (1.0 - bg_alpha)) as u8;
            }
        }

        // Crisp blended white watermark glyphs
        let start_x = bx + pad_x;
        let start_y = by + pad_y;
        for (ci, ch) in chars.iter().enumerate() {
            let rows = glyph_5x7(*ch);
            let gx = start_x + (ci as u32) * char_w;
            for (ry, bits) in rows.iter().enumerate() {
                for rx in 0..5u32 {
                    if (bits >> (4 - rx)) & 1 == 1 {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                let px = gx + rx * scale + sx;
                                let py = start_y + (ry as u32) * scale + sy;
                                if px < w && py < h {
                                    let p = rgb.get_pixel_mut(px, py);
                                    p[0] = ((p[0] as f32) * (1.0 - alpha) + 255.0 * alpha) as u8;
                                    p[1] = ((p[1] as f32) * (1.0 - alpha) + 255.0 * alpha) as u8;
                                    p[2] = ((p[2] as f32) * (1.0 - alpha) + 255.0 * alpha) as u8;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    DynamicImage::ImageRgb8(rgb)
}

/// F20: Composite an optional PNG/WebP logo watermark onto an exported image (9-point or tiled).
pub fn apply_image_watermark(
    img: DynamicImage,
    logo_path: &Path,
    position: &str,
    opacity: f32,
) -> DynamicImage {
    let Ok(logo_img) = image::open(logo_path) else {
        return img;
    };
    let mut rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    if w < 64 || h < 64 {
        return DynamicImage::ImageRgb8(rgb);
    }

    let target_edge = if position == "tiled" {
        ((w.min(h) as f32) * 0.12).round().max(32.0).min(240.0) as u32
    } else {
        ((w.min(h) as f32) * 0.18).round().max(48.0).min(480.0) as u32
    };
    let resized_logo = logo_img.resize(target_edge, target_edge, FilterType::Lanczos3).to_rgba8();
    let (lw, lh) = resized_logo.dimensions();
    if lw == 0 || lh == 0 || lw > w || lh > h {
        return DynamicImage::ImageRgb8(rgb);
    }

    let margin = (w.min(h) / 32).max(12);
    let anchors = resolve_anchor_positions(w, h, lw, lh, margin, position);
    let master_alpha = opacity.clamp(0.1, 1.0);

    for (bx, by) in anchors {
        for ly in 0..lh {
            let py = by + ly;
            if py >= h {
                break;
            }
            for lx in 0..lw {
                let px = bx + lx;
                if px >= w {
                    break;
                }
                let src = resized_logo.get_pixel(lx, ly);
                let a = (src[3] as f32 / 255.0) * master_alpha;
                if a <= 0.005 {
                    continue;
                }
                let dst = rgb.get_pixel_mut(px, py);
                dst[0] = ((dst[0] as f32) * (1.0 - a) + (src[0] as f32) * a).clamp(0.0, 255.0) as u8;
                dst[1] = ((dst[1] as f32) * (1.0 - a) + (src[1] as f32) * a).clamp(0.0, 255.0) as u8;
                dst[2] = ((dst[2] as f32) * (1.0 - a) + (src[2] as f32) * a).clamp(0.0, 255.0) as u8;
            }
        }
    }

    DynamicImage::ImageRgb8(rgb)
}

/// F17: Compute a 64-bit perceptual difference hash (16-char hex) and dominant color swatch
/// from a small thumbnail JPEG in <1ms.
pub fn compute_dhash_and_color_from_jpeg(jpeg_bytes: &[u8]) -> Option<(String, String)> {
    let img = image::load_from_memory(jpeg_bytes).ok()?;

    // 1. 64-bit dHash (9x8 grayscale horizontal gradient comparisons)
    let gray = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut bits: u64 = 0;
    let mut bit_idx = 0u32;
    for y in 0..8u32 {
        for x in 0..8u32 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            if left > right {
                bits |= 1u64 << bit_idx;
            }
            bit_idx += 1;
        }
    }
    let dhash = format!("{:016x}", bits);

    // 2. Dominant color swatch (24x24 RGB -> HSV buckets)
    let small = img.resize_exact(24, 24, FilterType::Triangle).to_rgb8();
    let mut counts = [0.0f32; 10]; // red, orange, yellow, green, teal, blue, purple, pink, brown, monochrome
    let mut chromatic_total = 0.0f32;
    let mut mono_total = 0.0f32;

    for p in small.pixels() {
        let r = p[0] as f32 / 255.0;
        let g = p[1] as f32 / 255.0;
        let b = p[2] as f32 / 255.0;
        let max_c = r.max(g).max(b);
        let min_c = r.min(g).min(b);
        let delta = max_c - min_c;
        let sat = if max_c > 0.001 { delta / max_c } else { 0.0 };
        let val = max_c;

        if sat < 0.16 || val < 0.11 || (val > 0.94 && sat < 0.18) {
            mono_total += 1.0;
            counts[9] += 1.0;
            continue;
        }

        let mut hue = if delta <= 0.0001 {
            0.0
        } else if (max_c - r).abs() < 0.0001 {
            60.0 * (((g - b) / delta).rem_euclid(6.0))
        } else if (max_c - g).abs() < 0.0001 {
            60.0 * (((b - r) / delta) + 2.0)
        } else {
            60.0 * (((r - g) / delta) + 4.0)
        };
        if hue < 0.0 {
            hue += 360.0;
        }

        let weight = 0.5 + sat * 1.2;
        chromatic_total += weight;

        let bucket = if (12.0..48.0).contains(&hue) && val < 0.52 && sat < 0.78 {
            8 // brown
        } else if hue < 15.0 || hue >= 342.0 {
            0 // red
        } else if hue < 42.0 {
            1 // orange
        } else if hue < 68.0 {
            2 // yellow
        } else if hue < 158.0 {
            3 // green
        } else if hue < 198.0 {
            4 // teal
        } else if hue < 252.0 {
            5 // blue
        } else if hue < 298.0 {
            6 // purple
        } else {
            7 // pink
        };
        counts[bucket] += weight;
    }

    const NAMES: [&str; 10] = [
        "red",
        "orange",
        "yellow",
        "green",
        "teal",
        "blue",
        "purple",
        "pink",
        "brown",
        "monochrome",
    ];

    let dominant = if chromatic_total < mono_total * 0.22 {
        "monochrome".to_string()
    } else {
        let mut best_idx = 9usize;
        let mut best_val = -1.0f32;
        for i in 0..9 {
            if counts[i] > best_val {
                best_val = counts[i];
                best_idx = i;
            }
        }
        NAMES[best_idx].to_string()
    };

    Some((dhash, dominant))
}

pub fn dhash_hamming_distance(hex_a: &str, hex_b: &str) -> Option<u32> {
    let a = u64::from_str_radix(hex_a.trim(), 16).ok()?;
    let b = u64::from_str_radix(hex_b.trim(), 16).ok()?;
    Some((a ^ b).count_ones())
}

/// F22: Lightweight heuristic to flag desktop/mobile screenshots so users can hide or bulk-clean clutter.
pub fn detect_is_screenshot(
    file_name: &str,
    media_type: &str,
    has_camera_exif: bool,
    width: i32,
    height: i32,
) -> bool {
    if media_type == "raw" || media_type == "video" {
        return false;
    }
    let lower = file_name.to_ascii_lowercase();
    if lower.contains("screenshot")
        || lower.contains("screen shot")
        || lower.contains("screen_shot")
        || lower.starts_with("snip_")
        || lower.starts_with("snipping")
        || lower.contains("bildschirmfoto")
        || lower.contains("captura de pantalla")
    {
        return true;
    }
    if has_camera_exif {
        return false;
    }
    if lower.ends_with(".png") && width > 0 && height > 0 {
        let (a, b) = if width >= height { (width, height) } else { (height, width) };
        let known_screens = [
            (1920, 1080),
            (2560, 1440),
            (3840, 2160),
            (1280, 720),
            (1366, 768),
            (1440, 900),
            (2560, 1600),
            (2880, 1800),
            (3024, 1964),
            (3456, 2234),
            (2532, 1170),
            (2556, 1179),
            (2796, 1290),
            (2400, 1080),
            (2340, 1080),
            (2688, 1242),
        ];
        if known_screens.iter().any(|&(sw, sh)| a == sw && b == sh) {
            return true;
        }
    }
    false
}

/// F23: Full-file streaming SHA-256 verification (256 KB buffer — zero memory bloat).
pub fn compute_full_sha256(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// F16 & F21: Write a standards-compliant, non-destructive `.xmp` sidecar adjacent to `media_path`.
/// Never modifies the original media binary.
pub fn write_xmp_sidecar(
    media_path: &Path,
    title: Option<&str>,
    description: Option<&str>,
    creator: Option<&str>,
    copyright: Option<&str>,
    tags: &[String],
    rating: Option<i32>,
    face_regions: &[(String, f64, f64, f64, f64)], // (name, x_norm, y_norm, w_norm, h_norm)
) -> Result<PathBuf, String> {
    let sidecar_path = media_path.with_extension("xmp");
    let mut xml = String::with_capacity(2048);
    xml.push_str("<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n");
    xml.push_str("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n");
    xml.push_str(" <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n");
    xml.push_str("  <rdf:Description rdf:about=\"\"\n");
    xml.push_str("    xmlns:dc=\"http://purl.org/dc/elements/1.1/\"\n");
    xml.push_str("    xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"\n");
    xml.push_str("    xmlns:lr=\"http://ns.adobe.com/lightroom/1.0/\"\n");
    xml.push_str("    xmlns:mwg-rs=\"http://www.metadataworkinggroup.com/schemas/regions/\"\n");
    xml.push_str("    xmlns:stArea=\"http://ns.adobe.com/xmp/sType/Area#\"");
    if let Some(r) = rating.filter(|&v| v > 0) {
        xml.push_str(&format!("\n    xmp:Rating=\"{}\"", r.clamp(0, 5)));
    }
    xml.push_str(">\n");

    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        xml.push_str("   <dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xml.push_str(&escape_xml(t));
        xml.push_str("</rdf:li></rdf:Alt></dc:title>\n");
    }
    if let Some(d) = description.map(str::trim).filter(|s| !s.is_empty()) {
        xml.push_str("   <dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xml.push_str(&escape_xml(d));
        xml.push_str("</rdf:li></rdf:Alt></dc:description>\n");
    }
    if let Some(c) = creator.map(str::trim).filter(|s| !s.is_empty()) {
        xml.push_str("   <dc:creator><rdf:Seq><rdf:li>");
        xml.push_str(&escape_xml(c));
        xml.push_str("</rdf:li></rdf:Seq></dc:creator>\n");
    }
    if let Some(r) = copyright.map(str::trim).filter(|s| !s.is_empty()) {
        xml.push_str("   <dc:rights><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xml.push_str(&escape_xml(r));
        xml.push_str("</rdf:li></rdf:Alt></dc:rights>\n");
    }

    if !tags.is_empty() {
        let mut flat_keywords: Vec<String> = Vec::new();
        let mut hierarchical: Vec<String> = Vec::new();
        for raw_tag in tags {
            let parts: Vec<&str> = raw_tag
                .split('>')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            if parts.is_empty() {
                continue;
            }
            hierarchical.push(parts.join("|"));
            for part in parts {
                if !flat_keywords.iter().any(|k| k.eq_ignore_ascii_case(part)) {
                    flat_keywords.push(part.to_string());
                }
            }
        }
        if !flat_keywords.is_empty() {
            xml.push_str("   <dc:subject><rdf:Bag>\n");
            for kw in &flat_keywords {
                xml.push_str(&format!("    <rdf:li>{}</rdf:li>\n", escape_xml(kw)));
            }
            xml.push_str("   </rdf:Bag></dc:subject>\n");
        }
        if !hierarchical.is_empty() {
            xml.push_str("   <lr:hierarchicalSubject><rdf:Bag>\n");
            for h in &hierarchical {
                xml.push_str(&format!("    <rdf:li>{}</rdf:li>\n", escape_xml(h)));
            }
            xml.push_str("   </rdf:Bag></lr:hierarchicalSubject>\n");
        }
    }

    if !face_regions.is_empty() {
        xml.push_str("   <mwg-rs:Regions rdf:parseType=\"Resource\">\n");
        xml.push_str("    <mwg-rs:RegionList><rdf:Bag>\n");
        for (name, x, y, w, h) in face_regions {
            let cx = (x + w * 0.5).clamp(0.0, 1.0);
            let cy = (y + h * 0.5).clamp(0.0, 1.0);
            let cw = w.clamp(0.01, 1.0);
            let ch = h.clamp(0.01, 1.0);
            xml.push_str("     <rdf:li rdf:parseType=\"Resource\">\n");
            xml.push_str(&format!(
                "      <mwg-rs:Name>{}</mwg-rs:Name>\n      <mwg-rs:Type>Face</mwg-rs:Type>\n",
                escape_xml(name)
            ));
            xml.push_str(&format!(
                "      <mwg-rs:Area stArea:x=\"{:.4}\" stArea:y=\"{:.4}\" stArea:w=\"{:.4}\" stArea:h=\"{:.4}\" stArea:unit=\"normalized\"/>\n",
                cx, cy, cw, ch
            ));
            xml.push_str("     </rdf:li>\n");
        }
        xml.push_str("    </rdf:Bag></mwg-rs:RegionList>\n");
        xml.push_str("   </mwg-rs:Regions>\n");
    }

    xml.push_str("  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>\n");
    fs::write(&sidecar_path, xml.as_bytes()).map_err(|e| e.to_string())?;
    Ok(sidecar_path)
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
    pub duration_ms: Option<i64>,
    pub thumb_bytes: Option<Vec<u8>>,
}

/// Properly walk a JPEG stream starting at `start` (`FF D8 FF`) using segment lengths so nested
/// EXIF/APP1 thumbnails (`FF D8 ... FF D9`) never prematurely truncate the outer JPEG.
/// Strictly accepts ONLY browser-renderable 8-bit 1/3-component DCT frames (SOF0/SOF1/SOF2: `0xC0..=0xC2`)
/// and REJECTS lossless JPEG RAW Bayer sensor tiles (SOF3 `0xC3`), 12-bit, differential, and arithmetic JPEGs
/// that Chromium/WebView2 cannot decode.
/// Returns `Some((end_offset, width, height))` only if a valid browser-decodable SOF and SOS were observed.
pub fn find_browser_jpeg_end(data: &[u8], start: usize) -> Option<(usize, u32, u32)> {
    let len = data.len();
    if start + 4 > len || data[start] != 0xFF || data[start + 1] != 0xD8 || data[start + 2] != 0xFF {
        return None;
    }

    let mut pos = start + 2;
    let mut sof_dims: Option<(u32, u32)> = None;
    let mut saw_sos = false;

    while pos + 1 < len {
        if data[pos] != 0xFF {
            return None;
        }
        while pos < len && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= len {
            return None;
        }

        let marker = data[pos];
        pos += 1;

        if marker == 0x00 || marker == 0xD8 {
            return None;
        }
        if marker == 0xD9 {
            return match (sof_dims, saw_sos) {
                (Some((w, h)), true) if w > 0 && h > 0 => Some((pos, w, h)),
                _ => None,
            };
        }
        // Standalone markers without a length payload (RST0..RST7, TEM)
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }

        // Markers with 2-byte big-endian length (includes the 2 length bytes themselves)
        if pos + 2 > len {
            return None;
        }
        let seg_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > len {
            return None;
        }

        // Reject Lossless JPEG (SOF3 0xC3 — used for RAW Bayer sensor data in CR2/NEF/DNG!),
        // Differential (0xC5..=0xC7), Arithmetic (0xC9..=0xCB), and Diff-Arithmetic (0xCD..=0xCF).
        if matches!(marker, 0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
            return None;
        }

        // Accept ONLY browser-decodable Baseline/Extended/Progressive DCT (SOF0/SOF1/SOF2)
        if matches!(marker, 0xC0 | 0xC1 | 0xC2) {
            if seg_len < 8 {
                return None;
            }
            let precision = data[pos + 2];
            let height = u16::from_be_bytes([data[pos + 3], data[pos + 4]]) as u32;
            let width = u16::from_be_bytes([data[pos + 5], data[pos + 6]]) as u32;
            let components = data[pos + 7];
            // Standard browser JPEG decoders require 8-bit sample precision and 1 (Gray) or 3 (YCbCr/RGB) components
            if precision != 8 || width == 0 || !matches!(components, 1 | 3) {
                return None;
            }
            sof_dims = Some((width, height));
        } else if marker == 0xDC && seg_len >= 4 {
            // DNL (Define Number of Lines) can supply height if SOF height was 0
            let dnl_h = u16::from_be_bytes([data[pos + 2], data[pos + 3]]) as u32;
            if let Some((w, h)) = sof_dims {
                if h == 0 && dnl_h > 0 {
                    sof_dims = Some((w, dnl_h));
                }
            }
        }
        pos += seg_len;

        if marker == 0xDA {
            saw_sos = true;
            // Scan entropy-coded data until the next real JPEG marker (skipping FF 00 stuffing & RST0..7)
            let mut found_next_marker = false;
            while pos + 1 < len {
                if data[pos] == 0xFF {
                    let next = data[pos + 1];
                    if next == 0x00 || (0xD0..=0xD7).contains(&next) {
                        pos += 2;
                        continue;
                    }
                    if next == 0xFF {
                        pos += 1;
                        continue;
                    }
                    found_next_marker = true;
                    break;
                }
                pos += 1;
            }
            if !found_next_marker {
                return None;
            }
        }
    }

    None
}

/// Compatibility wrapper returning only the exclusive end offset of a browser-decodable JPEG.
pub fn find_jpeg_end(data: &[u8], start: usize) -> Option<usize> {
    find_browser_jpeg_end(data, start).map(|(end, _, _)| end)
}

/// Ultra-fast (<0.01 ms, zero pixel decode) structural validator for browser-decodable JPEG blobs.
/// Returns `Some((width, height))` if valid SOF0/SOF1/SOF2 8-bit JPEG; `None` for truncated or SOF3 RAW blobs.
pub fn is_valid_browser_jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 128 {
        return None;
    }
    find_browser_jpeg_end(bytes, 0).map(|(_, w, h)| (w, h))
}

/// Ultra-fast (<0.01 ms, zero pixel decode) structural validator for cached/extracted JPEG blobs.
pub fn is_valid_jpeg_structure(bytes: &[u8]) -> bool {
    is_valid_browser_jpeg(bytes).is_some()
}

/// Extract all structurally valid, browser-decodable embedded JPEG frames from `data` starting at `start_offset`.
fn find_valid_embedded_jpegs_with_dims<'a>(
    data: &'a [u8],
    start_offset: usize,
    min_bytes: usize,
) -> Vec<(&'a [u8], u32, u32)> {
    let mut results = Vec::new();
    let len = data.len();
    let mut i = start_offset;
    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
            if let Some((end, w, h)) = find_browser_jpeg_end(data, i) {
                let cand = &data[i..end];
                if cand.len() >= min_bytes {
                    results.push((cand, w, h));
                }
                i = end;
            } else {
                // Frame was truncated, SOF3 RAW sensor data, or not a valid browser JPEG; keep scanning inside
                // so a valid embedded preview located after this offset is still found.
                i += 3;
            }
        } else {
            i += 1;
        }
    }
    results
}

fn find_valid_embedded_jpegs<'a>(data: &'a [u8], start_offset: usize, min_bytes: usize) -> Vec<&'a [u8]> {
    find_valid_embedded_jpegs_with_dims(data, start_offset, min_bytes)
        .into_iter()
        .map(|(slice, _, _)| slice)
        .collect()
}

/// Decode a scalar TIFF tag value (count == 1), respecting SHORT (type 3) vs LONG/IFD (type 4/13).
#[inline]
fn read_tiff_scalar_u32(le: bool, typ: u16, raw4: [u8; 4]) -> u32 {
    if typ == 3 {
        if le {
            u16::from_le_bytes([raw4[0], raw4[1]]) as u32
        } else {
            u16::from_be_bytes([raw4[0], raw4[1]]) as u32
        }
    } else if le {
        u32::from_le_bytes(raw4)
    } else {
        u32::from_be_bytes(raw4)
    }
}

/// Read EXIF Orientation (tag 0x0112) from a small in-memory TIFF header (e.g., Canon CR3 CMT1 box).
fn read_tiff_orientation_from_slice(data: &[u8]) -> Option<i32> {
    if data.len() < 16 {
        return None;
    }
    let le = match &data[0..4] {
        [b'I', b'I', 0x2A, 0x00] => true,
        [b'M', b'M', 0x00, 0x2A] => false,
        _ => return None,
    };
    let read_u16 = |off: usize| -> Option<u16> {
        let b = data.get(off..off + 2)?;
        Some(if le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        })
    };
    let read_u32 = |off: usize| -> Option<u32> {
        let b = data.get(off..off + 4)?;
        Some(if le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        })
    };
    let ifd0 = read_u32(4)? as usize;
    let count = read_u16(ifd0)? as usize;
    if count == 0 || count > 512 || ifd0 + 2 + count * 12 > data.len() {
        return None;
    }
    for idx in 0..count {
        let e = ifd0 + 2 + idx * 12;
        let tag = read_u16(e)?;
        if tag == 0x0112 {
            let typ = read_u16(e + 2)?;
            let cnt = read_u32(e + 4)?;
            let b = data.get(e + 8..e + 12)?;
            if cnt == 1 {
                let val = read_tiff_scalar_u32(le, typ, [b[0], b[1], b[2], b[3]]) as i32;
                if (1..=8).contains(&val) {
                    return Some(val);
                }
            }
        }
    }
    None
}

/// Ultra-fast (<0.1ms) seek-based JPEG header inspector: reads only JPEG marker headers (jumping over
/// APP/EXIF/ICC/DQT/DHT segments via `File::seek`) to verify that `(off, len)` is a browser-decodable
/// 8-bit 1/3-component DCT JPEG (`SOF0`/`SOF1`/`SOF2`) and returns its `(width, height)`.
/// Immediately rejects non-JPEG Bayer streams and `SOF3` (`0xC3`) lossless RAW sensor tiles without
/// reading megabytes of sensor payload!
fn peek_browser_jpeg_header_from_file(file: &mut File, off: u64, len: u64) -> Option<(u32, u32)> {
    if len < 128 {
        return None;
    }
    let end = off.checked_add(len)?;
    file.seek(SeekFrom::Start(off)).ok()?;
    let mut soi = [0u8; 3];
    file.read_exact(&mut soi).ok()?;
    if soi != [0xFF, 0xD8, 0xFF] {
        return None;
    }

    let mut pos = off + 2;
    let mut steps = 0usize;
    while pos + 2 <= end && steps < 192 {
        steps += 1;
        file.seek(SeekFrom::Start(pos)).ok()?;
        let mut b = [0u8; 1];
        file.read_exact(&mut b).ok()?;
        if b[0] != 0xFF {
            return None;
        }
        pos += 1;
        while pos < end {
            file.read_exact(&mut b).ok()?;
            pos += 1;
            if b[0] != 0xFF {
                break;
            }
        }
        if b[0] == 0xFF {
            return None;
        }
        let marker = b[0];
        if marker == 0x00 || marker == 0xD8 || marker == 0xD9 || marker == 0xDA {
            return None;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if pos + 2 > end {
            return None;
        }
        let mut len_buf = [0u8; 2];
        file.read_exact(&mut len_buf).ok()?;
        let seg_len = u16::from_be_bytes(len_buf) as u64;
        if seg_len < 2 || pos + seg_len > end {
            return None;
        }

        // Reject Lossless JPEG (SOF3 0xC3), Differential, Arithmetic, Diff-Arithmetic
        if matches!(marker, 0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
            return None;
        }

        if matches!(marker, 0xC0 | 0xC1 | 0xC2) {
            if seg_len < 8 {
                return None;
            }
            let mut sof = [0u8; 6];
            file.read_exact(&mut sof).ok()?;
            let precision = sof[0];
            let height = u16::from_be_bytes([sof[1], sof[2]]) as u32;
            let width = u16::from_be_bytes([sof[3], sof[4]]) as u32;
            let components = sof[5];
            if precision != 8 || width == 0 || height == 0 || !matches!(components, 1 | 3) {
                return None;
            }
            return Some((width, height));
        }

        pos += seg_len;
    }

    None
}

/// Read an ISO-BMFF box header at `pos` within `limit`. Returns `(box_end, box_type, payload_start)`.
fn read_bmff_box_header(file: &mut File, pos: u64, limit: u64) -> Option<(u64, [u8; 4], u64)> {
    if pos + 8 > limit {
        return None;
    }
    file.seek(SeekFrom::Start(pos)).ok()?;
    let mut hdr = [0u8; 8];
    file.read_exact(&mut hdr).ok()?;
    let size32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
    let box_type = [hdr[4], hdr[5], hdr[6], hdr[7]];
    let (box_size, hdr_len) = if size32 == 1 {
        if pos + 16 > limit {
            return None;
        }
        let mut ext = [0u8; 8];
        file.read_exact(&mut ext).ok()?;
        (u64::from_be_bytes(ext), 16u64)
    } else if size32 == 0 {
        (limit - pos, 8u64)
    } else {
        (size32, 8u64)
    };
    if box_size < hdr_len {
        return None;
    }
    let box_end = pos.checked_add(box_size)?;
    if box_end > limit {
        return None;
    }
    Some((box_end, box_type, pos + hdr_len))
}

/// Walk `trak -> mdia -> minf -> stbl` inside an ISO-BMFF (Canon `.CR3`) container to extract the first
/// sample's `(offset, size)` from `stco`/`co64` + `stsz`. In Canon `.CR3`, Track 1 is the full-res JPEG!
fn extract_bmff_trak_first_sample(file: &mut File, start: u64, end: u64) -> Option<(u64, u64)> {
    let find_child = |file: &mut File, from: u64, to: u64, want: &[u8; 4]| -> Option<(u64, u64)> {
        let mut cur = from;
        let mut steps = 0usize;
        while cur + 8 <= to && steps < 64 {
            steps += 1;
            let (b_end, b_type, payload) = read_bmff_box_header(file, cur, to)?;
            if &b_type == want {
                return Some((payload, b_end));
            }
            cur = b_end;
        }
        None
    };

    let (mdia_p, mdia_e) = find_child(file, start, end, b"mdia")?;
    let (minf_p, minf_e) = find_child(file, mdia_p, mdia_e, b"minf")?;
    let (stbl_p, stbl_e) = find_child(file, minf_p, minf_e, b"stbl")?;

    let mut sample_size: Option<u64> = None;
    let mut chunk_offset: Option<u64> = None;
    let mut cur = stbl_p;
    let mut steps = 0usize;
    while cur + 8 <= stbl_e && steps < 64 {
        steps += 1;
        let Some((b_end, b_type, payload)) = read_bmff_box_header(file, cur, stbl_e) else {
            break;
        };
        if &b_type == b"stsz" && payload + 12 <= b_end {
            if file.seek(SeekFrom::Start(payload)).is_ok() {
                let mut buf = [0u8; 16];
                let to_read = (b_end - payload).min(16) as usize;
                if file.read_exact(&mut buf[..to_read]).is_ok() {
                    let uniform = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]) as u64;
                    let count = u32::from_be_bytes([buf[8], buf[9], buf[10], buf[11]]);
                    if uniform > 0 {
                        sample_size = Some(uniform);
                    } else if count >= 1 && to_read >= 16 {
                        sample_size = Some(u32::from_be_bytes([buf[12], buf[13], buf[14], buf[15]]) as u64);
                    }
                }
            }
        } else if &b_type == b"stco" && payload + 12 <= b_end {
            if file.seek(SeekFrom::Start(payload)).is_ok() {
                let mut buf = [0u8; 12];
                if file.read_exact(&mut buf).is_ok() {
                    let count = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                    if count >= 1 {
                        chunk_offset = Some(u32::from_be_bytes([buf[8], buf[9], buf[10], buf[11]]) as u64);
                    }
                }
            }
        } else if &b_type == b"co64" && payload + 16 <= b_end {
            if file.seek(SeekFrom::Start(payload)).is_ok() {
                let mut buf = [0u8; 16];
                if file.read_exact(&mut buf).is_ok() {
                    let count = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                    if count >= 1 {
                        chunk_offset = Some(u64::from_be_bytes([
                            buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], buf[15],
                        ]));
                    }
                }
            }
        }
        cur = b_end;
    }

    match (chunk_offset, sample_size) {
        (Some(off), Some(sz)) if sz >= 4096 => Some((off, sz)),
        _ => None,
    }
}

/// Fast seek-only candidate collector for Canon `.CR3` (ISO-BMFF): collects Track 1 full-res JPEG (`moov/trak`),
/// medium `PRVW` preview (`uuid`), `THMB` fallback, and `CMT1` EXIF Orientation without reading `mdat` sensor data!
fn collect_cr3_jpeg_candidates(file: &mut File, file_len: u64) -> (Vec<(u64, u64)>, Option<i32>) {
    const CANON_META_UUID: [u8; 16] = [
        0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x11, 0xE0, 0x81, 0x11, 0xF4, 0xCE, 0x46, 0x2B, 0x6A,
        0x48,
    ];
    const CANON_PRVW_UUID: [u8; 16] = [
        0xEA, 0xF4, 0x2B, 0x5E, 0x1C, 0x98, 0x4B, 0x88, 0xB9, 0xFB, 0xB7, 0xDC, 0x40, 0x6E, 0x4D,
        0x16,
    ];

    let mut cands: Vec<(u64, u64)> = Vec::new();
    let mut orient: Option<i32> = None;

    fn push_jpeg_in_box(file: &mut File, cands: &mut Vec<(u64, u64)>, start: u64, end: u64) {
        if end <= start + 128 {
            return;
        }
        let scan_len = (end - start).min(96) as usize;
        let mut head = vec![0u8; scan_len];
        if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut head).is_ok() {
            if let Some(rel) = head.windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) {
                let jpeg_off = start + rel as u64;
                let jpeg_len = end - jpeg_off;
                if jpeg_len >= 4096 {
                    cands.push((jpeg_off, jpeg_len));
                }
            }
        }
    }

    let mut pos = 0u64;
    let mut steps = 0usize;
    while pos + 8 <= file_len && steps < 128 {
        steps += 1;
        let Some((box_end, box_type, payload)) = read_bmff_box_header(file, pos, file_len) else {
            break;
        };

        if &box_type == b"moov" {
            let mut mpos = payload;
            let mut msteps = 0usize;
            while mpos + 8 <= box_end && msteps < 64 {
                msteps += 1;
                let Some((sub_end, sub_type, sub_payload)) =
                    read_bmff_box_header(file, mpos, box_end)
                else {
                    break;
                };
                if &sub_type == b"trak" {
                    if let Some((off, sz)) = extract_bmff_trak_first_sample(file, sub_payload, sub_end) {
                        if off.checked_add(sz).map(|e| e <= file_len).unwrap_or(false) {
                            cands.push((off, sz));
                        }
                    }
                } else if &sub_type == b"uuid" && sub_payload + 16 <= sub_end {
                    let mut uid = [0u8; 16];
                    if file.seek(SeekFrom::Start(sub_payload)).is_ok()
                        && file.read_exact(&mut uid).is_ok()
                        && uid == CANON_META_UUID
                    {
                        let mut upos = sub_payload + 16;
                        let mut usteps = 0usize;
                        while upos + 8 <= sub_end && usteps < 64 {
                            usteps += 1;
                            let Some((c_end, c_type, c_payload)) =
                                read_bmff_box_header(file, upos, sub_end)
                            else {
                                break;
                            };
                            if &c_type == b"CMT1" && orient.is_none() {
                                let c_len = (c_end - c_payload).min(64 * 1024) as usize;
                                if c_len >= 16 {
                                    let mut cmt1 = vec![0u8; c_len];
                                    if file.seek(SeekFrom::Start(c_payload)).is_ok()
                                        && file.read_exact(&mut cmt1).is_ok()
                                    {
                                        orient = read_tiff_orientation_from_slice(&cmt1);
                                    }
                                }
                            } else if &c_type == b"PRVW" || &c_type == b"THMB" {
                                push_jpeg_in_box(file, &mut cands, c_payload, c_end);
                            }
                            upos = c_end;
                        }
                    }
                }
                mpos = sub_end;
            }
        } else if &box_type == b"uuid" && payload + 16 <= box_end {
            let mut uid = [0u8; 16];
            if file.seek(SeekFrom::Start(payload)).is_ok()
                && file.read_exact(&mut uid).is_ok()
                && uid == CANON_PRVW_UUID
            {
                push_jpeg_in_box(file, &mut cands, payload + 16, box_end);
            }
        }

        pos = box_end;
    }

    (cands, orient)
}

/// Fast seek-only TIFF/SubIFD/MakerNote candidate collector (NEF, NRW, CR2, ARW, DNG, ORF, RW2, PEF, SRW, 3FR).
/// Reads ONLY tiny IFD tables (~100-600 bytes each) via `File::seek` — never reads RAW Bayer strips!
fn collect_tiff_jpeg_candidates(file: &mut File, hdr: &[u8], file_len: u64) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = Vec::new();
    if hdr.len() < 8 {
        return out;
    }
    let little = match &hdr[0..4] {
        [b'I', b'I', 0x2A, 0x00]
        | [b'I', b'I', b'R', b'O']
        | [b'I', b'I', b'R', b'S']
        | [b'I', b'I', 0x55, 0x00] => Some(true),
        [b'M', b'M', 0x00, 0x2A] => Some(false),
        _ => None,
    };
    let Some(root_le) = little else {
        return out;
    };

    let ifd0 = if root_le {
        u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as u64
    } else {
        u32::from_be_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as u64
    };
    if ifd0 == 0 || ifd0 >= file_len {
        return out;
    }

    // Queue entries: (absolute_ifd_offset, base_offset_for_relative_ptrs, is_little_endian)
    let mut queue: Vec<(u64, u64, bool)> = vec![(ifd0, 0u64, root_le)];
    let mut visited = std::collections::HashSet::new();

    while let Some((ifd_off, base_off, le)) = queue.pop() {
        if visited.len() >= 64 || !visited.insert((ifd_off, base_off)) {
            continue;
        }
        if ifd_off + 2 > file_len {
            continue;
        }
        if file.seek(SeekFrom::Start(ifd_off)).is_err() {
            continue;
        }
        let mut cnt_buf = [0u8; 2];
        if file.read_exact(&mut cnt_buf).is_err() {
            continue;
        }
        let count = if le {
            u16::from_le_bytes(cnt_buf) as usize
        } else {
            u16::from_be_bytes(cnt_buf) as usize
        };
        if count == 0 || count > 512 {
            continue;
        }
        let entries_bytes = count * 12;
        let has_next_ptr = ifd_off + 2 + entries_bytes as u64 + 4 <= file_len;
        let read_len = entries_bytes + if has_next_ptr { 4 } else { 0 };
        if ifd_off + 2 + read_len as u64 > file_len {
            continue;
        }
        let mut table = vec![0u8; read_len];
        if file.read_exact(&mut table).is_err() {
            continue;
        }

        let read_u16 = |off: usize| -> u16 {
            if le {
                u16::from_le_bytes([table[off], table[off + 1]])
            } else {
                u16::from_be_bytes([table[off], table[off + 1]])
            }
        };
        let read_u32 = |off: usize| -> u32 {
            if le {
                u32::from_le_bytes([table[off], table[off + 1], table[off + 2], table[off + 3]])
            } else {
                u32::from_be_bytes([table[off], table[off + 1], table[off + 2], table[off + 3]])
            }
        };

        let mut jpeg_off: Option<u64> = None;
        let mut jpeg_len: Option<u64> = None;
        let mut strip_off: Option<u64> = None;
        let mut strip_len: Option<u64> = None;

        for idx in 0..count {
            let e = idx * 12;
            let tag = read_u16(e);
            let typ = read_u16(e + 2);
            let cnt = read_u32(e + 4);
            let raw4 = [table[e + 8], table[e + 9], table[e + 10], table[e + 11]];
            let val_u32 = read_u32(e + 8);
            let scalar = read_tiff_scalar_u32(le, typ, raw4) as u64;

            match tag {
                // JpegInterchangeFormat / JpegInterchangeFormatLength
                0x0201 if cnt == 1 => jpeg_off = base_off.checked_add(scalar),
                0x0202 if cnt == 1 => jpeg_len = Some(scalar),
                // Single-strip StripOffsets / StripByteCounts (full-res JPEG in CR2/NEF/DNG)
                0x0111 if cnt == 1 => strip_off = base_off.checked_add(scalar),
                0x0117 if cnt == 1 => strip_len = Some(scalar),
                // Panasonic RW2 JpgFromRaw (tag 0x002E: UNDEFINED/BYTE blob directly pointing to embedded JPEG)
                0x002E if base_off == 0 && (typ == 7 || typ == 1) && cnt >= 4096 => {
                    let off = val_u32 as u64;
                    let len = cnt as u64;
                    if off.checked_add(len).map(|end| end <= file_len).unwrap_or(false) {
                        out.push((off, len));
                    }
                }
                // SubIFDs (0x014A), ExifIFD (0x8769), and Nikon MakerNote PreviewIFD (0x0011)
                0x014A | 0x8769 => {
                    if cnt == 1 && scalar > 0 {
                        if let Some(target) = base_off.checked_add(scalar) {
                            if target < file_len {
                                queue.push((target, base_off, le));
                            }
                        }
                    } else if cnt <= 16 && (typ == 4 || typ == 13) {
                        if let Some(arr_off) = base_off.checked_add(val_u32 as u64) {
                            let arr_bytes = (cnt as usize) * 4;
                            if arr_off + arr_bytes as u64 <= file_len
                                && file.seek(SeekFrom::Start(arr_off)).is_ok()
                            {
                                let mut abuf = vec![0u8; arr_bytes];
                                if file.read_exact(&mut abuf).is_ok() {
                                    for s in 0..cnt as usize {
                                        let sub = if le {
                                            u32::from_le_bytes([
                                                abuf[s * 4],
                                                abuf[s * 4 + 1],
                                                abuf[s * 4 + 2],
                                                abuf[s * 4 + 3],
                                            ])
                                        } else {
                                            u32::from_be_bytes([
                                                abuf[s * 4],
                                                abuf[s * 4 + 1],
                                                abuf[s * 4 + 2],
                                                abuf[s * 4 + 3],
                                            ])
                                        } as u64;
                                        if sub > 0 {
                                            if let Some(target) = base_off.checked_add(sub) {
                                                if target < file_len {
                                                    queue.push((target, base_off, le));
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                0x0011 if base_off > 0 && cnt == 1 && scalar > 0 => {
                    if let Some(target) = base_off.checked_add(scalar) {
                        if target < file_len {
                            queue.push((target, base_off, le));
                        }
                    }
                }
                // MakerNote (0x927C): inspect Nikon nested TIFF header ("Nikon\0" + 4 ver bytes + TIFF)
                0x927C if base_off == 0 && cnt >= 24 => {
                    let mk_off = val_u32 as u64;
                    if mk_off + 18 <= file_len && file.seek(SeekFrom::Start(mk_off)).is_ok() {
                        let mut mhdr = [0u8; 18];
                        if file.read_exact(&mut mhdr).is_ok() && &mhdr[0..6] == b"Nikon\0" {
                            let mk_le = match &mhdr[10..14] {
                                [b'I', b'I', 0x2A, 0x00] => Some(true),
                                [b'M', b'M', 0x00, 0x2A] => Some(false),
                                _ => None,
                            };
                            if let Some(mle) = mk_le {
                                let mk_base = mk_off + 10;
                                let mk_ifd0 = if mle {
                                    u32::from_le_bytes([mhdr[14], mhdr[15], mhdr[16], mhdr[17]]) as u64
                                } else {
                                    u32::from_be_bytes([mhdr[14], mhdr[15], mhdr[16], mhdr[17]]) as u64
                                };
                                if let Some(target) = mk_base.checked_add(mk_ifd0) {
                                    if target < file_len {
                                        queue.push((target, mk_base, mle));
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if has_next_ptr {
            let next_ifd = read_u32(entries_bytes) as u64;
            if next_ifd > 0 {
                if let Some(target) = base_off.checked_add(next_ifd) {
                    if target < file_len {
                        queue.push((target, base_off, le));
                    }
                }
            }
        }

        for pair in [(jpeg_off, jpeg_len), (strip_off, strip_len)] {
            if let (Some(off), Some(len)) = pair {
                if len >= 4096 && off.checked_add(len).map(|end| end <= file_len).unwrap_or(false) {
                    out.push((off, len));
                }
            }
        }
    }

    out
}

/// Fast seek-based container extractor (FastStone-style): walks only tiny RAF / CR3 / TIFF metadata
/// headers via `File::seek`, peeks ~30-100 bytes of each candidate to skip non-JPEG/SOF3 sensor streams
/// and find `(width, height)`, and reads ONLY the single winning highest pixel-resolution embedded JPEG!
fn extract_best_embedded_jpeg_fast_seek(path: &Path) -> (Option<(Vec<u8>, u32, u32)>, Option<i32>) {
    let Ok(mut file) = File::open(path) else {
        return (None, None);
    };
    let Ok(meta) = file.metadata() else {
        return (None, None);
    };
    let file_len = meta.len();
    if file_len < 128 {
        return (None, None);
    }

    let hdr_len = file_len.min(96) as usize;
    let mut hdr = vec![0u8; hdr_len];
    if file.read_exact(&mut hdr).is_err() {
        return (None, None);
    }

    let mut container_orient: Option<i32> = None;
    let raw_cands: Vec<(u64, u64)> = if hdr.len() >= 92 && &hdr[0..16] == b"FUJIFILMCCD-RAW " {
        let off = u32::from_be_bytes([hdr[84], hdr[85], hdr[86], hdr[87]]) as u64;
        let len = u32::from_be_bytes([hdr[88], hdr[89], hdr[90], hdr[91]]) as u64;
        if len >= 4096 && off.checked_add(len).map(|e| e <= file_len).unwrap_or(false) {
            vec![(off, len)]
        } else {
            Vec::new()
        }
    } else if hdr.len() >= 12 && &hdr[4..8] == b"ftyp" {
        let (c, o) = collect_cr3_jpeg_candidates(&mut file, file_len);
        container_orient = o;
        c
    } else {
        collect_tiff_jpeg_candidates(&mut file, &hdr, file_len)
    };

    if raw_cands.is_empty() {
        return (None, container_orient);
    }

    let mut seen = std::collections::HashSet::new();
    let mut sized: Vec<(u64, u64, u32, u32)> = Vec::new();
    for (off, len) in raw_cands {
        if len > 40 * 1024 * 1024 || !seen.insert((off, len)) {
            continue;
        }
        if let Some((w, h)) = peek_browser_jpeg_header_from_file(&mut file, off, len) {
            sized.push((off, len, w, h));
        }
    }

    // Rank strictly by highest pixel area (width * height descending), then byte size descending
    sized.sort_by(|a, b| {
        let area_a = (a.2 as u64) * (a.3 as u64);
        let area_b = (b.2 as u64) * (b.3 as u64);
        area_b.cmp(&area_a).then_with(|| b.1.cmp(&a.1))
    });

    for (off, len, _, _) in sized {
        if file.seek(SeekFrom::Start(off)).is_err() {
            continue;
        }
        let mut buf = vec![0u8; len as usize];
        if file.read_exact(&mut buf).is_err() {
            continue;
        }
        if let Some((end, w, h)) = find_browser_jpeg_end(&buf, 0) {
            buf.truncate(end);
            return (Some((buf, w, h)), container_orient);
        }
        if buf.ends_with(&[0xFF, 0xD9]) {
            if let Ok((w, h)) =
                image::ImageReader::with_format(Cursor::new(&buf), ImageFormat::Jpeg).into_dimensions()
            {
                if w > 0 && h > 0 {
                    return (Some((buf, w, h)), container_orient);
                }
            }
        }
    }

    (None, container_orient)
}

/// Container-aware embedded JPEG extractor for in-memory fallback scans (Fujifilm `.RAF` + TIFF/SubIFD/RW2).
fn extract_container_embedded_jpegs<'a>(data: &'a [u8]) -> Vec<(&'a [u8], u32, u32)> {
    let mut out: Vec<(&'a [u8], u32, u32)> = Vec::new();

    // 1. Fujifilm RAF header: magic "FUJIFILMCCD-RAW ", JPEG offset at bytes 84..88 (BE u32), length at 88..92 (BE u32)
    if data.len() >= 96 && &data[0..16] == b"FUJIFILMCCD-RAW " {
        let off = u32::from_be_bytes([data[84], data[85], data[86], data[87]]) as usize;
        let len = u32::from_be_bytes([data[88], data[89], data[90], data[91]]) as usize;
        if len >= 4096 && off.checked_add(len).map(|end| end <= data.len()).unwrap_or(false) {
            let slice = &data[off..off + len];
            if let Some((end, w, h)) = find_browser_jpeg_end(slice, 0) {
                out.push((&slice[..end], w, h));
            } else if slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
                if let Ok((w, h)) =
                    image::ImageReader::with_format(Cursor::new(slice), ImageFormat::Jpeg).into_dimensions()
                {
                    if w > 0 && h > 0 {
                        out.push((slice, w, h));
                    }
                }
            }
        }
    }

    // 2. Standard TIFF header ("II\x2A\x00" little-endian or "MM\x00\x2A" big-endian; plus ORF "IIRO"/"IIRS" & RW2 "II\x55\x00")
    if data.len() >= 16 {
        let little = match &data[0..4] {
            [b'I', b'I', 0x2A, 0x00]
            | [b'I', b'I', b'R', b'O']
            | [b'I', b'I', b'R', b'S']
            | [b'I', b'I', 0x55, 0x00] => Some(true),
            [b'M', b'M', 0x00, 0x2A] => Some(false),
            _ => None,
        };
        if let Some(le) = little {
            let read_u16 = |off: usize| -> Option<u16> {
                let b = data.get(off..off + 2)?;
                Some(if le {
                    u16::from_le_bytes([b[0], b[1]])
                } else {
                    u16::from_be_bytes([b[0], b[1]])
                })
            };
            let read_u32 = |off: usize| -> Option<u32> {
                let b = data.get(off..off + 4)?;
                Some(if le {
                    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
                } else {
                    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
                })
            };

            let mut queue: Vec<usize> = Vec::new();
            let mut visited = std::collections::HashSet::new();
            if let Some(ifd0) = read_u32(4) {
                if ifd0 > 0 {
                    queue.push(ifd0 as usize);
                }
            }

            while let Some(ifd_off) = queue.pop() {
                if visited.len() >= 64 || !visited.insert(ifd_off) {
                    continue;
                }
                let Some(count) = read_u16(ifd_off).map(|c| c as usize) else {
                    continue;
                };
                if count == 0 || count > 512 {
                    continue;
                }
                let entries_end = ifd_off + 2 + count * 12;
                if entries_end > data.len() {
                    continue;
                }

                let mut jpeg_off: Option<usize> = None;
                let mut jpeg_len: Option<usize> = None;
                let mut strip_off: Option<usize> = None;
                let mut strip_len: Option<usize> = None;

                for idx in 0..count {
                    let e = ifd_off + 2 + idx * 12;
                    let Some(tag) = read_u16(e) else { break };
                    let Some(typ) = read_u16(e + 2) else { break };
                    let Some(cnt) = read_u32(e + 4) else { break };
                    let Some(raw_slice) = data.get(e + 8..e + 12) else { break };
                    let raw4 = [raw_slice[0], raw_slice[1], raw_slice[2], raw_slice[3]];
                    let val_u32 = if le { u32::from_le_bytes(raw4) } else { u32::from_be_bytes(raw4) };
                    let scalar = read_tiff_scalar_u32(le, typ, raw4) as usize;

                    match tag {
                        // JpegInterchangeFormat / JpegInterchangeFormatLength
                        0x0201 if cnt == 1 => jpeg_off = Some(scalar),
                        0x0202 if cnt == 1 => jpeg_len = Some(scalar),
                        // Single-strip StripOffsets / StripByteCounts (often used for full-res JPEG in CR2/NEF/DNG)
                        0x0111 if cnt == 1 => strip_off = Some(scalar),
                        0x0117 if cnt == 1 => strip_len = Some(scalar),
                        // Panasonic RW2 JpgFromRaw (0x002E)
                        0x002E if (typ == 7 || typ == 1) && cnt >= 4096 => {
                            let off = val_u32 as usize;
                            let len = cnt as usize;
                            if off.checked_add(len).map(|end| end <= data.len()).unwrap_or(false) {
                                let slice = &data[off..off + len];
                                if let Some((end, w, h)) = find_browser_jpeg_end(slice, 0) {
                                    out.push((&slice[..end], w, h));
                                }
                            }
                        }
                        // SubIFDs (0x014A) & ExifIFD (0x8769)
                        0x014A | 0x8769 => {
                            if cnt == 1 {
                                if scalar > 0 {
                                    queue.push(scalar);
                                }
                            } else if cnt <= 16 && (typ == 4 || typ == 13) {
                                let arr_off = val_u32 as usize;
                                for s in 0..cnt as usize {
                                    if let Some(sub) = read_u32(arr_off + s * 4) {
                                        if sub > 0 {
                                            queue.push(sub as usize);
                                        }
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }

                // Queue next sibling IFD pointer right after entries
                if let Some(next_ifd) = read_u32(entries_end) {
                    if next_ifd > 0 {
                        queue.push(next_ifd as usize);
                    }
                }

                for pair in [(jpeg_off, jpeg_len), (strip_off, strip_len)] {
                    if let (Some(off), Some(len)) = pair {
                        if len >= 4096 && off.checked_add(len).map(|end| end <= data.len()).unwrap_or(false) {
                            let slice = &data[off..off + len];
                            if let Some((end, w, h)) = find_browser_jpeg_end(slice, 0) {
                                out.push((&slice[..end], w, h));
                            }
                        }
                    }
                }
            }
        }
    }

    out
}

pub fn scan_header_single_open(path: &Path, media_type: &str, file_size: u64) -> FastHeaderScan {
    let read_limit: usize = match media_type {
        "raw" => 2 * 1024 * 1024 + 512 * 1024, // 2.5 MB covers EXIF + embedded preview in NEF/CR2/CR3/ARW/DNG/RAF/ORF
        "jpeg" => 192 * 1024,                  // 192 KB covers EXIF APP1 + embedded thumbnail + SOF dimensions
        "image" => 256 * 1024,                 // 256 KB covers PNG/WebP/TIFF/HEIC headers & dimensions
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

    if media_type == "video" {
        return FastHeaderScan {
            fingerprint,
            exif: None,
            captured_at: None,
            orientation: 1,
            width: 0,
            height: 0,
            duration_ms: parse_video_duration_ms(path),
            thumb_bytes: None,
        };
    }

    if data.is_empty() {
        return FastHeaderScan {
            fingerprint,
            exif: None,
            captured_at: None,
            orientation: 1,
            width: 0,
            height: 0,
            duration_ms: None,
            thumb_bytes: None,
        };
    }

    // 2. Parse EXIF directly from the in-memory header buffer; if EXIF/capture date is missing and the file
    // extends past our header slice (e.g., PNG eXIf at EOF, HEIC meta box, large ICC/XMP segment, or RAW IFD
    // past 2.5 MB), fall back to a seekable container read so we never lose real capture dates!
    let (mut exif_opt, mut captured_at, mut orientation, mut exif_w, mut exif_h) =
        parse_exif_from_slice(&data);
    if captured_at.is_none() && file_size > data.len() as u64 {
        let (fb_exif, fb_cap, fb_orient, fb_w, fb_h) = parse_exif(path);
        if fb_cap.is_some() || (exif_opt.is_none() && fb_exif.is_some()) {
            exif_opt = fb_exif.or(exif_opt);
            captured_at = fb_cap.or(captured_at);
            if fb_orient > 1 {
                orientation = fb_orient;
            }
            if fb_w > 0 && fb_h > 0 {
                exif_w = fb_w;
                exif_h = fb_h;
            }
        }
    }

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

    // 4. Extract structurally validated embedded EXIF/RAW thumbnail from the SAME buffer (zero extra disk I/O!)
    let thumb_bytes = extract_embedded_thumb_from_slice(&data, media_type, orientation);

    FastHeaderScan {
        fingerprint,
        exif: exif_opt,
        captured_at,
        orientation,
        width,
        height,
        duration_ms: None,
        thumb_bytes,
    }
}

fn pick_best_embedded_candidate<'a>(candidates: &[&'a [u8]], min_edge: u32) -> Option<&'a [u8]> {
    let mut best_medium: Option<&[u8]> = None;
    let mut best_fallback: Option<&[u8]> = None;

    for &cand in candidates {
        let Ok((tw, th)) = image::ImageReader::with_format(Cursor::new(cand), ImageFormat::Jpeg)
            .into_dimensions()
        else {
            continue;
        };
        if tw.max(th) < min_edge {
            continue;
        }
        let clen = cand.len();
        if (14 * 1024..=450 * 1024).contains(&clen) {
            if best_medium.map(|b| clen > b.len()).unwrap_or(true) {
                best_medium = Some(cand);
            }
        } else if best_fallback.map(|b| clen > b.len()).unwrap_or(true) {
            best_fallback = Some(cand);
        }
    }

    best_medium.or(best_fallback)
}

fn extract_embedded_thumb_from_slice(data: &[u8], media_type: &str, orientation: i32) -> Option<Vec<u8>> {
    if media_type != "raw" && media_type != "jpeg" {
        return None;
    }
    let start_offset = if media_type == "jpeg" { 2 } else { 0 };
    let candidates = find_valid_embedded_jpegs(data, start_offset, 4 * 1024);
    let picked = pick_best_embedded_candidate(&candidates, 120)?;

    // ZERO-DECODE FAST PATH: structurally validated via JPEG marker walk, upright & compact -> store directly!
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

/// Extract a small/medium embedded JPEG thumbnail from ONLY the header of a RAW (first 3 MB) or JPEG (first 192 KB).
/// Uses marker-aware JPEG frame parsing so nested EXIF/APP1 thumbnails never truncate the outer JPEG.
pub fn extract_fast_embedded_thumbnail(path: &Path, media_type: &str) -> Option<Vec<u8>> {
    let read_limit: usize = if media_type == "raw" {
        3 * 1024 * 1024 // First 3 MB covers EXIF thumbnail & medium preview on NEF/CR2/CR3/ARW/RAF/DNG/ORF
    } else if media_type == "jpeg" {
        192 * 1024 // EXIF APP1 segment is within the first 64-192 KB of a JPEG
    } else {
        return None;
    };

    let mut file = File::open(path).ok()?;
    let mut data = Vec::with_capacity(read_limit.min(256 * 1024));
    file.by_ref().take(read_limit as u64).read_to_end(&mut data).ok()?;

    // For JPEGs, skip the outer file SOI at offset 0 so we only match the embedded EXIF thumbnail inside APP1
    let start_offset = if media_type == "jpeg" { 2 } else { 0 };
    let candidates = find_valid_embedded_jpegs(&data, start_offset, 4 * 1024);
    pick_best_embedded_candidate(&candidates, 120).map(|s| s.to_vec())
}

/// Phase 1 Ultra-Fast Embedded-Only Thumbnail (Zero full-image decode!).
/// Returns `Some(jpeg_bytes)` if a usable embedded EXIF/RAW thumbnail exists; `None` if full decode is needed later in Phase 2 / on-demand.
pub fn try_phase1_embedded_thumb(path: &Path, media_type: &str, orientation: i32) -> Option<Vec<u8>> {
    let embedded = extract_fast_embedded_thumbnail(path, media_type)?;
    // ZERO-DECODE FAST PATH: if upright (orientation 1) and already compact (<= 180 KB), store raw embedded JPEG directly!
    if orientation <= 1 && embedded.len() <= 180 * 1024 {
        return Some(embedded);
    }
    // Otherwise decode the small embedded preview (still 10-30x smaller than full 45MP RAW!), resize with AVX2, orient, and encode
    let img = image::load_from_memory_with_format(&embedded, ImageFormat::Jpeg).ok()?;
    let small = fast_resize_simd(&img, 320, false);
    let oriented = apply_orientation(small, orientation);
    encode_jpeg_bytes(&oriented, 80).ok()
}

fn has_ffmpeg() -> bool {
    static FFMPEG_OK: OnceLock<bool> = OnceLock::new();
    *FFMPEG_OK.get_or_init(|| {
        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        cmd.status().map(|s| s.success()).unwrap_or(false)
    })
}

/// Last-resort OS / CLI thumbnail generator for formats unsupported by the Rust `image` crate
/// (e.g., iPhone HEIC/HEIF, AVIF, exotic camera RAWs without embedded JPEGs).
pub fn generate_thumb_via_os_fallback(path: &Path, max_edge: u32) -> Option<Vec<u8>> {
    // 1. Try ffmpeg if installed on PATH (handles HEIC/HEIF/AVIF/RAW/TIFF/video quickly via stdout pipe)
    if has_ffmpeg() {
        let mut cmd = Command::new("ffmpeg");
        let scale_filter = format!(
            "scale='min({},iw)':'min({},ih)':force_original_aspect_ratio=decrease",
            max_edge, max_edge
        );
        cmd.args(["-v", "error", "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                &scale_filter,
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-q:v",
                "4",
                "-",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() && is_valid_jpeg_structure(&output.stdout) {
                return Some(output.stdout);
            }
        }
    }

    // 2. Windows Imaging Component (WIC) via hidden PowerShell (renders HEIC/HEIF/AVIF/RAW when OS codecs exist)
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let tmp_out = std::env::temp_dir().join(format!(
            "picasso_wic_{}.jpg",
            uuid::Uuid::new_v4()
        ));
        let ps_script = r#"
Add-Type -AssemblyName PresentationCore
$src = $env:PICASSO_SRC_PATH
$dst = $env:PICASSO_DST_PATH
$maxEdge = [double]$env:PICASSO_MAX_EDGE
$inFs = [System.IO.File]::OpenRead($src)
try {
    $dec = [System.Windows.Media.Imaging.BitmapDecoder]::Create($inFs, [System.Windows.Media.Imaging.BitmapCreateOptions]::None, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
    $frame = $dec.Frames[0]
    if ($maxEdge -gt 0) {
        $scale = [Math]::Min(1.0, $maxEdge / [Math]::Max($frame.PixelWidth, $frame.PixelHeight))
        if ($scale -lt 0.999) {
            $frame = New-Object System.Windows.Media.Imaging.TransformedBitmap($frame, (New-Object System.Windows.Media.ScaleTransform($scale, $scale)))
        }
    }
    if ($frame.Format -ne [System.Windows.Media.PixelFormats]::Bgr24) {
        $frame = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($frame, [System.Windows.Media.PixelFormats]::Bgr24, $null, 0)
    }
    $enc = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder
    if ($maxEdge -gt 0 -and $maxEdge -le 400) {
        $enc.QualityLevel = 80
    } else {
        $enc.QualityLevel = 95
    }
    $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($frame))
    $outFs = [System.IO.File]::Open($dst, [System.IO.FileMode]::Create)
    try { $enc.Save($outFs) } finally { $outFs.Dispose() }
} finally {
    $inFs.Dispose()
}
"#;
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            ps_script,
        ])
        .env("PICASSO_SRC_PATH", path)
        .env("PICASSO_DST_PATH", &tmp_out)
        .env("PICASSO_MAX_EDGE", max_edge.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000);

        let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
        let bytes = if ok { fs::read(&tmp_out).ok() } else { None };
        let _ = fs::remove_file(&tmp_out);
        if let Some(b) = bytes {
            if is_valid_jpeg_structure(&b) {
                return Some(b);
            }
        }
    }

    // 3. macOS native sips fallback (HEIC/HEIF/RAW/TIFF built into macOS)
    #[cfg(target_os = "macos")]
    {
        let tmp_out = std::env::temp_dir().join(format!(
            "picasso_sips_{}.jpg",
            uuid::Uuid::new_v4()
        ));
        let ok = Command::new("sips")
            .args(["-Z", &max_edge.to_string(), "-s", "format", "jpeg"])
            .arg(path)
            .arg("--out")
            .arg(&tmp_out)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let bytes = if ok { fs::read(&tmp_out).ok() } else { None };
        let _ = fs::remove_file(&tmp_out);
        if let Some(b) = bytes {
            if is_valid_jpeg_structure(&b) {
                return Some(b);
            }
        }
    }

    None
}

fn has_ffprobe() -> bool {
    static FFPROBE_OK: OnceLock<bool> = OnceLock::new();
    *FFPROBE_OK.get_or_init(|| {
        let mut cmd = Command::new("ffprobe");
        cmd.arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.status().map(|s| s.success()).unwrap_or(false)
    })
}

/// Pure-Rust zero-dependency ISO BMFF (MP4 / MOV / M4V) duration parser: walks top-level atoms via seek
/// (only reads ~1 KB even on a 10 GB 4K video!) to read `moov -> mvhd` timescale & duration.
pub fn parse_mp4_duration_ms(path: &Path) -> Option<i64> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    let mut pos = 0u64;
    let mut hdr = [0u8; 8];

    while pos + 8 <= file_len {
        file.seek(SeekFrom::Start(pos)).ok()?;
        if file.read_exact(&mut hdr).is_err() {
            break;
        }
        let size32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let box_type = &hdr[4..8];
        let (box_size, header_len) = if size32 == 1 {
            let mut ext = [0u8; 8];
            file.read_exact(&mut ext).ok()?;
            (u64::from_be_bytes(ext), 16u64)
        } else if size32 == 0 {
            (file_len.saturating_sub(pos), 8u64)
        } else {
            (size32, 8u64)
        };
        if box_size < header_len || pos.saturating_add(box_size) > file_len {
            break;
        }

        if box_type == b"moov" {
            let moov_end = pos + box_size;
            let mut cpos = pos + header_len;
            while cpos + 8 <= moov_end {
                file.seek(SeekFrom::Start(cpos)).ok()?;
                if file.read_exact(&mut hdr).is_err() {
                    break;
                }
                let csize32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
                let ctype = &hdr[4..8];
                let (csize, cheader) = if csize32 == 1 {
                    let mut ext = [0u8; 8];
                    file.read_exact(&mut ext).ok()?;
                    (u64::from_be_bytes(ext), 16u64)
                } else if csize32 == 0 {
                    (moov_end.saturating_sub(cpos), 8u64)
                } else {
                    (csize32, 8u64)
                };
                if csize < cheader || cpos.saturating_add(csize) > moov_end {
                    break;
                }
                if ctype == b"mvhd" {
                    let mut payload = [0u8; 32];
                    let to_read = ((csize - cheader) as usize).min(32);
                    if to_read < 20 {
                        return None;
                    }
                    file.read_exact(&mut payload[..to_read]).ok()?;
                    let version = payload[0];
                    let (timescale, duration): (u64, u64) = if version == 1 && to_read >= 32 {
                        let ts = u32::from_be_bytes([payload[20], payload[21], payload[22], payload[23]]) as u64;
                        let dur = u64::from_be_bytes([
                            payload[24], payload[25], payload[26], payload[27],
                            payload[28], payload[29], payload[30], payload[31],
                        ]);
                        (ts, dur)
                    } else {
                        let ts = u32::from_be_bytes([payload[12], payload[13], payload[14], payload[15]]) as u64;
                        let dur = u32::from_be_bytes([payload[16], payload[17], payload[18], payload[19]]) as u64;
                        (ts, dur)
                    };
                    if timescale > 0 && duration > 0 {
                        let ms = ((duration as u128 * 1000) / timescale as u128) as i64;
                        if ms > 0 {
                            return Some(ms);
                        }
                    }
                    return None;
                }
                cpos = cpos.saturating_add(csize);
            }
            break;
        }
        pos = pos.saturating_add(box_size);
    }
    None
}

/// Extract total video playtime in milliseconds (fast pure-Rust MP4/MOV parser first, ffprobe fallback for MKV/AVI/WebM/MTS).
pub fn parse_video_duration_ms(path: &Path) -> Option<i64> {
    if let Some(ms) = parse_mp4_duration_ms(path) {
        return Some(ms);
    }
    if has_ffprobe() {
        let mut cmd = Command::new("ffprobe");
        cmd.args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                let s = String::from_utf8_lossy(&output.stdout);
                if let Ok(secs) = s.trim().parse::<f64>() {
                    if secs.is_finite() && secs > 0.0 {
                        return Some((secs * 1000.0).round() as i64);
                    }
                }
            }
        }
    }
    None
}

/// Extract a crisp JPEG frame thumbnail for a video file using ffmpeg (if present) or native OS shell thumbnailers
/// (Windows `IShellItemImageFactory` — works out of the box on Windows 10/11 with zero installs!).
pub fn generate_video_thumb_jpeg_bytes(path: &Path, max_edge: u32) -> Option<Vec<u8>> {
    // 1. Try ffmpeg if installed on PATH (seek to 1s for non-black frame, fall back to 0s for short clips)
    if has_ffprobe() || has_ffmpeg() {
        if has_ffmpeg() {
            let scale_filter = format!(
                "scale='min({},iw)':'min({},ih)':force_original_aspect_ratio=decrease",
                max_edge, max_edge
            );
            for ss in ["00:00:01", "00:00:00"] {
                let mut cmd = Command::new("ffmpeg");
                cmd.args(["-v", "error", "-ss", ss, "-i"])
                    .arg(path)
                    .args([
                        "-frames:v",
                        "1",
                        "-vf",
                        &scale_filter,
                        "-f",
                        "image2pipe",
                        "-vcodec",
                        "mjpeg",
                        "-q:v",
                        "4",
                        "-",
                    ])
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                if let Ok(output) = cmd.output() {
                    if output.status.success() && is_valid_jpeg_structure(&output.stdout) {
                        return Some(output.stdout);
                    }
                }
            }
        }
    }

    // 2. Native Windows Explorer video thumbnailer via IShellItemImageFactory (zero third-party tools needed!)
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let tmp_out = std::env::temp_dir().join(format!(
            "picasso_vthumb_{}.jpg",
            uuid::Uuid::new_v4()
        ));
        let ps_script = r#"
Add-Type -AssemblyName System.Drawing
$code = @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;

public static class ShellThumb {
    [StructLayout(LayoutKind.Sequential)]
    public struct SIZE { public int cx; public int cy; }

    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory {
        void GetImage([In, MarshalAs(UnmanagedType.Struct)] SIZE size, [In] int flags, out IntPtr phbm);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItemImageFactory ppv);

    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr hObject);

    public static void SaveJpeg(string src, string dst, int maxEdge) {
        Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
        IShellItemImageFactory factory;
        SHCreateItemFromParsingName(src, IntPtr.Zero, ref iid, out factory);
        SIZE sz = new SIZE { cx = maxEdge, cy = maxEdge };
        IntPtr hbmp = IntPtr.Zero;
        factory.GetImage(sz, 0x00000000, out hbmp);
        if (hbmp == IntPtr.Zero) throw new Exception("No thumbnail");
        try {
            using (Bitmap bmp = Image.FromHbitmap(hbmp)) {
                bmp.Save(dst, System.Drawing.Imaging.ImageFormat.Jpeg);
            }
        } finally {
            DeleteObject(hbmp);
        }
    }
}
"@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing
[ShellThumb]::SaveJpeg($env:PICASSO_SRC_PATH, $env:PICASSO_DST_PATH, [int]$env:PICASSO_MAX_EDGE)
"#;
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            ps_script,
        ])
        .env("PICASSO_SRC_PATH", path)
        .env("PICASSO_DST_PATH", &tmp_out)
        .env("PICASSO_MAX_EDGE", max_edge.to_string())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000);

        let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
        let bytes = if ok { fs::read(&tmp_out).ok() } else { None };
        let _ = fs::remove_file(&tmp_out);
        if let Some(b) = bytes {
            if is_valid_jpeg_structure(&b) {
                return Some(b);
            }
        }
    }

    None
}

/// Full thumbnail generator used by Phase 2 background backfill and on-demand `media://` cache misses.
/// Handles images, RAWs, HEIC/AVIF, AND videos cleanly.
pub fn generate_thumb_jpeg_bytes(
    path: &Path,
    media_type: &str,
    orientation: i32,
) -> Result<(Vec<u8>, i32, i32, bool), String> {
    if media_type == "video" {
        if let Some(bytes) = generate_video_thumb_jpeg_bytes(path, 320) {
            return Ok((bytes, 0, 0, false));
        }
        return Err("Video thumbnail extraction unavailable".to_string());
    }
    // 1. Try fast structurally validated embedded EXIF/RAW thumbnail first
    if let Some(embedded) = extract_fast_embedded_thumbnail(path, media_type) {
        if orientation <= 1 && embedded.len() <= 180 * 1024 {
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

    // 1b. For RAW files whose embedded JPEG lives past the 3 MB header slice, check full-file embedded JPEGs
    //     before invoking a heavy full-sensor RAW decoder just to create a 320px thumbnail!
    if media_type == "raw" {
        if let Some((emb_bytes, ew, eh)) = extract_best_embedded_jpeg_from_raw(path) {
            if let Ok(img) = image::load_from_memory_with_format(&emb_bytes, ImageFormat::Jpeg) {
                let (final_w, final_h) = if matches!(orientation, 5 | 6 | 7 | 8) {
                    (eh as i32, ew as i32)
                } else {
                    (ew as i32, eh as i32)
                };
                let small = fast_resize_simd(&img, 320, false);
                let oriented = apply_orientation(small, orientation);
                let bytes = encode_jpeg_bytes(&oriented, 80)?;
                return Ok((bytes, final_w, final_h, true));
            }
        }
    }

    // 2. Full decode fallback (magic-byte format detection + full RAW decode)
    //    -> AVX2 SIMD resize to 320px FIRST -> THEN rotate the tiny 320px image (~400x faster!)
    match decode_image_with_raw_fallback(path, media_type) {
        Ok((raw_img, used_fallback)) => {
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
        Err(decode_err) => {
            // 3. OS / CLI codec fallback for HEIC / HEIF / AVIF / exotic RAWs
            if let Some(os_bytes) = generate_thumb_via_os_fallback(path, 320) {
                return Ok((os_bytes, 0, 0, media_type == "raw"));
            }
            Err(decode_err)
        }
    }
}

fn has_cli_tool(bin: &str, version_arg: &str) -> bool {
    let mut cmd = Command::new(bin);
    cmd.arg(version_arg)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn has_magick() -> bool {
    static MAGICK_OK: OnceLock<bool> = OnceLock::new();
    *MAGICK_OK.get_or_init(|| has_cli_tool("magick", "-version"))
}

fn has_dcraw() -> bool {
    static DCRAW_OK: OnceLock<bool> = OnceLock::new();
    *DCRAW_OK.get_or_init(|| has_cli_tool("dcraw", "-v"))
}

fn has_dcraw_emu() -> bool {
    static DCRAW_EMU_OK: OnceLock<bool> = OnceLock::new();
    *DCRAW_EMU_OK.get_or_init(|| has_cli_tool("dcraw_emu", "-version"))
}

/// Full native sensor-resolution RAW decoder (NO 2048px cap!):
/// Tries Windows Imaging Component (WIC / Microsoft Raw Image Extension) at 100% native resolution,
/// LibRaw `dcraw_emu` / `dcraw`, ImageMagick `magick`, macOS `sips`, and `ffmpeg` (full-res).
/// Returns `Some((jpeg_bytes, width, height))`.
pub fn decode_raw_full_resolution_jpeg(path: &Path, orientation: i32) -> Option<(Vec<u8>, u32, u32)> {
    // Helper: if the decoder returned unrotated landscape bytes for a portrait RAW (orientation 5..8),
    // rotate upright at 100% full resolution without downscaling.
    let ensure_upright = |bytes: Vec<u8>| -> Option<(Vec<u8>, u32, u32)> {
        let (w, h) = is_valid_browser_jpeg(&bytes)?;
        let (_, _, emb_orient, _, _) = parse_exif_from_slice(&bytes);
        if matches!(orientation, 5 | 6 | 7 | 8) && emb_orient <= 1 && w > h {
            if let Ok(img) = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg) {
                let oriented = apply_orientation(img, orientation);
                let (ow, oh) = oriented.dimensions();
                if let Ok(enc) = encode_jpeg_bytes(&oriented, 94) {
                    return Some((enc, ow, oh));
                }
            }
        } else if matches!(orientation, 2 | 3 | 4) && emb_orient <= 1 {
            if let Ok(img) = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg) {
                let oriented = apply_orientation(img, orientation);
                let (ow, oh) = oriented.dimensions();
                if let Ok(enc) = encode_jpeg_bytes(&oriented, 94) {
                    return Some((enc, ow, oh));
                }
            }
        }
        Some((bytes, w, h))
    };

    // 1. Windows Native WIC BitmapDecoder at 100% full sensor resolution (QualityLevel = 95, zero downscale)
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let tmp_out = std::env::temp_dir().join(format!(
            "picasso_raw_full_{}.jpg",
            uuid::Uuid::new_v4()
        ));
        let ps_script = r#"
Add-Type -AssemblyName PresentationCore
$src = $env:PICASSO_SRC_PATH
$dst = $env:PICASSO_DST_PATH
$inFs = [System.IO.File]::OpenRead($src)
try {
    $dec = [System.Windows.Media.Imaging.BitmapDecoder]::Create($inFs, [System.Windows.Media.Imaging.BitmapCreateOptions]::None, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
    $frame = $dec.Frames[0]
    if ($frame.Format -ne [System.Windows.Media.PixelFormats]::Bgr24) {
        $frame = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($frame, [System.Windows.Media.PixelFormats]::Bgr24, $null, 0)
    }
    $enc = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder
    $enc.QualityLevel = 95
    $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($frame))
    $outFs = [System.IO.File]::Open($dst, [System.IO.FileMode]::Create)
    try { $enc.Save($outFs) } finally { $outFs.Dispose() }
} finally {
    $inFs.Dispose()
}
"#;
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            ps_script,
        ])
        .env("PICASSO_SRC_PATH", path)
        .env("PICASSO_DST_PATH", &tmp_out)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000);

        let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
        let bytes = if ok { fs::read(&tmp_out).ok() } else { None };
        let _ = fs::remove_file(&tmp_out);
        if let Some(b) = bytes {
            if let Some(res) = ensure_upright(b) {
                return Some(res);
            }
        }
    }

    // 2. macOS native CoreImage RAW via `sips` at 100% full resolution (no -Z cap!)
    #[cfg(target_os = "macos")]
    {
        let tmp_out = std::env::temp_dir().join(format!(
            "picasso_sips_full_{}.jpg",
            uuid::Uuid::new_v4()
        ));
        let ok = Command::new("sips")
            .args(["-s", "format", "jpeg", "-s", "formatOptions", "94"])
            .arg(path)
            .arg("--out")
            .arg(&tmp_out)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let bytes = if ok { fs::read(&tmp_out).ok() } else { None };
        let _ = fs::remove_file(&tmp_out);
        if let Some(b) = bytes {
            if let Some(res) = ensure_upright(b) {
                return Some(res);
            }
        }
    }

    // 3. LibRaw `dcraw_emu` or `dcraw` (true full-sensor demosaicing with camera white balance)
    if has_dcraw_emu() {
        let mut cmd = Command::new("dcraw_emu");
        cmd.args(["-w", "-Z", "-"])
            .arg(path)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() && !output.stdout.is_empty() {
                if let Ok(img) = image::load_from_memory(&output.stdout) {
                    let (w, h) = img.dimensions();
                    if let Ok(enc) = encode_jpeg_bytes(&img, 94) {
                        return Some((enc, w, h));
                    }
                }
            }
        }
    } else if has_dcraw() {
        let mut cmd = Command::new("dcraw");
        cmd.args(["-c", "-w", "-q", "3"])
            .arg(path)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() && !output.stdout.is_empty() {
                if let Ok(img) = image::load_from_memory(&output.stdout) {
                    let (w, h) = img.dimensions();
                    if let Ok(enc) = encode_jpeg_bytes(&img, 94) {
                        return Some((enc, w, h));
                    }
                }
            }
        }
    }

    // 4. ImageMagick `magick` at 100% full resolution
    if has_magick() {
        let mut cmd = Command::new("magick");
        cmd.arg(path)
            .args(["-auto-orient", "-quality", "94", "jpeg:-"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                if let Some(res) = ensure_upright(output.stdout) {
                    return Some(res);
                }
            }
        }
    }

    // 5. FFmpeg at full resolution (no downscale!)
    if has_ffmpeg() {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-v", "error", "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-q:v",
                "2",
                "-",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                if let Some(res) = ensure_upright(output.stdout) {
                    return Some(res);
                }
            }
        }
    }

    None
}

/// Extract ALL structurally valid, browser-decodable embedded JPEG previews from a file,
/// ranked strictly by highest PIXEL RESOLUTION (`width * height` descending, then byte size descending).
/// Combines container-aware TIFF/SubIFD + Fujifilm RAF pointers with full-file SOF0/1/2 scanning,
/// and NEVER returns undecodable SOF3 lossless-JPEG RAW sensor streams!
pub fn extract_all_embedded_jpegs_from_raw_with_dims(path: &Path) -> Vec<(Vec<u8>, u32, u32)> {
    let Ok(data) = fs::read(path) else {
        return Vec::new();
    };
    let mut cands = extract_container_embedded_jpegs(&data);
    cands.extend(find_valid_embedded_jpegs_with_dims(&data, 0, 4 * 1024));

    // Sort strictly by pixel area descending (highest resolution first!), then byte length descending
    cands.sort_by(|a, b| {
        let area_a = (a.1 as u64) * (a.2 as u64);
        let area_b = (b.1 as u64) * (b.2 as u64);
        area_b.cmp(&area_a).then_with(|| b.0.len().cmp(&a.0.len()))
    });

    // Deduplicate identical slices found by both TIFF container walker and byte scanner
    let mut deduped: Vec<(Vec<u8>, u32, u32)> = Vec::new();
    let mut seen_ptrs = std::collections::HashSet::new();
    for (slice, w, h) in cands {
        if seen_ptrs.insert((slice.as_ptr() as usize, slice.len())) {
            deduped.push((slice.to_vec(), w, h));
        }
    }
    deduped
}

/// Extract ALL structurally valid, browser-decodable embedded JPEG previews sorted highest-resolution first.
pub fn extract_all_embedded_jpegs_from_raw(path: &Path) -> Vec<Vec<u8>> {
    extract_all_embedded_jpegs_from_raw_with_dims(path)
        .into_iter()
        .map(|(b, _, _)| b)
        .collect()
}

/// Check whether a JPEG byte stream already contains an EXIF APP1 (`Exif\0\0`) segment before SOS.
fn has_exif_app1(bytes: &[u8]) -> bool {
    let len = bytes.len();
    if len < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return false;
    }
    let mut pos = 2usize;
    while pos + 1 < len {
        if bytes[pos] != 0xFF {
            return false;
        }
        while pos < len && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= len {
            return false;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 || marker == 0x00 || marker == 0xD8 {
            return false;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            continue;
        }
        if pos + 2 > len {
            return false;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > len {
            return false;
        }
        if marker == 0xE1 && seg_len >= 8 && bytes.get(pos + 2..pos + 8) == Some(b"Exif\0\0") {
            return true;
        }
        pos += seg_len;
    }
    false
}

/// Zero-decode, zero-recompress EXIF Orientation injection (36 bytes): inserts a spec-compliant
/// APP1 `Exif\0\0` Orientation tag right after SOI (or after leading JFIF APP0) so Chromium/WebView2
/// rotates portrait RAW embedded JPEGs upright natively on decode with 0% quality loss and <0.05ms cost!
fn inject_exif_orientation_app1(bytes: Vec<u8>, orientation: i32) -> Vec<u8> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 || !(2..=8).contains(&orientation) {
        return bytes;
    }
    let mut insert_pos = 2usize;
    if bytes.len() >= 6 && bytes[2] == 0xFF && bytes[3] == 0xE0 {
        let app0_len = u16::from_be_bytes([bytes[4], bytes[5]]) as usize;
        if app0_len >= 2 && 4 + app0_len <= bytes.len() {
            insert_pos = 4 + app0_len;
        }
    }
    let o = orientation as u8;
    let app1: [u8; 36] = [
        0xFF, 0xE1, // APP1 marker
        0x00, 0x22, // Segment length = 34 (2 length + 32 payload)
        b'E', b'x', b'i', b'f', 0x00, 0x00, // "Exif\0\0"
        b'I', b'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, // Little-endian TIFF header, IFD0 @ +8
        0x01, 0x00, // IFD0 entry count = 1
        0x12, 0x01, // Tag 0x0112 (Orientation)
        0x03, 0x00, // Type 3 (SHORT)
        0x01, 0x00, 0x00, 0x00, // Count = 1
        o, 0x00, 0x00, 0x00, // Orientation value (SHORT LE)
        0x00, 0x00, 0x00, 0x00, // Next IFD = 0
    ];
    let mut out = Vec::with_capacity(bytes.len() + app1.len());
    out.extend_from_slice(&bytes[..insert_pos]);
    out.extend_from_slice(&app1);
    out.extend_from_slice(&bytes[insert_pos..]);
    out
}

/// Extract the highest-resolution browser-decodable embedded JPEG from a camera RAW file plus any
/// container-level orientation (e.g., Canon `.CR3` `CMT1`).
/// Uses seek-based container pointers first (<10ms, zero 50-100 MB full-file read!) and only falls back
/// to a full-file scan if container pointers yielded no `>= 1000px` embedded preview.
fn extract_best_embedded_jpeg_with_container_orient(
    path: &Path,
) -> Option<(Vec<u8>, u32, u32, Option<i32>)> {
    let (fast_best, container_orient) = extract_best_embedded_jpeg_fast_seek(path);
    if let Some((bytes, w, h)) = fast_best {
        if w.max(h) >= 1000 {
            return Some((bytes, w, h, container_orient));
        }
        // Fast seek only found a small (<1000px) thumbnail (e.g., Olympus ORF whose large PreviewImage
        // sits in a vendor MakerNote); check full-file scan and keep whichever has higher pixel area.
        if let Some((fb_bytes, fw, fh)) =
            extract_all_embedded_jpegs_from_raw_with_dims(path).into_iter().next()
        {
            if (fw as u64) * (fh as u64) > (w as u64) * (h as u64) {
                return Some((fb_bytes, fw, fh, container_orient));
            }
        }
        return Some((bytes, w, h, container_orient));
    }

    extract_all_embedded_jpegs_from_raw_with_dims(path)
        .into_iter()
        .next()
        .map(|(b, w, h)| (b, w, h, container_orient))
}

/// Extract the highest-resolution browser-decodable embedded JPEG preview from a camera RAW file.
pub fn extract_best_embedded_jpeg_from_raw(path: &Path) -> Option<(Vec<u8>, u32, u32)> {
    extract_best_embedded_jpeg_with_container_orient(path).map(|(b, w, h, _)| (b, w, h))
}

/// Extract the highest-resolution browser-decodable embedded JPEG bytes from a camera RAW file.
pub fn extract_embedded_jpeg_from_raw(path: &Path) -> Option<Vec<u8>> {
    extract_best_embedded_jpeg_from_raw(path).map(|(b, _, _)| b)
}

/// Orient an extracted embedded JPEG upright at 100% FULL RESOLUTION (zero downscaling!).
/// Zero-decode fast paths:
/// 1. Already upright (`orientation <= 1`) -> raw camera JPEG bytes untouched.
/// 2. Embedded JPEG already carries matching EXIF orientation -> WebView2 rotates natively.
/// 3. Camera pre-rotated portrait preview (`h > w`) -> raw camera JPEG bytes untouched.
/// 4. Embedded JPEG has no EXIF APP1 -> inject 36-byte EXIF Orientation APP1 (<0.05ms, zero quality loss!).
/// 5. Conflicting EXIF APP1 -> decode, rotate, and re-encode at Q=94.
fn orient_embedded_jpeg_full_res(bytes: Vec<u8>, w: u32, h: u32, orientation: i32) -> (Vec<u8>, u32, u32) {
    if orientation <= 1 {
        return (bytes, w, h);
    }
    let (out_w, out_h) = if matches!(orientation, 5 | 6 | 7 | 8) {
        (h, w)
    } else {
        (w, h)
    };
    // If the embedded JPEG already carries its own matching EXIF orientation tag, WebView2 rotates it natively!
    let (_, _, emb_orient, _, _) = parse_exif_from_slice(&bytes);
    if emb_orient == orientation {
        return (bytes, out_w, out_h);
    }
    // If RAW is portrait (orientation 5..8) and the embedded JPEG is ALREADY pre-rotated upright (h > w), keep zero-copy!
    if matches!(orientation, 5 | 6 | 7 | 8) && emb_orient <= 1 && h > w {
        return (bytes, w, h);
    }
    // Zero-decode fast path: when embedded JPEG has no EXIF APP1 segment (common in CR2/CR3/NEF SubIFD),
    // inject a 36-byte EXIF Orientation APP1 so WebView2 rotates it natively with zero recompression!
    if !has_exif_app1(&bytes) {
        let injected = inject_exif_orientation_app1(bytes, orientation);
        return (injected, out_w, out_h);
    }
    // Rare case: embedded JPEG carries a conflicting EXIF APP1 orientation -> physically orient pixels
    if let Ok(img) = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg) {
        let oriented = apply_orientation(img, orientation);
        let (ow, oh) = oriented.dimensions();
        if let Ok(enc) = encode_jpeg_bytes(&oriented, 94) {
            return (enc, ow, oh);
        }
    }
    (bytes, w, h)
}

/// Resolve the Full-Screen Lightbox Preview JPEG (`variant=preview`):
/// - For RAW files (FastStone-style "Embedded Preview Image (Fastest)" method):
///   1. Seeks directly to the highest pixel-resolution browser-decodable embedded JPEG (`JpgFromRaw` /
///      CR3 Track 1 / RAF full JPEG / `PreviewImage`, strictly rejecting `SOF3` lossless RAW sensor tiles)
///      in ~5-15ms without reading 50-100 MB of RAW Bayer data or spawning slow OS/CLI RAW demosaicers.
///   2. Serves the camera's full-resolution embedded JPEG at 100% native resolution (zero downscaling,
///      zero recompression via native EXIF Orientation APP1 when needed).
///   3. Only falls back to OS/CLI RAW decoding (`decode_raw_full_resolution_jpeg`) when a RAW file contains
///      NO valid browser-decodable embedded JPEG at all. (Users can press `A` in full-screen to load the
///      full demosaiced RAW via `variant=actual_raw` on demand.)
/// - For non-RAW files (large JPEGs, TIFFs, HEICs): decodes and orients at 100% full resolution (Q=94).
pub fn resolve_high_res_preview_jpeg(
    source_path: &Path,
    media_type: &str,
    orientation: i32,
    _asset_w: i32,
    _asset_h: i32,
) -> Option<(Vec<u8>, u32, u32)> {
    if media_type == "raw" {
        if let Some((emb_bytes, ew, eh, container_orient)) =
            extract_best_embedded_jpeg_with_container_orient(source_path)
        {
            let effective_orient = if orientation > 1 {
                orientation
            } else {
                container_orient.unwrap_or(1)
            };
            return Some(orient_embedded_jpeg_full_res(
                emb_bytes,
                ew,
                eh,
                effective_orient,
            ));
        }

        // Only if the RAW file has ZERO embedded browser-decodable JPEGs, decode actual RAW sensor data.
        decode_raw_full_resolution_jpeg(source_path, orientation)
    } else {
        match open_image_by_magic_bytes(source_path) {
            Ok(img) => {
                let oriented = apply_orientation(img, orientation);
                let (w, h) = oriented.dimensions();
                encode_jpeg_bytes(&oriented, 94).ok().map(|b| (b, w, h))
            }
            Err(_) => {
                // Fallback to full-res OS/CLI decoder (HEIC/HEIF/AVIF/16-bit TIFF)
                if let Some(res) = decode_raw_full_resolution_jpeg(source_path, orientation) {
                    return Some(res);
                }
                extract_best_embedded_jpeg_from_raw(source_path)
                    .map(|(b, w, h)| orient_embedded_jpeg_full_res(b, w, h, orientation))
            }
        }
    }
}

fn open_image_by_magic_bytes(path: &Path) -> Result<DynamicImage, String> {
    let reader = image::ImageReader::open(path)
        .map_err(|e| format!("Open failed: {}", e))?
        .with_guessed_format()
        .map_err(|e| format!("Format detection failed: {}", e))?;
    reader
        .decode()
        .map_err(|e| format!("Image decode failed: {}", e))
}

pub fn decode_image_with_raw_fallback(path: &Path, media_type: &str) -> Result<(DynamicImage, bool), String> {
    if media_type == "raw" {
        if let Some((jpeg_bytes, _, _)) = resolve_high_res_preview_jpeg(path, media_type, 1, 0, 0) {
            if let Ok(img) = image::load_from_memory_with_format(&jpeg_bytes, ImageFormat::Jpeg) {
                return Ok((img, true));
            }
        }
        let img = open_image_by_magic_bytes(path)
            .map_err(|e| format!("RAW decode failed: {}", e))?;
        Ok((img, false))
    } else {
        match open_image_by_magic_bytes(path) {
            Ok(img) => Ok((img, false)),
            Err(err) => {
                // Fallback: some non-standard TIFFs/HEICs/corrupt JPEGs still contain an intact embedded JPEG preview
                for jpeg_bytes in extract_all_embedded_jpegs_from_raw(path) {
                    if let Ok(img) = image::load_from_memory_with_format(&jpeg_bytes, ImageFormat::Jpeg) {
                        return Ok((img, true));
                    }
                }
                Err(err)
            }
        }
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

/// Clean EXIF ASCII text fields (fixes Nikon Z null-padded `LensModel` / `Make` / `Model` buffers
/// formatted by `kamadak-exif` as `"NIKKOR Z 800mm f/6.3 VR S", "", "", ""...` and strips stray quotes/NULs).
pub fn clean_exif_string(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('\0').trim();
    if trimmed.is_empty() {
        return None;
    }

    let body = trimmed
        .trim_end_matches("...")
        .trim()
        .trim_end_matches(',')
        .trim();

    let cleaned = if body.contains("\", \"") || body.contains("\",\"") {
        let normalized = body.replace("\",\"", "\", \"");
        let parts: Vec<&str> = normalized
            .split("\", \"")
            .map(|seg| seg.trim().trim_matches(|c| c == '"' || c == '\0').trim())
            .filter(|seg| !seg.is_empty())
            .collect();
        parts.join(" ")
    } else {
        body.trim_matches(|c| c == '"' || c == '\0')
            .trim()
            .to_string()
    };

    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn extract_exif_fields(exif: &exif::Exif) -> (Option<AssetExif>, Option<String>, i32, i32, i32) {
    let get_str = |tag: exif::Tag| -> Option<String> {
        let field = exif.get_field(tag, exif::In::PRIMARY)?;
        if let exif::Value::Ascii(ref vecs) = field.value {
            let parts: Vec<String> = vecs
                .iter()
                .map(|bytes| {
                    String::from_utf8_lossy(bytes)
                        .trim_matches(|c: char| c == '\0' || c == '"' || c.is_whitespace())
                        .to_string()
                })
                .filter(|s| !s.is_empty())
                .collect();
            if parts.is_empty() {
                return None;
            }
            return Some(parts.join(" "));
        }
        clean_exif_string(&field.display_value().to_string())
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
        .and_then(|raw| normalize_exif_timestamp(&raw))
        .or_else(|| get_str(exif::Tag::DateTimeDigitized).and_then(|raw| normalize_exif_timestamp(&raw)))
        .or_else(|| get_str(exif::Tag::DateTime).and_then(|raw| normalize_exif_timestamp(&raw)));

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
    let trimmed = raw.trim().trim_matches(|c| c == '"' || c == '\0').trim();
    if trimmed.is_empty() || trimmed.starts_with("0000") {
        return None;
    }

    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let utc = dt.with_timezone(&Utc);
        if (1900..=2100).contains(&utc.year()) {
            return Some(utc.to_rfc3339());
        }
        return None;
    }

    // Strip optional trailing timezone offset (e.g. "+02:00", "-05:00", "Z") while preserving YYYY-MM-DD
    let base = trimmed.trim_end_matches('Z').trim();
    let without_tz = if base.len() > 19 {
        let tail = &base[19..];
        if let Some(tz_pos) = tail.find(['+', '-']) {
            base[..19 + tz_pos].trim()
        } else {
            base
        }
    } else {
        base
    };

    let cleaned = without_tz.replace('/', ":").replace('T', " ");
    let formats = [
        "%Y:%m:%d %H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y:%m:%d %H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
    ];
    for fmt in formats {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&cleaned, fmt) {
            if (1900..=2100).contains(&dt.year()) {
                return Some(DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc).to_rfc3339());
            }
            return None;
        }
    }
    None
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
    if edit.auto_tone
        || edit.highlights.abs() > 0.01
        || edit.shadows.abs() > 0.01
        || edit.temperature.abs() > 0.01
    {
        let mut rgb = img.to_rgb8();
        let hi = edit.highlights as f32;
        let sh = edit.shadows as f32;
        let temp = edit.temperature as f32;
        let auto_boost = if edit.auto_tone { 1.06f32 } else { 1.0f32 };
        for p in rgb.pixels_mut() {
            let mut r = p[0] as f32 / 255.0;
            let mut g = p[1] as f32 / 255.0;
            let mut b = p[2] as f32 / 255.0;
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            if sh.abs() > 0.01 {
                let mask = (1.0 - luma).powi(2);
                let delta = sh * 0.28 * mask;
                r += delta;
                g += delta;
                b += delta;
            }
            if hi.abs() > 0.01 {
                let mask = luma.powi(2);
                let delta = hi * 0.28 * mask;
                r += delta;
                g += delta;
                b += delta;
            }
            if temp.abs() > 0.01 {
                r += temp * 0.10;
                b -= temp * 0.10;
            }
            if edit.auto_tone {
                r = (r - 0.5) * auto_boost + 0.52;
                g = (g - 0.5) * auto_boost + 0.52;
                b = (b - 0.5) * auto_boost + 0.52;
            }
            p[0] = (r.clamp(0.0, 1.0) * 255.0) as u8;
            p[1] = (g.clamp(0.0, 1.0) * 255.0) as u8;
            p[2] = (b.clamp(0.0, 1.0) * 255.0) as u8;
        }
        img = DynamicImage::ImageRgb8(rgb);
    }
    img
}

/// Generate a cached derivative on disk (`thumb` = 320px, `preview` = 100% full highest resolution in `preview_hq`).
pub fn ensure_derivative(
    source_path: &Path,
    media_type: &str,
    orientation: i32,
    cache_dir: &Path,
    asset_id: &str,
    variant: &str,
) -> Result<(PathBuf, u32, u32, bool), String> {
    if variant == "preview" {
        let out_dir = cache_dir.join("preview_hq");
        fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        let out_path = out_dir.join(format!("{}.jpg", asset_id));
        if let Ok(existing) = fs::read(&out_path) {
            if let Some((w, h)) = is_valid_browser_jpeg(&existing) {
                return Ok((out_path, w, h, media_type == "raw"));
            }
        }
        if let Some((bytes, w, h)) =
            resolve_high_res_preview_jpeg(source_path, media_type, orientation, 0, 0)
        {
            fs::write(&out_path, &bytes).map_err(|e| e.to_string())?;
            return Ok((out_path, w, h, media_type == "raw"));
        }
        return Err("Failed to generate high-resolution preview".to_string());
    }

    let max_edge = 320u32;
    let out_dir = cache_dir.join(variant);
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let out_path = out_dir.join(format!("{}.jpg", asset_id));
    if out_path.exists() {
        return Ok((out_path, max_edge, max_edge, media_type == "raw"));
    }

    match decode_image_with_raw_fallback(source_path, media_type) {
        Ok((raw_img, used_fallback)) => {
            let resized = fast_resize_simd(&raw_img, max_edge, false);
            let oriented = apply_orientation(resized, orientation);
            let (rw, rh) = oriented.dimensions();
            let bytes = encode_jpeg_bytes(&oriented, 80)?;
            fs::write(&out_path, bytes).map_err(|e| e.to_string())?;
            Ok((out_path, rw, rh, used_fallback))
        }
        Err(decode_err) => {
            if let Some(os_bytes) = generate_thumb_via_os_fallback(source_path, max_edge) {
                fs::write(&out_path, os_bytes).map_err(|e| e.to_string())?;
                return Ok((out_path, max_edge, max_edge, media_type == "raw"));
            }
            Err(decode_err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_minimal_jpeg(payload_len: usize, with_nested_app1_thumb: bool, multi_scan: bool) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8]; // SOI
        if with_nested_app1_thumb {
            // Embed a complete inner JPEG (with its own FF D8 .. FF D9) inside an APP1 segment
            let inner = make_minimal_jpeg(64, false, false);
            let seg_len = (inner.len() + 2) as u16;
            out.extend_from_slice(&[0xFF, 0xE1]);
            out.extend_from_slice(&seg_len.to_be_bytes());
            out.extend_from_slice(&inner);
        }
        // SOF0 segment (length = 11)
        out.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00]);
        // SOS segment (length = 8) + entropy payload with FF 00 byte-stuffing
        out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        out.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56]);
        out.resize(out.len() + payload_len, 0x55);
        if multi_scan {
            out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
            out.extend_from_slice(&[0xAB, 0xFF, 0x00, 0xCD]);
        }
        out.extend_from_slice(&[0xFF, 0xD9]); // EOI
        out
    }

    #[test]
    fn jpeg_walker_skips_nested_app1_thumbnail() {
        let jpg = make_minimal_jpeg(256, true, false);
        assert_eq!(find_jpeg_end(&jpg, 0), Some(jpg.len()));
        assert!(is_valid_jpeg_structure(&jpg));
    }

    #[test]
    fn jpeg_walker_handles_multi_scan_and_rejects_truncated() {
        let prog = make_minimal_jpeg(256, true, true);
        assert_eq!(find_jpeg_end(&prog, 0), Some(prog.len()));

        let truncated = &prog[..prog.len() - 10];
        assert_eq!(find_jpeg_end(truncated, 0), None);
        assert!(!is_valid_jpeg_structure(truncated));
    }

    #[test]
    fn embedded_finder_recovers_nested_thumb_when_outer_is_truncated() {
        let outer = make_minimal_jpeg(8192, true, false);
        // Truncate outer before its final EOI, but after the APP1 nested thumbnail ends
        let partial = &outer[..1000];
        let found = find_valid_embedded_jpegs(partial, 0, 32);
        assert_eq!(found.len(), 1);
        assert!(found[0].starts_with(&[0xFF, 0xD8, 0xFF]));
        assert!(found[0].ends_with(&[0xFF, 0xD9]));
    }

    #[test]
    fn jpeg_walker_rejects_sof3_lossless_raw_sensor_tiles() {
        // Simulate a Canon CR2 / DNG: large 14-bit SOF3 (0xC3) lossless Bayer sensor stream
        // alongside a real 8-bit SOF0 (0xC0) embedded preview JPEG.
        let mut sof3_tile = vec![0xFF, 0xD8];
        sof3_tile.extend_from_slice(&[0xFF, 0xC3, 0x00, 0x0B, 0x0E, 0x10, 0x00, 0x18, 0x00, 0x02, 0x01, 0x11, 0x00]);
        sof3_tile.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        sof3_tile.resize(sof3_tile.len() + 4096, 0x42);
        sof3_tile.extend_from_slice(&[0xFF, 0xD9]);
        assert!(find_browser_jpeg_end(&sof3_tile, 0).is_none());
        assert!(is_valid_browser_jpeg(&sof3_tile).is_none());

        let preview = make_minimal_jpeg(256, false, false);
        let mut combined = Vec::new();
        combined.extend_from_slice(&sof3_tile);
        combined.extend_from_slice(&preview);
        let found = find_valid_embedded_jpegs_with_dims(&combined, 0, 32);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1, 256);
        assert_eq!(found[0].2, 256);
    }

    fn make_sized_jpeg(w: u16, h: u16, payload_len: usize) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8];
        let hb = h.to_be_bytes();
        let wb = w.to_be_bytes();
        out.extend_from_slice(&[
            0xFF, 0xC0, 0x00, 0x0B, 0x08, hb[0], hb[1], wb[0], wb[1], 0x01, 0x01, 0x11, 0x00,
        ]);
        out.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        out.resize(out.len() + payload_len, 0x55);
        out.extend_from_slice(&[0xFF, 0xD9]);
        out
    }

    #[test]
    fn fast_seek_extracts_raf_and_tiff_and_cr3_highest_res_embedded_jpeg() {
        let tmp = std::env::temp_dir();

        // 1. Fujifilm RAF seek extraction
        let raf_path = tmp.join(format!("picasso_test_{}.raf", uuid::Uuid::new_v4()));
        let full_jpg = make_sized_jpeg(6000, 4000, 5000);
        let mut raf = vec![0u8; 128];
        raf[0..16].copy_from_slice(b"FUJIFILMCCD-RAW ");
        raf[84..88].copy_from_slice(&(128u32).to_be_bytes());
        raf[88..92].copy_from_slice(&(full_jpg.len() as u32).to_be_bytes());
        raf.extend_from_slice(&full_jpg);
        raf.resize(raf.len() + 4096, 0xAA); // Simulated raw sensor tail
        fs::write(&raf_path, &raf).unwrap();
        let got_raf = extract_best_embedded_jpeg_from_raw(&raf_path);
        let _ = fs::remove_file(&raf_path);
        let (b, w, h) = got_raf.expect("RAF embedded JPEG");
        assert_eq!((w, h), (6000, 4000));
        assert_eq!(b.len(), full_jpg.len());

        // 2. TIFF with small IFD0 thumb + SOF3 strip + large SubIFD full-res JPEG (picks 6000x4000!)
        let tiff_path = tmp.join(format!("picasso_test_{}.nef", uuid::Uuid::new_v4()));
        let small_jpg = make_sized_jpeg(640, 480, 10_000); // Larger byte size, smaller pixels!
        let mut sof3 = vec![0xFF, 0xD8];
        sof3.extend_from_slice(&[0xFF, 0xC3, 0x00, 0x0B, 0x0E, 0x10, 0x00, 0x18, 0x00, 0x02, 0x01, 0x11, 0x00]);
        sof3.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        sof3.resize(sof3.len() + 12_000, 0x33);
        sof3.extend_from_slice(&[0xFF, 0xD9]);

        // Layout: Header (8) | IFD0 (2 + 5*12 + 4 = 66) @ 8 | SubIFD (2 + 2*12 + 4 = 30) @ 74 | blobs @ 128
        let ifd0_off = 8u32;
        let sub_off = 74u32;
        let small_off = 128u32;
        let sof3_off = small_off + small_jpg.len() as u32;
        let full_off = sof3_off + sof3.len() as u32;

        let mut tiff = Vec::new();
        tiff.extend_from_slice(&[b'I', b'I', 0x2A, 0x00]);
        tiff.extend_from_slice(&ifd0_off.to_le_bytes());
        // IFD0: 5 entries (0x0111, 0x0117 -> SOF3; 0x014A -> SubIFD; 0x0201, 0x0202 -> small_jpg)
        tiff.extend_from_slice(&5u16.to_le_bytes());
        let push_entry = |buf: &mut Vec<u8>, tag: u16, typ: u16, cnt: u32, val: u32| {
            buf.extend_from_slice(&tag.to_le_bytes());
            buf.extend_from_slice(&typ.to_le_bytes());
            buf.extend_from_slice(&cnt.to_le_bytes());
            buf.extend_from_slice(&val.to_le_bytes());
        };
        push_entry(&mut tiff, 0x0111, 4, 1, sof3_off);
        push_entry(&mut tiff, 0x0117, 4, 1, sof3.len() as u32);
        push_entry(&mut tiff, 0x014A, 4, 1, sub_off);
        push_entry(&mut tiff, 0x0201, 4, 1, small_off);
        push_entry(&mut tiff, 0x0202, 4, 1, small_jpg.len() as u32);
        tiff.extend_from_slice(&0u32.to_le_bytes()); // next IFD
        assert_eq!(tiff.len(), sub_off as usize);
        // SubIFD: 2 entries (0x0201, 0x0202 -> full_jpg)
        tiff.extend_from_slice(&2u16.to_le_bytes());
        push_entry(&mut tiff, 0x0201, 4, 1, full_off);
        push_entry(&mut tiff, 0x0202, 4, 1, full_jpg.len() as u32);
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.resize(small_off as usize, 0);
        tiff.extend_from_slice(&small_jpg);
        tiff.extend_from_slice(&sof3);
        tiff.extend_from_slice(&full_jpg);
        fs::write(&tiff_path, &tiff).unwrap();
        let got_tiff = extract_best_embedded_jpeg_from_raw(&tiff_path);
        let _ = fs::remove_file(&tiff_path);
        let (tb, tw, th) = got_tiff.expect("TIFF SubIFD embedded JPEG");
        assert_eq!((tw, th), (6000, 4000));
        assert_eq!(tb.len(), full_jpg.len());

        // 3. Canon CR3 ISO-BMFF (moov/trak Track 1 full-res JPEG + uuid/PRVW medium preview + CMT1 orientation)
        let cr3_path = tmp.join(format!("picasso_test_{}.cr3", uuid::Uuid::new_v4()));
        let mk_box = |btype: &[u8; 4], payload: &[u8]| -> Vec<u8> {
            let mut v = Vec::with_capacity(8 + payload.len());
            v.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
            v.extend_from_slice(btype);
            v.extend_from_slice(payload);
            v
        };
        let ftyp = mk_box(b"ftyp", b"crx \x00\x00\x00\x01crx isom");
        // Build CMT1 (TIFF IFD0 with Orientation = 6)
        let mut cmt1_tiff = Vec::new();
        cmt1_tiff.extend_from_slice(&[b'I', b'I', 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00]);
        cmt1_tiff.extend_from_slice(&1u16.to_le_bytes());
        push_entry(&mut cmt1_tiff, 0x0112, 3, 1, 6);
        cmt1_tiff.extend_from_slice(&0u32.to_le_bytes());
        let cmt1_box = mk_box(b"CMT1", &cmt1_tiff);
        let mut meta_uuid_payload = vec![
            0x85, 0xC0, 0xB6, 0x87, 0x82, 0x0F, 0x11, 0xE0, 0x81, 0x11, 0xF4, 0xCE, 0x46, 0x2B,
            0x6A, 0x48,
        ];
        meta_uuid_payload.extend_from_slice(&cmt1_box);
        let meta_uuid_box = mk_box(b"uuid", &meta_uuid_payload);

        let med_jpg = make_sized_jpeg(1620, 1080, 4500);
        let mut prvw_uuid_payload = vec![
            0xEA, 0xF4, 0x2B, 0x5E, 0x1C, 0x98, 0x4B, 0x88, 0xB9, 0xFB, 0xB7, 0xDC, 0x40, 0x6E,
            0x4D, 0x16, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        let mut prvw_inner = vec![0u8; 16];
        prvw_inner.extend_from_slice(&med_jpg);
        prvw_uuid_payload.extend_from_slice(&mk_box(b"PRVW", &prvw_inner));
        let prvw_uuid_box = mk_box(b"uuid", &prvw_uuid_payload);

        // Compute mdat JPEG offset after ftyp + moov + prvw_uuid + mdat header (8 bytes)
        let build_moov = |mdat_jpeg_off: u64| -> Vec<u8> {
            let mut stsz_p = vec![0u8; 16];
            stsz_p[8..12].copy_from_slice(&1u32.to_be_bytes());
            stsz_p[12..16].copy_from_slice(&(full_jpg.len() as u32).to_be_bytes());
            let mut co64_p = vec![0u8; 16];
            co64_p[4..8].copy_from_slice(&1u32.to_be_bytes());
            co64_p[8..16].copy_from_slice(&mdat_jpeg_off.to_be_bytes());
            let mut stbl_p = mk_box(b"stsz", &stsz_p);
            stbl_p.extend_from_slice(&mk_box(b"co64", &co64_p));
            let minf = mk_box(b"minf", &mk_box(b"stbl", &stbl_p));
            let mdia = mk_box(b"mdia", &minf);
            let trak = mk_box(b"trak", &mdia);
            let mut moov_p = meta_uuid_box.clone();
            moov_p.extend_from_slice(&trak);
            mk_box(b"moov", &moov_p)
        };
        let moov_len = build_moov(0).len() as u64;
        let mdat_jpeg_off = ftyp.len() as u64 + moov_len + prvw_uuid_box.len() as u64 + 8;
        let moov = build_moov(mdat_jpeg_off);
        let mdat = mk_box(b"mdat", &full_jpg);
        let mut cr3 = Vec::new();
        cr3.extend_from_slice(&ftyp);
        cr3.extend_from_slice(&moov);
        cr3.extend_from_slice(&prvw_uuid_box);
        cr3.extend_from_slice(&mdat);
        fs::write(&cr3_path, &cr3).unwrap();
        let got_cr3 = extract_best_embedded_jpeg_with_container_orient(&cr3_path);
        let _ = fs::remove_file(&cr3_path);
        let (cb, cw, ch, corient) = got_cr3.expect("CR3 Track 1 embedded JPEG");
        assert_eq!((cw, ch), (6000, 4000));
        assert_eq!(cb.len(), full_jpg.len());
        assert_eq!(corient, Some(6));
    }

    #[test]
    fn exif_orientation_app1_injection_preserves_valid_jpeg() {
        let raw_jpg = make_sized_jpeg(6000, 4000, 256);
        assert!(!has_exif_app1(&raw_jpg));
        let oriented = inject_exif_orientation_app1(raw_jpg, 6);
        assert!(has_exif_app1(&oriented));
        assert_eq!(is_valid_browser_jpeg(&oriented), Some((6000, 4000)));
        let (_, _, parsed_orient, _, _) = parse_exif_from_slice(&oriented);
        assert_eq!(parsed_orient, 6);
    }

    #[test]
    fn exif_timestamp_normalization_handles_edge_cases() {
        assert_eq!(
            normalize_exif_timestamp("2019:07:14 18:22:05").as_deref(),
            Some("2019-07-14T18:22:05+00:00")
        );
        assert_eq!(
            normalize_exif_timestamp("2021-05-12 14:22:01.456+02:00").as_deref(),
            Some("2021-05-12T14:22:01.456+00:00")
        );
        assert_eq!(normalize_exif_timestamp("0000:00:00 00:00:00"), None);
        assert_eq!(normalize_exif_timestamp(""), None);
    }
}
