from __future__ import annotations

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import threading
from typing import Any
from urllib.parse import urlparse
import zipfile

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from ask_workbench import eval_runner
from ask_workbench.ask_workbench_db import AskWorkbenchDB, normalize_turns
from ask_workbench.config import Settings
from ask_workbench.main import create_app


def _make_png_bytes(width: int = 80, height: int = 60, color: tuple[int, int, int] = (237, 23, 31)) -> bytes:
    img = Image.new("RGB", (width, height), color)
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_webp_b64(width: int = 120, height: int = 68, color: tuple[int, int, int] = (0, 71, 66)) -> str:
    img = Image.new("RGB", (width, height), color)
    buf = BytesIO()
    img.save(buf, format="WEBP")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _make_sample_pptx_bytes(*, include_overlap: bool = False) -> bytes:
    """Create a valid 2-slide 16:9 .pptx in memory with text, chart, table, and an embedded PNG picture."""
    png_data = _make_png_bytes(160, 120, (5, 99, 193))

    presentation_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>"""

    pres_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>"""

    overlap_shape = ""
    if include_overlap:
        overlap_shape = """
      <p:sp>
        <p:nvSpPr><p:cNvPr id="9" name="OverlappingBox"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6400800" cy="1371600"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"/><a:t>Clashing box text</a:t></a:r></a:p></p:txBody>
      </p:sp>"""

    slide1_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8F9FA"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Title 1"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="ctrTitle"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6400800" cy="1371600"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/><a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="3600" b="1"><a:solidFill><a:srgbClr val="ED171F"/></a:solidFill><a:latin typeface="Hando"/></a:rPr><a:t>BEA Q3 Cloud FinOps</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      {overlap_shape}
      <p:pic>
        <p:nvPicPr><p:cNvPr id="3" name="Brand Swatch"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="8229600" y="914400"/><a:ext cx="2743200" cy="2057400"/></a:xfrm></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>"""

    slide1_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>"""

    notes1_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
         xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
    <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Opening speaker notes for CFO briefing.</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:notes>"""

    slide2_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 2"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="365760"/><a:ext cx="10800000" cy="822960"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2400"/><a:t>Savings Breakdown</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="Savings Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="685800" y="1500000"/><a:ext cx="5200000" cy="2400000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tr h="370840"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Category</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Savings</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
            <a:tr h="370840"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>CUDs</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>$2.4M</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="5" name="Cost Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="6200000" y="1500000"/><a:ext cx="5200000" cy="3600000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart r:id="rIdChart1"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>"""

    slide2_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>"""

    chart1_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"
              xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Monthly Spend</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:tx><c:v>Q3 Spend</c:v></c:tx>
          <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Jul</c:v></c:pt><c:pt idx="1"><c:v>Aug</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>10.2</c:v></c:pt><c:pt idx="1"><c:v>8.7</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>"""

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("ppt/presentation.xml", presentation_xml)
        zf.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
        zf.writestr("ppt/slides/slide1.xml", slide1_xml)
        zf.writestr("ppt/slides/_rels/slide1.xml.rels", slide1_rels)
        zf.writestr("ppt/notesSlides/notesSlide1.xml", notes1_xml)
        zf.writestr("ppt/slides/slide2.xml", slide2_xml)
        zf.writestr("ppt/slides/_rels/slide2.xml.rels", slide2_rels)
        zf.writestr("ppt/charts/chart1.xml", chart1_xml)
        zf.writestr("ppt/media/image1.png", png_data)
    return buf.getvalue()


