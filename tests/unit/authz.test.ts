import { describe, expect, it } from "vitest";
import { atLeast, can, canAssignRole, capabilitiesFor, ROLES, type Role, type Capability } from "@/lib/authz";

const matrix: Record<Capability, Role[]> = {
  manage_billing: ["owner", "admin"],
  manage_members: ["owner", "admin"],
  edit_bible: ["owner", "admin", "head_writer"],
  manage_style_memory: ["owner", "admin", "head_writer"],
  manage_consent: ["owner", "admin"],
  view_audit: ["owner", "admin"],
  write_scripts: ["owner", "admin", "head_writer", "writer"],
  approve_episode: ["owner", "admin", "head_writer"],
  localize: ["owner", "admin", "head_writer", "localization"],
  approve_translation: ["owner", "admin", "localization"],
  comment: ["owner", "admin", "head_writer", "writer", "localization", "reviewer"],
  view: [...ROLES],
};

describe("can()", () => {
  for (const [cap, allowed] of Object.entries(matrix) as [Capability, Role[]][]) {
    for (const role of ROLES) {
      it(`${role} ${allowed.includes(role) ? "can" : "cannot"} ${cap}`, () => {
        expect(can({ role }, cap)).toBe(allowed.includes(role));
        expect(can(role, cap)).toBe(allowed.includes(role));
      });
    }
  }
  it("returns false for no member", () => expect(can(null, "view")).toBe(false));
  it("writer cannot manage billing or members", () => {
    expect(can("writer", "manage_billing")).toBe(false);
    expect(can("writer", "manage_members")).toBe(false);
  });
  it("viewer cannot comment, reviewer can", () => {
    expect(can("viewer", "comment")).toBe(false);
    expect(can("reviewer", "comment")).toBe(true);
  });
});

describe("hierarchy", () => {
  it("orders roles", () => {
    expect(atLeast("owner", "admin")).toBe(true);
    expect(atLeast("head_writer", "writer")).toBe(true);
    expect(atLeast("writer", "head_writer")).toBe(false);
    expect(atLeast("localization", "reviewer")).toBe(true);
    expect(atLeast("viewer", "reviewer")).toBe(false);
  });
  it("lists capabilities for a role", () => {
    expect(capabilitiesFor("viewer")).toEqual(["view"]);
    expect(capabilitiesFor("owner")).toHaveLength(Object.keys(matrix).length);
  });
  it("only owners can assign owner", () => {
    expect(canAssignRole("owner", "owner")).toBe(true);
    expect(canAssignRole("admin", "owner")).toBe(false);
    expect(canAssignRole("admin", "writer")).toBe(true);
    expect(canAssignRole("head_writer", "writer")).toBe(false);
  });
});
