export async function parseApiError(res: Response, fallbackMessage?: string): Promise<string> {
  const text = await res.text();
  if (!text) {
    return fallbackMessage ?? res.statusText ?? `Request failed (${res.status})`;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof (parsed as { error: unknown }).error === "string" &&
      (parsed as { error: string }).error.trim().length > 0
    ) {
      return (parsed as { error: string }).error;
    }
  } catch {
    // Response is plain text, fall through
  }
  return text;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  if (!text.trim()) {
    return undefined as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("Invalid JSON response from server");
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?next=${next}`;
    throw new Error("Unauthorized");
  }
  if (!res.ok) {
    throw new Error(await parseApiError(res));
  }
  return parseJsonResponse<T>(res);
}

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  return handleResponse<T>(res);
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body ?? {})
  });
  return handleResponse<T>(res);
}

export async function apiPatch<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body ?? {})
  });
  return handleResponse<T>(res);
}
