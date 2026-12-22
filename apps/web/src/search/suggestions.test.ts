import { fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { connectSuggestions } from "./suggestions.js";

function searchBox() {
  const input = document.createElement("input");
  const list = document.createElement("ul");
  list.id = "test-suggestions";
  document.body.append(input, list);
  const choose = vi.fn();
  const view = connectSuggestions(input, list, choose);
  return { input, list, choose, view };
}

const apples = [
  { value: "first", label: "Apple", detail: "Red" },
  { value: "second", label: "Apricot" },
];

afterEach(() => document.body.replaceChildren());

it("only activates a highlighted suggestion and preserves focus and text on dismissal", () => {
  const { input, list, choose, view } = searchBox();
  input.value = "ap";
  input.focus();
  view.replaceOptions(apples);
  expect(input).toHaveAttribute("aria-expanded", "true");
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(choose).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input).toHaveAttribute("aria-activedescendant", list.children[0]!.id);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(list.children[1]).toHaveAttribute("aria-selected", "true");
  expect(list.children[0]).toHaveAttribute("aria-selected", "false");
  expect(input).toHaveFocus();
  expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
  expect(list.hidden).toBe(true);
  expect(input).toHaveValue("ap");
  view.replaceOptions([{ value: "new", label: "Apple blossom" }]);
  expect(list.hidden).toBe(true);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(choose).toHaveBeenCalledExactlyOnceWith("new");
  expect(list.hidden).toBe(true);
});

it("does not keep stale choices after typing, Tab, or composing text, and lets a pointer select an option", () => {
  const { input, list, choose, view } = searchBox();
  input.focus();
  view.replaceOptions(apples);
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(input).toHaveAttribute("aria-activedescendant", list.children[1]!.id);
  fireEvent.input(input, { target: { value: "b" } });
  expect(list.hidden).toBe(true);
  expect(input).not.toHaveAttribute("aria-activedescendant");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(choose).not.toHaveBeenCalled();
  view.replaceOptions(apples);
  fireEvent.compositionStart(input);
  expect(list.hidden).toBe(true);
  fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
  expect(input).not.toHaveAttribute("aria-activedescendant");
  fireEvent.compositionEnd(input);
  view.replaceOptions(apples);
  input.blur();
  expect(list.hidden).toBe(true);
  input.focus();
  fireEvent.click(list.querySelector("small")!);
  expect(choose).toHaveBeenCalledExactlyOnceWith("first");
  view.dispose();
  expect(input).not.toHaveAttribute("aria-controls");
  expect(list).toBeEmptyDOMElement();
});
