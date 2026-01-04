from __future__ import annotations

import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any, Dict, Iterable, List, Optional, Union

from audiobook_engine.utils.time import now_iso


# -----------------------------
# Minimal HTML tree builder
# -----------------------------

@dataclass
class Node:
    tag: str
    attrs: Dict[str, str] = field(default_factory=dict)
    children: List[Union["Node", str]] = field(default_factory=list)


_VOID_TAGS = {
    "br",
    "img",
    "hr",
    "meta",
    "link",
    "input",
}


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


# -----------------------------
# Helpers
# -----------------------------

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
    """
    Minimal metadata capture for italics/emphasis.
    We don't preserve exact offsets yet, but we do keep the emphasized text runs.
    """
    runs: List[str] = []
    for n in _iter_nodes(node):
        if n.tag in ("em", "i"):
            txt = _clean_text(_text_content(n))
            if txt:
                runs.append(txt)
    # de-dup but preserve order-ish
    out: List[str] = []
    seen = set()
    for r in runs:
        if r in seen:
            continue
        seen.add(r)
        out.append(r)
    return out


# -----------------------------
# Meta extraction
# -----------------------------

def _extract_meta(entry: Node) -> Dict[str, Any]:
    tables = [n for n in _iter_nodes(entry) if n.tag == "table" and (n.attrs.get("id") or "") == "fixed"]
    chosen: Optional[Node] = None

    for t in tables:
        ttxt = _text_content(t)
        if "Author" in ttxt and "Translator" in ttxt:
            chosen = t
            break

    if not chosen:
        return {}

    spans = [n for n in _iter_nodes(chosen) if n.tag == "span"]

    meta: Dict[str, Any] = {}
    wc_chars: Optional[int] = None
    wc_words: Optional[int] = None

    for sp in spans:
        txt = _clean_text(_text_content(sp))

        m = re.match(r"^(Author|Translator|Editor\(s\)|Original Source|English Source|Word Count)\s*:\s*(.+)$", txt)
        if not m:
            continue

        key = m.group(1).strip()
        val = m.group(2).strip()

        if key == "Author":
            meta["author"] = val
        elif key == "Translator":
            meta["translator"] = val
        elif key == "Original Source":
            meta["original_source"] = val
        elif key == "English Source":
            meta["english_source"] = val
        elif key == "Editor(s)":
            editors = [e.strip() for e in re.split(r",|&| and ", val) if e.strip()]
            meta["editors"] = editors
        elif key == "Word Count":
            num_m = re.search(r"(\d[\d,]*)", val)
            if not num_m:
                continue
            num = int(num_m.group(1).replace(",", ""))
            low = val.lower()
            if "char" in low:
                wc_chars = num
            elif "word" in low:
                wc_words = num

    if wc_chars is not None:
        meta["word_count_chars"] = wc_chars
    if wc_words is not None:
        meta["word_count_words"] = wc_words

    return meta


def _extract_links(entry: Node) -> Dict[str, Any]:
    out: Dict[str, Any] = {}

    next_url: Optional[str] = None
    next_title: Optional[str] = None
    index_url: Optional[str] = None

    for n in _iter_nodes(entry):
        if n.tag != "div":
            continue

        cls = _classes(n)

        if "nextPageLink" in cls:
            a = _find_first(n, "a")
            if a:
                next_url = (a.attrs.get("href") or "").strip() or None
                next_title = (a.attrs.get("title") or "").strip() or None
                if not next_title:
                    next_title = _clean_text(_text_content(a)) or None

        if "PageLink" in cls and "nextPageLink" not in cls:
            a = _find_first(n, "a")
            if a:
                label = _clean_text(_text_content(a)).lower()
                if "index" in label or "⌈" in label or "⌋" in label:
                    index_url = (a.attrs.get("href") or "").strip() or None

    if next_url:
        out["next_url"] = next_url
    if next_title:
        out["next_title"] = next_title
    if index_url:
        out["index_url"] = index_url

    return out


# -----------------------------
# Block extraction
# -----------------------------

def _node_to_blocks(node: Node) -> List[Dict[str, Any]]:
    if _is_ignored(node):
        return []

    if node.tag == "p":
        img = _find_first(node, "img")
        txt = _clean_text(_text_content(node))
        emph = _collect_emphasis_runs(node)

        if img and not txt:
            return [
                {
                    "type": "image",
                    "src": (img.attrs.get("src") or None),
                    "alt": (img.attrs.get("alt") or None),
                    "title": (img.attrs.get("title") or None),
                }
            ]

        if txt:
            b: Dict[str, Any] = {"type": "p", "text": txt}
            if emph:
                b["emphasis"] = emph
            return [b]
        return []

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

        if "code-block" in cls or "ad-slot" in cls:
            return []

        out: List[Dict[str, Any]] = []
        for ch in node.children:
            if isinstance(ch, Node):
                out.extend(_node_to_blocks(ch))
        return out

    if node.tag == "img":
        return [
            {
                "type": "image",
                "src": (node.attrs.get("src") or None),
                "alt": (node.attrs.get("alt") or None),
                "title": (node.attrs.get("title") or None),
            }
        ]

    out = []
    for ch in node.children:
        if isinstance(ch, Node):
            out.extend(_node_to_blocks(ch))
    return out


def _blocks_to_raw_text(blocks: List[Dict[str, Any]]) -> str:
    paras: List[str] = []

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

    blocks: List[Dict[str, Any]] = []
    for ch in children[start_idx:]:
        if isinstance(ch, str):
            continue
        if _is_footer_boundary(ch):
            break
        if _is_ignored(ch):
            continue
        blocks.extend(_node_to_blocks(ch))

    cleaned: List[Dict[str, Any]] = []
    for b in blocks:
        bt = b.get("type")
        if bt in ("p", "quote") and not (b.get("text") or "").strip():
            continue
        if bt == "list" and not b.get("items"):
            continue
        cleaned.append(b)

    for idx, b in enumerate(cleaned, start=1):
        b["id"] = f"blk_{idx:04d}"

    return cleaned


# -----------------------------
# Public API
# -----------------------------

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

    return {
        "structured": structured,
        "raw_text": raw_text,
    }
