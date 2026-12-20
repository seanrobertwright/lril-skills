// feature-tracking template: tauri-rust/zip.rs v1
//! A small zip encoder for the usage-data export, with no crate. Entries are stored, not
//! compressed: run files are small, and this keeps the code short. Entry names are UTF-8 and use
//! `/` between folders. Every entry carries the fixed DOS date 1980-01-01, because the records
//! inside hold their own timestamps. No zip64: an export of 4 GiB or more, or of 65535 files or
//! more, is an error. The fields stop one short of their maximum (0xffff entries, 0xffffffff
//! bytes), because a reader takes those values to mean zip64, and the analyser refuses zip64. The
//! Electron encoder (`electron/zip.ts`) has the same limits.

pub struct ZipEntry {
    pub name: String,
    pub data: Vec<u8>,
}

const UTF8_FLAG: u16 = 0x0800;
const STORED: u16 = 0;
const VERSION: u16 = 20;
const DOS_TIME: u16 = 0;
const DOS_DATE: u16 = (1 << 5) | 1; // 1980-01-01

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 { 0xedb8_8320 ^ (crc >> 1) } else { crc >> 1 };
        }
    }
    !crc
}

fn u16_le(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn u32_le(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn fits_u32(n: usize, what: &str) -> Result<u32, String> {
    u32::try_from(n).ok().filter(|v| *v != u32::MAX).ok_or_else(|| format!("zip: {what} is over 4 GiB"))
}

pub fn zip(entries: &[ZipEntry]) -> Result<Vec<u8>, String> {
    let count = u16::try_from(entries.len()).ok().filter(|n| *n != u16::MAX).ok_or("zip: more than 65534 entries")?;
    let mut out = Vec::new();
    let mut central = Vec::new();
    for entry in entries {
        let name = entry.name.as_bytes();
        let name_len = u16::try_from(name.len()).map_err(|_| format!("zip: entry name too long: {}", entry.name))?;
        let size = fits_u32(entry.data.len(), &entry.name)?;
        let offset = fits_u32(out.len(), "the archive")?;
        let crc = crc32(&entry.data);

        u32_le(&mut out, 0x0403_4b50);
        u16_le(&mut out, VERSION);
        u16_le(&mut out, UTF8_FLAG);
        u16_le(&mut out, STORED);
        u16_le(&mut out, DOS_TIME);
        u16_le(&mut out, DOS_DATE);
        u32_le(&mut out, crc);
        u32_le(&mut out, size);
        u32_le(&mut out, size);
        u16_le(&mut out, name_len);
        u16_le(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(&entry.data);

        u32_le(&mut central, 0x0201_4b50);
        u16_le(&mut central, VERSION);
        u16_le(&mut central, VERSION);
        u16_le(&mut central, UTF8_FLAG);
        u16_le(&mut central, STORED);
        u16_le(&mut central, DOS_TIME);
        u16_le(&mut central, DOS_DATE);
        u32_le(&mut central, crc);
        u32_le(&mut central, size);
        u32_le(&mut central, size);
        u16_le(&mut central, name_len);
        u16_le(&mut central, 0); // extra
        u16_le(&mut central, 0); // comment
        u16_le(&mut central, 0); // disk
        u16_le(&mut central, 0); // internal attributes
        u32_le(&mut central, 0); // external attributes
        u32_le(&mut central, offset);
        central.extend_from_slice(name);
    }
    let central_offset = fits_u32(out.len(), "the archive")?;
    let central_size = fits_u32(central.len(), "the central directory")?;
    out.extend_from_slice(&central);
    u32_le(&mut out, 0x0605_4b50);
    u16_le(&mut out, 0);
    u16_le(&mut out, 0);
    u16_le(&mut out, count);
    u16_le(&mut out, count);
    u32_le(&mut out, central_size);
    u32_le(&mut out, central_offset);
    u16_le(&mut out, 0);
    fits_u32(out.len(), "the archive")?;
    Ok(out)
}
