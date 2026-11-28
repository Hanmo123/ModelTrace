"""Interactive ModelTrace enrollment: list upstream models, pick several, and
collect the standard 36-answer suite for each via collect.py.

Every quality, checkpoint and credential rule stays in collect.py: this script
only gathers inputs, runs collect.py once per model (key on stdin, never argv),
and can import verified staging files with the same redaction as SKILL.md.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

SCRIPTS = Path(__file__).resolve().parent
REPOSITORY = SCRIPTS.parents[3]
sys.path.insert(0, str(REPOSITORY))
sys.path.insert(0, str(SCRIPTS))

from protocols import (  # noqa: E402
    PROTOCOL_LABELS,
    PROTOCOLS,
    ModelListError,
    list_models,
    request_base_url,
    validate_root,
)

COLLECT = SCRIPTS / "collect.py"
SUITE_SIZE = 36
PAGE_SIZE = 40
MAX_REQUEST_CONCURRENCY = 16  # per model, enforced by collect.py
MAX_PARALLEL_MODELS = 8
HIGH_TOTAL_CONCURRENCY = 16
LABEL = re.compile(r"^[A-Za-z0-9][\w.-]{0,127}$")
FAMILY_ID = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
FAMILY_HINTS = (
    (r"claude", "claude"),
    (r"deepseek", "deepseek"),
    (r"kimi|moonshot", "kimi"),
    (r"gemini", "gemini"),
    (r"glm", "glm"),
    (r"qwen|qwq", "qwen"),
    (r"^(gpt|chatgpt|codex|o\d)", "gpt"),
)
LIST_STYLE_LABELS = {"openai": "OpenAI 兼容（Bearer）", "anthropic": "Anthropic（x-api-key）"}


class Quit(Exception):
    pass


# ---------------------------------------------------------------- repository

def registered_families() -> dict[str, tuple[str, Path]]:
    from rebuild_unified_bank import SOURCES

    return dict(SOURCES)


def enrolled_labels() -> dict[str, str]:
    """Model label -> family file stem, across every reference file."""
    labels = {}
    for path in sorted((REPOSITORY / "data").glob("*_reference.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                labels.setdefault(json.loads(line)["source"], path.stem.removesuffix("_reference"))
    return labels


def default_label(api_model: str) -> str:
    # Drop routing suffixes (`::only=...`) and vendor prefixes (`anthropic/...`).
    return api_model.split("::", 1)[0].rsplit("/", 1)[-1]


def guess_family(api_model: str) -> str | None:
    name = default_label(api_model).lower()
    for pattern, family in FAMILY_HINTS:
        if re.search(pattern, name):
            return family
    return None


def safe_name(value: str) -> str:
    return re.sub(r"[^\w.-]+", "_", value).strip("_") or "model"


def parse_selection(text: str, count: int) -> list[int]:
    """'1,3,5-7' -> zero-based indexes; raises ValueError on bad input."""
    indexes: list[int] = []
    for part in re.split(r"[,，\s]+", text.strip()):
        if not part:
            continue
        match = re.fullmatch(r"(\d+)(?:-(\d+))?", part)
        if not match:
            raise ValueError(f"无法识别：{part}")
        start = int(match.group(1))
        end = int(match.group(2) or start)
        if start > end:
            start, end = end, start
        if start < 1 or end > count:
            raise ValueError(f"编号超出范围 1–{count}：{part}")
        indexes.extend(range(start - 1, end))
    return list(dict.fromkeys(indexes))


# ---------------------------------------------------------------- prompts

def ask(prompt: str, default: str | None = None) -> str:
    suffix = f" [{default}]" if default else ""
    try:
        answer = input(f"{prompt}{suffix}: ").strip()
    except EOFError:
        raise Quit() from None
    return answer or (default or "")


def confirm(prompt: str, default: bool = False) -> bool:
    answer = ask(prompt + (" [Y/n]" if default else " [y/N]")).lower()
    return default if not answer else answer in {"y", "yes", "是"}


def choose(prompt: str, options: list[tuple[str, str]], default: str) -> str:
    print(prompt)
    for index, (_, label) in enumerate(options, 1):
        marker = " (默认)" if options[index - 1][0] == default else ""
        print(f"  {index}) {label}{marker}")
    while True:
        answer = ask("选择")
        if not answer:
            return default
        if answer.isdigit() and 1 <= int(answer) <= len(options):
            return options[int(answer) - 1][0]
        print("  请输入列表中的编号")


# ---------------------------------------------------------------- steps

def ask_endpoint(initial: str | None) -> str:
    value = initial
    while True:
        value = value or ask("服务商 Endpoint（API 根地址，如 https://relay.example/v1）")
        try:
            return validate_root(value)
        except ValueError as error:
            print(f"  {error}")
            value = None


def ask_api_key(env_name: str) -> str:
    if os.environ.get(env_name, "").strip():
        if confirm(f"检测到环境变量 {env_name}，使用它作为 API Key？", default=True):
            return os.environ[env_name].strip()
    while True:
        key = getpass.getpass("API Key（输入不回显）: ").strip()
        if key:
            return key
        print("  API Key 不能为空")


def fetch_models(base_url: str, api_key: str, protocol: str) -> list[str]:
    style = "anthropic" if protocol == "anthropic" else "openai"
    list_root = base_url
    while True:
        print(f"\n正在获取 {request_base_url(list_root, 'anthropic' if style == 'anthropic' else 'chat')}/models"
              f"（{LIST_STYLE_LABELS[style]}）…")
        try:
            ids, _ = list_models(list_root, api_key, style)
            if ids:
                print(f"共 {len(ids)} 个模型")
                return ids
            print("上游没有返回任何模型。")
        except ModelListError as error:
            print(f"获取失败：{error}")
            if error.status in {404, 405}:
                print("  该地址没有模型列表；厂商的 Anthropic 兼容地址（如 …/anthropic）常见此情况。")
            elif error.status in {401, 403}:
                print("  若服务商只接受另一种鉴权方式，可切换列表接口重试。")
        except OSError as error:
            print(f"无法连接：{error.__class__.__name__}")
        other = "openai" if style == "anthropic" else "anthropic"
        action = choose(
            "下一步：",
            [
                ("switch", f"切换列表接口为「{LIST_STYLE_LABELS[other]}」重试"),
                ("endpoint", "填写单独的列表地址（如该厂商 OpenAI 兼容根地址 https://api.deepseek.com/v1）"),
                ("retry", "原样重试"),
                ("manual", "跳过列表，手动输入模型 ID"),
                ("quit", "退出"),
            ],
            "switch",
        )
        if action == "switch":
            style = other
        elif action == "endpoint":
            try:
                list_root = validate_root(ask("列表地址"))
            except ValueError as error:
                print(f"  {error}")
        elif action == "manual":
            return []
        elif action == "quit":
            raise Quit()


def select_models(ids: list[str], enrolled: dict[str, str]) -> list[str]:
    ids = list(ids)
    selected: list[str] = []
    words: list[str] = []
    page = 0
    print(
        "\n选择要采集的模型：编号/范围（如 1,3,5-8）切换选中；/关键词 筛选（/ 清除）；"
        "a 全选当前筛选；c 清空；+模型ID 手动添加；> / < 翻页；s 查看已选；d 完成；q 退出"
    )
    while True:
        shown = [i for i, model in enumerate(ids) if all(w in model.lower() for w in words)]
        pages = max(1, -(-len(shown) // PAGE_SIZE))
        page = min(page, pages - 1)
        print()
        for index in shown[page * PAGE_SIZE:(page + 1) * PAGE_SIZE]:
            model = ids[index]
            mark = "[x]" if model in selected else "[ ]"
            note = f"  （已录入：{enrolled[default_label(model)]}）" if default_label(model) in enrolled else ""
            print(f"  {mark} {index + 1:>3}. {model}{note}")
        if not shown:
            print("  （没有匹配的模型）")
        print(
            f"— 筛选：{' '.join(words) or '无'} · 第 {page + 1}/{pages} 页 · 已选 {len(selected)} 个"
        )
        command = ask(">")
        try:
            if command in {"d", "done"}:
                if selected:
                    return selected
                print("  还没有选择任何模型")
            elif command in {"q", "quit"}:
                raise Quit()
            elif command == "a":
                for index in shown:
                    if ids[index] not in selected:
                        selected.append(ids[index])
            elif command == "c":
                selected.clear()
            elif command == "s":
                print("  已选：" + (", ".join(selected) or "无"))
            elif command == ">":
                page = min(page + 1, pages - 1)
            elif command == "<":
                page = max(page - 1, 0)
            elif command.startswith("/"):
                words = command[1:].lower().split()
                page = 0
            elif command.startswith("+"):
                for model in re.split(r"[,，\s]+", command[1:].strip()):
                    if not model:
                        continue
                    if model not in ids:
                        ids.append(model)
                    if model not in selected:
                        selected.append(model)
            elif command:
                for index in parse_selection(command, len(ids)):
                    model = ids[index]
                    selected.remove(model) if model in selected else selected.append(model)
        except ValueError as error:
            print(f"  {error}")


def plan_models(selected: list[str], families: dict, enrolled: dict[str, str]) -> list[dict]:
    plans = []
    used = set()
    for model in selected:
        label = default_label(model)
        if label in enrolled or label in used or not LABEL.match(label):
            label = ""
        family = guess_family(model) or ""
        plans.append({"api_model": model, "label": label, "family": family})
        if label:
            used.add(label)

    def family_name(family: str) -> str:
        return families[family][0] if family in families else family.upper()

    while True:
        print("\n采集计划（标签是指纹库中的候选名，必须全局唯一）：")
        for index, plan in enumerate(plans, 1):
            status = "" if plan["family"] in families else "  ⚠ 家族未注册，可采集但需注册后才能导入"
            print(
                f"  {index}. {plan['api_model']}\n"
                f"     标签: {plan['label'] or '（待填写）'} · 家族: {plan['family'] or '（待填写）'}"
                f"{'' if not plan['family'] else ' / ' + family_name(plan['family'])}{status if plan['family'] else ''}"
            )
        missing = [i for i, plan in enumerate(plans) if not plan["label"] or not plan["family"]]
        command = ask("输入编号修改，x编号 移除，回车确认" if not missing else "输入编号补全（标签或家族缺失），x编号 移除")
        if not command and not missing:
            break
        if command.startswith("x") and command[1:].isdigit() and 1 <= int(command[1:]) <= len(plans):
            plans.pop(int(command[1:]) - 1)
            if not plans:
                raise Quit()
            continue
        if not command:
            command = str(missing[0] + 1)
        if not command.isdigit() or not 1 <= int(command) <= len(plans):
            print("  请输入计划中的编号")
            continue
        plan = plans[int(command) - 1]
        others = {p["label"] for p in plans if p is not plan}
        while True:
            label = ask(f"  {plan['api_model']} 的标签", plan["label"] or default_label(plan["api_model"]))
            if not LABEL.match(label):
                print("  标签只能包含字母、数字、. _ -，且以字母或数字开头")
            elif label in enrolled:
                print(f"  标签已存在于 {enrolled[label]} 家族；新模型需要不同的标签")
            elif label in others:
                print("  与本次其他模型的标签重复")
            else:
                plan["label"] = label
                break
        print("  已注册家族：" + ", ".join(f"{k}({v[0]})" for k, v in families.items()))
        while True:
            family = ask("  家族 ID", plan["family"] or None).lower()
            if FAMILY_ID.match(family):
                plan["family"] = family
                break
            print("  家族 ID 需为小写字母开头的字母、数字、_ 或 -")
    for plan in plans:
        name = families[plan["family"]][0] if plan["family"] in families else None
        plan["family_name"] = name or ask(f"新家族 {plan['family']} 的展示名", plan["family"].upper())
    return plans


def staging_path(work_dir: Path, provider: str, label: str) -> Path:
    return work_dir / safe_name(provider) / safe_name(label) / "reference.jsonl"


def ask_int(prompt: str, default: int, low: int, high: int) -> int:
    while True:
        text = ask(f"{prompt}（{low}-{high}）", str(default))
        if text.isdigit() and low <= int(text) <= high:
            return int(text)
        print(f"  请输入 {low} 到 {high} 之间的整数")


class Runner:
    """Runs collect.py children. With several models in flight, each output
    line is prefixed with its label; Ctrl+C terminates every child."""

    def __init__(self, prefix: bool):
        self.prefix = prefix
        self.lock = threading.Lock()
        self.children: set[subprocess.Popen] = set()
        self.stopping = threading.Event()

    def run(self, plan: dict, settings: dict, api_key: str, resume: bool) -> int:
        if self.stopping.is_set():
            return 130
        command = collect_command(plan, settings, resume)
        if not self.prefix:
            child = subprocess.Popen(command, stdin=subprocess.PIPE, text=True, encoding="utf-8")
        else:
            child = subprocess.Popen(
                command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
            )
        with self.lock:
            self.children.add(child)
        try:
            # The key goes through stdin only; never argv, environment or logs.
            child.stdin.write(api_key + "\n")
            child.stdin.close()
            if self.prefix:
                for line in child.stdout:
                    with self.lock:
                        print(f"[{plan['label']}] {line.rstrip()}", flush=True)
            return child.wait()
        finally:
            with self.lock:
                self.children.discard(child)

    def stop(self) -> None:
        self.stopping.set()
        with self.lock:
            children = list(self.children)
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()


def collect_command(plan: dict, settings: dict, resume: bool) -> list[str]:
    command = [
        sys.executable, "-X", "utf8", str(COLLECT),
        "--base-url", settings["base_url"],
        "--api-model", plan["api_model"],
        "--model-label", plan["label"],
        "--family", plan["family"],
        "--family-name", plan["family_name"],
        "--provider", settings["provider"],
        "--api", settings["protocol"],
        "--output", str(plan["output"]),
        "--api-key-stdin",
        "--concurrency", str(settings["concurrency"]),
    ]
    if settings["temperature"] is not None:
        command += ["--temperature", str(settings["temperature"])]
    if resume:
        command.append("--resume")
    return command


def import_staging(plan: dict, families: dict) -> str:
    """Same checks and redaction as the SKILL.md import template."""
    _, target = families[plan["family"]]
    rows = [json.loads(line) for line in plan["output"].read_text(encoding="utf-8").splitlines() if line]
    labels = {row["source"] for row in rows}
    if len(rows) != SUITE_SIZE or labels != {plan["label"]}:
        return "采集文件不是单个模型的完整 36 条"
    if len({row["challenge_id"] for row in rows}) != SUITE_SIZE:
        return "挑战 ID 不唯一"
    if not all(row.get("strict_valid") and row.get("pattern_valid") for row in rows):
        return "存在未通过质量检查的行"
    if plan["label"] in enrolled_labels():
        return "该标签已存在于指纹库"
    rows.sort(key=lambda row: row["challenge_id"])
    with target.open("a", encoding="utf-8", newline="\n") as handle:
        if target.stat().st_size and not target.read_bytes().endswith(b"\n"):
            handle.write("\n")
        for row in rows:
            row = {**row, "api_base_url": None, "provider": "api", "source_redacted": True}
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    return ""


# ---------------------------------------------------------------- main

def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            # Line buffering keeps our headers ordered with collect.py's output.
            stream.reconfigure(encoding="utf-8", line_buffering=True)
        except (AttributeError, ValueError):
            pass
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", help="Provider API root; asked when omitted")
    parser.add_argument("--api", choices=PROTOCOLS, help="Collection protocol; asked when omitted")
    parser.add_argument("--provider", help="Private provider name kept in staging files")
    parser.add_argument("--work-dir", type=Path, help="Staging directory outside the repository")
    parser.add_argument("--api-key-env", default="MODELTRACE_API_KEY")
    parser.add_argument(
        "--concurrency", type=int,
        help=f"Parallel requests per model (1-{MAX_REQUEST_CONCURRENCY}); asked when omitted",
    )
    parser.add_argument(
        "--parallel-models", type=int,
        help=f"Models collected at the same time (1-{MAX_PARALLEL_MODELS}); asked when omitted",
    )
    args = parser.parse_args()
    if args.concurrency is not None and not 1 <= args.concurrency <= MAX_REQUEST_CONCURRENCY:
        parser.error(f"--concurrency must be between 1 and {MAX_REQUEST_CONCURRENCY}")
    if args.parallel_models is not None and not 1 <= args.parallel_models <= MAX_PARALLEL_MODELS:
        parser.error(f"--parallel-models must be between 1 and {MAX_PARALLEL_MODELS}")

    print("ModelTrace 交互式指纹采集（每个模型 36 条标准挑战，约 1.06 万个数字）\n")
    families = registered_families()
    enrolled = enrolled_labels()
    base_url = ask_endpoint(args.base_url)
    protocol = args.api or choose(
        "采集协议（应与之后测试时使用的协议一致）：",
        [(p, PROTOCOL_LABELS[p]) for p in PROTOCOLS],
        "anthropic" if urlsplit(base_url).hostname == "api.anthropic.com" else "chat",
    )
    if protocol == "anthropic" and request_base_url(base_url, protocol) != base_url:
        print(f"  Anthropic 请求将发送到 {request_base_url(base_url, protocol)}/messages")
    api_key = ask_api_key(args.api_key_env)

    ids = fetch_models(base_url, api_key, protocol)
    if not ids:
        print("手动模式：用 +模型ID 添加（可一次添加多个，空格或逗号分隔）。")
    selected = select_models(ids, enrolled)
    plans = plan_models(selected, families, enrolled)

    provider = args.provider or ask("采集来源名称（仅保存在私有检查点，导入时脱敏为 api）", urlsplit(base_url).hostname)
    temperature = None
    while True:
        text = ask("温度（回车 = 服务商默认值）")
        try:
            temperature = float(text) if text else None
            break
        except ValueError:
            print("  请输入数字，或直接回车")
    work_dir = (args.work_dir or Path(tempfile.gettempdir()) / "modeltrace-enroll").resolve()
    if REPOSITORY.resolve() in [work_dir, *work_dir.parents]:
        print("工作目录不能位于仓库内")
        return 2
    concurrency = args.concurrency or ask_int("每个模型同时发出的请求数", 2, 1, MAX_REQUEST_CONCURRENCY)
    settings = {
        "base_url": base_url, "protocol": protocol, "provider": provider,
        "temperature": temperature, "concurrency": concurrency,
    }

    resume = {}
    for plan in plans:
        plan["output"] = staging_path(work_dir, provider, plan["label"])
        if plan["output"].exists():
            lines = sum(1 for line in plan["output"].read_text(encoding="utf-8").splitlines() if line.strip())
            action = choose(
                f"\n{plan['label']} 已有采集文件（{lines}/{SUITE_SIZE} 条）：{plan['output']}",
                [("resume", "续采缺失部分（参数必须与上次一致）"), ("restart", "备份旧文件后重新采集"), ("skip", "跳过此模型")],
                "resume",
            )
            if action == "restart":
                backup = plan["output"].with_name(f"reference.{datetime.now():%Y%m%d-%H%M%S}.bak.jsonl")
                plan["output"].rename(backup)
                print(f"  已备份到 {backup}")
            resume[plan["label"]] = action
    plans = [plan for plan in plans if resume.get(plan["label"]) != "skip"]
    if not plans:
        print("没有需要采集的模型")
        return 0

    parallel = 1
    if len(plans) > 1:
        parallel = args.parallel_models or ask_int(
            "同时采集的模型数", 1, 1, min(MAX_PARALLEL_MODELS, len(plans))
        )
    parallel = min(parallel, len(plans))
    total = parallel * concurrency
    print(
        f"\n并发：每个模型 {concurrency} 个请求 × 同时 {parallel} 个模型 = 最多 {total} 个并发请求"
        "（每个模型的第一条请求单独发送，用来检查连通性）"
    )
    if total > HIGH_TOTAL_CONCURRENCY:
        print("  并发较高，容易触发服务商限流（HTTP 429）；限流时会按 Retry-After 退避重试，最多 3 次。")
    print(
        f"\n即将采集 {len(plans)} 个模型 · 协议 {PROTOCOL_LABELS[protocol]} · "
        f"温度 {temperature if temperature is not None else '服务商默认'}\n"
        f"最多 {len(plans) * SUITE_SIZE} 次请求（会消耗 API 额度），工作目录 {work_dir}"
    )
    for plan in plans:
        print(f"  - {plan['api_model']} → {plan['label']} ({plan['family']})")
    if not confirm("开始采集？"):
        return 0

    results = {}
    runner = Runner(prefix=parallel > 1)
    try:
        if parallel == 1:
            for number, plan in enumerate(plans, 1):
                print(f"\n=== [{number}/{len(plans)}] {plan['api_model']} → {plan['label']} ===")
                code = runner.run(plan, settings, api_key, resume.get(plan["label"]) == "resume")
                results[plan["label"]] = code == 0
                if code != 0 and number < len(plans) and not confirm("此模型未完成，继续下一个？", default=True):
                    break
        else:
            def job(plan: dict) -> None:
                with runner.lock:
                    print(f"=== 开始 {plan['api_model']} → {plan['label']} ===", flush=True)
                code = runner.run(plan, settings, api_key, resume.get(plan["label"]) == "resume")
                if code == 0 or not runner.stopping.is_set():
                    results[plan["label"]] = code == 0
                with runner.lock:
                    state = "完成" if code == 0 else f"未完成（退出码 {code}）"
                    print(f"=== {plan['label']}：{state} ===", flush=True)

            print()
            pool = ThreadPoolExecutor(max_workers=parallel)
            futures = [pool.submit(job, plan) for plan in plans]
            try:
                # Short waits keep the main thread responsive to Ctrl+C on Windows.
                waiter = threading.Event()
                while not all(future.done() for future in futures):
                    waiter.wait(0.2)
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
            for future in futures:
                future.result()
    except KeyboardInterrupt:
        runner.stop()
        print("\n已中断。已接受的回答都保存在检查点，重新运行本脚本并选择「续采」即可继续。")

    print("\n采集结果：")
    for plan in plans:
        state = results.get(plan["label"])
        text = "完成" if state else "未完成（可续采）" if state is False else "未开始"
        print(f"  {plan['label']}: {text}  {plan['output']}")

    done = [plan for plan in plans if results.get(plan["label"])]
    importable = [plan for plan in done if plan["family"] in families]
    for plan in done:
        if plan["family"] not in families:
            print(
                f"  {plan['label']} 属于未注册家族 {plan['family']}：先在 app.py::builtin_configs() 和 "
                "rebuild_unified_bank.py::SOURCES 注册（见 SKILL.md 第 4 节），再手动导入。"
            )
    imported = []
    if importable and confirm(
        f"\n将 {len(importable)} 个完成的模型脱敏后导入 data/<家族>_reference.jsonl？"
    ):
        for plan in importable:
            problem = import_staging(plan, families)
            print(f"  {plan['label']}: {problem or '已导入'}")
            if not problem:
                imported.append(plan)
    if imported:
        python = Path(sys.executable)
        rebuild = SCRIPTS / "rebuild.py"
        print("\n下一步：完整重拟合并同步各端（每个模型一次报告；前面的可加 --dry-run 只出报告）：")
        for plan in imported:
            print(
                f'  "{python}" -X utf8 "{rebuild}" --family {plan["family"]} --model {plan["label"]} '
                f'--report "{work_dir / safe_name(provider) / safe_name(plan["label"]) / "validation.json"}"'
            )
    return 0 if done and len(done) == len(plans) else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Quit:
        print("\n已退出")
        raise SystemExit(130)
