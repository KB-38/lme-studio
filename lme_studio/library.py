"""Built-in substituent registry and user-supplied substituent helpers."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Mapping

from .models import Substituent, parse_substituent, unique_slug

DATA_DIR = Path(__file__).resolve().parent / "data"
SUBSTITUENT_DIR = DATA_DIR / "substituents"

CATEGORY_LABELS = {
    "alkyl": "烷基",
    "aryl": "芳基",
    "halogen": "卤素",
    "oxygen": "含氧",
    "nitrogen": "含氮",
    "fluoro": "含氟",
    "other": "其他",
    "Custom": "自定义",
}


@lru_cache(maxsize=1)
def _load_builtin() -> tuple[dict[str, Substituent], list[dict[str, Any]]]:
    metadata_path = DATA_DIR / "library.json"
    payload = json.loads(metadata_path.read_text(encoding="utf-8"))
    items = payload["substituents"]
    result: dict[str, Substituent] = {}
    public_metadata: list[dict[str, Any]] = []
    for entry in items:
        slug = entry["id"]
        text = (SUBSTITUENT_DIR / f"{slug}.lme").read_text(encoding="utf-8")
        sub = parse_substituent(text, f"{slug}.lme")
        sub.id = slug
        sub.name = entry["name"]
        sub.formula = entry["formula"]
        sub.category = entry["category"]
        sub.description = entry["description"]
        sub.title = entry["name"]
        result[slug] = sub
        public_metadata.append(dict(entry))
    return result, public_metadata


def builtin_library() -> dict[str, Substituent]:
    return _load_builtin()[0]


def library_payload() -> dict[str, Any]:
    _, metadata = _load_builtin()
    return {"substituents": metadata, "categories": CATEGORY_LABELS}


def custom_from_payload(items: Iterable[Mapping[str, Any]] | None) -> list[Substituent]:
    """Validate client-carried custom substituents and assign collision-free IDs."""
    if not items:
        return []
    existing = set(builtin_library())
    result: list[Substituent] = []
    for raw in items:
        try:
            sub = Substituent.from_dict(dict(raw))
        except (TypeError, ValueError) as exc:
            raise ValueError(f"自定义取代基无效：{exc}") from exc
        base = sub.id or sub.name or "custom"
        sub.id = unique_slug(base, existing)
        if not sub.name:
            sub.name = sub.title or sub.id
        sub.category = "Custom"
        if not sub.description:
            sub.description = "Imported LME substituent"
        result.append(sub)
    return result


def combined_library(custom: Iterable[Mapping[str, Any]] | None = None) -> dict[str, Substituent]:
    library = dict(builtin_library())
    for sub in custom_from_payload(custom):
        library[sub.id] = sub
    return library


def library_definition(sub_id: str, library: Mapping[str, Substituent]) -> Substituent:
    try:
        return library[sub_id]
    except KeyError as exc:
        raise ValueError(f"取代基不存在：{sub_id}") from exc
