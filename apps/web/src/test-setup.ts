import "@testing-library/jest-dom/vitest";

// jsdom does not implement the native modal methods. Browser tests cover focus and Escape.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}
