from __future__ import annotations

import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any, Dict, Iterable, List, Optional, Union

from audiobook_engine.utils.time import now_iso

@dataclass
class Node:
    tag: str
    attrs: Dict[str, str] = field(default_factory=dict)
    children: List[Union["Node", str]] = field(default_factory=list)


_VOID_TAGS = {"br", "img", "hr", "meta", "link", "input"}


class _TreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("root", {})
        self._stack: List[Node] = [self.root]

    def handle_starttag(self, tag: str, attrs: List[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        node = Node(t, {k.lower(): (v or "") for k, v in attrs})
        self._stack[-1].children.append(node)
        if t not in _VOID_TAGS:
            self._stack.append(node)

    def handle_startendtag(self, tag: str, attrs: List[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        node = Node(t, {k.lower(): (v or "") for k, v in attrs})
        self._stack[-1].children.append(node)

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        for i in range(len(self._stack) - 1, 0, -1):
            if self._stack[i].tag == t:
                del self._stack[i:]
                return

    def handle_data(self, data: str) -> None:
        if data:
            self._stack[-1].children.append(data)

def _iter_nodes(node: Node) -> Iterable[Node]:
    stack = [node]
    while stack:
        cur = stack.pop()
        yield cur
        for ch in reversed(cur.children):
            if isinstance(ch, Node):
                stack.append(ch)


def _classes(node: Node) -> set[str]:
    return set((node.attrs.get("class") or "").split())


def _text_content(node: Union[Node, str]) -> str:
    """Extract text content; treat <br> as newline; ignore tag names."""
    parts: List[str] = []

    def rec(x: Union[Node, str]) -> None:
        if isinstance(x, str):
            parts.append(x)
            return
        if x.tag == "br":
            parts.append("\n")
            return
        for c in x.children:
            rec(c)

    rec(node)
    return "".join(parts)


def _clean_text(s: str) -> str:
    t = s.replace("\r", "")
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def _find_first(node: Node, tag: str) -> Optional[Node]:
    for n in _iter_nodes(node):
        if n.tag == tag:
            return n
    return None


def _find_all(node: Node, tag: str) -> List[Node]:
    out: List[Node] = []
    for n in _iter_nodes(node):
        if n.tag == tag:
            out.append(n)
    return out


def _contains_more_marker(node: Node) -> bool:
    for n in _iter_nodes(node):
        if n.tag == "span" and (n.attrs.get("id") or "").startswith("more-"):
            return True
    return False


def _looks_like_story_paragraph(txt: str) -> bool:
    if len(txt) < 40:
        return False
    low = txt.lower()
    noise = [
        "leave a comment",
        "unlock early access",
        "support us",
        "share this",
        "facebook",
        "twitter",
        "whatsapp",
        "reddit",
        "linkedin",
        "telegram",
        "mastodon",
        "more",
        "index",
    ]
    return not any(n in low for n in noise)

def _is_noise_text(txt: str) -> bool:
    low = (txt or "").lower().strip()
    if not low:
        return True
    if "support us" in low:
        return True
    if "unlock early access" in low:
        return True
    if "paypal checkout" in low or "debit" in low or "credit card" in low:
        return True
    if "project gb" in low or "project gender bender" in low:
        return True
    return False


def _is_footer_boundary(node: Node) -> bool:
    if node.tag == "hr" and (node.attrs.get("id") or "") == "ref":
        return True
    if node.tag == "div":
        cls = _classes(node)
        if "nextPageLink" in cls or "wpulike" in cls or "sharedaddy" in cls:
            return True
    return False


def _is_ignored(node: Node) -> bool:
    if node.tag in ("script", "style", "noscript"):
        return True

    if node.tag == "div":
        cls = _classes(node)
        if "code-block" in cls or "ad-slot" in cls:
            return True

    if node.tag == "pgs-ad":
        return True

    return False


def _collect_emphasis_runs(node: Node) -> List[str]:
    runs: List[str] = []
    for n in _iter_nodes(node):
        if n.tag in ("em", "i"):
            txt = _clean_text(_text_content(n))
            if txt:
                runs.append(txt)
    out: List[str] = []
    seen = set()
    for r in runs:
        if r in seen:
            continue
        seen.add(r)
        out.append(r)
    return out

def _extract_table_rows(table: Node) -> List[List[str]]:
    rows: List[List[str]] = []
    for tr in _iter_nodes(table):
        if tr.tag != "tr":
            continue

        cells: List[str] = []
        for ch in tr.children:
            if isinstance(ch, Node) and ch.tag in ("td", "th"):
                txt = _clean_text(_text_content(ch)).replace("\n", " ").strip()
                txt = re.sub(r"[ \t]+", " ", txt)
                cells.append(txt)
        if not cells:
            for cell in _iter_nodes(tr):
                if cell.tag in ("td", "th"):
                    txt = _clean_text(_text_content(cell)).replace("\n", " ").strip()
                    txt = re.sub(r"[ \t]+", " ", txt)
                    cells.append(txt)
        while cells and not cells[-1]:
            cells.pop()

        if any(c for c in cells):
            rows.append(cells)

    return rows

_BLOCK_TAGS = {"p", "ul", "ol", "table", "div", "hr", "img"}


def _children_to_blocks(children: List[Union[Node, str]]) -> List[Dict[str, Any]]:
    blocks: List[Dict[str, Any]] = []
    buf: List[str] = []

    def flush_buf() -> None:
        if not buf:
            return
        txt = _clean_text("".join(buf))
        buf.clear()
        if txt:
            blocks.append({"type": "p", "text": txt})

    for ch in children:
        if isinstance(ch, str):
            buf.append(ch)
            continue
        if _is_footer_boundary(ch):
            flush_buf()
            break

        if _is_ignored(ch):
            flush_buf()
            continue

        if ch.tag in _BLOCK_TAGS:
            flush_buf()
            blocks.extend(_node_to_blocks(ch))
            continue
        buf.append(_text_content(ch))

    flush_buf()
    return blocks

def _node_to_blocks(node: Node) -> List[Dict[str, Any]]:
    if _is_ignored(node):
        return []
    if node.tag == "p":
        txt = _clean_text(_text_content(node))
        emph = _collect_emphasis_runs(node)

        imgs = _find_all(node, "img")
        out: List[Dict[str, Any]] = []
        if txt:
            b: Dict[str, Any] = {"type": "p", "text": txt}
            if emph:
                b["emphasis"] = emph
            out.append(b)
        for img in imgs:
            out.append(
                {
                    "type": "image",
                    "src": (img.attrs.get("src") or None),
                    "alt": (img.attrs.get("alt") or None),
                    "title": (img.attrs.get("title") or None),
                    "inline": True,
                }
            )

        return out
    if node.tag in ("ul", "ol"):
        items: List[str] = []
        for li in _iter_nodes(node):
            if li.tag == "li":
                t = _clean_text(_text_content(li))
                if t:
                    items.append(t)
        return [{"type": "list", "items": items}] if items else []
    if node.tag == "hr":
        return [{"type": "divider"}]
    if node.tag == "img":
        return [
            {
                "type": "image",
                "src": (node.attrs.get("src") or None),
                "alt": (node.attrs.get("alt") or None),
                "title": (node.attrs.get("title") or None),
                "inline": False,
            }
        ]
    if node.tag == "table":
        rows = _extract_table_rows(node)
        if not rows:
            return []
        return [
            {
                "type": "table",
                "rows": rows,
                "table_attrs": {
                    "id": (node.attrs.get("id") or None),
                    "class": (node.attrs.get("class") or None),
                },
            }
        ]
    if node.tag == "div":
        cls = _classes(node)

        if "su-quote" in cls:
            txt = _clean_text(_text_content(node))
            emph = _collect_emphasis_runs(node)
            if not txt:
                return []
            b: Dict[str, Any] = {"type": "quote", "text": txt}
            if emph:
                b["emphasis"] = emph
            return [b]

        if "su-divider" in cls:
            return [{"type": "divider"}]
        if "su-spoiler" in cls:
            title = ""
            for ch in node.children:
                if isinstance(ch, Node) and ch.tag == "div" and "su-spoiler-title" in _classes(ch):
                    title = _clean_text(_text_content(ch))
                    break

            imgs = []
            for im in _iter_nodes(node):
                if im.tag == "img":
                    imgs.append(
                        {
                            "type": "image",
                            "src": (im.attrs.get("src") or None),
                            "alt": (im.attrs.get("alt") or None),
                            "title": (im.attrs.get("title") or None),
                            "inline": False,
                            "hidden": True,
                            "spoiler_title": title or None,
                        }
                    )
            return imgs
        if "code-block" in cls or "ad-slot" in cls:
            return []
        return _children_to_blocks(node.children)
    return _children_to_blocks(node.children)


def _blocks_to_raw_text(blocks: List[Dict[str, Any]]) -> str:
    paras: List[str] = []

    def _image_desc(b: Dict[str, Any]) -> str:
        alt = (b.get("alt") or "").strip()
        title = (b.get("title") or "").strip()
        spoiler = (b.get("spoiler_title") or "").strip()
        base = alt or title or "image"
        if spoiler:
            return f"(spoiler: {spoiler}) {base}".strip()
        return base

    def _table_lines(rows: List[List[str]]) -> List[str]:
        lines: List[str] = []
        for row in rows:
            row = [str(c).strip() for c in row if str(c).strip()]
            if not row:
                continue
            if len(row) % 2 == 0 and all(row[i].endswith(":") for i in range(0, len(row), 2)):
                pairs = []
                ok = True
                for i in range(0, len(row), 2):
                    lab = row[i].rstrip(":").strip()
                    val = row[i + 1].strip()
                    if not lab or not val:
                        ok = False
                        break
                    pairs.append(f"{lab}: {val}")
                if ok and pairs:
                    lines.append(" | ".join(pairs))
                    continue
            lines.append(" | ".join(row))
        return lines

    for b in blocks:
        t = b.get("type")

        if t in ("p", "quote"):
            txt = (b.get("text") or "").strip()
            if txt:
                paras.append(txt)

        elif t == "list":
            items = b.get("items") or []
            items = [str(x).strip() for x in items if str(x).strip()]
            if items:
                paras.append("\n".join([f"- {i}" for i in items]))

        elif t == "divider":
            paras.append("---")
        elif t == "image":
            bid = (b.get("id") or "").strip()
            head = f"[[IMAGE {bid}]]" if bid else "[[IMAGE]]"
            paras.append(f"{head} {_image_desc(b)}".strip())
        elif t == "table":
            rows = b.get("rows") or []
            if not rows:
                continue
            bid = (b.get("id") or "").strip()
            head = f"[[TABLE {bid}]]" if bid else "[[TABLE]]"
            lines = _table_lines(rows)
            body = "\n".join(lines).strip()
            if body:
                paras.append(f"{head}\n{body}\n[[/TABLE]]")
            else:
                paras.append(f"{head}\n[[/TABLE]]")

    out = "\n\n".join([p for p in paras if p]).strip()
    return out + ("\n" if out else "")


def _find_entry_content(root: Node) -> Node:
    for n in _iter_nodes(root):
        if n.tag == "div" and "entry-content" in (n.attrs.get("class") or "").split():
            return n
    return root


def _extract_blocks(entry: Node) -> List[Dict[str, Any]]:
    children = entry.children

    start_idx: Optional[int] = None
    for i, ch in enumerate(children):
        if isinstance(ch, Node) and _contains_more_marker(ch):
            start_idx = i + 1
            break

    if start_idx is None:
        for i, ch in enumerate(children):
            if isinstance(ch, Node) and ch.tag == "p":
                txt = _clean_text(_text_content(ch))
                if _looks_like_story_paragraph(txt):
                    start_idx = i
                    break
        if start_idx is None:
            start_idx = 0
    blocks = _children_to_blocks(children[start_idx:])

    cleaned: List[Dict[str, Any]] = []
    for b in blocks:
        bt = b.get("type")
        if bt in ("p", "quote"):
            txt = (b.get("text") or "").strip()
            if not txt or _is_noise_text(txt):
                continue
        if bt == "list" and not b.get("items"):
            continue
        if bt == "table" and not b.get("rows"):
            continue
        cleaned.append(b)

    for idx, b in enumerate(cleaned, start=1):
        b["id"] = f"blk_{idx:04d}"

    return cleaned

def parse_relibrary_entry_html(html: str) -> Dict[str, Any]:
    if not html or not html.strip():
        raise ValueError("Empty HTML")

    builder = _TreeBuilder()
    builder.feed(html)
    root = builder.root

    entry = _find_entry_content(root)

    meta = _extract_meta(entry)
    links = _extract_links(entry)
    blocks = _extract_blocks(entry)

    structured: Dict[str, Any] = {
        "provider": "relibrary",
        "captured_at": now_iso(),
        "meta": {**meta, **links},
        "blocks": blocks,
    }

    raw_text = _blocks_to_raw_text(blocks)

    return {"structured": structured, "raw_text": raw_text}
