/**
 * Roles and capabilities (client-safe). The server enforces these in lib/server/authz.ts;
 * the UI receives the member's capabilities to hide actions they cannot take.
 */
export const ROLES = [
  "owner",
  "admin",
  "head_writer",
  "writer",
  "localization",
  "reviewer",
  "viewer",
] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more senior. owner > admin > head_writer > writer > localization > reviewer > viewer */
export const ROLE_RANK: Record<Role, number> = {
  owner: 7,
  admin: 6,
  head_writer: 5,
  writer: 4,
  localization: 3,
  reviewer: 2,
  viewer: 1,
};

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  head_writer: "Head writer",
  writer: "Writer",
  localization: "Localization",
  reviewer: "Reviewer (client)",
  viewer: "Viewer",
};

export const CAPABILITIES = {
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
  view: ["owner", "admin", "head_writer", "writer", "localization", "reviewer", "viewer"],
} as const satisfies Record<string, readonly Role[]>;
export type Capability = keyof typeof CAPABILITIES;

export function isRole(x: unknown): x is Role {
  return typeof x === "string" && (ROLES as readonly string[]).includes(x);
}

/** Does `role` meet `min` in the hierarchy? */
export function atLeast(role: Role, min: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

/** Capability check usable on server and client. Accepts a member object or a bare role. */
export function can(member: { role: Role } | Role | null | undefined, capability: Capability): boolean {
  if (!member) return false;
  const role = typeof member === "string" ? member : member.role;
  return (CAPABILITIES[capability] as readonly Role[]).includes(role);
}

/** Capability list for a role, passed to client components. */
export function capabilitiesFor(role: Role): Capability[] {
  return (Object.keys(CAPABILITIES) as Capability[]).filter((c) => can(role, c));
}

/** Role-assignment rule: only owners may grant/revoke owner; admins manage everyone else. */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (!can(actor, "manage_members")) return false;
  if (target === "owner") return actor === "owner";
  return true;
}

/** True if `role` satisfies a minimum role or is in an explicit role list. */
export function roleSatisfies(role: Role, required: Role | readonly Role[]): boolean {
  return typeof required === "string" ? atLeast(role, required) : required.includes(role);
}
