import { describe, expect, it } from "vitest";
import {
  buildVideoDirectorySelection,
} from "../electron/editing/video-directory-selection";

describe("video directory selection", () => {
  it("returns all direct regular supported video files without holdout exclusions", () => {
    const selection = buildVideoDirectorySelection({
      directoryPath: "C:/Users/13605/Videos/sample-trip",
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
      "DJI_20260722090000_0080_D.MP4",
    ]);
    expect(selection.files.every((file) =>
      /^asset-local-[a-f0-9]{20}$/.test(file.videoId)
    )).toBe(true);
    expect(selection.excludedHoldoutFiles).toEqual([]);
    expect(selection.skippedEntryCount).toBe(3);
  });

  it("includes every numbered clip regardless of folder name", () => {
    const selection = buildVideoDirectorySelection({
      directoryPath: "C:/Users/13605/Videos/folder-a",
      supportedExtensions: ["mp4"],
      entries: [
        { name: "DJI_20260722090000_0078_D.MP4", isFile: true },
        { name: "DJI_20260722090000_0185_D.MP4", isFile: true },
      ],
    });

    expect(selection.files.map((file) => file.filename)).toEqual([
      "DJI_20260722090000_0078_D.MP4",
      "DJI_20260722090000_0185_D.MP4",
    ]);
    expect(selection.excludedHoldoutFiles).toEqual([]);
  });

  it("produces stable path-bound asset IDs", () => {
    const input = {
      directoryPath: "C:/Users/13605/Videos/trip",
      supportedExtensions: ["mp4"],
      entries: [{ name: "clip-0001.mp4", isFile: true }],
    };
    const first = buildVideoDirectorySelection(input);
    const second = buildVideoDirectorySelection(input);
    expect(first.files[0]?.videoId).toBe(second.files[0]?.videoId);
    expect(first.files[0]?.filePath).toMatch(
      /trip[\\/]clip-0001\.mp4$/,
    );
  });
});
