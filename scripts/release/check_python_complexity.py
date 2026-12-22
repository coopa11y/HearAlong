"""Guard production Python functions without importing the audio stack."""

import ast
import io
from pathlib import Path
import sys
import tokenize
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path("ops/preparation")
ENGINE = Path("vendor/companion-engine/src/hearalong_companion_engine")


class Budget(NamedTuple):
    lines: int
    complexity: int


DEFAULT = Budget(100, 30)

SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
DECISIONS = (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, ast.match_case)
TRIVIA = {tokenize.INDENT, tokenize.DEDENT, tokenize.NL, tokenize.NEWLINE,
          tokenize.COMMENT, tokenize.ENDMARKER}


def measure(function, code_lines: set[int]) -> Budget:
    """Count this function's code and decisions, not the functions defined inside it."""
    lines = code_lines.intersection(range(function.lineno, function.end_lineno + 1))
    complexity = 1
    pending = list(ast.iter_child_nodes(function))
    while pending:
        node = pending.pop()
        if isinstance(node, SCOPES):
            lines.difference_update(range(node.lineno, node.end_lineno + 1))
            continue
        if isinstance(node, DECISIONS):
            complexity += 1
        elif isinstance(node, ast.BoolOp):
            complexity += len(node.values) - 1
        elif isinstance(node, ast.comprehension):
            complexity += 1 + len(node.ifs)
        pending.extend(ast.iter_child_nodes(node))
    return Budget(len(lines), complexity)


def functions(module, prefix=""):
    """Qualify methods and nested declarations so they never inherit an unrelated limit."""
    for child in ast.iter_child_nodes(module):
        if isinstance(child, SCOPES):
            name = prefix + child.name
            if not isinstance(child, ast.ClassDef):
                yield name, child
            yield from functions(child, name + ".")
        else:
            yield from functions(child, prefix)


def check_tree(root: Path, folder: Path) -> list[str]:
    issues = []
    source = root / folder
    files = sorted(path for path in source.rglob("*.py") if not path.name.startswith("test_"))
    if not files:
        return [f"{folder}: no production Python files found"]
    for path in files:
        content = path.read_text(encoding="utf-8-sig")
        tree = ast.parse(content, filename=str(path))
        tokens = tokenize.generate_tokens(io.StringIO(content).readline)
        code_lines = {tok.start[0] for tok in tokens if tok.type not in TRIVIA}
        for name, node in functions(tree):
            size = measure(node, code_lines)
            if size.lines <= DEFAULT.lines and size.complexity <= DEFAULT.complexity:
                continue
            issues.append(
                f"{path.relative_to(root).as_posix()}:{node.lineno}: {name}: "
                f"{size.lines}/{DEFAULT.lines} code lines, "
                f"{size.complexity}/{DEFAULT.complexity} complexity. Extract a focused helper."
            )
    return issues


def main() -> int:
    issues = check_tree(ROOT, WORKER) + check_tree(ROOT, ENGINE)
    for issue in issues:
        print(issue, file=sys.stderr)
    if not issues:
        print("Preparation worker and Companion Engine functions are within budget.")
    return int(bool(issues))


if __name__ == "__main__":
    raise SystemExit(main())
