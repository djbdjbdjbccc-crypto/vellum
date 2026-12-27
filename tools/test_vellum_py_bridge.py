import base64
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

import vellum_py_bridge as bridge


class TestVellumPyBridge(unittest.TestCase):
    def test_xlsx_export_and_import_as_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            xlsx_bytes = bridge.build_xlsx_bytes(
                "Roadmap",
                ["任务", "工时", "完成"],
                [["Rust 核心", 12, True], ["Python 扩展", 6, False]],
            )
            self.assertGreater(len(xlsx_bytes), 500)

            sheets = bridge.parse_xlsx_sheets(xlsx_bytes)
            self.assertEqual(len(sheets), 1)
            self.assertEqual(sheets[0][0], "Roadmap")
            self.assertEqual(len(sheets[0][1]), 3)

            res = bridge.cmd_import(
                {
                    "vault_root": str(root),
                    "filename": "sprint.xlsx",
                    "data_base64": base64.b64encode(xlsx_bytes).decode("ascii"),
                    "target_folder": "Imports",
                    "csv_as_database": True,
                }
            )
            self.assertEqual(res["detected_format"], "xlsx")
            self.assertEqual(len(res["created_paths"]), 3)  # _database.json + 2 rows
            self.assertTrue((root / "Imports/sprint/_database.json").exists())

    def test_notion_zip_migration_strips_uuids_and_rewrites_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.writestr(
                    "Home 1234567890abcdef1234567890abcdef.md",
                    "# Home\n\nSee [Spec](Spec%20abcdef1234567890abcdef1234567890.md)\n",
                )
                zf.writestr(
                    "Spec abcdef1234567890abcdef1234567890.md",
                    "# Spec\n\nDetails here.\n",
                )
                zf.writestr("Tasks 11111111111111111111111111111111.csv", "Name,Hours\nTask1,5\n")

            res = bridge.import_notion_zip(root, buf.getvalue(), "Migrated")
            self.assertEqual(res["detected_format"], "notion-zip")
            self.assertTrue((root / "Migrated/Home.md").exists())
            home_txt = (root / "Migrated/Home.md").read_text(encoding="utf-8")
            self.assertIn("[[Spec]]", home_txt)
            self.assertTrue((root / "Migrated/Tasks/_database.json").exists())

    def test_vault_health_auditor(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "A.md").write_text("# A\n\nLink to [[MissingPage]] and [[B]] #dev", encoding="utf-8")
            (root / "B.md").write_text("# B\n\nBack here.", encoding="utf-8")
            (root / "Orphan.md").write_text("# Orphan\n\nNobody links here.", encoding="utf-8")
            (root / "assets").mkdir()
            (root / "assets/unused.png").write_bytes(b"PNG")

            report = bridge.audit_vault_health(root)
            self.assertEqual(report["summary"]["total_notes"], 3)
            self.assertEqual(report["summary"]["broken_links_count"], 1)
            self.assertEqual(report["summary"]["orphan_notes_count"], 1)
            self.assertEqual(report["summary"]["unused_assets_count"], 1)
            self.assertEqual(report["broken_links"][0]["target"], "MissingPage")

    def test_import_rejects_traversal_zip_slip_and_secret_extensions(self):
        with tempfile.TemporaryDirectory() as outer:
            outer_path = Path(outer)
            vault = outer_path / "vault"
            vault.mkdir()
            xlsx_bytes = bridge.build_xlsx_bytes("Sheet", ["A", "B"], [["1", "2"]])

            # 1. Reject target_folder traversal / absolute / hidden dirs
            for bad_folder in ["../outside", ".vellum/plugins", "/abs/dir", "C:\\Windows"]:
                with self.assertRaises(ValueError):
                    bridge.cmd_import(
                        {
                            "vault_root": str(vault),
                            "filename": "test.xlsx",
                            "data_base64": base64.b64encode(xlsx_bytes).decode("ascii"),
                            "target_folder": bad_folder,
                            "csv_as_database": True,
                        }
                    )

            # 2. Reject unsupported local source_path extensions (.env) and protected config files
            secret = outer_path / "credentials.env"
            secret.write_text("SECRET=123", encoding="utf-8")
            with self.assertRaises(ValueError):
                bridge.cmd_import(
                    {
                        "vault_root": str(vault),
                        "source_path": str(secret),
                        "target_folder": "Imports",
                    }
                )

            dot_vellum_xlsx = vault / ".vellum" / "hidden.xlsx"
            dot_vellum_xlsx.parent.mkdir(parents=True, exist_ok=True)
            dot_vellum_xlsx.write_bytes(xlsx_bytes)
            with self.assertRaises(ValueError):
                bridge.cmd_import(
                    {
                        "vault_root": str(vault),
                        "source_path": str(dot_vellum_xlsx),
                        "target_folder": "Imports",
                    }
                )

            # 3. Notion ZIP blocks ZIP-slip entries while still importing valid entries
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.writestr("../../escaped.md", "# Pwned")
                zf.writestr("../../escaped.png", b"PNG")
                zf.writestr("Safe 1234567890abcdef1234567890abcdef.md", "# Safe")

            res = bridge.import_notion_zip(vault, buf.getvalue(), "NotionSafe")
            self.assertTrue((vault / "NotionSafe/Safe.md").exists())
            self.assertFalse((outer_path / "escaped.md").exists())
            self.assertFalse((outer_path / "escaped.png").exists())
            self.assertEqual(len(res["created_paths"]), 1)

    def test_notion_zip_blocks_deep_nesting_and_zip_bomb(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = Path(tmp)

            # 1. Deeply nested ZIP (> 3 levels) must be rejected cleanly
            payload = io.BytesIO()
            with zipfile.ZipFile(payload, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("Leaf.md", "# Deep")
            nested_bytes = payload.getvalue()
            for lvl in range(4):
                outer = io.BytesIO()
                with zipfile.ZipFile(outer, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                    zf.writestr(f"layer_{lvl}.zip", nested_bytes)
                nested_bytes = outer.getvalue()

            with self.assertRaises(ValueError) as ctx_depth:
                bridge.import_notion_zip(vault, nested_bytes, "DeepNest")
            self.assertIn("嵌套层数", str(ctx_depth.exception))

            # 2. Highly compressible single-entry ZIP bomb (> 32 MiB uncompressed) must be rejected
            bomb = io.BytesIO()
            with zipfile.ZipFile(bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("bomb.md", b"A" * (33 * 1024 * 1024))
            with self.assertRaises(ValueError) as ctx_size:
                bridge.import_notion_zip(vault, bomb.getvalue(), "ZipBomb")
            self.assertIn("安全上限", str(ctx_size.exception))


if __name__ == "__main__":
    unittest.main()
