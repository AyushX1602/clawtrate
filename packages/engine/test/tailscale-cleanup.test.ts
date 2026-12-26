import { afterEach, expect, it, vi } from "vitest";
import { removeStandIn } from "./tailscale-windows.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

it("#6263: a failed cleanup reports only surviving PIDs recorded before removal", () => {
  const calls = [{ pid: 42, args: ["private"] }, { pid: 43 }, { pid: 43 }];
  const failure = Object.assign(new Error("locked"), { code: "EPERM" });
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockImplementation((pid) => {
    if (pid === 42) throw Object.assign(new Error(), { code: "ESRCH" });
    return true;
  });
  const remove = () => {
    expect(probe).not.toHaveBeenCalled();
    calls.length = 0;
    throw failure;
  };
  let thrown;
  try {
    removeStandIn(remove, () => calls);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(failure);
  expect(probe.mock.calls).toEqual([
    [42, 0],
    [43, 0],
  ]);
  expect(report.mock.calls).toEqual([["Tailscale stand-in PIDs still running: 43."]]);
});

it("#6263: no surviving stand-in differs from an unreadable log or a refused PID check", () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error(), { code: "ESRCH" });
  });
  const fail = () => {
    throw new Error("locked");
  };
  const calls = () => [{ pid: 42 }];
  expect(() => removeStandIn(fail, calls)).toThrow("locked");
  probe.mockImplementation(() => {
    throw Object.assign(new Error(), { code: "EPERM" });
  });
  expect(() => removeStandIn(fail, calls)).toThrow("locked");
  expect(() => removeStandIn(fail, fail)).toThrow("locked");
  expect(report.mock.calls).toEqual([
    ["Tailscale stand-in PIDs still running: none."],
    ["Tailscale stand-in PIDs still running: unable to tell."],
    ["Tailscale stand-in PIDs still running: unable to tell."],
  ]);
});

it("#6263: successful cleanup never probes or reports a stand-in", () => {
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const probe = vi.spyOn(process, "kill").mockReturnValue(true);
  removeStandIn(
    () => {},
    () => [{ pid: 42 }],
  );
  expect(probe).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
