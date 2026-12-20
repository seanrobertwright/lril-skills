//! The Rust writer, tested against a temporary folder. These cover the same behaviours as the
//! Electron writer's tests in `template-tests/electron-writer.test.mjs`.

mod support;

use std::collections::BTreeSet;
use std::fs;

use feature_tracking_tauri_writer_tests::writer::{Batch, RunWriter, RunWriterOptions};
use support::*;

fn writer(dir: &TempDir, run: &str, max_bytes: Option<u64>) -> RunWriter {
    RunWriter::new(RunWriterOptions { dir: dir.path().to_path_buf(), run: run.to_string(), started_at: STARTED, max_bytes })
        .unwrap()
}

fn name(run: &str) -> String {
    format!("events-2026-12-18-{run}.jsonl")
}

// --- run files ---------------------------------------------------------------------------------

#[test]
fn writes_one_file_per_run_one_record_per_line() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    w.append(&record(2, RUN_A)).unwrap();
    w.close();
    let files = snapshot(dir.path());
    assert_eq!(files.keys().cloned().collect::<Vec<_>>(), vec![name(RUN_A)]);
    let text = &files[&name(RUN_A)];
    let expected: String = [record(1, RUN_A), record(2, RUN_A)]
        .iter()
        .map(|r| format!("{}\n", serde_json::to_string(r).unwrap()))
        .collect();
    assert_eq!(text, &expected);
}

#[test]
fn writes_the_v1_fields_in_order() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    let mut r = record(1, RUN_A);
    r.user = Some("sam".to_string());
    w.append(&r).unwrap();
    w.close();
    assert_eq!(
        snapshot(dir.path())[&name(RUN_A)],
        format!(
            "{{\"v\":1,\"ts\":\"2026-12-18T09:30:00.000Z\",\"seq\":1,\"name\":\"export.finished\",\"props\":{{\"format\":\"pdf\",\"ms\":1}},\"install\":\"{INSTALL}\",\"run\":\"{RUN_A}\",\"app\":\"0.4.0\",\"os\":\"windows 11\",\"runtime\":\"tauri\",\"dev\":false,\"user\":\"sam\"}}\n"
        )
    );
}

#[test]
fn stamps_its_own_per_run_seq_ignoring_the_seq_it_was_given() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    for seq in [7, 7, 1] {
        w.append(&record(seq, RUN_A)).unwrap();
    }
    w.close();
    assert_eq!(seqs(&snapshot(dir.path())[&name(RUN_A)]), vec![1, 2, 3]);
}

#[test]
fn gives_a_second_run_its_own_file() {
    let dir = TempDir::new("ft-rust-writer");
    let mut a = writer(&dir, RUN_A, None);
    a.append(&record(1, RUN_A)).unwrap();
    a.close();
    let mut b = writer(&dir, RUN_B, None);
    b.append(&record(1, RUN_B)).unwrap();
    b.close();
    assert_eq!(snapshot(dir.path()).keys().cloned().collect::<Vec<_>>(), vec![name(RUN_A), name(RUN_B)]);
}

#[test]
fn appends_to_the_file_already_there_for_the_run() {
    let dir = TempDir::new("ft-rust-writer");
    let mut first = writer(&dir, RUN_A, None);
    first.append(&record(1, RUN_A)).unwrap();
    first.close();
    let mut again = writer(&dir, RUN_A, None);
    again.append(&record(2, RUN_A)).unwrap();
    again.close();
    assert_eq!(lines(&snapshot(dir.path())[&name(RUN_A)]).len(), 2);
}

#[test]
fn creates_the_log_folder_if_missing() {
    let dir = TempDir::new("ft-rust-writer");
    let nested = dir.path().join("logs").join("deeper");
    let mut w = RunWriter::new(RunWriterOptions { dir: nested.clone(), run: RUN_A.to_string(), started_at: STARTED, max_bytes: None })
        .unwrap();
    w.append(&record(1, RUN_A)).unwrap();
    w.close();
    assert_eq!(fs::read_dir(&nested).unwrap().count(), 1);
}

