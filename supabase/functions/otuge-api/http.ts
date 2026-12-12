import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { OtugeConfig } from "../_shared/config.ts";

const ALLOWED_CORS_HEADERS =
  "authorization, x-client-info, apikey, content-type";
const ALLOWED_CORS_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const CACHE_CONTROL_NO_STORE = "private, no-store";

export interface ProfilePayload {
  occupation: string | null;
  about: string | null;
  gender: string | null;
  birthDate: string | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string>;
  /** Extra response headers (for example Retry-After on 429). */
  readonly headers?: Record<string, string>;

  constructor(
    status: number,
    code: string,
    fieldErrors?: Record<string, string>,
    headers?: Record<string, string>,
  ) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.headers = headers;
  }
}

export function buildCorsHeaders(
  req: Request,
  corsAllowedOrigins: "*" | string[],
): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": ALLOWED_CORS_HEADERS,
    "Access-Control-Allow-Methods": ALLOWED_CORS_METHODS,
  };

  if (corsAllowedOrigins === "*") {
    headers["Access-Control-Allow-Origin"] = "*";
    return headers;
  }

  const requestOrigin = req.headers.get("origin");
  if (requestOrigin && corsAllowedOrigins.includes(requestOrigin)) {
    headers["Access-Control-Allow-Origin"] = requestOrigin;
  } else {
    headers["Access-Control-Allow-Origin"] = corsAllowedOrigins[0];
  }
  headers["Vary"] = "Origin";
  return headers;
}

export function readCorsOriginsForError(): "*" | string[] {
  const raw = Deno.env.get("OTUGE_CORS_ORIGINS")?.trim();
  if (!raw || raw === "*") {
    return "*";
  }
  const parsed = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return parsed.length > 0 ? parsed : "*";
}

export function jsonResponse(
  status: number,
  body: unknown,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Cache-Control": CACHE_CONTROL_NO_STORE,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export function errorResponse(
  error: ApiError,
  corsHeaders: Record<string, string>,
): Response {
  const payload: { code: string; fieldErrors?: Record<string, string> } = {
    code: error.code,
  };
  if (error.fieldErrors && Object.keys(error.fieldErrors).length > 0) {
    payload.fieldErrors = error.fieldErrors;
  }
  return jsonResponse(error.status, payload, { ...corsHeaders, ...error.headers });
}

export function normalizeRoutePath(url: URL): string {
  let path = url.pathname;
  for (const prefix of ["/functions/v1/otuge-api", "/otuge-api"]) {
    if (path === prefix) {
      path = "/";
      break;
    }
    if (path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length);
      break;
    }
  }

  if (path.length > 1 && path.endsWith("/")) {
    path = path.replace(/\/+$/, "");
  }
  return path || "/";
}

export function extractBearerToken(req: Request): string {
  const authorization = req.headers.get("authorization");
  if (!authorization) {
    throw new ApiError(401, "unauthenticated");
  }
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    throw new ApiError(401, "unauthenticated");
  }
  return token;
}

export function createStatelessClient(
  supabaseUrl: string,
  supabaseKey: string,
): SupabaseClient {
  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export async function authenticateOwner(
  req: Request,
  config: OtugeConfig,
): Promise<string> {
  const token = extractBearerToken(req);
  const authClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseAnonKey,
  );
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user?.id) {
    throw new ApiError(401, "unauthenticated");
  }
  return data.user.id;
}

export async function parseJsonObject(
  req: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    throw new ApiError(422, "invalid_input", { body: "invalid_json" });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ApiError(422, "invalid_input", { body: "invalid_json" });
  }

  return parsed as Record<string, unknown>;
}
