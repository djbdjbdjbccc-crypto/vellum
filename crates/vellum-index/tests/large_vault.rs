use std::fs;
use tempfile::tempdir;
use vellum_core::Vault;
use vellum_index::VaultIndex;

#[test]
fn parallel_reads_preserve_order_links_and_external_updates() {
    let dir = tempdir().unwrap();
    let vault = Vault::open(dir.path()).unwrap();
    for i in (0..129).rev() {
        fs::write(
            dir.path().join(format!("project-{i:03}.md")),
            format!("---\ntitle: 方案 {i}\n---\n\nreviewitem{i} [[方案 128]]"),
        )
        .unwrap();
    }
    fs::write(dir.path().join(".private.md"), "hiddenitem").unwrap();
    let index = VaultIndex::open(&vault).unwrap();
    assert_eq!(index.rebuild_all(&vault).unwrap(), 129);
    let tree = vault.build_tree().unwrap();
    assert_eq!(tree.len(), 129);
    for (i, item) in tree.iter().enumerate() {
        assert_eq!(item.name, format!("方案 {i}"));
        assert_eq!(item.path, format!("project-{i:03}.md"));
    }
    assert_eq!(
        index.resolve_link_target("方案 128").unwrap().as_deref(),
        Some("project-128.md")
    );
    assert_eq!(index.get_backlinks("project-128.md").unwrap().linked.len(), 128);
    assert!(index.search("hiddenitem", 10).unwrap().is_empty());
    let changed = dir.path().join("project-128.md");
    fs::write(&changed, "---\ntitle: 外部修改\n---\n\nexternalupdate").unwrap();
    fs::remove_file(dir.path().join("project-000.md")).unwrap();
    assert_eq!(index.rebuild_all(&vault).unwrap(), 128);
    assert_eq!(vault.build_tree().unwrap().last().unwrap().name, "外部修改");
    assert!(index.resolve_link_target("方案 128").unwrap().is_none());
    assert!(index.get_backlinks("project-128.md").unwrap().linked.is_empty());
    assert_eq!(index.search("externalupdate", 1).unwrap()[0].path, "project-128.md");
}

#[test]
fn late_duplicate_makes_a_previously_unique_alias_ambiguous() {
    let dir = tempdir().unwrap();
    let vault = Vault::open(dir.path()).unwrap();
    let index = VaultIndex::open(&vault).unwrap();
    for path in ["a.md", "z.md"] {
        fs::write(dir.path().join(path), "---\naliases: [Roadmap]\n---\n").unwrap();
    }
    fs::write(dir.path().join("b.md"), "[[Roadmap]] [[a]]").unwrap();
    assert_eq!(index.rebuild_all(&vault).unwrap(), 3);
    let links = index.get_backlinks("a.md").unwrap().linked;
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].target_raw, "a");
}
