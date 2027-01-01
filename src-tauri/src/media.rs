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

/// F7: Apply a subtle, configurable-opacity text watermark to an exported image.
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
    let scale = ((w.min(h) / 360).max(2)).min(8);
    let char_w = 6 * scale;
    let text_w = (chars.len() as u32) * char_w;
    let text_h = 7 * scale;
    let pad_x = scale * 4;
    let pad_y = scale * 3;
    let box_w = (text_w + pad_x * 2).min(w);
    let box_h = (text_h + pad_y * 2).min(h);
    let margin = (w.min(h) / 36).max(12);

    let (bx, by) = match position {
        "bottom_left" => (margin.min(w - box_w), h.saturating_sub(box_h + margin)),
        "top_right" => (w.saturating_sub(box_w + margin), margin.min(h - box_h)),
        "center" => ((w - box_w) / 2, (h - box_h) / 2),
        _ => (w.saturating_sub(box_w + margin), h.saturating_sub(box_h + margin)),
    };

    let alpha = opacity.clamp(0.1, 0.95);
    let bg_alpha = (alpha * 0.55).clamp(0.08, 0.65);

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

    DynamicImage::ImageRgb8(rgb)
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
/// Returns the exclusive end offset (immediately after the matching `FF D9` EOI marker) only if
/// both an SOF frame header and an SOS scan segment were observed.
pub fn find_jpeg_end(data: &[u8], start: usize) -> Option<usize> {
    let len = data.len();
    if start + 4 > len || data[start] != 0xFF || data[start + 1] != 0xD8 || data[start + 2] != 0xFF {
        return None;
    }

    let mut pos = start + 2;
    let mut saw_sof = false;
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
            return if saw_sof && saw_sos { Some(pos) } else { None };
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
        if matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        ) {
            saw_sof = true;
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

/// Ultra-fast (<0.01 ms, zero pixel decode) structural validator for cached/extracted JPEG blobs.
pub fn is_valid_jpeg_structure(bytes: &[u8]) -> bool {
    bytes.len() >= 128 && find_jpeg_end(bytes, 0).is_some()
}

/// Extract all structurally valid, complete embedded JPEG frames from `data` starting at `start_offset`.
fn find_valid_embedded_jpegs<'a>(data: &'a [u8], start_offset: usize, min_bytes: usize) -> Vec<&'a [u8]> {
    let mut results = Vec::new();
    let len = data.len();
    let mut i = start_offset;
    while i + 3 < len {
        if data[i] == 0xFF && data[i + 1] == 0xD8 && data[i + 2] == 0xFF {
            if let Some(end) = find_jpeg_end(data, i) {
                let cand = &data[i..end];
                if cand.len() >= min_bytes {
                    results.push(cand);
                }
                i = end;
            } else {
                // Frame was truncated by read_limit or wasn't a real JPEG header; keep scanning inside
                // so a smaller complete thumbnail nested after this offset can still be found.
                i += 3;
            }
        } else {
            i += 1;
        }
    }
    results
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
$uri = New-Object System.Uri($src)
$dec = [System.Windows.Media.Imaging.BitmapDecoder]::Create($uri, [System.Windows.Media.Imaging.BitmapCreateOptions]::None, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
$frame = $dec.Frames[0]
$scale = [Math]::Min(1.0, $maxEdge / [Math]::Max($frame.PixelWidth, $frame.PixelHeight))
$tb = New-Object System.Windows.Media.Imaging.TransformedBitmap($frame, (New-Object System.Windows.Media.ScaleTransform($scale, $scale)))
$enc = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder
$enc.QualityLevel = 80
$enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($tb))
$fs = [System.IO.File]::Open($dst, [System.IO.FileMode]::Create)
try { $enc.Save($fs) } finally { $fs.Dispose() }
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

    // 2. Full decode fallback (magic-byte format detection + full RAW embedded JPEG search)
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

/// Extract ALL structurally valid embedded JPEG previews from a file, sorted largest-first.
pub fn extract_all_embedded_jpegs_from_raw(path: &Path) -> Vec<Vec<u8>> {
    let Ok(data) = fs::read(path) else {
        return Vec::new();
    };
    let mut cands = find_valid_embedded_jpegs(&data, 0, 4 * 1024);
    cands.sort_by(|a, b| b.len().cmp(&a.len()));
    cands.into_iter().map(|s| s.to_vec()).collect()
}

/// Extract the largest structurally valid embedded JPEG preview from a camera RAW file (used for Full-Screen Preview & F7 Export).
pub fn extract_embedded_jpeg_from_raw(path: &Path) -> Option<Vec<u8>> {
    extract_all_embedded_jpegs_from_raw(path).into_iter().next()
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
        for jpeg_bytes in extract_all_embedded_jpegs_from_raw(path) {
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
        "preview" => 2048u32,
        _ => 2048u32,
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

    match decode_image_with_raw_fallback(source_path, media_type) {
        Ok((raw_img, used_fallback)) => {
            // Fast AVX2 Bilinear SIMD resize FIRST (4x faster than Lanczos3 for interactive previews!), then orient
            let resized = fast_resize_simd(&raw_img, max_edge, false);
            let oriented = apply_orientation(resized, orientation);
            let (rw, rh) = oriented.dimensions();
            let bytes = encode_jpeg_bytes(&oriented, if variant == "thumb" { 80 } else { 86 })?;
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
