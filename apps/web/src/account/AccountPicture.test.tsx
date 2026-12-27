import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setupApi } from "../api/setupApi.js";
import * as pictures from "./profilePicture.js";
import { AccountPicture } from "./AccountPicture.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("does not start an upload if the user left the account during image preparation", async () => {
  let finish!: (value: string) => void;
  vi.spyOn(pictures, "profilePicture").mockReturnValue(
    new Promise<string>(resolve => {
      finish = resolve;
    }),
  );
  const upload = vi.spyOn(setupApi, "saveAvatar").mockResolvedValue({ version: "new" });
  const changed = vi.fn();
  const { unmount } = render(<AccountPicture version={undefined} onChange={changed} />);
  const field = screen.getByLabelText("Choose profile picture");
  fireEvent.change(field, { target: { files: [new File(["image"], "example.png", { type: "image/png" })] } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile picture" }));
  expect(field).toBeDisabled();
  unmount();
  await act(async () => finish("prepared"));
  expect(upload).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});
