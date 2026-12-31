import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  vi,
} from "bun:test";

const get = vi.fn();
mock.module("medialit", () => ({
  // Like the real client, which can't be made without a key.
  MediaLit: class {
    get = get;
    constructor({ apiKey }: { apiKey?: string }) {
      if (!apiKey) throw new Error("API Key is required");
    }
  },
}));

const { getMediaGroup } = await import("./service");

describe("getMediaGroup", () => {
  const originalKey = process.env.MEDIALIT_APIKEY;
  const restoreKey = () => {
    if (originalKey === undefined) delete process.env.MEDIALIT_APIKEY;
    else process.env.MEDIALIT_APIKEY = originalKey;
  };
  beforeEach(() => {
    get.mockReset();
    process.env.MEDIALIT_APIKEY = "ml_test";
  });
  afterEach(restoreKey);
  afterAll(() => mock.restore());

  it("reads the group a file was uploaded under", async () => {
    get.mockResolvedValueOnce({ group: "team_1" });
    expect(await getMediaGroup("file")).toBe("team_1");
  });

  it("has no group for a file MediaLit doesn't have", async () => {
    get.mockRejectedValueOnce(new Error("Not found"));
    expect(await getMediaGroup("file")).toBeNull();
  });

  it("reports other failures", async () => {
    get.mockRejectedValueOnce(new Error("Service unavailable"));
    await expect(getMediaGroup("file")).rejects.toThrow("Service unavailable");
  });

  it("treats every file as external when no key is set", async () => {
    delete process.env.MEDIALIT_APIKEY;
    expect(await getMediaGroup("file")).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});