def test_normalize_turns_preserves_multimodal_attachments_and_assertions(tmp_path: Path) -> None:
    raw = {
        "id": "PPT-001",
        "turns": [
            {
                "question": "Create a deck from this chart and spreadsheet.",
                "attachments": [
                    {
                        "name": "brand.png",
                        "mime_type": "image/png",
                        "fixture_id": "fx_123",
                        "size_bytes": 512,
                    },
                    {
                        "name": "metrics.xlsx",
                        "gcs_uri": "gs://bucket/metrics.xlsx",
                    },
                ],
                "assertions": {
                    "required_tools": ["ContentStorylineAgent", "export_final_pptx"],
                    "min_slides": 3,
                    "require_pptx": True,
                },
                "expected_answer": "Storyline outline",
                "expected_behavior": "Call ContentStorylineAgent",
            }
        ],
    }
    turns = normalize_turns(raw)
    assert len(turns) == 1
    assert len(turns[0]["attachments"]) == 2
    assert turns[0]["attachments"][0]["fixture_id"] == "fx_123"
    assert turns[0]["attachments"][0]["mime_type"] == "image/png"
    assert (
        turns[0]["attachments"][1]["mime_type"]
        == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert turns[0]["assertions"]["required_tools"] == [
        "ContentStorylineAgent",
        "export_final_pptx",
    ]

    db = AskWorkbenchDB(tmp_path / "test.db")
    db.create_project("PPT", {"dev": str(tmp_path)}, project_id="ppt")
    suite = db.upsert_suite("ppt", "dev", "PPT Suite", config={"endpoint": "http://localhost:8080/chat"})
    db.upsert_cases(suite["id"], [raw])
    detail = db.get_case_detail(suite["id"], "PPT-001")
    assert len(detail["turns"][0]["attachments"]) == 2
    assert detail["turns"][0]["assertions"]["min_slides"] == 3


def test_build_request_body_adk_multimodal_inline_data(tmp_path: Path) -> None:
    png_file = tmp_path / "logo.png"
    png_bytes = _make_png_bytes()
    png_file.write_bytes(png_bytes)

    body = eval_runner._build_request_body(
        history_turns=[],
        question="Use this logo and file",
        req_cfg={"format": "adk-reasoning-engine"},
        session_id="sess-1",
        user_id="user-1",
        attachments=[
            {
                "name": "logo.png",
                "mime_type": "image/png",
                "data_b64": base64.b64encode(png_bytes).decode("ascii"),
            },
            {
                "name": "deck.pptx",
                "mime_type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                "data_b64": base64.b64encode(b"PK\x03\x04dummy").decode("ascii"),
            },
        ],
    )
    msg = body["input"]["message"]
    assert isinstance(msg, dict)
    assert msg["role"] == "user"
    assert msg["parts"][0] == {"text": "Use this logo and file"}
    assert msg["parts"][1]["inline_data"]["mime_type"] == "image/png"
    assert msg["parts"][1]["inline_data"]["display_name"] == "logo.png"
    assert msg["parts"][2]["inline_data"]["display_name"] == "deck.pptx"


def test_pptx_inspector_python_and_image_rendering(tmp_path: Path) -> None:
    from ask_workbench.pptx_inspector import extract_html_embedded_images, inspect_pptx_file

    pptx_path = tmp_path / "out.pptx"
    pptx_path.write_bytes(_make_sample_pptx_bytes(include_overlap=True))
    out_img_dir = tmp_path / "slides"

    info = inspect_pptx_file(pptx_path, output_images_dir=out_img_dir, file_prefix="deck_slide")
    assert info["slide_count"] == 2
    assert info["aspect_ratio"] == "16:9"
    assert info["charts_count"] == 1
    assert info["tables_count"] == 1
    assert info["media_count"] == 1
    assert "Hando" in info["fonts"]
    assert "BEA Q3 Cloud FinOps" in info["slides"][0]["text"]
    assert "Opening speaker notes" in info["slides"][0]["notes"]
    assert any("overlap" in w.lower() for w in info["slides"][0]["qa_warnings"])
    assert info["slides"][1]["charts"][0]["title"] == "Monthly Spend"
    assert info["slides"][1]["tables"][0]["rows"] == 2
    assert "BEA Q3 Cloud FinOps" in info["python_repr"]
    assert len(info["rendered_images"]) == 2
    for img_meta in info["rendered_images"]:
        p = Path(img_meta["path"])
        assert p.is_file() and p.stat().st_size > 200

    # HTML preview embedded WebP extractor
    b64_1 = _make_webp_b64()
    b64_2 = _make_webp_b64(color=(237, 23, 31))
    html_sample = f"""
    <html><body>
      <section id="panel-option_1">
        <img class="slide-wysiwyg-img" src="data:image/webp;base64,{b64_1}" />
        <img class="slide-wysiwyg-img" src="data:image/webp;base64,{b64_2}" />
      </section>
    </body></html>
    """
    extracted = extract_html_embedded_images(html_sample, tmp_path / "html_imgs")
    assert len(extracted) == 2
    assert extracted[0]["option"] == "option_1"
    assert (tmp_path / "html_imgs" / extracted[0]["filename"]).is_file()


@pytest.mark.asyncio
async def test_run_eval_batch_captures_tools_session_html_and_pptx_for_judge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Full simulated PPT Generator flow: fixture input -> tool calls -> HTML mockup -> PPTX -> session state -> multimodal Judge."""
    b64_slide = _make_webp_b64()
    html_bytes = f"""<!doctype html><html><body>
      <section id="panel-option_1"><img src="data:image/webp;base64,{b64_slide}" /></section>
    </body></html>""".encode("utf-8")
    pptx_bytes = _make_sample_pptx_bytes(include_overlap=False)

    class MockServerHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path.endswith("/design_options_preview.html"):
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(html_bytes)))
                self.end_headers()
                self.wfile.write(html_bytes)
                return
            if parsed.path.endswith("/final_deck.pptx"):
                self.send_response(200)
                self.send_header(
                    "Content-Type",
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                )
                self.send_header("Content-Length", str(len(pptx_bytes)))
                self.end_headers()
                self.wfile.write(pptx_bytes)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            parsed = urlparse(self.path)
            host_port = f"http://127.0.0.1:{self.server.server_port}"

            if parsed.path.endswith(":query"):
                method = body.get("class_method")
                if method == "create_session":
                    out = {"output": {"id": "ppt-sess-1"}}
                elif method == "get_session":
                    out = {
                        "output": {
                            "id": "ppt-sess-1",
                            "state": {
                                "uploaded_files": {"brand.png": {"mime_type": "image/png"}},
                                "slide_mutation_logs": [{"action": "add_slide", "slide_index": 0}],
                                "visual_critique_history": [{"round": 1, "score": 0.96, "verdict": "PASS"}],
                                "latest_html_preview": {"url": f"{host_port}/design_options_preview.html"},
                                "exported_presentations": [
                                    {
                                        "filename": "final_deck.pptx",
                                        "download_url": f"{host_port}/final_deck.pptx",
                                        "verification_receipt": {"passed": True, "slide_count": 2},
                                    }
                                ],
                            },
                        }
                    }
                else:
                    out = {"output": {}}
                data = json.dumps(out).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if parsed.path.endswith(":streamQuery"):
                msg = (body.get("input") or {}).get("message")
                if isinstance(msg, dict):
                    # Turn 1 had attachment -> returns HTML preview via tool call
                    events = [
                        {
                            "author": "OrchestratorAgent",
                            "content": {
                                "role": "model",
                                "parts": [
                                    {
                                        "function_call": {
                                            "id": "fc_1",
                                            "name": "DesignOptionsAgent",
                                            "args": {"theme": "BEA Solar"},
                                        }
                                    }
                                ],
                            },
                        },
                        {
                            "author": "OrchestratorAgent",
                            "content": {
                                "role": "model",
                                "parts": [
                                    {
                                        "function_response": {
                                            "id": "fc_1",
                                            "name": "DesignOptionsAgent",
                                            "response": {"html_preview_url": f"{host_port}/design_options_preview.html"},
                                        }
                                    }
                                ],
                            },
                            "actions": {"state_delta": {"design_candidates": [{"option_id": "option_1"}]}},
                        },
                        {
                            "author": "OrchestratorAgent",
                            "partial": False,
                            "content": {
                                "role": "model",
                                "parts": [
                                    {"text": f"Preview ready: [Open Preview]({host_port}/design_options_preview.html)"}
                                ],
                            },
                        },
                    ]
                else:
                    # Turn 2 locks option -> exports pptx
                    events = [
                        {
                            "author": "OrchestratorAgent",
                            "content": {
                                "role": "model",
                                "parts": [
                                    {
                                        "function_call": {
                                            "id": "fc_2",
                                            "name": "export_final_pptx",
                                            "args": {"option_id": "option_1"},
                                        }
                                    }
                                ],
                            },
                        },
                        {
                            "author": "OrchestratorAgent",
                            "content": {
                                "role": "model",
                                "parts": [
                                    {
                                        "function_response": {
                                            "id": "fc_2",
                                            "name": "export_final_pptx",
                                            "response": {"download_url": f"{host_port}/final_deck.pptx"},
                                        }
                                    }
                                ],
                            },
                        },
                        {
                            "author": "OrchestratorAgent",
                            "partial": False,
                            "content": {
                                "role": "model",
                                "parts": [
                                    {"text": f"Done! [Download PowerPoint (.pptx)]({host_port}/final_deck.pptx)"}
                                ],
                            },
                        },
                    ]
                payload = "\n".join(json.dumps(ev) for ev in events).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), MockServerHandler)
    thr = threading.Thread(target=srv.serve_forever, daemon=True)
    thr.start()

    captured_judge_contents: list[Any] = []

    class FakeJudgeModels:
        async def generate_content(self, *, model: str, contents: Any, config: Any) -> Any:
            captured_judge_contents.append(contents)

            class Resp:
                text = json.dumps(
                    {
                        "status": "PASS",
                        "score": 1.0,
                        "behavior_check": "PASS - Tools called and deck inspected.",
                        "answer_check": "PASS - Deck matches requirements.",
                        "comment": "PASS",
                    }
                )

            return Resp()

    class FakeJudgeAio:
        models = FakeJudgeModels()

    class FakeJudgeClient:
        aio = FakeJudgeAio()

    async def fake_judge_client(_cfg: Any) -> Any:
        return FakeJudgeClient()

    monkeypatch.setattr(eval_runner, "_get_judge_client_async", fake_judge_client)

    try:
        base_url = f"http://127.0.0.1:{srv.server_port}"
        fixtures_dir = tmp_path / "fixtures"
        artifacts_dir = tmp_path / "artifacts"
        fixtures_dir.mkdir()
        (fixtures_dir / "fx_logo__brand.png").write_bytes(_make_png_bytes())

        db = AskWorkbenchDB(tmp_path / "eval.db")
        db.create_project("PPT Gen", {"dev": str(tmp_path)}, project_id="ppt-gen")
        suite = db.upsert_suite(
            "ppt-gen",
            "dev",
            "PPT Multimodal",
            config={
                "endpoint": f"{base_url}/v1/projects/p/locations/us/reasoningEngines/1:streamQuery?alt=sse",
                "auth": {"mode": "none"},
                "request": {"format": "adk-reasoning-engine"},
                "response": {"mode": "adk-stream"},
                "capture_session_state": True,
                "download_artifacts": True,
                "judge": {"backend": "api-key", "model": "gemini-4-argon"},
            },
        )
        db.upsert_cases(
            suite["id"],
            [
                {
                    "id": "DECK-1",
                    "turns": [
                        {
                            "question": "Create a Cloud FinOps deck from this logo",
                            "attachments": [
                                {"name": "brand.png", "mime_type": "image/png", "fixture_id": "fx_logo"}
                            ],
                            "assertions": {"required_tools": ["DesignOptionsAgent"], "require_html_preview": True},
                            "expected_answer": "HTML design options preview",
                            "expected_behavior": "Inspect image and invoke DesignOptionsAgent",
                        },
                        {
                            "question": "Pick Option 1 and export PPTX",
                            "assertions": {
                                "required_tools": ["export_final_pptx"],
                                "require_pptx": True,
                                "min_slides": 2,
                            },
                            "expected_answer": "Final downloadable PPTX deck",
                            "expected_behavior": "Export 2-slide PPTX without overlaps",
                        },
                    ],
                }
            ],
        )

        runner_cfg, rubric = eval_runner.load_suite_eval_config(db=db, suite_id=suite["id"])
        results = await eval_runner.run_eval_batch(
            config=runner_cfg,
            domain_rubric=rubric,
            db=db,
            suite_id=suite["id"],
            job_id="job_ppt_1",
            fixtures_dir=fixtures_dir,
            artifacts_dir=artifacts_dir,
        )

        assert len(results) == 1
        rec = results[0]
        assert rec["eval_review"]["status"] == "PASS"

        t1 = rec["turns"][0]["raw_response"]
        t2 = rec["turns"][1]["raw_response"]
        assert t1["tool_calls"][0]["name"] == "DesignOptionsAgent"
        assert any(a["kind"] == "html" and len(a.get("slide_images") or []) == 1 for a in t1["artifacts"])

        assert t2["tool_calls"][0]["name"] == "export_final_pptx"
        pptx_art = next(a for a in t2["artifacts"] if a["kind"] == "pptx")
        assert pptx_art["pptx_inspection"]["slide_count"] == 2
        assert len(pptx_art["pptx_inspection"]["rendered_images"]) == 2
        assert t2["session_state_summary"]["visual_critique_history"][0]["verdict"] == "PASS"

        # Verify Judge received multimodal list (prompt text + image Part(s))!
        assert len(captured_judge_contents) == 2
        for content in captured_judge_contents:
            assert isinstance(content, list)
            prompt_str = str(content[0])
            assert "Tool Calls" in prompt_str
            assert len(content) >= 2  # at least 1 visual Part attached
        # Turn 2 prompt must include Python PPTX representation!
        assert "BEA Q3 Cloud FinOps" in str(captured_judge_contents[1][0])
    finally:
        srv.shutdown()


def test_fastapi_fixture_and_artifact_routes_and_traversal_guard(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / ".git").mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(settings)
    client = TestClient(app)

    proj = client.post("/projects", json={"name": "PPT", "path": str(repo)}).json()["project"]
    suite = client.post(
        f"/projects/{proj['id']}/eval/suites",
        json={"env": "dev", "name": "PPT Suite"},
    ).json()["suite"]

    # 1. Upload PNG fixture
    png_bytes = _make_png_bytes()
    up = client.post(
        f"/projects/{proj['id']}/eval/fixtures",
        files={"file": ("swatch.png", png_bytes, "image/png")},
        data={"suite_id": suite["id"]},
    )
    assert up.status_code == 200
    fx = up.json()["fixture"]
    assert fx["name"] == "swatch.png"
    assert fx["mime_type"] == "image/png"
    fx_id = fx["fixture_id"]

    # 2. Fetch fixture bytes & list fixtures
    got = client.get(f"/eval/fixtures/{fx_id}")
    assert got.status_code == 200
    assert got.content == png_bytes
    listed = client.get("/eval/fixtures", params={"suite_id": suite["id"]})
    assert listed.status_code == 200
    assert any(item["fixture_id"] == fx_id for item in listed.json()["fixtures"])

    # 3. Serve artifact HTML & guard path traversal
    art_dir = settings.eval_artifacts_dir / suite["id"] / "run1"
    art_dir.mkdir(parents=True)
    (art_dir / "preview.html").write_text("<h1>Hello Mockup</h1>", encoding="utf-8")

    ok_html = client.get(f"/eval/artifacts/{suite['id']}/run1/preview.html")
    assert ok_html.status_code == 200
    assert "text/html" in ok_html.headers.get("content-type", "")
    assert "<h1>Hello Mockup</h1>" in ok_html.text

    bad = client.get(f"/eval/artifacts/{suite['id']}/../secret.txt")
    assert bad.status_code in (400, 403, 404)
