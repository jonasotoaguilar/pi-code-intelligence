// Read-only hot-path probe for ADR-0014 T12: scan TS/JS sources, read bytes,
// hash bytes (FNV-1a 64) and count lines. No AST/resolver claims; std-only.
use std::env;
use std::fs;
use std::path::Path;
use std::time::Instant;

const SKIP_DIRS: &[&str] = &[".git", "node_modules", "dist", "build", "target", ".codegraph"];
const EXTS: &[&str] = &["ts", "tsx", "js", "jsx", "mjs", "cjs"];

fn walk(dir: &Path, files: &mut u64, bytes: &mut u64, lines: &mut u64, hash: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if ft.is_dir() {
            if SKIP_DIRS.contains(&name.as_ref()) {
                continue;
            }
            walk(&entry.path(), files, bytes, lines, hash);
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let ok_ext = entry
            .path()
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| EXTS.contains(&e));
        if !ok_ext {
            continue;
        }
        let Ok(data) = fs::read(entry.path()) else { continue };
        *files += 1;
        *bytes += data.len() as u64;
        for &b in &data {
            if b == b'\n' {
                *lines += 1;
            }
            *hash ^= b as u64;
            *hash = hash.wrapping_mul(1099511628211);
            if *hash == 0 {
                *hash = 0xcbf29ce484222325;
            }
        }
    }
}

fn vm_hwm_kb() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmHWM:") {
            return rest.split_whitespace().next().and_then(|n| n.parse().ok());
        }
    }
    None
}

fn main() {
    let root = env::args().nth(1).unwrap_or_else(|| ".".to_string());
    let start = Instant::now();
    let (mut files, mut bytes, mut lines, mut hash) = (0u64, 0u64, 0u64, 0xcbf29ce484222325u64);
    walk(Path::new(&root), &mut files, &mut bytes, &mut lines, &mut hash);
    let ms = start.elapsed().as_secs_f64() * 1000.0;
    println!(
        "{{\"impl\":\"rust-std\",\"root\":{:?},\"files\":{},\"bytes\":{},\"lines\":{},\"fnv1a\":\"{:016x}\",\"elapsed_ms\":{:.2},\"max_rss_kb\":{:?}}}",
        root, files, bytes, lines, hash, ms, vm_hwm_kb()
    );
}
