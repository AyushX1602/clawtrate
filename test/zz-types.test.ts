// A try only: the type check and the lint of this tree.
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.each(["typecheck", "lint"])("%s", { timeout: 900_000 }, (tool) => {
  const run = spawnSync("node", [`tools/${tool}.ts`], { encoding: "utf8" });
  const said = `${run.stdout}\n${run.stderr}`;
  const errors = said.split("\n").filter((line) => /error|warning|✖|×/i.test(line));
  expect(errors.slice(0, 40).join("\n")).toBe("");
  expect(run.status, said.slice(-3000)).toBe(0);
});
