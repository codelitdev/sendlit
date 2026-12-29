import { act } from "@testing-library/react";

/** Lets pending API mocks resolve and React re-render. Import it after
 * `registerDom()`: Testing Library needs a document when it loads. */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
