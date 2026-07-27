import { describe, expect, it } from "vitest";
import {
  buildVideoDirectorySelection,
  isFrozenEditorialHoldoutFile,
} from "../electron/editing/video-directory-selection";

describe("video directory selection", () => {
  it("excludes the frozen Wuchaoshan and Dali Holdout numbers before import", () => {
    expect(
      isFrozenEditorialHoldoutFile(
        "C:/Users/13605/Videos/午潮山",
        "DJI_20260722090000_0078_D.MP4",
      ),
    ).toBe(true);
    expect(
      isFrozenEditorialHoldoutFile(
        "C:/Users/13605/Videos/午潮山",
        "DJI_20260722090000_0077_D.MP4",
      ),
    ).toBe(false);
    expect(
      isFrozenEditorialHoldoutFile(
        "C:/Users/13605/Videos/大理",
        "DJI_20260722090000_0185_D.MP4",
      ),
    ).toBe(true);
    expect(
      isFrozenEditorialHoldoutFile(
        "C:/Users/13605/Videos/郭庄",
        "DJI_20260722090000_0185_D.MP4",
      ),
    ).toBe(false);
  });

  it("returns only direct regular video files and reports protected entries", () => {
    const selection = buildVideoDirectorySelection({
      directoryPath: "C:/Users/13605/Videos/午潮山",
      supportedExtensions: ["mp4", "mov"],
      entries: [
        { name: "notes.txt", isFile: true },
        { name: "nested", isFile: false },
        { name: "linked.MP4", isFile: true, isSymbolicLink: true },
        { name: "DJI_20260722090000_0080_D.MP4", isFile: true },
        { name: "DJI_20260722090000_0069_D.MOV", isFile: true },
        { name: "DJI_20260722090000_0002_D.MP4", isFile: true },
      ],
    });

    expect(selection.files.map((file) => file.filename)).toEqual([
      "DJI_20260722090000_0002_D.MP4",
      "DJI_20260722090000_0069_D.MOV",
    ]);
    expect(selection.files.every((file) =>
      /^asset-local-[a-f0-9]{20}$/.test(file.videoId)
    )).toBe(true);
    expect(selection.excludedHoldoutFiles).toEqual([
      {
        filename: "DJI_20260722090000_0080_D.MP4",
        reason: "frozen_holdout",
      },
    ]);
    expect(selection.skippedEntryCount).toBe(3);
  });

  it("produces stable path-bound asset IDs", () => {
    const input = {
      directoryPath: "C:/Users/13605/Videos/郭庄",
      supportedExtensions: ["mp4"],
      entries: [{ name: "clip-0001.mp4", isFile: true }],
    };
    const first = buildVideoDirectorySelection(input);
    const second = buildVideoDirectorySelection(input);
    expect(first.files[0]?.videoId).toBe(second.files[0]?.videoId);
    expect(first.files[0]?.filePath).toMatch(
      /郭庄[\\/]clip-0001\.mp4$/,
    );
  });
});
