"""Build a self-contained course in the supplied temporary directory."""
from pathlib import Path
import sys
from docx import Document
from docx.shared import RGBColor
from pptx import Presentation
from reportlab.pdfgen.canvas import Canvas

root = Path(sys.argv[1])
root.mkdir()
for i in range(12):
    doc = Document()
    doc.add_heading("第四章 死锁" if not i else f"第{i+10}章 调度", 1)
    doc.add_paragraph("必背：死锁条件：互斥、请求与保持、不剥夺、循环等待" if not i else f"策略{i}：先来先服务")
    doc.add_paragraph("不是必考：时间片").runs[0].font.color.rgb = RGBColor(255, 0, 0)
    doc.add_table(rows=1, cols=1).cell(0, 0).text = f"资源编号：{i}"
    doc.save(root / f"word{i:02}.docx")

for i in range(6):
    canvas = Canvas(str(root / f"paper{i}.pdf"))
    canvas.drawString(80, 690, f"Question {i}: CPU")
    canvas.showPage()
    canvas.drawString(80, 690, "Memory: RAM")
    canvas.save()
for i in range(3):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = f"第{i+20}章 内存"
    slide.placeholders[1].text = "分页：固定长度"
    slide.notes_slide.notes_text_frame.text = f"讲稿：备注{i}"
    deck.save(root / f"slides{i}.pptx")
(root / "note.md").write_text("# 第四章 死锁\n死锁条件：互斥、请求与保持、不剥夺、循环等待", "utf8")
(root / "qa.md").write_text("问：进程是什么？\n答：执行中的程序。", "utf8")
(root / "a.txt").write_text("中断：暂停当前执行", "utf8")
(root / "b.txt").write_text("进程状态：就绪", "utf8")
(root / "duplicate.docx").write_bytes((root / "word01.docx").read_bytes())
(root / "other").mkdir()
(root / "other/a.txt").write_text("同名异文：测试", "utf8")
blank = Canvas(str(root / "scan.pdf"))
blank.rect(30, 30, 90, 90)
blank.save()
locked = Canvas(str(root / "locked.pdf"), encrypt="example")
locked.drawString(50, 50, "hidden")
locked.save()
(root / "broken.docx").write_bytes(b"broken")