#[test]
fn starts_a_new_part_at_the_size_cap_and_never_splits_a_record() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, Some(line_bytes(&record(1, RUN_A)) * 2));
    for seq in 1..=5 {
        w.append(&record(seq, RUN_A)).unwrap();
    }
    w.close();
    let files = snapshot(dir.path());
    let names: Vec<_> = files.keys().cloned().collect();
    assert_eq!(
        names,
        vec![
            name(RUN_A),
            format!("events-2026-12-18-{RUN_A}.part2.jsonl"),
            format!("events-2026-12-18-{RUN_A}.part3.jsonl"),
        ]
    );
    let parts: Vec<Vec<u64>> = names.iter().map(|n| seqs(&files[n])).collect();
    assert_eq!(parts, vec![vec![1, 2], vec![3, 4], vec![5]]);
}

#[test]
fn writes_a_record_larger_than_the_cap_into_its_own_part() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, Some(10));
    w.append(&record(1, RUN_A)).unwrap();
    w.append(&record(2, RUN_A)).unwrap();
    w.close();
    let files = snapshot(dir.path());
    assert_eq!(files.len(), 2);
    assert_eq!(files.values().map(|t| lines(t).len()).sum::<usize>(), 2);
}

#[test]
fn rejects_a_run_id_that_could_escape_the_log_folder() {
    let dir = TempDir::new("ft-rust-writer");
    for run in ["../evil", "", "a/b", "a\\b", "-x"] {
        let result =
            RunWriter::new(RunWriterOptions { dir: dir.path().to_path_buf(), run: run.to_string(), started_at: STARTED, max_bytes: None });
        let error = result.err().unwrap_or_else(|| panic!("accepted run id {run:?}"));
        assert!(error.contains("run id"), "{error}");
    }
}

#[test]
fn rejects_a_size_cap_of_zero() {
    let dir = TempDir::new("ft-rust-writer");
    let result =
        RunWriter::new(RunWriterOptions { dir: dir.path().to_path_buf(), run: RUN_A.to_string(), started_at: STARTED, max_bytes: Some(0) });
    assert!(result.err().unwrap().contains("max_bytes"));
}

// --- current_file and finished -----------------------------------------------------------------

#[test]
fn treats_every_run_file_except_the_current_one_as_finished() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();

    let mut w = writer(&dir, RUN_A, Some(line_bytes(&record(1, RUN_A))));
    w.append(&record(1, RUN_A)).unwrap();
    w.append(&record(2, RUN_A)).unwrap();

    assert_eq!(w.current_file(), dir.path().join(format!("events-2026-12-18-{RUN_A}.part2.jsonl")));
    let finished = w.finished().unwrap();
    assert_eq!(finished.iter().map(|b| b.id.clone()).collect::<Vec<_>>(), vec![name(RUN_A), name(RUN_B)]);
    for batch in &finished {
        assert_eq!(batch.file, dir.path().join(&batch.id));
    }
}

#[test]
fn names_the_current_file_before_anything_is_written() {
    let dir = TempDir::new("ft-rust-writer");
    let w = writer(&dir, RUN_A, None);
    assert_eq!(w.current_file(), dir.path().join(name(RUN_A)));
    assert!(w.finished().unwrap().is_empty());
}

#[test]
fn ignores_files_in_the_log_folder_that_are_not_run_files() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    fs::write(dir.path().join("main.log"), "other logger").unwrap();
    fs::write(dir.path().join("events-notes.txt"), "x").unwrap();
    fs::create_dir(dir.path().join(format!("events-2026-12-18-{RUN_B}.jsonl"))).unwrap();
    assert!(w.finished().unwrap().is_empty());
}

// --- mark_sent ---------------------------------------------------------------------------------

fn batch(id: &str, file: std::path::PathBuf) -> Batch {
    Batch { id: id.to_string(), file }
}

