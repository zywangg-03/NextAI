const configuredBaseUrl = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

function endpoint(path) {
  return `${configuredBaseUrl}${path}`;
}

function responseErrorMessage(payload, fallback) {
  if (typeof payload?.error?.message === "string") return payload.error.message;
  if (typeof payload?.error === "string") return payload.error;
  if (typeof payload?.message === "string") return payload.message;
  return fallback;
}

async function readPayload(response) {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

async function request(path, options = {}) {
  const response = await fetch(endpoint(path), {
    ...options,
    headers: {
      Accept: "application/json",
      ...options.headers,
    },
  });
  const payload = await readPayload(response);

  if (!response.ok) {
    throw new ApiError(
      responseErrorMessage(payload, `请求失败（${response.status}）`),
      response.status,
      payload,
    );
  }

  return payload;
}

export async function listDocuments() {
  const payload = await request("/api/documents");
  return Array.isArray(payload?.documents) ? payload.documents : [];
}

export async function getDocument(documentId) {
  const payload = await request(`/api/documents/${encodeURIComponent(documentId)}`);
  return payload?.document;
}

export async function deleteDocument(documentId) {
  return request(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: "DELETE",
  });
}

export async function deleteAllDocuments() {
  return request("/api/documents", { method: "DELETE" });
}

export async function getStats() {
  return request("/api/stats");
}

function parseXhrPayload(xhr) {
  if (xhr.response && typeof xhr.response === "object") return xhr.response;
  if (typeof xhr.response !== "string" || !xhr.response) return null;

  try {
    return JSON.parse(xhr.response);
  } catch {
    return { message: xhr.response };
  }
}

export function uploadDocument(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append("file", file);

    const removeAbortListener = () => {
      signal?.removeEventListener("abort", abortRequest);
    };

    const abortRequest = () => xhr.abort();

    xhr.open("POST", endpoint("/api/documents/upload"));
    xhr.responseType = "json";
    xhr.setRequestHeader("Accept", "application/json");

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      onProgress?.(Math.round((event.loaded / event.total) * 100));
    };

    xhr.onload = () => {
      removeAbortListener();
      const payload = parseXhrPayload(xhr);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload);
        return;
      }
      reject(
        new ApiError(
          responseErrorMessage(payload, `上传失败（${xhr.status}）`),
          xhr.status,
          payload,
        ),
      );
    };

    xhr.onerror = () => {
      removeAbortListener();
      reject(new ApiError("网络连接异常，PDF 上传失败。"));
    };

    xhr.onabort = () => {
      removeAbortListener();
      reject(new DOMException("上传已取消", "AbortError"));
    };

    if (signal?.aborted) {
      reject(new DOMException("上传已取消", "AbortError"));
      return;
    }

    signal?.addEventListener("abort", abortRequest, { once: true });
    xhr.send(formData);
  });
}

function parseEventData(event, eventName) {
  try {
    return JSON.parse(event.data);
  } catch {
    throw new ApiError(`收到无效的 ${eventName} 流式事件。`);
  }
}

export function createChatStream({
  documentId,
  sessionId,
  question,
  onSources,
  onToken,
  onDone,
  onError,
}) {
  const abortController = new AbortController();
  let source = null;
  let settled = false;

  const close = () => {
    settled = true;
    abortController.abort();
    source?.close();
  };

  const fail = (error) => {
    if (settled) return;
    close();
    onError?.(error instanceof Error ? error : new ApiError(String(error)));
  };

  const attachListeners = () => {
    source.addEventListener("sources", (event) => {
      if (settled) return;
      try {
        const payload = parseEventData(event, "sources");
        onSources?.({
          rewrittenQuestion: payload?.rewrittenQuestion || "",
          sources: Array.isArray(payload?.sources) ? payload.sources : [],
          contextTokens: payload?.contextTokens,
          contextTruncated: Boolean(payload?.contextTruncated),
        });
      } catch (error) {
        fail(error);
      }
    });

    source.addEventListener("token", (event) => {
      if (settled) return;
      try {
        const payload = parseEventData(event, "token");
        onToken?.(payload?.token || "");
      } catch (error) {
        fail(error);
      }
    });

    source.addEventListener("done", (event) => {
      if (settled) return;
      try {
        const payload = parseEventData(event, "done");
        close();
        onDone?.(payload || {});
      } catch (error) {
        fail(error);
      }
    });

    source.addEventListener("error", (event) => {
      if (settled) return;

      if ("data" in event && event.data) {
        try {
          const payload = parseEventData(event, "error");
          fail(new ApiError(payload?.message || "回答生成失败。"));
        } catch (error) {
          fail(error);
        }
        return;
      }

      fail(new ApiError("流式连接已中断，请稍后重试。"));
    });
  };

  const start = async () => {
    try {
      const payload = await request("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId, sessionId, question }),
        signal: abortController.signal,
      });
      if (settled) return;

      const streamPath = payload?.streamUrl;
      if (typeof streamPath !== "string" || !streamPath.startsWith("/")) {
        throw new ApiError("服务端未返回有效的流式地址。");
      }
      source = new EventSource(new URL(endpoint(streamPath), window.location.href));
      attachListeners();
    } catch (error) {
      if (settled || error?.name === "AbortError") return;
      fail(error);
    }
  };

  void start();

  return { close };
}
