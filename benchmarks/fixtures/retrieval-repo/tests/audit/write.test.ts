import { formatAuditLine } from "../../src/audit/format.ts";
import { slugify } from "../../src/text/slugify.ts";

it("formats an audit line with the tag", () => {
  expect(formatAuditLine("disk full")).toContain("x-gw-audit/1");
});

it("slugifies an audit title", () => {
  expect(slugify("Disk Full")).toBe("disk-full");
});