#[test]
fn mark_sent_moves_a_finished_file_into_sent_and_drops_it_from_finished() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();

    let before = snapshot(dir.path());
    let listed = w.finished().unwrap().remove(0);
    w.mark_sent(&listed).unwrap();

    let after = snapshot(dir.path());
    assert_eq!(after[&format!("sent/{}", listed.id)], before[&listed.id]);
    assert!(!after.contains_key(&listed.id));
    assert!(w.finished().unwrap().is_empty());
}

#[test]
fn mark_sent_refuses_the_current_file() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    let id = name(RUN_A);
    let error = w.mark_sent(&batch(&id, dir.path().join(&id))).unwrap_err();
    assert!(error.contains("not a finished run file"), "{error}");
}

#[test]
fn mark_sent_refuses_an_id_that_is_not_a_finished_run_file_in_the_log_folder() {
    let dir = TempDir::new("ft-rust-writer");
    let w = writer(&dir, RUN_A, None);
    for id in ["../outside.jsonl", "sent/x.jsonl", "events-missing.jsonl", "main.log", ""] {
        let error = w.mark_sent(&batch(id, dir.path().join(id))).unwrap_err();
        assert!(error.contains("not a finished run file"), "{id}: {error}");
    }
}

#[test]
fn mark_sent_never_trusts_the_batch_file_path() {
    let dir = TempDir::new("ft-rust-writer");
    let outside = TempDir::new("ft-rust-outside");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    let victim = outside.path().join("precious.txt");
    fs::write(&victim, "keep me").unwrap();

    let w = writer(&dir, RUN_A, None);
    let listed = w.finished().unwrap().remove(0);
    w.mark_sent(&batch(&listed.id, victim.clone())).unwrap();
    assert_eq!(fs::read_to_string(&victim).unwrap(), "keep me");
    assert!(snapshot(dir.path()).contains_key(&format!("sent/{}", listed.id)));

    let victim_id = victim.to_string_lossy().to_string();
    assert!(w.mark_sent(&batch(&victim_id, victim.clone())).unwrap_err().contains("not a finished run file"));
    assert_eq!(fs::read_to_string(&victim).unwrap(), "keep me");
}

#[test]
fn mark_sent_refuses_an_id_already_in_sent_by_either_spelling() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    let w = writer(&dir, RUN_A, None);
    let listed = w.finished().unwrap().remove(0);
    w.mark_sent(&listed).unwrap();
    assert!(w.mark_sent(&listed).unwrap_err().contains("not a finished run file"));
    let sent_id = format!("sent/{}", listed.id);
    assert!(w.mark_sent(&batch(&sent_id, dir.path().join(&sent_id))).unwrap_err().contains("not a finished run file"));
    assert!(snapshot(dir.path()).contains_key(&sent_id));
}

#[test]
fn mark_sent_refuses_to_overwrite_a_file_already_in_sent() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    let w = writer(&dir, RUN_A, None);
    let listed = w.finished().unwrap().remove(0);
    w.mark_sent(&listed).unwrap();
    let mut again = writer(&dir, RUN_B, None);
    again.append(&record(2, RUN_B)).unwrap();
    again.close();
    assert!(w.mark_sent(&listed).unwrap_err().contains("already in sent"));
    let files = snapshot(dir.path());
    assert_eq!(lines(&files[&format!("sent/{}", listed.id)]).len(), 1);
    assert_eq!(lines(&files[&listed.id]).len(), 1);
}

// --- export ------------------------------------------------------------------------------------

#[test]
fn export_zips_every_run_file_including_sent_and_the_current_file_so_far() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    let listed = w.finished().unwrap().remove(0);
    w.mark_sent(&listed).unwrap();
    w.append(&record(2, RUN_A)).unwrap();

    let files = snapshot(dir.path());
    let entries = read_zip(&w.export().unwrap());
    let unzipped: std::collections::BTreeMap<String, String> =
        entries.iter().map(|(n, d)| (n.clone(), String::from_utf8(d.clone()).unwrap())).collect();
    assert_eq!(unzipped, files);
    assert_eq!(unzipped.keys().cloned().collect::<Vec<_>>(), vec![name(RUN_A), format!("sent/{}", name(RUN_B))]);
}

