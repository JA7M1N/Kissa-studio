/** Typed application error. API routes turn it into {error:{code,message}} with httpStatus. */
export type AppErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "LLM_BUDGET_EXCEEDED"
  | "LLM_ALL_ROUTES_FAILED"
  | "LLM_SCHEMA_INVALID"
  | "PROVIDER_ERROR"
  | "PROMPT_NOT_FOUND"
  | "PROMPT_RENDER_FAILED"
  | "CONSENT_MISSING"
  | "DECLARATION_REQUIRED"
  | "GONE"
  | "PLAN_LIMIT"
  | "INSUFFICIENT_CREDITS"
  | "INTERNAL";

const DEFAULT_STATUS: Record<AppErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  LLM_BUDGET_EXCEEDED: 402,
  LLM_ALL_ROUTES_FAILED: 502,
  LLM_SCHEMA_INVALID: 502,
  PROVIDER_ERROR: 502,
  PROMPT_NOT_FOUND: 500,
  PROMPT_RENDER_FAILED: 500,
  CONSENT_MISSING: 409,
  DECLARATION_REQUIRED: 422,
  GONE: 410,
  PLAN_LIMIT: 402,
  INSUFFICIENT_CREDITS: 402,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly httpStatus: number;
  constructor(
    public readonly code: AppErrorCode,
    message: string,
    httpStatus?: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.httpStatus = httpStatus ?? DEFAULT_STATUS[code];
  }
}

/** Convert any thrown value into a JSON Response. Unknown errors are hidden behind INTERNAL. */
export function toResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return Response.json(
      { error: { code: err.code, message: err.message } },
      { status: err.httpStatus },
    );
  }
  if (err && typeof err === "object" && "issues" in err && Array.isArray((err as { issues: unknown }).issues)) {
    return Response.json(
      { error: { code: "VALIDATION_FAILED", message: "Request failed validation" } },
      { status: 422 },
    );
  }
  return Response.json(
    { error: { code: "INTERNAL", message: "Something went wrong" } },
    { status: 500 },
  );
}