#[test]
fn export_copies_rather_than_moves() {
    let dir = TempDir::new("ft-rust-writer");
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    let before = snapshot(dir.path());
    w.export().unwrap();
    assert_eq!(snapshot(dir.path()), before);
}

#[test]
fn export_is_an_empty_zip_when_nothing_has_been_written() {
    let dir = TempDir::new("ft-rust-writer");
    let w = writer(&dir, RUN_A, None);
    assert!(read_zip(&w.export().unwrap()).is_empty());
}

// --- nothing is ever deleted -------------------------------------------------------------------

#[test]
fn keeps_every_line_ever_written_through_parts_runs_mark_sent_and_export() {
    let dir = TempDir::new("ft-rust-writer");
    let cap = line_bytes(&record(1, RUN_A)) * 2;
    let mut written = Vec::new();
    let mut old = writer(&dir, RUN_B, Some(cap));
    for seq in 1..=3 {
        old.append(&record(seq, RUN_B)).unwrap();
        written.push(serde_json::to_string(&record(seq, RUN_B)).unwrap());
    }
    old.close();

    let mut w = writer(&dir, RUN_A, Some(cap));
    let mut seen: BTreeSet<String> = snapshot(dir.path()).keys().cloned().collect();
    for seq in 1..=5 {
        w.append(&record(seq, RUN_A)).unwrap();
        written.push(serde_json::to_string(&record(seq, RUN_A)).unwrap());
        for listed in w.finished().unwrap() {
            w.mark_sent(&listed).unwrap();
            seen.remove(&listed.id);
            seen.insert(format!("sent/{}", listed.id));
        }
        w.export().unwrap();
        let now: BTreeSet<String> = snapshot(dir.path()).keys().cloned().collect();
        for name in &seen {
            assert!(now.contains(name), "{name} disappeared");
        }
        seen = now;
    }
    w.close();

    let mut kept: Vec<String> = snapshot(dir.path()).values().flat_map(|t| lines(t).into_iter().map(String::from).collect::<Vec<_>>()).collect();
    kept.sort();
    written.sort();
    assert_eq!(kept, written);
}

// --- links are never followed ------------------------------------------------------------------

#[test]
fn a_link_named_like_a_run_file_is_not_listed_moved_or_exported() {
    let dir = TempDir::new("ft-rust-writer");
    let outside = TempDir::new("ft-rust-outside");
    let secret = outside.path().join("secret.txt");
    fs::write(&secret, "not a run file").unwrap();
    let link = dir.path().join(name(RUN_B));
    if !link_file(&secret, &link) {
        return;
    }
    let mut w = writer(&dir, RUN_A, None);
    w.append(&record(1, RUN_A)).unwrap();
    assert!(w.finished().unwrap().is_empty());
    assert!(w.mark_sent(&batch(&name(RUN_B), link.clone())).unwrap_err().contains("not a finished run file"));
    let names: Vec<String> = read_zip(&w.export().unwrap()).into_iter().map(|(n, _)| n).collect();
    assert_eq!(names, vec![name(RUN_A)]);
    assert_eq!(fs::read_to_string(&secret).unwrap(), "not a run file");
}

#[test]
fn never_writes_the_current_file_through_a_link() {
    let dir = TempDir::new("ft-rust-writer");
    let outside = TempDir::new("ft-rust-outside");
    let target = outside.path().join("elsewhere.jsonl");
    if !link_file(&target, &dir.path().join(name(RUN_A))) {
        return;
    }
    let mut w = writer(&dir, RUN_A, None);
    assert!(w.append(&record(1, RUN_A)).unwrap_err().contains("link"));
    assert!(!target.exists());
}

#[test]
fn refuses_a_sent_folder_that_is_a_link_for_mark_sent_and_export() {
    let dir = TempDir::new("ft-rust-writer");
    let outside = TempDir::new("ft-rust-outside");
    fs::write(outside.path().join(name(RUN_B)), "outside\n").unwrap();
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    if !link_dir(outside.path(), &dir.path().join("sent")) {
        return;
    }
    let w = writer(&dir, RUN_A, None);
    let listed = w.finished().unwrap().remove(0);
    assert!(w.mark_sent(&listed).unwrap_err().contains("link or not a folder"));
    assert!(w.export().unwrap_err().contains("link or not a folder"));
    assert_eq!(lines(&fs::read_to_string(dir.path().join(&listed.id)).unwrap()).len(), 1);
    assert_eq!(fs::read_to_string(outside.path().join(name(RUN_B))).unwrap(), "outside\n");
}

#[test]
fn mark_sent_never_replaces_a_dangling_link_in_sent() {
    let dir = TempDir::new("ft-rust-writer");
    let mut old = writer(&dir, RUN_B, None);
    old.append(&record(1, RUN_B)).unwrap();
    old.close();
    fs::create_dir(dir.path().join("sent")).unwrap();
    let dangling = dir.path().join("sent").join(name(RUN_B));
    if !link_file(&dir.path().join("missing.jsonl"), &dangling) {
        return;
    }
    let w = writer(&dir, RUN_A, None);
    let listed = w.finished().unwrap().remove(0);
    assert!(w.mark_sent(&listed).unwrap_err().contains("already in sent"));
    assert_eq!(lines(&fs::read_to_string(dir.path().join(&listed.id)).unwrap()).len(), 1);
    assert!(fs::symlink_metadata(&dangling).unwrap().file_type().is_symlink());
}

// --- the copy fallback, for a file system without hard links ----------------------------------

use std::io::Write as _;

use feature_tracking_tauri_writer_tests::writer::move_no_replace_with;

fn no_hard_links(_: &std::path::Path, _: &std::path::Path) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "no hard links here"))
}

fn full_copy(source: &mut fs::File, target: &mut fs::File) -> std::io::Result<()> {
    std::io::copy(source, target).map(|_| ())
}

/// A copy that writes part of the file and then fails, as a full disk would.
fn copy_that_fails_part_way(_: &mut fs::File, target: &mut fs::File) -> std::io::Result<()> {
    target.write_all(b"half a rec")?;
    Err(std::io::Error::new(std::io::ErrorKind::StorageFull, "disk full"))
}

#[test]
fn without_hard_links_a_move_copies_then_removes_the_old_name() {
    let dir = TempDir::new("ft-rust-writer");
    let from = dir.path().join("from.jsonl");
    let to = dir.path().join("to.jsonl");
    fs::write(&from, "a record\n").unwrap();
    assert!(move_no_replace_with(&from, &to, no_hard_links, full_copy).unwrap());
    assert_eq!(fs::read_to_string(&to).unwrap(), "a record\n");
    assert!(!from.exists());
}

#[test]
fn without_hard_links_a_move_never_replaces_what_is_there() {
    let dir = TempDir::new("ft-rust-writer");
    let from = dir.path().join("from.jsonl");
    let to = dir.path().join("to.jsonl");
    fs::write(&from, "new\n").unwrap();
    fs::write(&to, "already there\n").unwrap();
    assert!(!move_no_replace_with(&from, &to, no_hard_links, full_copy).unwrap());
    assert_eq!(fs::read_to_string(&to).unwrap(), "already there\n");
    assert_eq!(fs::read_to_string(&from).unwrap(), "new\n");
}

#[test]
fn without_hard_links_a_copy_that_fails_part_way_leaves_nothing_at_the_target() {
    let dir = TempDir::new("ft-rust-writer");
    let from = dir.path().join("from.jsonl");
    let to = dir.path().join("to.jsonl");
    fs::write(&from, "a record\n").unwrap();
    assert!(move_no_replace_with(&from, &to, no_hard_links, copy_that_fails_part_way).unwrap_err().contains("disk full"));
    assert!(fs::symlink_metadata(&to).is_err(), "the partial copy was left at the target");
    assert_eq!(fs::read_to_string(&from).unwrap(), "a record\n");
    // With the partial copy gone, a later move succeeds.
    assert!(move_no_replace_with(&from, &to, no_hard_links, full_copy).unwrap());
}
